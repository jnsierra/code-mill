# Fase 22. Diseñador: editor por formulario

## Objetivo

Reemplazar el editor JSON provisional por un formulario para configurar cada paso y sus conexiones.

## Requisitos previos

Fase 21, para que el formulario cubra la configuración definitiva de los seis tipos de paso.

## Tareas

- [x] Lista de pasos con agregar, duplicar, reordenar y quitar; un formulario por tipo de paso.
- [x] Conexiones: a dónde sigue cada paso y cada rama, eligiendo de una lista de pasos existentes.
- [x] Editor del esquema de salida de un paso Agente (campos, tipos, enumerados), sin escribir JSON.
- [x] Insumos: elegir salidas, campos y archivos de pasos anteriores; solo se ofrecen los que existen.
- [x] Validación en vivo con el validador de `core`, con cada problema junto al campo que lo causa. No se puede guardar con problemas.
- [x] Vista previa de lo que recibiría cada paso: el prompt completo con datos de ejemplo, usando las mismas funciones que la ejecución.
- [x] Comparar dos versiones de un flujo.
- [x] El JSON sigue disponible como vista avanzada, para importar y exportar.

## Fuera de alcance

Arrastrar y conectar en un lienzo. Plantillas de flujos. Probar un paso suelto desde el diseñador.

## Criterio de terminado

Los dos flujos del encargo (Ayuda y Desarrollo) se arman completos desde el formulario, sin tocar el JSON. Cada error que detecta el validador se ve junto a su campo.

## Cómo verificar

Pruebas de los componentes con `renderToString`. Recorrido en el panel en tema claro y oscuro.

## Notas de cierre

**Estado: construida, falta la prueba manual** (recorrer el diseñador en el panel, en tema claro y oscuro; pasos al final). `pnpm lint`, `pnpm typecheck`, `pnpm build` y `pnpm test` pasan. **No hay migración.** No se tocó el runner, el driver, los adaptadores ni `job.ts`, así que no se corrió `pnpm test:sbx`. No se tocó la base del panel ni las apps de Slack, y no se reconstruyó `app`.

### Qué quedó

- **Diseñador** (`apps/web/src/pages/FlowForm.tsx`): la lista de pasos a la izquierda (cada uno con su tipo, «arranca» en el primero y cuántos problemas tiene) y el formulario del paso abierto a la derecha. Agregar (un tipo, después del paso abierto, con clave única), duplicar (otra clave, mismos destinos), subir, bajar y quitar. Arriba, los ajustes del flujo entero (tope de costo y tiempo máximo) con sus problemas.
- **Un formulario por tipo**: Agente (agente de una lista, acceso al repo, bundle solo si escribe, salida, insumos), Condición (paso y campo de una salida anterior, ramas con sus valores y destinos, «si ninguna coincide»), Pregunta (texto, opciones, espera, opción por defecto), Revisión (revisor, paso que revisa, vueltas, insumos), Grabación (prueba fija o de un campo de una salida anterior, base o branch) y Entrega (texto, branch o archivos de un paso). Los textos tienen un selector que inserta `{{paso.campo}}` con los campos de los pasos que corren antes.
- **Conexiones**: cada destino se elige de una lista de pasos que existen; varios se abren en paralelo (el formulario lo dice).
- **Salida de un Agente sin JSON**: tabla de campos con nombre, tipo (texto, número, entero, sí o no, lista de…), valores posibles (en los de texto), descripción y obligatorio.
- **Insumos**: el pedido, las salidas (enteras o algunos campos) y los archivos; solo se ofrecen los pasos que corren antes (la misma regla del validador, `reaches`, calculada sobre el borrador) y que dejan salida o archivos.
- **Validación en vivo** con `validateFlowDefinition` en cada cambio; cada problema sale junto a su campo y el botón de guardar queda deshabilitado mientras haya alguno.
- **Vista previa** de cada paso con datos de ejemplo (pestaña «Vista previa» del editor, que reemplaza a la del detalle): el prompt completo de un Agente y, nuevo, de una Revisión (su primera vuelta); el mensaje de una Pregunta (con sus botones) y de una Entrega. Condición y Grabación no reciben prompt: se describe qué hacen.
- **Comparar dos versiones**: el diff del JSON ya existía (fase 14); se agregó encima un resumen paso por paso (`lib/flow-compare.ts`): pasos agregados y quitados, si cambió el orden y cada campo que cambió con su valor antes y después. El diff del JSON queda plegado debajo.
- **JSON avanzado**: la tercera vista del editor, con copiar, importar y el formato; exportar sigue saliendo del servidor.

