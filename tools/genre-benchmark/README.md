# Benchmark local de géneros de Ritmo

Esta herramienta mide el clasificador acústico que ya utiliza Ritmo. No modifica el reproductor, no entrena un modelo y no incluye canciones. Lee WAV locales, ejecuta el modelo ONNX cuantizado en CPU y genera métricas reproducibles.

## Alcance actual

El benchmark mide las diez etiquetas del modelo actual: Blues, Clásica, Country, Disco, Hip-Hop, Jazz, Metal, Pop, Reggae y Rock. **No evalúa Cumbia, J-Pop, City Pop, Synthwave ni otras subetiquetas** porque el modelo no las predice.

Usa el mismo ID/revisión del modelo y comparte con Ritmo la selección, normalización y agregación de las ventanas. Decodifica directamente WAV PCM16 y convierte a mono 16 kHz; la app decodifica mediante AudioContext, por lo que esa etapa no es bit a bit idéntica. La inferencia usa Transformers.js 3.7.2, ONNX Runtime CPU, dos hilos intra-op y uno inter-op. La primera ejecución necesita Internet para descargar el runtime y los pesos; las canciones de la prueba permanecen locales.

## Preparar un conjunto de prueba

1. Crea una carpeta fuera del repositorio, por ejemplo `D:/Ritmo-Genre-Test/`.
2. Dentro crea `audio/` y coloca WAV PCM16 mono o estéreo. Se aceptan WAV PCM enteros de 16 bits entre 8 y 96 kHz, de hasta 40 MiB por pista. Usa el conversor de Ritmo para preparar copias WAV PCM16; no hace falta cambiar tus archivos originales.
3. Copia `manifest.example.json` como `manifest.json` y registra cada pista. La ruta `file` es relativa a la carpeta donde está el manifiesto.
4. Usa una sola etiqueta principal revisada por persona para cada pista. Registra un `artistKey` seudónimo y no uses la misma persona/artista en más de un split cuando construyas conjuntos de desarrollo y test.
5. Declara la base de derechos para cada grabación. No agregues material de terceros si no tienes permiso para usarlo en este benchmark.

Ejemplo de una entrada:

```json
{
  "id": "clip-001",
  "file": "audio/clip-001.wav",
  "artistKey": "artist-001",
  "expectedGenre": "Rock",
  "rights": {
    "basis": "owned",
    "reference": "Grabación propia"
  }
}
```

Los valores admitidos para `rights.basis` son `owned`, `creative-commons` y `permission`. En material Creative Commons añade también el campo `license`; en todos los casos `reference` debe describir la procedencia, licencia o autorización. Esta declaración ayuda a documentar el conjunto, pero no sustituye tu comprobación de derechos.

## Ejecutar en Windows

Requiere Node.js 22 o posterior. Desde la carpeta raíz del repositorio:

```powershell
npm --prefix tools/genre-benchmark install --no-audit --no-fund
npm --prefix tools/genre-benchmark run evaluate -- --manifest "D:/Ritmo-Genre-Test/manifest.json"
```

Para elegir dónde guardar el JSON de resultados:

```powershell
npm --prefix tools/genre-benchmark run evaluate -- --manifest "D:/Ritmo-Genre-Test/manifest.json" --output "D:/Ritmo-Genre-Test/results.json"
```

La herramienta valida las rutas y rechaza rutas absolutas, traversal con `..`, symlinks fuera de la carpeta del manifiesto, archivos grandes y WAVs con formatos no compatibles. El informe guarda IDs seudónimos, géneros, puntajes agregados y medidas; no guarda rutas locales, nombres reales ni el audio.

## Qué informa

- exactitud top-1 y top-3;
- macro-F1 y macro-recall sobre las clases que sí tienen muestras;
- precisión, recall, F1 y soporte por clase;
- matriz de confusión, incluidos resultados sin clasificar;
- estabilidad top-1 entre fragmentos para las pistas analizadas con dos ventanas;
- tiempo de carga, latencia media, mediana y percentil 95;
- máximo RSS observado después de procesar cada pista.

El máximo RSS es una observación periódica del proceso, no un perfilador de picos transitorios. Las puntuaciones del modelo no se interpretan como probabilidades calibradas. No compares resultados de conjuntos distintos sin revisar su balance de clases, licencias, artistas y criterios de etiquetado.

## Limitación de taxonomía y licencias

