# Refinador: viabilidad y subtareas de pendientes

Trabajo añadido, fuera de la numeración. Es un cambio de datos: el rol de `agente-refinador` (el agente del canal `#jira-req`), dos de sus skills y una versión del agente. No toca `apps/` ni `packages/`.

## Objetivo

Que el refinador diga cuándo un requerimiento **no se puede generar** y pare, y que, cuando sí se puede, deje en Jira como subtareas lo que depende de una persona: validar un dato o configurar otro sistema. Hasta ahora eso aparecía recién en el paso `insumos` del flujo `desarrollo-jira`.

## Dónde está cada pieza

El agente no está en `seeds/` porque cita secretos por id (MCP `atlassian`, API `figma`). Su texto vive aquí y se guarda en el panel desde estos archivos:

| Pieza | Archivo | Cómo se guarda |
|---|---|---|
| Rol | `agente-refinador/agentes/agente-refinador.md` | `guardar-version.py agente agente-refinador <archivo>` |
| Skill `refinar-preguntas` | `agente-refinador/skills/refinar-preguntas/` | `guardar-version.py skill refinar-preguntas <carpeta>` |
| Skill `refinar-spec` | `agente-refinador/skills/refinar-spec/` | `guardar-version.py skill refinar-spec <carpeta>` |

`guardar-version.py` está en `.claude/skills/revisar-corrida/scripts/`. La skill `leer-figma` no cambió y sigue solo en el panel. El agente no fija versión de sus skills: una versión nueva de una skill le llega sola.

## Diseño

**Tres veredictos** (`refinar-preguntas`, paso 3), con los mismos criterios que la parte B de `validar-desarrollo`, para que el refinador no apruebe lo que `insumos` va a rechazar:

- **No se puede generar:** contradice una decisión tomada o algo que el producto excluye; necesita una capacidad externa que no existe y que nadie va a crear; o no es un cambio de este repositorio. Responde "no se puede generar" con el porqué y qué tendría que cambiar, deja un comentario en el caso (una sola vez) y para. No hay resumen, así que "publicar" no hace nada.
- **Se puede, con pendientes:** el resumen "listo para publicar" lleva la sección "Pendientes de una persona", con hasta 5 líneas `[Validar] …` o `[Configurar] …`.
- **Se puede:** como antes; la sección dice "Ninguno".

Lo que la persona del hilo puede responder sigue siendo una pregunta.

**Subtareas** (`refinar-spec`, paso 6 de "Escribir en Jira"): solo al "publicar", una por pendiente, hijas del caso, creadas por `jira-gestor` en uso directo. No se inician ni se asignan. El título es el del resumen; si el caso ya tiene una con ese título, no se duplica. Las etiquetas `[Validar]` y `[Configurar]` no chocan con las de `traza-jira` (`[Backend]`, `[Web]`, `[Móvil]`, `[Infra/CI]`). Para cerrar un pendiente: una persona lo resuelve en Jira, vuelve al hilo y republica; las subtareas hechas salen de la lista.

**"publicar"** solo vale si el último mensaje del agente en el hilo es el resumen: después de preguntas o de un "no se puede generar", un resumen anterior ya no se publica.

**Versión 5 del agente:** además del rol, el servidor `atlassian` dejó de bloquear `createJiraIssue` y `addOrEditJiraIssueComment` (los `dev-jira-*` crean subtareas con la primera). El resto de la configuración es el de la v4.

## Efecto en `desarrollo-jira`

El flujo mira estas subtareas desde `validar-desarrollo` v3 (10 dic 2026), sin cambios en su definición:

- El paso `caso` las anota en `CASO.md` (sección "Subtareas del refinador"), cada una como abierta o hecha. No cambian `claro`.
- El paso `insumos` las lee antes que nada. Con alguna abierta, `insumos` es `faltan` y `faltantes` dice solo que primero hay que hacer esas subtareas, con su clave y título; no revisa Figma ni el repositorio. La persona lo recibe por la entrega `entrega-faltantes`.
- Una subtarea hecha cuenta como resuelta: `insumos` no vuelve a pedir eso aunque no se vea en el repositorio (un secreto cargado, un permiso en una consola).

## Fuera de alcance

- `jira-gestor` y el hook `solo-jira-gestor.sh`, que son del proyecto.
- `seeds/`.

## Cómo verificar

Con un runner real (el motor simulado no ejercita roles ni skills), sobre un caso de prueba; `jira-gestor` no borra, así que lo que se cree hay que quitarlo a mano:

1. Caso viable sin pendientes: el resumen dice "Ninguno" y "publicar" no crea subtareas.
2. Caso con pendientes: "publicar" crea las subtareas; un segundo "publicar" no duplica.
3. Hilo con un resumen y luego una corrección que lo vuelve inviable: sale "no se puede generar" y un comentario en el caso; repetir la mención no repite el comentario; "publicar" no publica el resumen viejo.

## Notas de cierre

10 dic 2026. Guardado en el panel desde los archivos: `refinar-preguntas` v8, `refinar-spec` v6 y `agente-refinador` v5 (comprobado por la API: rol igual al archivo; motor, modelo, límites, skills, APIs y parámetros iguales a la v4; en las herramientas bloqueadas solo faltan las dos nombradas).

Probado ese día desde Slack con DA-69 (caso 2 de "Cómo verificar", sin la republicación): dos rondas de preguntas, resumen con tres pendientes y, con "publicar", SPEC, descripción, componentes, etiqueta y las subtareas DA-70 a DA-72 con el título del resumen. Costo de las cuatro ejecuciones: US$ 2,80.

**Sin probar:** republicar sin duplicar, un caso sin pendientes, un caso que no se puede generar, y el flujo `desarrollo-jira` sobre un caso con subtareas abiertas (`validar-desarrollo` v3).
