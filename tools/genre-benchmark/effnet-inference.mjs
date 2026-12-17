export const EFFNET_EXPECTED_LABEL_COUNT = 400;
export const EFFNET_INPUT_FRAME_COUNT = 128;
export const EFFNET_INPUT_MEL_BANDS = 96;

export function validateEffnetModelMetadata(metadata) {
  const errors = [];
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return { errors: ["El metadata del modelo debe ser un objeto JSON."] };
  }
  if (metadata.name !== "EffnetDiscogs") {
    errors.push("metadata.name debe ser EffnetDiscogs.");
  }
  if (metadata.framework !== "ONNX") {
    errors.push("metadata.framework debe ser ONNX.");
  }
  if (!Array.isArray(metadata.classes) ||
      metadata.classes.length !== EFFNET_EXPECTED_LABEL_COUNT ||
      metadata.classes.some(label => typeof label !== "string" || !label.trim()) ||
      new Set(metadata.classes).size !== EFFNET_EXPECTED_LABEL_COUNT) {
    errors.push("metadata.classes debe contener exactamente 400 etiquetas de texto únicas.");
  }

  const inputs = metadata.schema?.inputs;
  if (!Array.isArray(inputs) || inputs.length !== 1) {
    errors.push("El modelo debe declarar exactamente una entrada.");
  } else {
    const input = inputs[0];
    const shape = input?.shape;
    if (typeof input?.name !== "string" || !input.name ||
        input.type !== "float" ||
        !Array.isArray(shape) || shape.length !== 3 ||
        shape[0] !== "n" ||
        shape[1] !== EFFNET_INPUT_FRAME_COUNT ||
        shape[2] !== EFFNET_INPUT_MEL_BANDS) {
      errors.push("La entrada debe ser float [n,128,96] y tener nombre.");
    }
  }

  const outputs = metadata.schema?.outputs;
  const predictions = Array.isArray(outputs)
    ? outputs.filter(output =>
      output?.output_purpose === "predictions" &&
      output?.type === "float" &&
      Array.isArray(output.shape) &&
      output.shape.length === 2 &&
      output.shape[0] === "n" &&
      output.shape[1] === EFFNET_EXPECTED_LABEL_COUNT
    )
    : [];
  if (predictions.length !== 1 || typeof predictions[0]?.name !== "string" || !predictions[0].name) {
    errors.push("Debe existir una salida predictions float [n,400] con nombre.");
  }

  if (metadata.inference?.sample_rate !== 16000) {
    errors.push("metadata.inference.sample_rate debe ser 16000.");
  }

  return {
    errors,
    labels: errors.length ? null : [...metadata.classes],
    inputName: errors.length ? null : inputs[0].name,
    predictionsOutputName: errors.length ? null : predictions[0].name,
    embeddingsOutputName: Array.isArray(outputs)
      ? outputs.find(output => output?.output_purpose === "embeddings")?.name || null
      : null
  };
}

export function readEffnetPredictionTensor(tensor, expectedPatchCount, expectedLabelCount = EFFNET_EXPECTED_LABEL_COUNT) {
  if (!tensor || !Array.isArray(tensor.dims) ||
      tensor.dims.length !== 2 ||
      tensor.dims[0] !== expectedPatchCount ||
      tensor.dims[1] !== expectedLabelCount ||
      !ArrayBuffer.isView(tensor.data) ||
      tensor.data.length !== expectedPatchCount * expectedLabelCount) {
    throw new TypeError("La salida predictions de ONNX no tiene la forma [patches,400] esperada.");
  }
  const scores = Array.from(tensor.data);
  if (scores.some(score => !Number.isFinite(score) || score < 0 || score > 1)) {
    throw new TypeError("Los scores sigmoid de EffNet deben ser valores finitos entre 0 y 1.");
  }
  return scores;
}

export function averageEffnetPatchScores(scores, patchCount, labelCount = EFFNET_EXPECTED_LABEL_COUNT) {
  if ((!ArrayBuffer.isView(scores) && !Array.isArray(scores)) ||
      !Number.isInteger(patchCount) || patchCount < 1 ||
      !Number.isInteger(labelCount) || labelCount < 1 ||
      scores.length !== patchCount * labelCount) {
    throw new TypeError("La matriz de scores debe contener patchCount × labelCount valores.");
  }
  const averaged = new Array(labelCount).fill(0);
  for (let patch = 0; patch < patchCount; patch++) {
    const offset = patch * labelCount;
    for (let label = 0; label < labelCount; label++) {
      const score = scores[offset + label];
      if (!Number.isFinite(score) || score < 0 || score > 1) {
        throw new TypeError("Los scores sigmoid deben estar entre 0 y 1.");
      }
      averaged[label] += score;
    }
  }
  return averaged.map(score => score / patchCount);
}

