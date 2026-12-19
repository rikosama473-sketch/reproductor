import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { auditMultiLabelSplitPair } from "../tools/genre-benchmark/split-audit.mjs";

const labels = ["Electronic---Synthwave", "Pop---City Pop", "Latin---Cumbia"];

function makeTrack(id, artistKey, expectedLabels = [labels[0]]) {
  return {
    id,
    artistKey,
    expectedLabels,
    scores: {
      [labels[0]]: 0.8,
      [labels[1]]: 0.4,
      [labels[2]]: 0.1
    },
    rights: { basis: "owned", reference: "Grabación propia de prueba" }
  };
}

function makeDocument(split, tracks) {
  return {
    schemaVersion: 1,
    datasetName: "Colección autorizada de prueba",
    split,
    model: { id: "discogs-effnet", revision: "model-sha-123" },
    labels,
    tracks
  };
}

const validation = makeDocument("validation", [
  makeTrack("validation-001", "artist-a"),
  makeTrack("validation-002", "artist-b", [labels[1]])
]);
const test = makeDocument("test", [
  makeTrack("test-001", "artist-c"),
  makeTrack("test-002", "artist-d", [labels[2]])
]);

const validAudit = auditMultiLabelSplitPair(validation, test);
assert.equal(validAudit.valid, true, validAudit.errors.join("\n"));
assert.deepEqual(validAudit.errors, []);
assert.equal(validAudit.summary.validationTracks, 2);
assert.equal(validAudit.summary.testTracks, 2);
assert.equal(validAudit.summary.validationArtists, 2);
assert.equal(validAudit.summary.testArtists, 2);
assert.equal(validAudit.summary.sharedArtists, 0);
assert.equal(validAudit.summary.sharedTrackIds, 0);

const sharedArtist = makeDocument("test", [makeTrack("test-003", "artist-a")]);
assert.ok(auditMultiLabelSplitPair(validation, sharedArtist).errors
  .some(error => error.includes("artistKey compartidos")));

const sharedTrackId = makeDocument("test", [makeTrack("validation-001", "artist-new")]);
assert.ok(auditMultiLabelSplitPair(validation, sharedTrackId).errors
  .some(error => error.includes("IDs de pista compartidos")));

const wrongSplit = makeDocument("validation", [makeTrack("test-004", "artist-new")]);
assert.ok(auditMultiLabelSplitPair(validation, wrongSplit).errors
  .some(error => error.includes("segundo documento debe declarar split=\"test\"")));

const differentDataset = {
  ...test,
  datasetName: "Otro conjunto"
};
assert.ok(auditMultiLabelSplitPair(validation, differentDataset).errors
  .some(error => error.includes("mismo datasetName")));

const differentModel = {
  ...test,
  model: { ...test.model, revision: "other-sha" }
};
assert.ok(auditMultiLabelSplitPair(validation, differentModel).errors
  .some(error => error.includes("mismo model.id y model.revision")));

const differentLabels = {
  ...test,
  labels: [...test.labels].reverse()
};
assert.ok(auditMultiLabelSplitPair(validation, differentLabels).errors
  .some(error => error.includes("mismo vocabulario de etiquetas")));

const invalidRightsTrack = makeTrack("test-005", "artist-e");
invalidRightsTrack.rights = { basis: "permission", reference: "" };
const invalidDocument = makeDocument("test", [invalidRightsTrack]);
assert.ok(auditMultiLabelSplitPair(validation, invalidDocument).errors
  .some(error => error.includes("rights.reference")));

const normalizedArtistKey = makeDocument("test", [
  makeTrack("test-006", " artist-a ")
]);
assert.ok(auditMultiLabelSplitPair(validation, normalizedArtistKey).errors
  .some(error => error.includes("artistKey compartidos")));

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "ritmo-split-audit-"));
try {
  const validationPath = path.join(tempDirectory, "validation.json");
  const testPath = path.join(tempDirectory, "test.json");
  await Promise.all([
    writeFile(validationPath, JSON.stringify(validation, null, 2)),
    writeFile(testPath, JSON.stringify(test, null, 2))
  ]);
  const cliPath = fileURLToPath(new URL(
    "../tools/genre-benchmark/audit-splits.mjs",
    import.meta.url
  ));
  const run = spawnSync(process.execPath, [
    cliPath, "--validation", validationPath, "--test", testPath
  ], { encoding: "utf8", timeout: 30000 });
  assert.equal(run.error, undefined, "The split audit CLI should launch.");
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
  assert.match(run.stdout, /Auditoría de splits aprobada/);
  assert.match(run.stdout, /Fugas detectadas: 0 artistas; 0 IDs de pista compartidos/);

  await writeFile(testPath, JSON.stringify(sharedArtist, null, 2));
  const rejected = spawnSync(process.execPath, [
    cliPath, "--validation", validationPath, "--test", testPath
  ], { encoding: "utf8", timeout: 30000 });
  assert.notEqual(rejected.status, 0, "The CLI must reject artist leakage.");
  assert.match(rejected.stderr, /artistKey compartidos/);

  const sameFile = spawnSync(process.execPath, [
    cliPath, "--validation", validationPath, "--test", validationPath
  ], { encoding: "utf8", timeout: 30000 });
  assert.notEqual(sameFile.status, 0, "The CLI must reject using one file for both splits.");
  assert.match(sameFile.stderr, /archivos distintos/);
} finally {
  await rm(tempDirectory, { recursive: true, force: true });
}

console.log("Multi-label split audit checks passed: artist/track leakage, dataset/model/labels consistency and CLI safeguards.");
