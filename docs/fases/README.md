# Fases de desarrollo

Se trabaja una fase por sesión, en orden. Cada archivo tiene el mismo formato: objetivo, requisitos previos, tareas, fuera de alcance, criterio de terminado, cómo verificar y notas de cierre.

Al cerrar una fase: llena sus "Notas de cierre" y cambia su estado en esta tabla.

## Fases 0 a 10: terminadas

Dejaron la fábrica funcionando con ejecuciones sueltas: Docker, base de datos, panel, agentes y skills, runner y cola, sandboxes con los dos motores, ejecuciones en el panel, Slack y dos agentes.

Sus archivos se eliminaron y están en el historial de git. Lo que seguía vigente de sus notas de cierre pasó a [`../arquitectura.md`](../arquitectura.md) y a `CLAUDE.md`.

## Versión 0.1: flujos que encadenan agentes

El diseño está en la sección "Flujos (0.1)" de [`../arquitectura.md`](../arquitectura.md).

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| 12 | [12-branches-push.md](12-branches-push.md) | Branch por requerimiento y push del runner con sus dos barreras | Terminada |
| 13 | [13-agentes-del-proyecto.md](13-agentes-del-proyecto.md) | Agente padre que invoca agentes y skills del proyecto | Terminada, falta prueba manual |
| 14 | [14-flujos-datos.md](14-flujos-datos.md) | Flujos versionados, validación y editor JSON provisional | Terminada, falta prueba manual |
| 15 | [15-motor-flujos.md](15-motor-flujos.md) | Motor con pasos Agente y Condición, salida estructurada y vista en el panel | Terminada |
| 16 | [16-flujos-slack.md](16-flujos-slack.md) | Flujos desde Slack y Entrega de texto y de branch | Terminada |
| 17 | [17-pregunta.md](17-pregunta.md) | Pregunta con botones | Terminada |
| 18 | [18-revision.md](18-revision.md) | Revisión con vueltas y máximo | Terminada |
| 19 | [19-entrega-archivos.md](19-entrega-archivos.md) | Archivos entre pasos y Entrega de archivos al hilo | Terminada |
| 20 | [20-grabacion-base.md](20-grabacion-base.md) | Grabación en el host sobre el branch base | Terminada (prueba manual el 4 dic 2026) |
| 21 | [21-grabacion-branch.md](21-grabacion-branch.md) | Grabación del branch escrito por el agente | Construida, falta la prueba de viabilidad y la manual |
| 22 | [22-disenador-formulario.md](22-disenador-formulario.md) | Editor por formulario con validación y vista previa | Terminada |
| 23 | [23-vista-grafico.md](23-vista-grafico.md) | Vista de gráfico, también de una ejecución en curso | Terminada |
| 24 | [24-flujos-reales.md](24-flujos-reales.md) | Los flujos de Ayuda y de Desarrollo, de punta a punta | Pendiente |

### Trabajo añadido, fuera de la numeración

| Trabajo | Archivo | Entrega | Estado |
|---|---|---|---|
| Evidencias del host | [evidencias.md](evidencias.md) | Carpeta de evidencias del host: la Grabación la alimenta, `pnpm evidencias:agregar` agrega videos a mano y un paso Agente la recibe de solo lectura | Terminado (prueba manual el 4 dic 2026) |
| Mejora de skills con IA | [mejora-skills.md](mejora-skills.md) | Desde una ejecución, feedback del operador y un agente mejorador propone una versión nueva de la skill; un admin la acepta | Probada con runner `sbx` y Claude; falta revisar el diff de una propuesta pendiente en los dos temas |
| MCP por agente | [mcp-agentes.md](mcp-agentes.md) | Cada versión de un agente declara servidores MCP remotos (http/sse), con tokens como secretos, solo con Claude | Probada con `sbx`, Claude y el MCP de Atlassian (`http`); `pnpm test:sbx` 13/13; falta `sse` |
| APIs externas y parámetros | [apis-externas.md](apis-externas.md) | Cada versión de un agente declara APIs con su secreto inyectado por `sbx` (sin entrar al sandbox) y parámetros no secretos | Terminado: probado con `sbx`, Claude y Codex, y el refinador migrado (7 dic 2026); falta recorrer el panel en un navegador |
| Flujo de desarrollo desde Jira | [flujo-desarrollo-jira.md](flujo-desarrollo-jira.md) | Con la clave de un caso refinado: valida caso e insumos, lleva la traza en Jira, programa por sistema con Claude, revisa con Codex y entrega el branch; informe de avance cada 5 min en el hilo | Construido y probado de punta a punta con un caso de Web (7 dic 2026); falta probarlo desde Slack y con Móvil y Backend. Estado por fase en su archivo |
| Informe de una corrida | [informe-de-corrida.md](informe-de-corrida.md) | En el detalle de una corrida terminada, una persona dice qué esperaba y qué se entregó, y el agente `analista-de-corridas` deja un informe con la causa, sugerencias por pieza y predicciones; solo sugiere | Construido y probado a mano con el runner simulado (9 dic 2026); falta probarlo con un motor real |
| Refinador: viabilidad y subtareas | [agente-refinador.md](agente-refinador.md) | `agente-refinador` dice cuándo un requerimiento no se puede generar y para; cuando sí, al publicar crea subtareas `[Validar]` y `[Configurar]` de lo que depende de una persona | Guardado en el panel (agente v5, 10 dic 2026); sin probar con un caso real |
| Revisar una corrida desde el panel | [guia-de-pruebas/README.md](guia-de-pruebas/README.md) | Buscar la corrida (G1), guía de pruebas hecha por un agente (G2) y feedback por paso (G3) | G1 a G3 terminadas (14 dic 2026); falta la prueba real con `sbx` |

