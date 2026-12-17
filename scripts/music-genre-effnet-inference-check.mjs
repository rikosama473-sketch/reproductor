import assert from "node:assert/strict";
import { env } from "@huggingface/transformers";
import {
  EFFNET_EXPECTED_LABEL_COUNT,
  averageEffnetPatchScores,
  averageEffnetSegments,
  readEffnetPredictionTensor,
  validateEffnetModelMetadata
} from "../tools/genre-benchmark/effnet-inference.mjs";

const labels = Array.from({ length: 400 }, (_, index) => "Style---" + index);
const metadata = {
  name: "EffnetDiscogs",
  framework: "ONNX",
  classes: labels,
  inference: { sample_rate: 16000 },
  schema: {
    inputs: [{ name: "serving_default_melspectrogram", type: "float", shape: ["n", 128, 96] }],
    outputs: [
      { name: "PartitionedCall:0", type: "float", shape: ["n", 400], op: "Sigmoid", output_purpose: "predictions" },
      { name: "PartitionedCall:1", type: "float", shape: ["n", 1280], op: "Flatten", output_purpose: "embeddings" }
    ]
  }
};
const parsed = validateEffnetModelMetadata(metadata);
assert.deepEqual(parsed.errors, []);
assert.equal(parsed.labels.length, EFFNET_EXPECTED_LABEL_COUNT);
assert.equal(parsed.inputName, "serving_default_melspectrogram");
assert.equal(parsed.predictionsOutputName, "PartitionedCall:0");
assert.equal(parsed.embeddingsOutputName, "PartitionedCall:1");

const duplicate = structuredClone(metadata);
duplicate.classes[2] = duplicate.classes[1];
assert.ok(validateEffnetModelMetadata(duplicate).errors.some(error => error.includes("400 etiquetas")));

const badOutput = structuredClone(metadata);
badOutput.schema.outputs[0].shape[1] = 10;
assert.ok(validateEffnetModelMetadata(badOutput).errors.some(error => error.includes("predictions")));

const tensorData = new Float32Array(3 * 400);
for (let patch = 0; patch < 3; patch++) {
  for (let label = 0; label < 400; label++) tensorData[patch * 400 + label] = (label + patch) / 1000;
}
const tensorScores = readEffnetPredictionTensor({ dims: [3, 400], data: tensorData }, 3, 400);
assert.equal(tensorScores.length, 1200);
assert.deepEqual(averageEffnetPatchScores(tensorScores, 3).slice(0, 4), [0.001, 0.002, 0.003, 0.004]);

const segmentMean = averageEffnetSegments([
  new Array(400).fill(0.2),
  new Array(400).fill(0.8)
]);
assert.deepEqual(segmentMean, new Array(400).fill(0.5));

assert.throws(() => readEffnetPredictionTensor({ dims: [3, 10], data: new Float32Array(30) }, 3), /forma/);
assert.throws(() => readEffnetPredictionTensor({
  dims: [1, 400],
  data: new Float32Array([2, ...new Array(399).fill(0)])
}, 1), /entre 0 y 1/);
assert.throws(() => averageEffnetPatchScores(new Float32Array([0.1, 0.2]), 1), /patchCount/);

console.log("EffNet inference checks passed: 400-label metadata, ONNX tensor shape, bounded sigmoid scores and explicit patch/segment aggregation.");


const onnxBackend = env?.backends?.onnx;
assert.equal(typeof onnxBackend?.createInferenceSession, "function",
  "The pinned Transformers.js runtime must expose ONNX session creation.");
assert.equal(typeof onnxBackend?.runInferenceSession, "function",
  "The pinned Transformers.js runtime must expose ONNX inference.");
assert.equal(typeof onnxBackend?.Tensor, "function",
  "The inference adapter must use the Tensor class from the selected ONNX runtime.");

