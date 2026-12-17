#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const reportPath = process.argv[2];
if (!reportPath) {
  throw new Error("Indica la ruta del JSON generado por infer-effnet.");
}
const report = JSON.parse(await readFile(reportPath, "utf8"));

assert.equal(report.schemaVersion, 1);
assert.equal(report.model?.id, "EffnetDiscogs");
assert.match(report.model?.revision || "", /^[a-f0-9]{64}$/i);
assert.equal(report.model?.runtime, "onnxruntime-node 1.21.0");
assert.equal(report.inference?.executionProvider, "cpu");
assert.equal(report.inference?.intraOpThreads, 2);
assert.equal(report.inference?.interOpThreads, 1);
assert.equal(report.labels?.length, 400);
assert.equal(new Set(report.labels).size, 400);
assert.equal(report.tracks?.length, 1);

const track = report.tracks[0];
assert.equal(track.id, "synthetic-tone-sweep");
assert.deepEqual(track.expectedLabels, [],
  "Synthetic smoke audio must remain unlabelled; do not treat it as ground truth.");
assert.equal(track.artistKey, "synthetic-ci-only");
assert.equal(track.rights?.basis, "owned");
assert.match(track.rights?.reference || "", /synthetic/i);
assert.ok(track.segmentCount >= 1);
assert.ok(track.patchCount >= 1);
assert.ok(Number.isFinite(track.inferenceMs) && track.inferenceMs >= 0);
assert.ok(Number.isFinite(track.preprocessingMs) && track.preprocessingMs >= 0);
assert.equal(Object.keys(track.scores || {}).length, 400);
for (const label of report.labels) {
  const score = track.scores[label];
  assert.ok(Number.isFinite(score) && score >= 0 && score <= 1,
    "Each class must have a finite sigmoid score in [0,1].");
}

console.log("EffNet CLI end-to-end smoke passed: WAV decode, local segments, ONNX inference, 400 scores and report schema.");
console.log("Synthetic track is deliberately unlabelled and is NOT an accuracy measurement.");