Discogs-EffNet ofrece predicciones multi-etiqueta dirigidas a 400 estilos, pero los modelos MTG listados por Essentia se distribuyen bajo CC BY-NC-SA 4.0, con opción de licencia propietaria. MTG-Jamendo proporciona splits con 87 etiquetas de género, pero su metadata es CC BY-NC-SA 4.0 y el dataset limita el uso a investigación académica no comercial salvo autorización de Jamendo. No se descargan ni integran esos modelos/datasets en Ritmo desde esta herramienta. Primero hay que aclarar el uso y los derechos, y adaptar la evaluación a modelos multi-etiqueta.

Referencias:
- https://essentia.upf.edu/models.html
- https://github.com/MTG/mtg-jamendo-dataset
- https://huggingface.co/SeyedAli/Musical-genres-Classification-Hubert-V1


## Evaluación multi-etiqueta para modelos de estilos

El evaluador multi-etiqueta es independiente del motor de inferencia. Consume un JSON con las puntuaciones ya calculadas por un adaptador; **no descarga ni ejecuta EffNet** y no convierte sus métricas publicadas en resultados de Ritmo.

1. El adaptador debe producir una puntuación entre 0 y 1 para cada etiqueta de labels y cada pista. Para EffNet, conserva las etiquetas exactas de Discogs, por ejemplo Latin---Cumbia o Pop---City Pop; no traduzcas ni unas categorías padre/hija durante la medición.
2. Registra expectedLabels revisadas por una persona, artistKey seudónimo y procedencia/derechos por pista. No reutilices un artista entre validation y test.
3. Ejecuta primero validation para elegir los umbrales; fija la política antes de abrir el resultado test.

Ejemplo del documento de predicciones:

```json
{
  "schemaVersion": 1,
  "datasetName": "Colección autorizada",
  "split": "validation",
  "model": { "id": "modelo-candidato", "revision": "sha-o-versión" },
  "labels": ["Electronic---Synthwave", "Pop---City Pop", "Latin---Cumbia"],
  "tracks": [{
    "id": "clip-001",
    "artistKey": "artist-001",
    "expectedLabels": ["Electronic---Synthwave", "Pop---City Pop"],
    "scores": {
      "Electronic---Synthwave": 0.81,
      "Pop---City Pop": 0.42,
      "Latin---Cumbia": 0.03
    },
    "rights": { "basis": "owned", "reference": "Grabación propia" }
  }]
}
```

El documento manifest.multilabel.example.json contiene solo datos sintéticos, no audio ni una estimación de rendimiento.

Ejecutar en Windows, desde la raíz del repositorio:

```powershell
npm --prefix tools/genre-benchmark run evaluate:multilabel -- --input "D:/Ritmo-Genre-Test/predictions.json" --thresholds 0.25,0.5 --top-k 3,5
```

El informe incluye:

- mAP (mean average precision) calculada por ranking de las puntuaciones, agrupando empates;
- precision, recall y F1 micro/macro a cada umbral explícito;
- precision/recall por etiqueta y soporte, con clases sin ejemplos marcadas como tales;
- precision y recall top-k, independientes del umbral.

No trates los scores sigmoid como probabilidades calibradas. mAP no usa un umbral; F1 sí. No elijas un umbral mirando el conjunto final test. Con 400 estilos, una métrica agregada no sustituye la revisión de soporte y falsos positivos de cada etiqueta.


### Auditoría automática de separación validation/test

Antes de calcular o comparar métricas, ejecuta esta auditoría con los dos documentos de predicciones:

```powershell
npm --prefix tools/genre-benchmark run audit:splits -- --validation "D:/Ritmo-EffNet-Test/validation.predictions.json" --test "D:/Ritmo-EffNet-Test/test.predictions.json"
```

El control comprueba que ambos archivos sean válidos y correspondan al mismo dataset, al mismo identificador/revisión del modelo y al mismo vocabulario de etiquetas (incluido el orden). También rechaza cualquier `artistKey` o ID de pista presente en ambos splits. Los `artistKey` deben ser seudónimos estables: usa el mismo código para un artista en todo el conjunto, sin incluir nombres reales.

La auditoría no calcula precisión ni modifica los JSON; solo informa cantidades de pistas/artistas y bloquea el proceso si encuentra una fuga o una configuración incompatible. Mantén `validation` para elegir umbrales y reserva `test` para una evaluación final sin reajustes. Que los artistas estén separados reduce una fuente importante de fuga, pero no garantiza por sí solo que no existan duplicados de audio o grabaciones relacionadas.

Comprobación automatizada:

```powershell
npm --prefix tools/genre-benchmark run check:split-audit
```

## Preprocesamiento local candidato para Discogs-EffNet

Se añadió un preprocesador de desarrollo, sin dependencia de Essentia y sin incluir el modelo. Recibe muestras **mono Float32/Float64 ya remuestreadas a 16 kHz** y produce un tensor ONNX de forma `[patches, 128, 96]`.

