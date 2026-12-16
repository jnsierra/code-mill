---
name: guiar-pruebas
description: Arma la guía de pruebas manuales de un branch que entregó una corrida de un flujo de code-mill, a partir del caso, de lo que dejaron los pasos y del cambio real en el código, y la deja en un JSON con la forma exacta que lee el panel. Úsala cuando el pedido traiga el material de una corrida en /home/agent/insumos/corrida y pida guia.json.
---

# Guía de pruebas de un branch

El material está en `/home/agent/insumos/corrida/`:

| Archivo | Qué trae |
|---|---|
| `INDICE.md` | La corrida, el pedido completo, la tabla de pasos y el estado del branch. Empieza por aquí. |
| `ENTRADAS-Y-SALIDAS.md` | Por paso y vuelta, lo que recibió y lo que dejó: el caso con sus criterios, los planes por sistema, las observaciones de las revisiones y el cierre con sus pendientes. |

El repositorio que tienes es el branch de la corrida. Compáralo con el branch base (`git diff origin/HEAD...HEAD --stat`, o `git log`) para ver qué cambió de verdad.

## Procedimiento

1. **Qué se pidió.** Del caso saca los criterios de aceptación. Cada criterio debe quedar cubierto por al menos un paso, o explicado en `noProbar`.
2. **Qué cambió de verdad.** Lee el diff. Una guía basada solo en lo que dicen los planes puede probar lo que nunca se hizo. Si el código no cumple un criterio, igual inclúyelo como paso: la persona lo verá fallar.
3. **Qué puede probar una persona a mano.** Pantallas, endpoints (con `curl` o el cliente que use el equipo), mensajes, datos. Lo que solo prueban los tests automáticos va en `noProbar` con la razón en una línea ("lo cubre `mvn verify`").
4. **Antes de empezar.** Accesos, usuarios de prueba, variables o secretos de configuración y subtareas que quedaron abiertas del caso (por ejemplo las de configurar o validar). Si algo no se puede probar hasta que alguien lo haga, dilo ahí.
5. **Camino feliz primero.** Los pasos con `fase: "feliz"` son el recorrido normal de punta a punta de lo que se pidió, por sistema y en este orden: backend, web, móvil, infra. Con 3 a 8 suelen bastar. Los rechazos, errores y casos límite van después, con `fase: "alterno"`: son una segunda fase que la persona decide si prueba.
6. **Preparación en dos escenarios.** En `preparacion` explica cómo dejar el ambiente listo:
   - `local`: cómo levantar backend, base de datos y variables en el equipo y qué URL usa la app.
   - `nube`: cómo **desplegar el branch completo** (todos los sistemas que tocó) en el ambiente de la nube (pipeline, script o comando, ambiente) y qué URL usar después.
   Sácalo de pipelines, scripts, `README` y configuración del repo. Lo que no puedas comprobar no lo inventes: ponlo como dato por completar ("Confirma el pipeline de despliegue a dev"). Nunca pongas secretos.

## Cómo se escribe cada paso

- `titulo`: lo que se prueba, en pocas palabras ("Rechaza el cambio sin segundo factor").
- `hacer`: de 1 a 5 acciones, una por línea, en imperativo y con el nombre exacto de lo que se toca. Sin explicar por qué.
- `esperado`: una frase con lo que debe verse si está bien. Algo que se pueda comprobar: un código de respuesta, un texto en pantalla, un dato guardado.
- `datos` (opcional): usuario, pantalla o endpoint si hacen falta. Nunca pongas secretos, tokens ni contraseñas; di dónde se consiguen.
- Entre 4 y 15 pasos suelen bastar. Más de 30 no entran. Cada paso es una sola prueba.

## Forma exacta de `guia.json`

Mira `guia-ejemplo.json` en esta carpeta. Las claves van sin tildes. Los límites son estrictos: si un texto es demasiado largo o falta un campo, la guía no se muestra.

- `resumen`: de qué trata el cambio, 1–2 frases (hasta 600 caracteres).
- `preparacion`: `{ "local": [...], "nube": [...] }`, hasta 8 líneas de 400 caracteres en cada una.
- `antesDeEmpezar`: lista (hasta 8, de 400 caracteres cada una) de lo que debe estar listo.
- `pasos`: lista de pasos con `id` único (minúsculas, números y guiones, hasta 40), `sistema` (`backend`, `web`, `movil`, `infra` u `otro`), `fase` (`feliz` o `alterno`; sin ella cuenta como `feliz`), `titulo` (120), `hacer` (hasta 5 líneas de 300), `esperado` (400) y `datos` opcional (300).
- `noProbar`: lista (hasta 6, de 300 caracteres cada una) de lo que no hace falta probar a mano y por qué.

Deja el archivo en la carpeta de artefactos con el nombre `guia.json`.