export function averageEffnetSegments(segmentScores, labelCount = EFFNET_EXPECTED_LABEL_COUNT) {
  if (!Array.isArray(segmentScores) || segmentScores.length === 0 ||
      segmentScores.some(scores =>
        !Array.isArray(scores) || scores.length !== labelCount ||
        scores.some(score => !Number.isFinite(score) || score < 0 || score > 1)
      )) {
    throw new TypeError("Se necesitan scores válidos de al menos un segmento para las 400 etiquetas.");
  }
  const averaged = new Array(labelCount).fill(0);
  for (const scores of segmentScores) {
    for (let label = 0; label < labelCount; label++) averaged[label] += scores[label];
  }
  return averaged.map(score => score / segmentScores.length);
}


/**
 * Resolve the actual graph node names from ONNX Runtime metadata. Essentia's
 * JSON uses the TensorFlow signature name, while an exported ONNX graph may
 * expose a different input alias (for example, "melspectrogram").
 */
export function resolveEffnetSessionBindings(session) {
  const inputMetadata = Array.isArray(session?.inputMetadata) ? session.inputMetadata : [];
  const outputMetadata = Array.isArray(session?.outputMetadata) ? session.outputMetadata : [];
  const inputNames = Array.isArray(session?.inputNames) ? session.inputNames : [];

  const inputCandidates = inputMetadata.filter(item =>
    item?.isTensor !== false &&
    Array.isArray(item?.shape) &&
    item.shape.length === 3 &&
    item.shape[1] === EFFNET_INPUT_FRAME_COUNT &&
    item.shape[2] === EFFNET_INPUT_MEL_BANDS
  );
  let inputName = null;
  let inputShape = null;
  if (inputCandidates.length === 1 && inputCandidates[0].name) {
    inputName = inputCandidates[0].name;
    inputShape = [...inputCandidates[0].shape];
  } else if (inputMetadata.length === 0 && inputNames.length === 1) {
    // Some Node builds of ORT expose names but no metadata. The fixed [n,128,96]
    // input tensor is still checked by the native session at run() time.
    inputName = inputNames[0];
    inputShape = ["runtime-validated", 128, 96];
  }

  const predictionCandidates = outputMetadata.filter(item =>
    item?.isTensor !== false &&
    Array.isArray(item?.shape) &&
    item.shape.length === 2 &&
    item.shape[1] === EFFNET_EXPECTED_LABEL_COUNT
  );
  const embeddingCandidates = outputMetadata.filter(item =>
    item?.isTensor !== false &&
    Array.isArray(item?.shape) &&
    item.shape.length === 2 &&
    item.shape[1] === 1280
  );

  if (!inputName) {
    throw new Error(
      "El ONNX debe exponer una entrada [n,128,96] o un único nombre de entrada cuando la metadata de runtime no esté disponible. " +
      "Nombres: " + JSON.stringify(inputNames) + "; metadata: " + JSON.stringify(inputMetadata) + "."
    );
  }
  if (predictionCandidates.length > 1) {
    throw new Error("El ONNX expone más de una salida compatible con [n,400]: " +
      JSON.stringify(predictionCandidates) + ".");
  }

  return {
    inputName,
    predictionsOutputName: predictionCandidates.length === 1 ? predictionCandidates[0].name : null,
    embeddingsOutputName: embeddingCandidates.length === 1 ? embeddingCandidates[0].name : null,
    inputShape,
    predictionsShape: predictionCandidates.length === 1 ? [...predictionCandidates[0].shape] : null,
    outputNames: Array.isArray(session?.outputNames) ? [...session.outputNames] : []
  };
}

export function findEffnetPredictionOutput(outputs, expectedPatchCount) {
  if (!outputs || typeof outputs !== "object" || Array.isArray(outputs)) {
    throw new TypeError("ONNX Runtime must return a named output map.");
  }
  const matches = Object.entries(outputs).filter(([, tensor]) =>
    Array.isArray(tensor?.dims) &&
    tensor.dims.length === 2 &&
    tensor.dims[0] === expectedPatchCount &&
    tensor.dims[1] === EFFNET_EXPECTED_LABEL_COUNT &&
    ArrayBuffer.isView(tensor.data) &&
    tensor.data.length === expectedPatchCount * EFFNET_EXPECTED_LABEL_COUNT
  );
  if (matches.length !== 1) {
    throw new Error(
      "Se esperaba exactamente una salida ONNX con forma [" +
      expectedPatchCount + ",400]; salidas recibidas: " +
      JSON.stringify(Object.fromEntries(Object.entries(outputs).map(([name, tensor]) => [
        name,
        { dims: tensor?.dims, type: tensor?.type }
      ]))) + "."
    );
  }
  return { name: matches[0][0], tensor: matches[0][1] };
}
