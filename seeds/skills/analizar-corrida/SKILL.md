---
name: analizar-corrida
description: Analiza una corrida terminada de un flujo de code-mill que no entregó lo esperado, ubica el primer paso donde se perdió el resultado, separa la causa de lo que solo agravó y deja un informe en JSON con sugerencias y predicciones. Úsala cuando el pedido traiga lo esperado, lo entregado y el material de una corrida en /home/agent/insumos/corrida.
---

# Analizar una corrida

El material está en `/home/agent/insumos/corrida/`:

| Archivo | Qué trae |
|---|---|
| `INDICE.md` | La corrida, el pedido completo, la tabla de pasos, el detalle de cada paso (herramientas, archivos recibidos y cuáles leyó), los artefactos incluidos y los que no, y la bitácora del flujo. Empieza por aquí y léelo entero. |
| `ENTRADAS-Y-SALIDAS.md` | Por paso y vuelta: lo que recibió, lo que dejó, su error y su mensaje final. |
| `EVENTOS.md` | Por paso y vuelta, una línea recortada por evento. Es largo: ubica cada sección con `grep -n '^## '` y lee solo lo que necesites. |
| `FLUJO.json` | La definición del flujo en la versión que corrió: qué recibe cada paso (`inputs`), su esquema de salida y por dónde sigue. |
| `AGENTES.md` | El rol completo de cada agente, en la versión que corrió. |
| `SKILLS.md` | El `SKILL.md` de cada skill, en la versión que corrió. |

Los artefactos de los pasos están en `/home/agent/insumos/paso-NN/`, donde NN es el número del paso en la tabla del índice. No vienen todos: el índice lista los que quedaron fuera y por qué.

## Procedimiento

1. **Síntoma.** Compara lo entregado con lo esperado y escríbelo en una frase que una persona pueda comprobar. No copies el feedback: di qué se ve y qué debía verse.
2. **Sigue el dato hacia atrás**, desde el final, hasta el primer paso donde se perdió. En cada paso, tres preguntas:
   - ¿Le llegó lo necesario? Mira su entrada y los archivos que recibió, y su tamaño: un diseño de 2 KB es un resumen, no un diseño.
   - ¿Lo usó? Mira en el índice qué archivos leyó, cuáles solo nombró y cuáles no dejaron rastro, y sus eventos.
   - ¿Qué decidió y por qué? Mira su salida, su mensaje final, los archivos que dejó y, si escribió, el branch.
3. **Separa la causa de lo que agravó.** La causa es lo que, corregido solo, habría cambiado el resultado. Es de uno de estos tipos:
   - `regla-en-conflicto`: una regla manda sobre otra sin que nadie lo haya dicho (rol, skill, reglas del proyecto).
   - `dato-no-llego`: un dato no llegó o llegó resumido.
   - `comprobacion-ausente`: una comprobación que nadie hace, o un campo que informa y que ningún paso lee.
   - `limite-del-sandbox`: algo que el sandbox no puede hacer.
   - `no-determinada`: la evidencia no alcanza. Dilo así antes que inventar una causa.
   Lo demás que empeoró u ocultó el fallo va en "agravantes".
4. **Separa lo que no era del flujo**: lo que estaba fuera del alcance del pedido, datos que nadie le dio, o una comparación mal hecha por quien dio el feedback.
5. **Lo que decide una persona, pregúntalo**: quién manda entre dos fuentes, qué se permite tocar, cuánto puede costar. No lo resuelvas tú dentro de una sugerencia.
6. **Sugiere el cambio mínimo**, en este orden de preferencia:
   1. `rol` o `skill`: el texto que decidió mal. Cita la frase que hay y escribe la que debería haber.
   2. `flujo`: lo que recibe un paso (`inputs`), su esquema de salida o la forma del flujo.
   3. `proyecto`: algo del repositorio o de su configuración (por ejemplo, un host que falta en la lista de red).
   4. `motor`: solo si nada de lo anterior alcanza; es un cambio de code-mill.
   En "nombre" va el agente, la skill o el paso exacto. El "cambio" tiene que poder aplicarse sin volver a preguntarte.
7. **Predicciones.** Por cada sugerencia, al menos una: qué debe verse en la corrida siguiente si el cambio funcionó, y dónde mirar (qué paso, qué campo, qué archivo). Una predicción que no se puede comprobar no sirve.

## Trampas

- **"Sin rastro" no prueba nada con Codex**: no deja evento al mirar un archivo. Con Claude, un archivo sin lectura sí es evidencia.
- **Un "pasó" no dice que el resultado sirva.** Un paso `succeeded`, una revisión `aprobado` o un `terminado: si` solo dicen lo que ese paso afirmó. Lo que importa de la entrega tiene que estar en un campo que algún paso lea: si nadie lo lee, eso es un hallazgo.
- **Varias vueltas.** Una Revisión y su autor corren varias veces con la misma clave. Di siempre en qué vuelta pasó lo que citas.
- **El branch.** El pedido dice qué commit debe tener el repositorio. Compruébalo con `git log -1`. Si no coincide, o si la corrida no subió nada, el código que ves no es el trabajo de la corrida: dilo en "limites" y no lo uses como evidencia.
- **Los valores quitados.** `[secreto quitado]` y las líneas omitidas son a propósito. No intentes reconstruirlos.
- **Los eventos están recortados.** Si lo que necesitas no cabe en la línea, dilo en "limites".

## El informe

Un solo archivo, `informe.json`, en la carpeta de artefactos, en UTF-8 y sin nada alrededor (ni cercas de código ni comentarios). Tiene exactamente estas claves, sin tildes; `informe-ejemplo.json`, junto a esta skill, es una muestra válida.

| Clave | Forma | Tope |
|---|---|---|
| `sintoma` | texto | 1.000 caracteres |
| `pasoPerdido` | `{ "paso", "vuelta", "explicacion" }` o `null` si no se pudo ubicar | explicación de 2.000 |
| `causa` | `{ "tipo", "explicacion", "evidencia": [{ "donde", "cita" }] }` | explicación de 3.000; 10 evidencias; cita de 1.000 |
| `agravantes` | `[{ "que", "evidencia" }]` | 10 |
| `fueraDelFlujo` | lista de textos | 10 |
| `preguntas` | lista de textos | 10 |
| `sugerencias` | `[{ "pieza", "nombre", "cambio", "porQue" }]`; `pieza` es `rol`, `skill`, `flujo`, `motor` o `proyecto` | 15; cambio de 3.000 |
| `predicciones` | `[{ "que", "dondeMirar" }]` | 15 |
| `limites` | lista de textos: lo que no pudiste ver o comprobar | 10 |

`vuelta` es un número entero desde 1. Ningún texto puede ir vacío. Una lista sin elementos va como `[]`. Un informe que no cumpla esta forma se descarta entero: antes de terminar, léelo de nuevo con `python3 -m json.tool informe.json` o `jq . informe.json` si alguno está disponible.
