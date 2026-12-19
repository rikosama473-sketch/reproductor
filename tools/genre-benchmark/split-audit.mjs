import { validateMultiLabelDocument } from "./multilabel-core.mjs";

function normalizedKey(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

function asSet(values, selector) {
  return new Set(values.map(selector).filter(Boolean));
}

export function auditMultiLabelSplitPair(validationDocument, testDocument) {
  const errors = [];

  for (const [name, document] of [
    ["validation", validationDocument],
    ["test", testDocument]
  ]) {
    const documentErrors = validateMultiLabelDocument(document);
    for (const error of documentErrors) errors.push(name + ": " + error);
  }

  if (validationDocument?.split !== "validation") {
    errors.push("El primer documento debe declarar split=\"validation\".");
  }
  if (testDocument?.split !== "test") {
    errors.push("El segundo documento debe declarar split=\"test\".");
  }

  if (normalizedKey(validationDocument?.datasetName) !==
      normalizedKey(testDocument?.datasetName)) {
    errors.push("validation y test deben pertenecer al mismo datasetName.");
  }

  const validationModel = validationDocument?.model;
  const testModel = testDocument?.model;
  if (normalizedKey(validationModel?.id) !== normalizedKey(testModel?.id) ||
      normalizedKey(validationModel?.revision) !== normalizedKey(testModel?.revision)) {
    errors.push("validation y test deben usar el mismo model.id y model.revision.");
  }

  const validationLabels = validationDocument?.labels;
  const testLabels = testDocument?.labels;
  if (!Array.isArray(validationLabels) || !Array.isArray(testLabels) ||
      validationLabels.length !== testLabels.length ||
      validationLabels.some((label, index) => label !== testLabels[index])) {
    errors.push("validation y test deben usar exactamente el mismo vocabulario de etiquetas y en el mismo orden.");
  }

  const validationTracks = Array.isArray(validationDocument?.tracks)
    ? validationDocument.tracks : [];
  const testTracks = Array.isArray(testDocument?.tracks)
    ? testDocument.tracks : [];

  const validationArtists = asSet(validationTracks, track => normalizedKey(track?.artistKey));
  const testArtists = asSet(testTracks, track => normalizedKey(track?.artistKey));
  const sharedArtists = [...validationArtists].filter(artist => testArtists.has(artist));

  const validationIds = asSet(validationTracks, track => normalizedKey(track?.id));
  const testIds = asSet(testTracks, track => normalizedKey(track?.id));
  const sharedTrackIds = [...validationIds].filter(id => testIds.has(id));

  if (sharedArtists.length) {
    errors.push(
      "Hay " + sharedArtists.length +
      " artistKey compartidos entre validation y test; separa todos los temas del mismo artista en un solo split."
    );
  }
  if (sharedTrackIds.length) {
    errors.push(
      "Hay " + sharedTrackIds.length +
      " IDs de pista compartidos entre validation y test."
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    summary: {
      datasetName: typeof validationDocument?.datasetName === "string"
        ? validationDocument.datasetName : null,
      modelId: typeof validationModel?.id === "string" ? validationModel.id : null,
      modelRevision: typeof validationModel?.revision === "string"
        ? validationModel.revision : null,
      labelCount: Array.isArray(validationLabels) ? validationLabels.length : 0,
      validationTracks: validationTracks.length,
      testTracks: testTracks.length,
      validationArtists: validationArtists.size,
      testArtists: testArtists.size,
      sharedArtists: sharedArtists.length,
      sharedTrackIds: sharedTrackIds.length
    }
  };
}