La configuración implementada es:
- frames centrados de 512 muestras, salto 256 y padding cero en los bordes; conserva el último frame cuando su inicio queda dentro de la señal, incluso si su centro cae justo en el final;
- ventana Hann simétrica sin normalización;
- espectro de potencia;
- 96 bandas con centros espaciados en escala Slaney, filtros triangulares lineales normalizados por su área;
- compresión `log10(1 + 10000 × energía)`;
- parches de 128 frames con salto 62; los frames finales que no forman un parche completo se descartan, igual que el modo predeterminado documentado.

Comprobación local:

```powershell
node scripts/music-genre-effnet-preprocess-check.mjs
```

La prueba confirma dimensiones, conteo de frames/parches, silencio, valores finitos y errores de entrada. **No demuestra todavía equivalencia numérica con Essentia**: antes de conectar el ONNX debemos comparar los 96 valores de varios frames reales contra `TensorflowInputMusiCNN` de referencia, con tolerancia declarada (la discusión de MTG sugiere 1e-3 para una reproducción con Librosa). Tampoco se ha probado inferencia ONNX ni precisión musical.


## Comparación numérica contra Essentia (sin integrar el modelo)

El prototipo EffNet ahora incluye una prueba de paridad para comparar los 96 valores de cada frame local contra una exportación de TensorflowInputMusiCNN generada por Essentia. Esta herramienta es opcional, está fuera del reproductor y no descarga el modelo Discogs-EffNet.

### 1. Preparar un WAV de referencia

Prepara una copia **PCM16, mono y exactamente a 16 kHz**. No uses un WAV estéreo ni dependas de que cada herramienta remuestree de forma distinta: el comparador exige el mismo archivo binario y verifica su SHA-256.

En un entorno Python con NumPy y el paquete Essentia que exponga el algoritmo estándar TensorflowInputMusiCNN, ejecuta:

```powershell
python tools/genre-benchmark/export-essentia-reference.py --audio "D:/Ritmo-EffNet-Test/tone-16k-mono.wav" --output "D:/Ritmo-EffNet-Test/tone-essentia.json"
```

El exportador usa el FrameGenerator estándar de Essentia con frameSize=512, hopSize=256, startFromZero=False y padding de frames incompletos, y aplica TensorflowInputMusiCNN a cada frame. El JSON guarda la versión de Essentia, configuración, frames de 96 bandas y hash del WAV; no guarda audio ni rutas locales.

### 2. Comparar los frames

Desde la raíz del repositorio:

```powershell
node tools/genre-benchmark/compare-effnet-reference.mjs --audio "D:/Ritmo-EffNet-Test/tone-16k-mono.wav" --reference "D:/Ritmo-EffNet-Test/tone-essentia.json" --atol 0.001 --rtol 0.001
```

El programa genera tone-essentia.json.comparison.json (no sobrescribe archivos existentes) y muestra:
- cantidad de frames y valores comparados;
- error absoluto máximo, MAE y RMSE;
- correlación de Pearson cuando la varianza permite calcularla;
- porcentaje de valores dentro de abs(local-reference) <= atol + rtol * abs(reference);
- coordenadas del peor valor y las diez bandas con mayor MAE.

El comando termina con código 0 solo si coinciden las cantidades de frames y **todos** los valores cumplen la tolerancia; usa código 2 cuando hay divergencias medibles. Un resultado favorable es evidencia de paridad del preprocesado para ese WAV/configuración, no de precisión de géneros ni de calidad general del modelo. Repite con silencio, impulso y tonos de distintas frecuencias antes de usar música real.

El exportador usa el modo estándar FrameGenerator/TensorflowInputMusiCNN; no es el camino streaming. El FrameCutter streaming tiene una opción silentFrames=noise por defecto, que no debe mezclarse con esta referencia estándar al interpretar pruebas de silencio.

### 3. Verificación automática del comparador

```powershell
node scripts/music-genre-effnet-reference-check.mjs
```

O desde el paquete del benchmark:

```powershell
npm --prefix tools/genre-benchmark run check:effnet-reference
```

La prueba usa matrices sintéticas para verificar el esquema, la forma de los frames, tolerancias absolutas/relativas, MAE/RMSE, correlación y tratamiento de diferencias de tamaño. **No simula datos Essentia ni marca la paridad real como aprobada.**



### Comparación automática real en GitHub Actions

El workflow `.github/workflows/effnet-preprocessing-parity.yml` instala una rueda binaria fijada de Essentia en un runner temporal, genera tres WAV PCM16 sintéticos (silencio, tono + barrido y ruido seudoaleatorio) y compara cada vector mel de 96 bandas con el preprocesador JS. No descarga el modelo EffNet, no usa pistas comerciales, no empaqueta Essentia y conserva solo informes numéricos como artefactos de 30 días.

