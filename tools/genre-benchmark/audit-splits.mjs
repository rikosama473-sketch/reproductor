#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { auditMultiLabelSplitPair } from "./split-audit.mjs";

function parseArgs(argv) {
  const options = { validation: null, test: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else if (argument === "--validation" || argument === "--test") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("Falta un archivo para " + argument + ".");
      }
      options[argument === "--validation" ? "validation" : "test"] = value;
      index++;
    } else {
      throw new Error("Argumento no reconocido: " + argument + ".");
    }
  }
  return options;
}

function printHelp() {
  console.log([
    "Ritmo — auditoría de separación validation/test para EffNet",
    "",
    "Uso:",
    "  npm --prefix tools/genre-benchmark run audit:splits -- --validation ./validation.json --test ./test.json",
    "",
    "Comprueba los documentos, la identidad del dataset/modelo, el vocabulario de salida,",
    "y que no se repitan artistKey ni IDs de pistas entre ambos splits.",
    "No ejecuta el modelo, no modifica archivos y no calcula métricas."
  ].join("\n"));
}

async function readDocument(filePath, name) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    throw new Error("No se pudo leer " + name + " (" + filePath + "): " +
      (error?.message || String(error)));
  }
}

async function run() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!options.validation || !options.test) {
    printHelp();
    throw new Error("Indicá ambos archivos: --validation y --test.");
  }

  const validationPath = path.resolve(options.validation);
  const testPath = path.resolve(options.test);
  if (validationPath === testPath) {
    throw new Error("validation y test deben ser archivos distintos.");
  }

  const [validationDocument, testDocument] = await Promise.all([
    readDocument(validationPath, "validation"),
    readDocument(testPath, "test")
  ]);
  const audit = auditMultiLabelSplitPair(validationDocument, testDocument);

  if (!audit.valid) {
    throw new Error("Auditoría de splits rechazada:\n- " + audit.errors.join("\n- "));
  }

  const summary = audit.summary;
  console.log("Auditoría de splits aprobada.");
  console.log("Dataset: " + summary.datasetName);
  console.log("Modelo: " + summary.modelId + " (" + summary.modelRevision + ")");
  console.log("Etiquetas: " + summary.labelCount);
  console.log(
    "Validation: " + summary.validationTracks + " pistas / " +
    summary.validationArtists + " artistas"
  );
  console.log(
    "Test: " + summary.testTracks + " pistas / " +
    summary.testArtists + " artistas"
  );
  console.log("Fugas detectadas: 0 artistas; 0 IDs de pista compartidos.");
  console.log("No se ha ejecutado inferencia ni se han calculado métricas.");
}

run().catch(error => {
  console.error("\nAuditoría de splits cancelada: " +
    (error?.stack || error?.message || String(error)));
  process.exitCode = 1;
});