### Decisiones

Ninguna cambia la arquitectura; las que tocan el diseño quedaron en `docs/arquitectura.md` («Panel web») y `CLAUDE.md` («Flujos»).

1. **El borrador es la definición con la forma de entrada del esquema** (`z.input<typeof flowDefinitionSchema>`), así que puede estar a medio llenar (un agente sin elegir, una clave vacía, un número vacío como `NaN`): lo dice el validador, junto al campo. Todo lo que hacen los botones vive en `apps/web/src/lib/flow-draft.ts`, sin React, y se prueba ahí.
2. **Un campo opcional vacío no se escribe** (`without`): `bundle` sin marcar, `defaultOption`, `output`, los campos de un insumo y el texto de una Entrega de branch o de archivos. Así, abrir una versión y no tocar nada sigue diciendo «Sin cambios».
3. **Problemas junto a su campo.** `routeProblems` los reparte por paso (por clave, por `#n` si la clave no se pudo leer, y cada `duplicate_key` a su repetido) y `fieldProblems` los pone en el lugar más específico de `stepAnchors` que contiene su ruta. Lo que no cae en ninguno se muestra arriba del paso, y lo del flujo entero, arriba de todo: no se pierde ninguno (hay una prueba que lo comprueba con borradores rotos). Como el validador para en la forma, mientras un paso no tenga la forma esperada solo se ven esos problemas.
4. **Una referencia rota no se esconde**: si un selector tiene un valor que no se ofrece (un paso que no existe o no corre antes, un campo que no está en la salida, un agente inactivo), se muestra marcado.
5. **Renombrar un paso** se aplica al salir del campo (o con Enter), no en cada tecla, para que un nombre de paso intermedio no choque con otro. Si la nueva clave es válida y no la usa otro paso, la siguen sus destinos, insumos, la Condición, la Revisión, la prueba de una Grabación, la Entrega de archivos y los `{{paso.campo}}` de los textos. Si choca o no es válida (por ejemplo, con un espacio al final), solo cambia la clave y el validador lo señala: no se mezclan referencias ni queda un `{{validar .campo}}` que ya no sería una referencia. Renombrar un campo de la salida que ya existe no se aplica y lo dice.
6. **Quitar un paso** lo saca de los destinos y de los insumos de los demás; lo que lo nombra de otra forma (Condición, Revisión, Entrega de archivos, textos) queda y el validador lo señala. No se puede quitar el último paso.
7. **Los valores de una rama tienen el tipo del campo** (la Condición compara con igualdad estricta): casillas de los valores en un enumerado, verdadero o falso en un sí o no, números en un número; texto en lo demás. Al cambiar el campo, los valores pasan al tipo nuevo si se puede (`"true"` a `true`, `"5"` a `5`; `fitBranchValues`), y lo que no, se muestra aparte, marcado como «el campo no puede tomarlo», para quitarlo. **El validador no lo señala** (solo mira los enumerados): un valor de otro tipo en un flujo guardado o importado hace que la rama no coincida nunca. Si se quiere, es una regla nueva para `validateFlowDefinition`; no se agregó porque podría invalidar versiones ya guardadas.
8. **El tipo de un paso no se cambia**: se quita y se agrega otro. Las esperas van en segundos, con su equivalente al lado («1 h»).
9. **JSON y formulario miran el mismo borrador.** Un cambio en el JSON pasa al formulario en cuanto tiene la forma esperada; si no la tiene, el formulario lo dice, muestra los problemas y ofrece descartar esos cambios, y no se puede guardar. Importar un archivo sin la forma esperada abre la vista JSON.
10. **Vista previa de un borrador: ruta nueva `POST /api/flows/preview`**, con la definición y la clave del paso. Es de `admin`: `access.test.ts` exige que ninguna ruta que no sea `GET` quede al alcance de un lector, y no se relajó. Los demás roles ven la vista previa de la versión guardada por el `GET` de siempre (el panel usa el `GET` cuando el borrador es la versión vigente sin cambios). No cambia nada, así que no se audita. Las dos rutas usan `previewFlowStep` (`apps/server/src/flows/preview.ts`), con los mismos argumentos que `runs/service.ts` para un paso; con un borrador que tiene problemas devuelve el prompt y los problemas, y sin la forma esperada responde 400.
11. **Mensajes de Pregunta y Entrega en `core`**: `buildFlowQuestionText` y `buildFlowDeliveryText` (con `FLOW_QUESTION_MAX_CHARS` y `FLOW_DELIVERY_MAX_CHARS`) salieron de `flows/service.ts`, que ahora las usa, y las usa también la vista previa. También `exampleFlowOutputs` (antes dentro de la ruta de vista previa). El motor se comporta igual.
12. **Enter no guarda.** El editor tiene muchos campos de una línea y guardar crea una versión inmutable: el botón de guardar es `type="button"` y el formulario no hace nada al enviarse.
13. **Mensajes más claros en `core` para lo que falta elegir**: una clave, un paso citado, un campo, un agente o el nombre de una prueba vacíos dicen «Falta…» (una sola vez) en vez del mensaje de su forma, y una espera vacía de una Pregunta dice «Falta cuánto espera la pregunta, en segundos» en vez del mensaje en inglés de Zod. Los pasos citados usan un esquema aparte (`stepRef`) con la misma forma que la clave.
14. Se corrigió el aviso de la lista de flujos, que todavía decía que solo se ejecutaban Agente, Condición y Entrega.

