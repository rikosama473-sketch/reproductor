#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { env } from "@huggingface/transformers";
import {
  AUDIO_GENRE_ANALYSIS_SECONDS,
  AUDIO_GENRE_MAX_SEGMENTS,
  AUDIO_GENRE_SAMPLE_RATE,
  MAX_AUDIO_GENRE_FILE_BYTES,
  extractDistributedMonoSamples
} from "../../src/music-genre-classifier.js";
import {
  parsePcm16Wav,
  resolveManifestTrackPath
} from "./core.mjs";
import {
  EFFNET_INPUT_FRAME_COUNT,
  EFFNET_INPUT_MEL_BANDS,
  averageEffnetPatchScores,
  averageEffnetSegments,
  readEffnetPredictionTensor,
  validateEffnetModelMetadata
} from "./effnet-inference.mjs";
import { preprocessEffnetAudio } from "./effnet-preprocess.mjs";

const MAX_MANIFEST_TRACKS = 1000;
const MAX_MODEL_BYTES = 256 * 1024 * 1024;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;
const MAX_REFERENCE_TRACK_BYTES = MAX_AUDIO_GENRE_FILE_BYTES;

function parseArgs(argv) {
  const options = { manifest: null, model: null, metadata: null, output: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") options.help = true;
    else if (["--manifest", "--model", "--metadata", "--output"].includes(argument)) {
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
    "Ritmo — inferencia local de laboratorio para Discogs-EffNet (400 etiquetas)",
    "",
    "Uso:",
    "  npm --prefix tools/genre-benchmark run infer:effnet -- --manifest ./datos/effnet-manifest.json --model ./models/discogs-effnet-bsdynamic-1.onnx --metadata ./models/discogs-effnet-bsdynamic-1.json",
    "",
    "Opciones:",
    "  --output ./datos/effnet-predictions.json",
    "",
    "El ONNX y su metadata deben ser archivos locales suministrados por el usuario.",
    "Solo ejecuta CPU con dos hilos intra-op y uno inter-op. Nunca sube canciones.",
    "El resultado es un JSON para evaluate:multilabel; no representa accuracy sin etiquetas humanas revisadas."
  ].join("\n"));
}

async function resolveRegularFile(requestedPath, maximumBytes, label) {
  const canonicalPath = await realpath(path.resolve(requestedPath));
  const fileStats = await stat(canonicalPath);
  if (!fileStats.isFile() || fileStats.size <= 0 || fileStats.size > maximumBytes) {
    throw new Error(label + " debe ser un archivo regular de tamaño válido (máximo " +
      Math.round(maximumBytes / (1024 * 1024)) + " MiB).");
  }
  return { path: canonicalPath, sizeBytes: fileStats.size };
}

function validateManifest(manifest, labels) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return ["El manifiesto debe ser un objeto JSON."];
  }
  if (manifest.schemaVersion !== 1) errors.push("schemaVersion debe ser 1.");
  if (typeof manifest.datasetName !== "string" || !manifest.datasetName.trim()) {
    errors.push("datasetName es obligatorio.");
  }
  if (!["validation", "test"].includes(manifest.split)) {
    errors.push("split debe ser validation o test.");
  }
  if (!Array.isArray(manifest.tracks) || manifest.tracks.length === 0) {
    errors.push("tracks debe contener al menos una pista.");
    return errors;
  }
  if (manifest.tracks.length > MAX_MANIFEST_TRACKS) {
    errors.push("El máximo es " + MAX_MANIFEST_TRACKS + " pistas por ejecución.");
  }

  const ids = new Set();
  for (const [index, track] of manifest.tracks.entries()) {
    const prefix = "tracks[" + index + "]";
    if (!track || typeof track !== "object" || Array.isArray(track)) {
      errors.push(prefix + " debe ser un objeto.");
      continue;
    }
    const id = typeof track.id === "string" ? track.id.trim() : "";
    if (!id) errors.push(prefix + ".id es obligatorio.");
    else if (ids.has(id)) errors.push("ID duplicado: " + id + ".");
    else ids.add(id);

    if (typeof track.file !== "string" || !track.file.trim()) {
      errors.push(prefix + ".file debe ser una ruta relativa a la carpeta del manifiesto.");
    }
    if (typeof track.artistKey !== "string" || !track.artistKey.trim()) {
      errors.push(prefix + ".artistKey seudónimo es obligatorio.");
    }
    if (!Array.isArray(track.expectedLabels) || track.expectedLabels.length === 0) {
      errors.push(prefix + ".expectedLabels debe contener etiquetas revisadas por una persona.");
    } else {
      const expected = track.expectedLabels;
      if (expected.some(label => typeof label !== "string" || !labels.includes(label))) {
        errors.push(prefix + ".expectedLabels contiene etiquetas que no pertenecen a las 400 clases del modelo.");
      }
      if (new Set(expected).size !== expected.length) {
        errors.push(prefix + ".expectedLabels contiene etiquetas duplicadas.");
      }
    }
    const rights = track.rights;
    if (!rights || typeof rights !== "object" ||
        !["owned", "creative-commons", "permission"].includes(rights.basis)) {
      errors.push(prefix + ".rights.basis debe ser owned, creative-commons o permission.");
    } else {
      if (typeof rights.reference !== "string" || !rights.reference.trim()) {
        errors.push(prefix + ".rights.reference debe describir la procedencia o permiso.");
      }
      if (rights.basis === "creative-commons" &&
          (typeof rights.license !== "string" || !rights.license.trim())) {
        errors.push(prefix + ".rights.license es obligatorio para Creative Commons.");
      }
    }
  }
  return errors;
}

function assertInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Una ruta de audio sale de la carpeta del manifiesto.");
  }
}

function validateSessionNames(session, inputName, predictionsOutputName, embeddingsOutputName) {
  const inputNames = session.inputNames;
  const outputNames = session.outputNames;
  if (!Array.isArray(inputNames) || !inputNames.includes(inputName)) {
    throw new Error("El ONNX no contiene la entrada declarada por la metadata. Entradas reales: " +
      JSON.stringify(inputNames) + ".");
  }
  if (!Array.isArray(outputNames) || !outputNames.includes(predictionsOutputName)) {
    throw new Error("El ONNX no contiene la salida predictions declarada por la metadata. Salidas reales: " +
      JSON.stringify(outputNames) + ".");
  }
  if (embeddingsOutputName && !outputNames.includes(embeddingsOutputName)) {
    throw new Error("El ONNX no contiene la salida embeddings declarada por la metadata: " +
      embeddingsOutputName + ".");
  }
}

async function run() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!options.manifest || !options.model || !options.metadata) {
    printHelp();
    throw new Error("Indicá --manifest, --model y --metadata.");
  }

  const manifestPath = path.resolve(options.manifest);
  const manifestDirectory = await realpath(path.dirname(manifestPath));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const modelFile = await resolveRegularFile(options.model, MAX_MODEL_BYTES, "El modelo ONNX");
  const metadataFile = await resolveRegularFile(options.metadata, MAX_METADATA_BYTES, "La metadata Essentia");
  const metadataText = await readFile(metadataFile.path, "utf8");
  const metadata = JSON.parse(metadataText);
  const parsedMetadata = validateEffnetModelMetadata(metadata);
  if (parsedMetadata.errors.length) {
    throw new Error("Metadata Discogs-EffNet inválida:\n- " + parsedMetadata.errors.join("\n- "));
  }
  const labels = parsedMetadata.labels;
  const manifestErrors = validateManifest(manifest, labels);
  if (manifestErrors.length) {
    throw new Error("Manifiesto EffNet inválido:\n- " + manifestErrors.join("\n- "));
  }
  if (metadataFile.path === modelFile.path) {
    throw new Error("La metadata y el ONNX deben ser archivos diferentes.");
  }

  const audioItems = [];
  for (const track of manifest.tracks) {
    const requestedPath = resolveManifestTrackPath(manifestDirectory, track.file);
    const canonicalPath = await realpath(requestedPath);
    assertInsideRoot(manifestDirectory, canonicalPath);
    const file = await resolveRegularFile(canonicalPath, MAX_REFERENCE_TRACK_BYTES, "El audio de " + track.id);
    audioItems.push({ track, ...file });
  }

  const modelBytes = await readFile(modelFile.path);
  const modelSha256 = createHash("sha256").update(modelBytes).digest("hex");
  const runtimeBackend = env?.backends?.onnx;
  if (!runtimeBackend ||
      typeof runtimeBackend.createInferenceSession !== "function" ||
      typeof runtimeBackend.runInferenceSession !== "function" ||
      typeof runtimeBackend.Tensor !== "function") {
    throw new Error("La versión instalada de Transformers.js no expone el backend ONNX esperado (Tensor/createInferenceSession/runInferenceSession).");
  }

  console.log("Dataset: " + manifest.datasetName + " (" + manifest.split + "), " + audioItems.length + " pistas.");
  console.log("Modelo: Discogs-EffNet; " + labels.length + " etiquetas; SHA-256 " + modelSha256);
  console.log("Audio local; runtime ONNX CPU, dos hilos intra-op y uno inter-op. No se envían canciones.");

  const modelLoadStart = performance.now();
  const session = await runtimeBackend.createInferenceSession(modelFile.path, {
    executionProviders: ["cpu"],
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
    executionMode: "sequential"
  });
  const modelLoadMs = performance.now() - modelLoadStart;
  validateSessionNames(
    session,
    parsedMetadata.inputName,
    parsedMetadata.predictionsOutputName,
    parsedMetadata.embeddingsOutputName
  );

  const trackResults = [];
  const trackInferenceTimes = [];
  const trackPreprocessingTimes = [];
  let totalPatchCount = 0;
  let maxObservedRss = process.memoryUsage().rss;

  try {
    for (let index = 0; index < audioItems.length; index++) {
      const item = audioItems[index];
      process.stdout.write("[" + (index + 1) + "/" + audioItems.length + "] " + item.track.id + "… ");
      const audioBytes = await readFile(item.path);
      const audioBuffer = parsePcm16Wav(audioBytes);
      if (audioBuffer.duration < 3) {
        throw new Error("La pista " + item.track.id + " dura menos de tres segundos.");
      }

      const segments = extractDistributedMonoSamples(
        audioBuffer,
        AUDIO_GENRE_SAMPLE_RATE,
        AUDIO_GENRE_ANALYSIS_SECONDS,
        AUDIO_GENRE_MAX_SEGMENTS
      );
      if (!Array.isArray(segments) || !segments.length || segments.length > AUDIO_GENRE_MAX_SEGMENTS) {
        throw new Error("No se pudieron preparar segmentos de audio válidos para " + item.track.id + ".");
      }

      const segmentScores = [];
      let trackPatchCount = 0;
      let preprocessingMs = 0;
      let inferenceMs = 0;
      for (const segment of segments) {
        const preprocessingStart = performance.now();
        const prepared = preprocessEffnetAudio(segment);
        preprocessingMs += performance.now() - preprocessingStart;
        if (prepared.patchCount < 1) {
          throw new Error("La pista " + item.track.id + " produjo un segmento demasiado corto para formar un parche de 128×96.");
        }
        if (prepared.dims[1] !== EFFNET_INPUT_FRAME_COUNT ||
            prepared.dims[2] !== EFFNET_INPUT_MEL_BANDS) {
          throw new Error("El preprocesador devolvió una forma ONNX inesperada.");
        }

        const inputTensor = new runtimeBackend.Tensor("float32", prepared.data, prepared.dims);
        const inferenceStart = performance.now();
        const outputs = await runtimeBackend.runInferenceSession(session, {
          [parsedMetadata.inputName]: inputTensor
        });
        inferenceMs += performance.now() - inferenceStart;
        const predictionTensor = outputs?.[parsedMetadata.predictionsOutputName];
        const flatScores = readEffnetPredictionTensor(predictionTensor, prepared.patchCount, labels.length);
        segmentScores.push(averageEffnetPatchScores(flatScores, prepared.patchCount, labels.length));
        trackPatchCount += prepared.patchCount;
      }

      const scores = averageEffnetSegments(segmentScores, labels.length);
      totalPatchCount += trackPatchCount;
      trackInferenceTimes.push(inferenceMs);
      trackPreprocessingTimes.push(preprocessingMs);
      maxObservedRss = Math.max(maxObservedRss, process.memoryUsage().rss);

      trackResults.push({
        id: item.track.id,
        artistKey: item.track.artistKey,
        expectedLabels: [...item.track.expectedLabels],
        scores: Object.fromEntries(labels.map((label, labelIndex) => [label, scores[labelIndex]])),
        rights: { ...item.track.rights },
        segmentCount: segments.length,
        patchCount: trackPatchCount,
        inferenceMs: Math.round(inferenceMs * 100) / 100,
        preprocessingMs: Math.round(preprocessingMs * 100) / 100
      });

      const topLabel = labels[scores.indexOf(Math.max(...scores))];
      console.log(topLabel + " (" + trackPatchCount + " patches, " +
        (Math.round(inferenceMs * 100) / 100) + " ms inference)");
    }
  } finally {
    if (typeof session.release === "function") await session.release();
  }

  const trackCount = trackResults.length;
  const sum = values => values.reduce((total, value) => total + value, 0);
  const sorted = values => [...values].sort((a, b) => a - b);
  const percentile = (values, fraction) => {
    if (!values.length) return null;
    const ordered = sorted(values);
    return Math.round(ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * fraction) - 1)] * 100) / 100;
  };
  const report = {
    schemaVersion: 1,
    datasetName: manifest.datasetName,
    split: manifest.split,
    model: {
      id: metadata.name,
      revision: modelSha256,
      runtime: "@huggingface/transformers " + (env.version || "unknown"),
      quantization: "as-supplied",
      sourceMetadata: metadata.link || null,
      modelFileBytes: modelFile.sizeBytes,
      inputName: parsedMetadata.inputName,
      predictionsOutputName: parsedMetadata.predictionsOutputName,
      embeddingsOutputName: parsedMetadata.embeddingsOutputName
    },
    inference: {
      executionProvider: "cpu",
      intraOpThreads: 2,
      interOpThreads: 1,
      modelLoadMs: Math.round(modelLoadMs * 100) / 100,
      totalPatchCount,
      meanInferenceMsPerTrack: trackCount ? Math.round(sum(trackInferenceTimes) / trackCount * 100) / 100 : null,
      medianInferenceMsPerTrack: percentile(trackInferenceTimes, 0.5),
      p95InferenceMsPerTrack: percentile(trackInferenceTimes, 0.95),
      meanPreprocessingMsPerTrack: trackCount ? Math.round(sum(trackPreprocessingTimes) / trackCount * 100) / 100 : null,
      maxObservedRssMiB: Math.round(maxObservedRss / (1024 * 1024) * 100) / 100
    },
    preprocessing: {
      sampleRateHz: AUDIO_GENRE_SAMPLE_RATE,
      sourceAudio: "WAV PCM16 mono/stereo; average channels; linear interpolation to 16 kHz",
      segmentPolicy: "extractDistributedMonoSamples: one centered segment up to 12 seconds or two separated segments up to 12 seconds each for longer tracks",
      frameSize: 512,
      frameHop: 256,
      melBands: 96,
      patchSize: 128,
      patchHopSize: 62,
      frameComparison: "Essentia TensorflowInputMusiCNN parity workflow; atol=1e-3, rtol=1e-3 on deterministic synthetic fixtures"
    },
    aggregation: {
      patchScores: "arithmetic mean across patches within each segment",
      segmentScores: "arithmetic mean across segments (equal segment weight)"
    },
    labels,
    tracks: trackResults
  };

  const outputPath = path.resolve(options.output || (options.manifest + ".predictions.json"));
  const protectedPaths = new Set([
    manifestPath,
    modelFile.path,
    metadataFile.path,
    ...audioItems.map(item => item.path)
  ]);
  if (protectedPaths.has(outputPath)) {
    throw new Error("El archivo de salida no puede sobrescribir el manifiesto, modelo, metadata ni audio.");
  }
  await writeFile(outputPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" }).catch(error => {
    if (error?.code === "EEXIST") {
      throw new Error("El archivo de salida ya existe; elegí otra ruta para no sobrescribirlo.");
    }
    throw error;
  });

  console.log("");
  console.log("Pistas: " + trackCount + "; parches totales: " + totalPatchCount);
  console.log("Carga del modelo: " + Math.round(modelLoadMs * 100) / 100 + " ms");
  console.log("Inferencia media por pista: " + (report.inference.meanInferenceMsPerTrack ?? "n/d") + " ms");
  console.log("P95 por pista: " + (report.inference.p95InferenceMsPerTrack ?? "n/d") + " ms");
  console.log("RSS máximo observado tras cada pista: " + report.inference.maxObservedRssMiB + " MiB");
  console.log("Predicciones multi-etiqueta: " + outputPath);
  console.log("Ejecutá evaluate:multilabel sobre este JSON para calcular métricas contra las expectedLabels revisadas.");
}

run().catch(error => {
  console.error("\nInferencia EffNet cancelada: " + (error?.stack || error?.message || String(error)));
  process.exitCode = 1;
});
