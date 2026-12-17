#!/usr/bin/env node
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { env } from "@huggingface/transformers";
import {
  EFFNET_EXPECTED_LABEL_COUNT,
  readEffnetPredictionTensor,
  validateEffnetModelMetadata
} from "./effnet-inference.mjs";
import { preprocessEffnetAudio, EFFNET_SAMPLE_RATE } from "./effnet-preprocess.mjs";

function parseArgs(argv) {
  const options = { model: null, metadata: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--model" || argument === "--metadata") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error("Falta un valor para " + argument + ".");
      options[argument.slice(2)] = value;
      index++;
    } else {
      throw new Error("Argumento no reconocido: " + argument + ".");
    }
  }
  return options;
}

function printHelp() {
  console.log([
    "EffNet runtime smoke test (real ONNX, synthetic audio only)",
    "",
    "Usage:",
    "  node tools/genre-benchmark/effnet-runtime-smoke.mjs --model ./discogs-effnet.onnx --metadata ./discogs-effnet.json",
    "",
    "This test verifies model loading and [1,128,96] -> [1,400] CPU inference.",
    "It does not evaluate genre accuracy and does not upload audio or model files."
  ].join("\n"));
}

async function existingFile(value, label, maxBytes) {
  const filePath = await realpath(path.resolve(value));
  const stats = await stat(filePath);
  if (!stats.isFile() || stats.size <= 0 || stats.size > maxBytes) {
    throw new Error(label + " is not a regular file of an allowed size.");
  }
  return filePath;
}

async function run() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!options.model || !options.metadata) {
    printHelp();
    throw new Error("Both --model and --metadata are required.");
  }

  const [modelPath, metadataPath] = await Promise.all([
    existingFile(options.model, "ONNX model", 256 * 1024 * 1024),
    existingFile(options.metadata, "Model metadata", 8 * 1024 * 1024)
  ]);
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  const parsed = validateEffnetModelMetadata(metadata);
  if (parsed.errors.length) throw new Error("Invalid model metadata:\n- " + parsed.errors.join("\n- "));

  const backend = env?.backends?.onnx;
  if (!backend ||
      typeof backend.createInferenceSession !== "function" ||
      typeof backend.runInferenceSession !== "function" ||
      typeof backend.Tensor !== "function") {
    throw new Error("The installed Transformers.js backend does not expose the required ONNX session API.");
  }

  const loadStart = performance.now();
  const session = await backend.createInferenceSession(modelPath, {
    executionProviders: ["cpu"],
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
    executionMode: "sequential"
  });
  const modelLoadMs = performance.now() - loadStart;

  try {
    if (!session.inputNames?.includes(parsed.inputName)) {
      throw new Error("Real ONNX inputs do not match official metadata: " + JSON.stringify(session.inputNames));
    }
    if (!session.outputNames?.includes(parsed.predictionsOutputName)) {
      throw new Error("Real ONNX predictions output does not match official metadata: " +
        JSON.stringify(session.outputNames));
    }
    if (parsed.embeddingsOutputName && !session.outputNames.includes(parsed.embeddingsOutputName)) {
      throw new Error("Real ONNX embeddings output does not match official metadata: " +
        JSON.stringify(session.outputNames));
    }

    const samples = new Float32Array(EFFNET_SAMPLE_RATE * 3);
    for (let index = 0; index < samples.length; index++) {
      samples[index] = 0.35 * Math.sin(2 * Math.PI * 440 * index / EFFNET_SAMPLE_RATE);
    }
    const prepared = preprocessEffnetAudio(samples);
    if (prepared.patchCount !== 1 ||
        prepared.dims[0] !== 1 ||
        prepared.dims[1] !== 128 ||
        prepared.dims[2] !== 96) {
      throw new Error("Synthetic audio did not produce exactly one [1,128,96] patch.");
    }

    const inputTensor = new backend.Tensor("float32", prepared.data, prepared.dims);
    const inferenceStart = performance.now();
    const outputs = await backend.runInferenceSession(session, {
      [parsed.inputName]: inputTensor
    });
    const inferenceMs = performance.now() - inferenceStart;
    const predictionTensor = outputs?.[parsed.predictionsOutputName];
    const scores = readEffnetPredictionTensor(predictionTensor, 1, EFFNET_EXPECTED_LABEL_COUNT);

    console.log("EffNet ONNX runtime smoke test passed.");
    console.log("Model: " + metadata.name + " (" + parsed.labels.length + " labels).");
    console.log("Input/output: [1,128,96] -> [1,400].");
    console.log("CPU threads: intra-op=2, inter-op=1.");
    console.log("Model load: " + modelLoadMs.toFixed(2) + " ms.");
    console.log("One synthetic patch inference: " + inferenceMs.toFixed(2) + " ms.");
    console.log("Scores returned: " + scores.length + "; finite sigmoid range verified.");
    console.log("This is a runtime test only, not a musical accuracy benchmark.");
  } finally {
    if (typeof session.release === "function") await session.release();
  }
}

run().catch(error => {
  console.error("\nEffNet runtime smoke test failed: " +
    (error?.stack || error?.message || String(error)));
  process.exitCode = 1;
});