### Cómo se cubrió el criterio de terminado

| Criterio | Prueba |
|---|---|
| Los dos flujos del encargo se arman desde el formulario | `apps/web/src/lib/flow-draft.test.ts`: Ayuda (validador con salida, Condición booleana, Entrega de la explicación, Pregunta manual o video, Condición sobre la respuesta, Grabación del base con la prueba de un campo, Entrega del video, redactor y Entrega del manual) y Desarrollo (dos pasos que escriben con bundle, cada uno con su Revisión, Grabación del branch, Condición sobre `grabar.video`, Entrega del video y del branch, o del branch con aviso) se arman solo con las operaciones de los botones y el validador no encuentra problemas. Que cada pieza tiene su control en el formulario lo pinta `FlowForm.test.tsx`. **El recorrido real en el panel es la prueba manual.** |
| Cada error del validador se ve junto a su campo | `FlowForm.test.tsx`, «cada problema del validador se ve en el formulario»: dos borradores rotos (sin forma y con forma), y cada mensaje aparece en el formulario; el de una rama, dentro de la rama. `flow-draft.test.ts` comprueba que ningún problema se queda sin lugar. |

Pruebas nuevas: 14 en `apps/web/src/lib/flow-draft.test.ts`, 3 en `apps/web/src/lib/flow-compare.test.ts`, 10 en `apps/web/src/pages/FlowForm.test.tsx`, 3 en `packages/core/src/flows.test.ts` y 2 en `apps/server/src/flow-runs.test.ts` (vista previa de un borrador, igual a la de la versión guardada, y la de una Revisión, igual al prompt que recibe el runner). Se reescribieron 3 de `App.test.tsx` que fijaban el editor JSON.

### Lo que la fase siguiente necesita saber

- **Fase 23 (gráfico)**: el paso abierto es un índice que guarda `FlowEditor` (`selected`) y `FlowForm` recibe con `selected` y `onSelect`: el gráfico puede abrir un paso llamando a `onSelect`. Para dibujar sobre el borrador (que puede no tener la forma esperada) están `draftTargets` y `stepsBefore` en `lib/flow-draft.ts`; sobre una definición válida, `flowStepTargets` y `flowReachability` de `core`. El diseñador ya tiene su rejilla (`.designer` en `styles.css`): el gráfico puede ir encima o en una columna.
- **Fase 24**: los dos flujos se pueden armar en el formulario; la prueba de `flow-draft.test.ts` sirve de guía de qué va en cada paso.

### Prueba manual pendiente

Con el código nuevo: `docker compose up -d --build` (no hay migración) o `docker compose stop app` y `pnpm dev`; entra como admin. **Repite lo visual en tema claro y oscuro** (selector de tema arriba a la derecha).

