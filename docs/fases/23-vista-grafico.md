# Fase 23. Diseñador: vista de gráfico

## Objetivo

Mostrar un flujo como cajas y flechas, de solo lectura, generado de la misma definición, y usarlo para ver por dónde va una ejecución.

## Requisitos previos

Fase 22.

## Tareas

- [x] Cálculo de la disposición por niveles a partir de la definición, en `core` o en el panel, sin librería externa. Los bucles de revisión se dibujan como flecha de retorno.
- [x] Dibujo en SVG con las variables de `tokens.css`; cada tipo de paso con su icono de `<Icon>`.
- [x] En el diseñador: el gráfico junto al formulario; pulsar una caja abre su paso.
- [x] En una ejecución de flujo: cada caja con el estado de su paso mediante `StatusBadge`, el número de vueltas y el camino recorrido resaltado. Se actualiza mientras corre.
- [x] Accesible sin el gráfico: la lista de pasos sigue disponible y dice lo mismo.

## Fuera de alcance

Editar en el gráfico. Zoom y minimapa. Exportar como imagen.

## Criterio de terminado

El gráfico de los dos flujos del encargo se lee sin cruces confusos, en los dos temas. Durante una ejecución se ve qué paso está en curso y por qué rama pasó.

## Cómo verificar

Pruebas de la disposición con definiciones fijas (lineal, con ramas, con bucle, con paralelos). Revisión visual en claro y oscuro.

## Notas de cierre

**Estado: construida, falta la prueba manual** (mirar el gráfico en el panel, en tema claro y oscuro; pasos al final). `pnpm lint`, `pnpm typecheck`, `pnpm build` y `pnpm test` pasan; `pnpm test` completo corrió tres veces seguidas al cerrar, las tres con 51 archivos y 1181 pruebas bien (11 omitidas, las de `sbx`). **No hay migración.** No se tocó el runner, el driver, los adaptadores ni `job.ts`, así que no se corrió `pnpm test:sbx` (`sbx ls`: ningún sandbox). No se tocó la base del panel ni las apps de Slack, y no se reconstruyó `app`.

### Qué quedó

- **Disposición** (`apps/web/src/lib/flow-graph.ts`, sin React ni librerías): niveles de arriba abajo por el camino más largo desde el primer paso, un punto intermedio por cada nivel que salta una flecha (así ninguna atraviesa una caja), orden por baricentro con varias pasadas quedándose con el de menos cruces, y posición horizontal por regresión isotónica (cada caja lo más cerca de sus vecinos sin tocarse: una cadena queda recta). Las salidas se reparten por el borde de abajo y las entradas por el de arriba, en orden; las de un rombo, por sus lados de abajo. Un Inicio arriba y un Fin debajo de cada paso que no sigue a ninguna parte.
- **Vuelta de una Revisión**: flecha de retorno punteada, por un carril al costado, del costado de la Revisión al de su autor, con «observaciones · máx. N vueltas». No cuenta para los niveles.
- **Dibujo** (`apps/web/src/FlowGraph.tsx`): formas y flechas en SVG con colores por clase (`styles.css`, solo variables de `tokens.css`); encima, el contenido de cada caja en HTML. Cada tipo con su forma y su icono de `<Icon>` (iconos nuevos `condicion`, `pregunta`, `revision`, `grabacion`, `entrega`, `inicio`, `fin`, `vuelta`): Agente rectángulo, Revisión subproceso (barras a los lados), Condición rombo, Pregunta hexágono, Grabación paralelogramo, Entrega documento, Inicio y Fin terminadores. Sobre la flecha de cada rama de una Condición va su valor («verdadero», «manual», «a o b») y sobre la de la rama por defecto, «si ninguna coincide».
- **Logos de los motores** (`apps/web/src/EngineLogo.tsx`, pedido del usuario): el destello de Claude y la flor de OpenAI, dibujados como SVG en línea, siempre con el nombre al lado (`EngineMark`: «Claude», «Codex»). Toman `currentColor`; el de Claude, la variable nueva `--engine-claude` de `tokens.css` (en los tres bloques de tema).
- **Diseñador**: la columna de la izquierda muestra el gráfico (por defecto) o la lista, con un selector «Gráfico | Lista»; con el gráfico, la columna se ensancha y el gráfico tiene su propio desplazamiento. Pulsar una caja (un `<button>`) abre su paso; el abierto se marca, y cada caja muestra cuántos problemas tiene, como la lista. «Agregar paso» queda debajo en los dos modos. El motor sale de la lista de agentes (versión vigente).
- **Ejecución de flujo**: el gráfico va encima de la tabla de pasos. Cada caja lleva el estado de su paso con el mismo componente que la tabla (`FlowStepState`, nuevo en `StatusBadge.tsx`: `StepStatusBadge`, o «Pendiente»/«No corrió»), su tono de color en la forma, las vueltas («vuelta 2 de 3» en una Revisión, «2 vueltas» en un autor) y lleva a su fila de la tabla (`#paso-<clave>`). El camino recorrido se resalta (flechas y etiqueta de la rama tomada en el color de marca); con el flujo cerrado, lo que no se recorrió se atenúa. Se actualiza con el sondeo de 2 s de la vista.
- **Lo mismo en texto**: la tabla ya decía estado, rama tomada y vueltas de una Revisión; ahora dice también el motor («arreglador v2 · Codex») y las vueltas en la columna Estado. La lista del diseñador sigue disponible.