El workflow instala Essentia 2.1b6.dev1438 únicamente en CI. La biblioteca no se incorpora al binario ni al instalador de Ritmo; los archivos de la aplicación no dependen de ella. La comparación sintética valida el cálculo de características, no la precisión del clasificador musical.



## Inferencia ONNX local para Discogs-EffNet (laboratorio, sin pesos incluidos)

Se añadió un adaptador experimental separado del clasificador de diez géneros de Ritmo. Lee un manifiesto local de WAV, un ONNX y la metadata oficial de Essentia que el usuario haya descargado previamente. No descarga el modelo, no consulta APIs, no sube audio y no incorpora el ONNX en la app ni en el instalador.

### Preparar los archivos

1. Descarga de una fuente autorizada el modelo \`discogs-effnet-bsdynamic-1.onnx\` y su metadata JSON oficial. La metadata contiene las 400 etiquetas y los nombres/forma de las entradas y salidas.
2. Guarda ambos archivos fuera del repositorio; por ejemplo, \`D:/Ritmo-EffNet-Test/model/\`.
3. Copia \`manifest.effnet.example.json\` a una carpeta de datos local. Coloca los WAV dentro de \`audio/\` y registra etiquetas esperadas revisadas por una persona, \`artistKey\` seudónimo y derechos de cada pista.
4. No mezcles artistas entre los splits validation y test. El manifiesto de ejemplo usa una sola pista ilustrativa; no es un conjunto de evaluación ni aporta una medida de precisión.

### Ejecutar en Windows

Requiere Node.js 22 o posterior. Desde la raíz del repositorio:

\`\`\`powershell
npm --prefix tools/genre-benchmark install --no-audit --no-fund
npm --prefix tools/genre-benchmark run infer:effnet -- --manifest "D:/Ritmo-EffNet-Test/manifest.json" --model "D:/Ritmo-EffNet-Test/model/discogs-effnet-bsdynamic-1.onnx" --metadata "D:/Ritmo-EffNet-Test/model/discogs-effnet-bsdynamic-1.json"
\`\`\`

El programa valida las 400 clases y la metadata de forma de entrada/salida, lee WAV PCM16 mono/estéreo local, convierte canales a mono y toma hasta dos segmentos distribuidos de hasta 12 segundos (misma política de ventanas que el benchmark actual). Genera parches MusiCNN 128×96 con hop62 y ejecuta el ONNX sobre CPU, con dos hilos intra-op y uno inter-op.

La agregación está fijada y documentada: promedio aritmético de scores entre parches dentro de cada segmento; después promedio aritmético entre segmentos con el mismo peso para cada segmento. El JSON guarda todos los 400 scores por pista y queda listo para el evaluador multi-etiqueta:

\`\`\`powershell
npm --prefix tools/genre-benchmark run evaluate:multilabel -- --input "D:/Ritmo-EffNet-Test/manifest.json.predictions.json" --thresholds 0.25,0.5 --top-k 3,5
\`\`\`

El output conserva el split validation/test, SHA-256 del ONNX (como revision), runtime, CPU/hilos, tamaño del modelo, patches por pista, latencia, tiempo de preprocesado y RSS máximo observado después de cada pista. Este RSS no es un perfilador de picos instantáneos. Los scores sigmoid no son probabilidades calibradas.

**Límites actuales:** la inferencia es un adaptador de laboratorio y no está conectada al reproductor. El evaluador multi-etiqueta rechaza las pistas sin `expectedLabels`, por lo que la inferencia sin etiquetas solo sirve para inspeccionar predicciones y medir rendimiento, no para medir precisión. La licencia CC BY-NC-SA 4.0 del modelo sigue requiriendo autorización/compatibilidad con el uso real de Ritmo. No copies el ONNX a la app ni al instalador sin resolverlo. La prueba unitaria del adaptador valida la metadata y agregación sintética, no mide la exactitud musical; esa medición requiere una colección autorizada con etiquetas humanas de validation/test.



El adaptador ONNX usa `onnxruntime-node` 1.21.0 como dependencia de desarrollo fijada; no añade el runtime nativo al paquete de la aplicación Ritmo.


El workflow de CI también ejecuta el CLI completo sobre un WAV sintético de tres segundos: decodifica la pista, prepara los segmentos, llama al ONNX real y comprueba que el informe contiene 400 scores. La pista CI usa \`expectedLabels: []\` y el checker impide que se trate como verdad de terreno. El audio, modelo y JSON de predicciones permanecen en el directorio temporal del runner y no se publican como artefactos.