1. **Flujos → Nuevo flujo.** Abre en «Formulario» con la plantilla (`responder` y `entregar`) y dice «Definición válida: 2 pasos».
2. **Armar Ayuda sin abrir el JSON.** Con «Agregar paso» y los formularios: un Agente `validar` con salida `existe` (sí o no), `explicacion` (texto) y `prueba` (texto); una Condición `existe` sobre `validar.existe` con una rama «verdadero» hacia la Pregunta y «si ninguna coincide» hacia una Entrega de texto que cite `{{validar.explicacion}}` (con el selector de campos); la Pregunta con opciones `manual` y `video`; otra Condición sobre `preguntar.respuesta`; una Grabación con la prueba «del campo» `validar.prueba`; una Entrega de archivos de la Grabación; un Agente redactor que reciba solo `prueba` de `validar`; y una Entrega de archivos del redactor. Guarda. Comprueba que los selectores solo ofrecen lo que existe y corre antes.
3. **Armar Desarrollo**: dos Agentes que escriben con «Genera el bundle», cada uno con su Revisión, una Grabación «del branch del requerimiento», una Condición sobre `grabar.video` y las Entregas. Quita el bundle de un paso que escribe: el problema sale junto a «Qué código se graba» de la Grabación; vuelve a marcarlo.
4. **Problemas junto a su campo**: deja una rama sin destino, elige un agente inactivo (desactívalo en Agentes), pon una espera de 10 s, renombra un paso a una clave que ya existe. Pulsa Enter en un campo: no debe guardarse nada. Cada problema sale debajo de su campo, la lista de pasos cuenta los problemas y «Crear flujo» o «Guardar» quedan deshabilitados. Renombra un paso a una clave libre: sus destinos, insumos y textos lo siguen.
5. **Agregar, duplicar, subir, bajar y quitar** pasos; quitar uno lo saca de los destinos de los demás.
6. **Vista previa**: el prompt de un Agente y de una Revisión (con «Revisas el trabajo del paso…»), y el mensaje de una Pregunta y de una Entrega con valores de ejemplo. Con cambios sin guardar también funciona.
7. **JSON (avanzado)**: copia, pega un JSON con un error de forma (una clave con mayúsculas) y vuelve al formulario: dice que no puede mostrarlo y ofrece descartar. Importa un archivo exportado.
8. **Historial → Comparar versiones**: el resumen por paso dice qué se agregó, quitó y cambió; el diff del JSON está plegado debajo.
9. **Como lector u operador**: el formulario se ve deshabilitado, sin agregar ni guardar; la vista previa de la versión guardada funciona.
10. En una pantalla estrecha (menos de 1100 px) la lista de pasos pasa arriba del formulario.

Si todo pasa, cambiar el estado de la fase a «Terminada» en `docs/fases/README.md`.

### Prueba manual (4 dic 2026)

Con el usuario, sobre `flujo-prueba-2` en el panel (`app` reconstruido, migraciones 0009 a 0011 aplicadas; respaldo previo en `~/Documents/respaldos-code-mill/`).

- **Probado y bien:**
  - Formulario con gráfico y lista; clic en una caja abre su paso.
  - Validación en vivo: clave repetida, destino quitado y paso sin camino. Cada problema sale junto a su campo, las cajas se ven en rojo con su número y no se puede guardar.
  - Enter no guarda.
  - Renombrar `revisar` a `revision` arrastra `next` y la plantilla `{{revision.veredicto}}` de la Entrega.
  - Duplicar y quitar.
  - Vista previa de Agente y Revisión, completa con el pedido y el esquema.
  - Guardar la v2 y comparar v1 con v2: resumen por paso y diff del JSON.
  - Temas claro y oscuro.
- **Defecto encontrado y corregido** (commit aparte): el aviso "Guardada la versión N." quedaba debajo de la barra fija y no se veía; ahora va dentro de la barra (`SaveStatus`).
- **Detalles menores sin cambio:**
  - La etiqueta de la flecha de vuelta de una Revisión se corta en el borde del gráfico y se lee desplazándolo.
  - El recuadro de la vista previa se desplaza por dentro sin barra visible en macOS.
- **No probado a mano:**
  - La vista JSON con importar un archivo.
  - El rol lector.
  - Una pantalla de menos de 1100 px.
  - La Entrega, la Pregunta y la Grabación en la vista previa.
- `flujo-prueba-2` quedó en la v2; la v1 se puede restaurar desde Historial.