### Decisiones

Ninguna cambia la arquitectura; quedaron en `docs/arquitectura.md` («Panel web» y la frase de «Las flechas no forman ciclos») y en `CLAUDE.md` («Diseño del panel»).

1. **La disposición vive en el panel**, no en `core`: solo la usa el panel. Trabaja sobre el borrador (`FlowDraft`), que puede estar roto: claves vacías o repetidas (las flechas van a la primera, como `stepsBefore`), destinos que no existen (no se dibujan), pasos a los que no se llega (quedan arriba, como otro comienzo) y ciclos (se dibujan como flecha de retorno roja «ciclo» y no rompen los niveles). Un paso con destinos que no existen no lleva Fin.
2. **Dos ramas al mismo paso son una sola flecha** con los dos valores («a · si ninguna coincide»). El camino recorrido de una Condición se decide por la rama de su salida (`output.branch`), no por `output.next`, para no marcar una rama que no se tomó.
3. **Una flecha está recorrida** si su paso de origen terminó bien y el de destino arrancó; la de un Fin, si su paso terminó bien; la vuelta de una Revisión, si ella o su autor dieron más de una vuelta.
4. **Campo nuevo `engine` en la vista de un paso** (`FlowRunStepView`, con valor por defecto `null`): el motor de la versión del agente que resolvió la ejecución, leído de `agent_versions` por `resolved.agents[*].agentVersionId`. No es el vigente: si el agente cambió de motor después, el paso sigue mostrando el que corrió (`flow-runs.test.ts` lo prueba cambiando el motor a mitad).
5. **La definición del gráfico de una ejecución** sale de la ruta que ya existía, `GET /api/flows/:id/versions/:version` (`lector`), con la versión que corrió y en caché para siempre; no hizo falta ruta nueva. Si no carga, se avisa y queda la tabla.
6. **Colores por clase, no por atributo**: `var()` no es fiable en los atributos de presentación del SVG. La disposición se memoriza sobre la definición, no sobre lo que cambia con el sondeo.
7. Los constructores de los dos flujos del encargo salieron de `flow-draft.test.ts` a `apps/web/src/lib/flow-encargo.fixture.ts`, para usarlos también en las pruebas del gráfico.

### Cómo se cubrió el criterio de terminado

| Criterio | Prueba |
|---|---|
| Los dos flujos del encargo se leen sin cruces confusos | `apps/web/src/lib/flow-graph.test.ts`: con y sin estado, Ayuda y Desarrollo no tienen cajas encimadas, ninguna flecha (ni de retorno) atraviesa una caja que no sea la suya, todo cabe en el lienzo, toda flecha baja y **no hay ningún cruce** entre flechas. Una prueba comprueba que el detector sí ve el cruce que no se puede evitar. **En los dos temas** se miró con capturas de Chrome sin cabeza de los dos flujos (diseñador y ejecución); queda la prueba manual en el panel. |
| Durante una ejecución se ve qué paso está en curso y por qué rama pasó | `App.test.tsx`, «el gráfico muestra cada paso con su estado…»: la forma del paso en curso con su tono, su píldora «En curso» (color, icono y texto), la rama tomada y sus flechas resaltadas y la otra no, los logos con su nombre y ningún recurso de fuera. `flow-graph.test.ts` prueba el camino recorrido (rama tomada, dos ramas al mismo paso, vuelta de una Revisión, paso fallido). |

Pruebas nuevas: 20 en `apps/web/src/lib/flow-graph.test.ts` (lineal, ramas, bucle, paralelos, saltos de nivel, los dos flujos del encargo, borradores rotos y camino recorrido), 1 en `App.test.tsx`, 1 en `FlowForm.test.tsx` y 2 aserciones en `apps/server/src/flow-runs.test.ts` (el motor del paso es el de la versión resuelta; una Condición no tiene motor).

### Lo que la fase siguiente necesita saber

- **Fase 24**: los dos flujos reales se pueden revisar en el gráfico del diseñador antes de guardarlos, y su ejecución se sigue en el gráfico de la vista del flujo.
- Un flujo muy ancho (muchos pasos en paralelo) se desplaza dentro de su recuadro: no hay zoom (fuera de alcance).
- Los logos son aproximaciones dibujadas a mano del destello de Claude y de la flor de OpenAI: si se quieren los oficiales, hay que reemplazar los trazos de `EngineLogo.tsx` (siguen sin poder cargarse de fuera).

### Prueba manual pendiente

Con el código nuevo: `docker compose up -d --build` (no hay migración) o `docker compose stop app` y `pnpm dev`; entra como admin. **Repite lo visual en tema claro y oscuro** (selector de tema arriba a la derecha).