### Pruebas manuales del 4 dic 2026

Se probaron las fases 12 a 19 con el Slack real, `sbx` y un repo propio de GitHub, en tres pruebas: un flujo completo con el runner falso (Agente, Pregunta, Condición, Entrega de texto y de archivos); un flujo que escribe con motores reales (autor, Revisión con dos vueltas y Entrega de branch); y rechazos y cortes (push rechazado por prefijo de commit, cancelar mientras el sandbox se prepara y reiniciar `app` a mitad de un paso). Lo que se probó y lo que no está al final de las "Notas de cierre" de cada fase.

Quedan con prueba manual pendiente la 13 (los agentes padre sobre el proyecto de referencia) y la 14 (recorrer el editor y el historial en el panel: el flujo de las pruebas se creó por la API).

Pendientes que dejaron las pruebas, ninguno bloquea la fase 20:

- **Decidido: se acepta que corran** los workflows del proyecto de referencia con los branches `code-mill/<id>` (corren con un push a cualquier branch que no sea `main`).
- Terminado un flujo, una respuesta sin mención en el hilo lanza otro flujo (decisión 1 de la fase 16).
- El revisor de un flujo real debe comprobar el pedido: en las pruebas, un flujo terminó "aprobado" sin hacer lo pedido porque el revisor de prueba solo miraba una formalidad.

Ajustes tras las pruebas (resueltos, migración `0009_ajustes_tras_pruebas`): cada versión de agente lleva sus herramientas del motor bloqueadas, vacía por defecto (todo permitido, como antes), que en Claude van con `--disallowedTools` y en Codex no aplican porque no tiene un equivalente; los commits del agente salen con el autor del proyecto (`code-mill <code-mill@localhost>` por defecto, editable en el panel); el panel muestra el nombre de quien respondió una pregunta si Slack lo da (pide `users:read` en el manifiesto; sin él, el identificador); "Branch del requerimiento" sale solo si algún paso del flujo escribe; y si Slack no muestra a tiempo el mensaje de archivos queda un aviso en la bitácora del flujo.

Las fases 17, 20, 21 y 24 necesitan a la persona dueña del Slack y del Mac: no se pueden cerrar solo con pruebas automáticas. La 18 pide además una prueba real con dos agentes, y la 19, subir archivos reales a un hilo.

## Multi-proyecto

