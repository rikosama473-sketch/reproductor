import assert from "node:assert/strict";

import {
  EFFNET_EXPECTED_LABEL_COUNT,
  averageEffnetPatchScores,
  averageEffnetSegments,
  findEffnetPredictionOutput,
  readEffnetPredictionTensor,
  resolveEffnetSessionBindings,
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
const averagedPatchScores = averageEffnetPatchScores(tensorScores, 3).slice(0, 4);
[0.001, 0.002, 0.003, 0.004].forEach((expected, index) => {
  assert.ok(Math.abs(averagedPatchScores[index] - expected) < 1e-8);
});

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




const sessionBindings = resolveEffnetSessionBindings({
  inputNames: ["melspectrogram"],
  inputMetadata: [{ name: "melspectrogram", isTensor: true, type: "float32", shape: ["batch", 128, 96] }],
  outputNames: ["PartitionedCall:0", "PartitionedCall:1"],
  outputMetadata: [
    { name: "PartitionedCall:0", isTensor: true, type: "float32", shape: ["batch", 400] },
    { name: "PartitionedCall:1", isTensor: true, type: "float32", shape: ["batch", 1280] }
  ]
});
assert.equal(sessionBindings.inputName, "melspectrogram",
  "Resolve the actual ONNX input alias rather than assuming the TensorFlow signature alias.");
assert.equal(sessionBindings.predictionsOutputName, "PartitionedCall:0");
assert.equal(sessionBindings.embeddingsOutputName, "PartitionedCall:1");
assert.deepEqual(sessionBindings.inputShape, ["batch", 128, 96]);
assert.deepEqual(sessionBindings.predictionsShape, ["batch", 400]);

assert.throws(() => resolveEffnetSessionBindings({
  inputMetadata: [{ name: "bad", isTensor: true, type: "float32", shape: ["batch", 128, 64] }],
  outputMetadata: [{ name: "out", isTensor: true, type: "float32", shape: ["batch", 400] }]
}), /exactamente una entrada/);



const actualInputOnlySession = resolveEffnetSessionBindings({
  inputNames: ["melspectrogram"],
  inputMetadata: [],
  outputNames: ["PartitionedCall:0", "PartitionedCall:1"],
  outputMetadata: []
});
assert.equal(actualInputOnlySession.inputName, "melspectrogram");
assert.equal(actualInputOnlySession.predictionsOutputName, null);

const outputsByRuntimeName = {
  "PartitionedCall:0": { dims: [1, 400], data: new Float32Array(400).fill(0.25) },
  "PartitionedCall:1": { dims: [1, 1280], data: new Float32Array(1280).fill(0.5) }
};
const predictionOutput = findEffnetPredictionOutput(outputsByRuntimeName, 1);
assert.equal(predictionOutput.name, "PartitionedCall:0");
assert.equal(readEffnetPredictionTensor(predictionOutput.tensor, 1).length, 400);
assert.throws(() => findEffnetPredictionOutput({
  output: { dims: [1, 1280], data: new Float32Array(1280) }
}, 1), /exactamente una salida/);