1. **Flujos → un flujo con Condición y Revisión** (o arma Ayuda y Desarrollo como en la prueba manual de la fase 22). En «Formulario», la columna izquierda muestra el gráfico: Inicio arriba, un Fin bajo cada paso final, la Condición como rombo con el valor de cada rama sobre su flecha y «si ninguna coincide» sobre la de la rama por defecto, y la vuelta de cada Revisión a su autor como flecha punteada con «máx. N vueltas».
2. Los pasos Agente y Revisión muestran el logo de su motor con el nombre («Claude» o «Codex»). Cambia el motor de un agente en Agentes y vuelve: el gráfico del diseñador muestra el nuevo.
3. **Pulsa cada caja**: se abre su paso en el formulario y la caja queda marcada. Provoca un problema (texto vacío en una Entrega): la caja se pone roja con el número de problemas. Agrega, quita y renombra pasos: el gráfico se rehace.
4. «Lista» muestra la lista de siempre; «Gráfico» la vuelve a esconder. En una pantalla de menos de 1100 px, el gráfico pasa arriba del formulario y se desplaza.
5. **Ejecuciones → Nueva ejecución** con un agente con flujo, runner falso (`RUNNER_DRIVER=fake`, `pnpm runner`). En la vista del flujo, el gráfico está encima de la tabla: el paso en curso con su color y «En curso», los terminados en verde, los pendientes punteados con «Pendiente»; se actualiza solo. Al pasar una Condición, la flecha y la etiqueta de la rama tomada se resaltan y la otra no. Cierra el flujo: lo que no corrió se atenúa y dice «No corrió».
6. Con una Revisión que da dos vueltas (o con motores reales, como en la prueba de la fase 18): la Revisión dice «vuelta 2 de 3», su autor «2 vueltas» y la flecha de retorno se resalta. La tabla dice lo mismo en la columna Estado.
7. Pulsa una caja de la ejecución: baja a su fila de la tabla. La columna Tipo dice el motor de cada paso («· Claude»).
8. En las herramientas del navegador (Red), comprueba que el gráfico no pide nada de fuera.

Si todo pasa, cambiar el estado de la fase a «Terminada» en `docs/fases/README.md`.

- **Corrección tras la prueba manual (defecto 1, gráfico):** el nombre del agente ya no se corta en las cajas de Agente y Revisión: esas cajas pasaron de 232 a 256 px y «· escribe» subió a la línea del tipo, así que el motor y el agente tienen la línea de abajo para ellos solos (cabe un nombre de unos 18 caracteres, como «autor-prueba» o «padre-desarrollo»). Además, cada caja, en el diseñador y en una ejecución, lleva un `title` con su texto completo: tipo, clave, nombre, motor, agente y la nota de vueltas (`stepNodeTitle`, en `FlowGraph.tsx`; prueba en `FlowGraph.test.tsx`).
- **Corrección tras la prueba manual (defecto 2, guardar):** el resultado de guardar sale siempre junto a su botón con `SaveStatus` (`apps/web/src/SaveStatus.tsx`: icono y texto, colores de `--st-done`/`--st-failed`, `role="status"` siempre montado, el mensaje de la API si falla): en la barra fija del editor de un flujo (y de «Crear flujo»), en «Guardar ajustes» de un agente y de un flujo, en la barra de «Guardar» de la configuración de un agente y en los dos botones de Ajustes. Ese resultado vive ahora en la pantalla de arriba, porque esos formularios se vuelven a montar al recargar (`key`) y perdían el estado de su mutación; por eso no se veía nada. Prueba en `SaveStatus.test.tsx`.

### Prueba manual (4 dic 2026)

Con el usuario, con el runner falso (`RUNNER_DRIVER=fake`, sin tokens): `flujo-prueba-2` v2 asignado a `redactor` y lanzado desde Ejecuciones.

- **Probado y bien:**
  - El gráfico de la ejecución arriba de la tabla.
  - Inicio y Fin.
  - El estado de cada paso con color, icono y texto, que avanza solo: Terminado, luego "En curso · vuelta 1 de 2", y al final todo Terminado.
  - El camino recorrido resaltado y la Entrega pendiente punteada.
  - El logo de Claude con su nombre.
  - La flecha de vuelta de la Revisión.
  - Temas claro y oscuro.
  - En el diseñador: cajas por tipo, resaltado del paso abierto y cajas en rojo con su número de problemas.
- **Defecto encontrado y corregido** (commit aparte): el nombre del agente se cortaba ("autor-pru…") sin forma de verlo entero.
- **Observaciones sin cambio:**
  - El icono de "En curso" (el molino) a ese tamaño se parece a una ✖.
  - Con un flujo en curso, la barra lateral seguía diciendo "0 en curso"; puede ser porque el runner falso es muy rápido. No se investigó.
- **No probado a mano:**
  - Una Revisión con dos vueltas (el runner falso aprueba a la primera; la cubren las pruebas automáticas).
  - Una Condición en una ejecución, con su rama resaltada.
  - Los pasos que no corrieron, atenuados.
  - El logo de Codex.
  - Las peticiones de red del navegador.
- Al terminar se quitó el flujo de `redactor`, `.env.runner` volvió a `sbx` y se detuvo el runner.