Cada proyecto (un repo) pasa a ser un espacio independiente: agentes, skills, flujos, secretos, ejecuciones, Slack, auditoría, miembros y suscripción de IA. Decisiones, reglas y detalle de cada fase, en [`multi-proyecto/README.md`](multi-proyecto/README.md). El código está en la rama `multi-proyecto`; **falta la prueba manual con el usuario** (lista completa en «Pendiente con el usuario» de la M6), así que el trabajo no está cerrado.

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| M0 | [M0-viabilidad.md](multi-proyecto/M0-viabilidad.md) | Qué credencial sirve por motor y por proyecto con `sbx` | Terminada (11 dic 2026) |
| M1 | [M1-modelo-datos.md](multi-proyecto/M1-modelo-datos.md) | Esquema, migración 0018 con reparto y esquemas Zod | Terminada (11 dic 2026); 0018 aplicada a la base real |
| M2 | [M2-acceso-api.md](multi-proyecto/M2-acceso-api.md) | Control de acceso por proyecto y API bajo `/api/p/:projectId` | Terminada (11 dic 2026); la migración 0019 no está aplicada a la base real |
| M3 | [M3-servicios-slack.md](multi-proyecto/M3-servicios-slack.md) | Ejecuciones, flujos y Slack con alcance de proyecto | Terminada (11 dic 2026); sin prueba con Slack real |
| M4 | [M4-perfiles-ia.md](multi-proyecto/M4-perfiles-ia.md) | Perfiles de suscripción de IA en el runner | Código terminado, falta prueba real (`pnpm test:sbx` y dos credenciales) |
| M5 | [M5-panel.md](multi-proyecto/M5-panel.md) | Selector de proyecto y vistas por proyecto | Terminada; falta revisar en navegador los dos temas |
| M6 | [M6-miembros-cierre.md](multi-proyecto/M6-miembros-cierre.md) | Miembros, clonado entre proyectos, pruebas de aislamiento y documentación | Código terminado, falta prueba real (la prueba manual con el usuario) |

## Varios repos por proyecto

Un proyecto pasa a tener varios repos de git, cada uno con su cuenta, y cada sandbox recibe una carpeta de referencia de solo lectura con los demás repos. Decisiones y detalle, en [`multi-repo/README.md`](multi-repo/README.md). Se construye sobre la rama `multi-proyecto`.

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| R1 | [R1-repos-del-proyecto.md](multi-repo/R1-repos-del-proyecto.md) | Tabla `project_repos`, migración 0020, rutas de repos y pestaña «Repos» | Terminada (12 dic 2026); 0020 sin aplicar a la base real (antes, un volcado); falta revisar el panel en el navegador |
| R2 | [R2-repo-por-ejecucion.md](multi-repo/R2-repo-por-ejecucion.md) | Cada ejecución en su repo: repo del agente, repo del paso, branch por repo | Código terminado (12 dic 2026); falta la prueba con un runner real y dos repos reales |
| R3 | [R3-carpeta-de-referencia.md](multi-repo/R3-carpeta-de-referencia.md) | Carpeta de referencia del host, sincronizada por el runner y montada de solo lectura | Código terminado y probado con `sbx` sin motor (12 dic 2026); falta definir `RUNNER_REFERENCE_DIR` y probar con repos reales |

## Verificación determinista y banco de casos

La fábrica ejecuta las pruebas del proyecto y lee el CI antes de decir "terminado", y las corridas reales se guardan como casos para comparar una configuración nueva con la vigente. Decisiones, fases y lo que cada una tiene que respetar, en [`verificacion-evaluacion/README.md`](verificacion-evaluacion/README.md). Rama `verificacion-evaluacion`.

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| V1 | [V1-comandos-de-verificacion.md](verificacion-evaluacion/V1-comandos-de-verificacion.md) | Un paso que escribe declara comandos; el runner los corre antes del push y la salida gana `verificacion` | Código terminado y probado (12 dic 2026); falta recorrerla en el panel y de punta a punta con un motor |
| V2 | — | El fallo vuelve al autor; formulario; `desarrollo-jira` con verificación | Pendiente |
| V3 | — | Resultado del CI del branch (`ci-check`) | Pendiente |
| E1 | — | Corridas de evaluación: commit fijo y pasos repetidos | Pendiente |
| E2 | — | Casos, evaluaciones y comparación por la API | Pendiente |
| E3 | — | Panel de evaluación | Pendiente |

## Fuera del plan numerado

| Tema | Archivo | Entrega | Estado |
|---|---|---|---|
| Cuentas de IA | [uso-cuentas-ia.md](uso-cuentas-ia.md) | Estado de los límites de las suscripciones en el panel, modo pasivo | Hecha (14 dic 2026); falta verla con una ejecución real |

## Aplazada

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| 11 | [11-linux-aws.md](11-linux-aws.md) | Despliegue en el Linux de destino | Aplazada, fuera de la 0.1 |

## Después de la 0.1

Arrastrar y conectar en el lienzo del diseñador, MCP `stdio`, MCP con Codex y un proxy en el host que inyecte los tokens (el MCP remoto ya existe: [mcp-agentes.md](mcp-agentes.md)), pull requests y la fase 11.
