# Catálogo de requerimientos

Una fila por requerimiento: qué se pidió, dónde está descrito y en qué estado está. El estado detallado (qué falta probar) lo dice siempre el documento, no esta tabla.

Al terminar un cambio: actualiza el documento del requerimiento y su fila aquí. Un requerimiento nuevo recibe primero su documento (en `fases/` si se construye por fases; si no, en esta carpeta con la [plantilla](#plantilla)) y su fila.

Revisado contra el historial de git el 21 dic 2026 (73 commits, hasta `5396ab3`).

## La fábrica base

| Requerimiento | Documento | Estado |
|---|---|---|
| Fábrica con ejecuciones sueltas: Docker, base, panel, agentes y skills, runner y cola, sandboxes con los dos motores, Slack (fases 0 a 10) | [`../arquitectura.md`](../arquitectura.md) (los archivos de fase están en el historial de git) | Terminado |
| Sistema visual del panel, claro y oscuro | [sistema-visual-del-panel.md](sistema-visual-del-panel.md) | Terminado |
| Alta de un agente en Slack sin código | [`../guias/alta-de-agente.md`](../guias/alta-de-agente.md) | Terminado |
| Despliegue en el Linux de destino (fase 11) | [`../fases/11-linux-aws.md`](../fases/11-linux-aws.md) | Aplazado |
| Guía y skill para montar code-mill en un Ubuntu (un solo equipo, sin TLS) | [`../guias/montar-en-ubuntu.md`](../guias/montar-en-ubuntu.md), skill `.claude/skills/montar-ubuntu/` (versionada) | Escrita (21 dic 2026); sin probar en Ubuntu |

## Versión 0.1: flujos que encadenan agentes

| Requerimiento | Documento | Estado |
|---|---|---|
| Branch por requerimiento y push del runner con dos barreras | [`../fases/12-branches-push.md`](../fases/12-branches-push.md) | Terminado |
| Cuenta de git por repo (perfil del runner) | [cuenta-de-git.md](cuenta-de-git.md) | Terminado |
| Agente padre que invoca agentes y skills del proyecto | [`../fases/13-agentes-del-proyecto.md`](../fases/13-agentes-del-proyecto.md), [`../guias/proyectos-con-agentes.md`](../guias/proyectos-con-agentes.md) | Terminado, falta prueba manual |
| Flujos como datos versionados, con validación | [`../fases/14-flujos-datos.md`](../fases/14-flujos-datos.md) | Terminado, falta prueba manual |
| Motor de flujos: pasos Agente y Condición, salida estructurada | [`../fases/15-motor-flujos.md`](../fases/15-motor-flujos.md) | Terminado |
| Flujos desde Slack; Entrega de texto y de branch | [`../fases/16-flujos-slack.md`](../fases/16-flujos-slack.md) | Terminado |
| Pregunta con botones | [`../fases/17-pregunta.md`](../fases/17-pregunta.md) | Terminado |
| Revisión con vueltas y máximo | [`../fases/18-revision.md`](../fases/18-revision.md) | Terminado |
| Archivos entre pasos y Entrega de archivos | [`../fases/19-entrega-archivos.md`](../fases/19-entrega-archivos.md) | Terminado |
| Grabación en el host sobre el branch base | [`../fases/20-grabacion-base.md`](../fases/20-grabacion-base.md), [`../guias/grabacion.md`](../guias/grabacion.md) | Terminado |
| Grabación del branch escrito por el agente | [`../fases/21-grabacion-branch.md`](../fases/21-grabacion-branch.md) | Construido, falta la prueba de viabilidad y la manual |
| Editor de flujos por formulario, con vista previa | [`../fases/22-disenador-formulario.md`](../fases/22-disenador-formulario.md) | Terminado |
| Vista de gráfico de un flujo y de una ejecución | [`../fases/23-vista-grafico.md`](../fases/23-vista-grafico.md) | Terminado |
| Flujos de Ayuda y de Desarrollo, de punta a punta | [`../fases/24-flujos-reales.md`](../fases/24-flujos-reales.md) | Pendiente |
| Carpeta de evidencias del host | [`../fases/evidencias.md`](../fases/evidencias.md) | Terminado |

## Agentes: lo que puede llevar una versión

| Requerimiento | Documento | Estado |
|---|---|---|
| Mejora de skills con IA | [`../fases/mejora-skills.md`](../fases/mejora-skills.md) | Probado; falta revisar un diff en los dos temas |
| Servidores MCP por agente | [`../fases/mcp-agentes.md`](../fases/mcp-agentes.md) | Probado con `http`; falta `sse` |
| APIs externas y parámetros por agente | [`../fases/apis-externas.md`](../fases/apis-externas.md) | Terminado; falta recorrer el panel |

## Flujos reales y Jira

| Requerimiento | Documento | Estado |
|---|---|---|
| Flujo de desarrollo desde Jira (incluye: subtareas que solo frenan si bloquean, SonarQube antes y después con informe en PDF, etapa en el título de las subtareas) | [`../fases/flujo-desarrollo-jira.md`](../fases/flujo-desarrollo-jira.md) y su carpeta | Probado con un caso de Web; falta Slack, Móvil y Backend |
| Agente refinador: viabilidad, subtareas, limpieza de Jira al publicar, desarrollo sin interrupciones | [`../fases/agente-refinador.md`](../fases/agente-refinador.md) y su carpeta | Guardado en el panel; sin probar con un caso real |
| Informe de una corrida (analista) | [`../fases/informe-de-corrida.md`](../fases/informe-de-corrida.md) | Probado con el runner simulado |
| Revisar una corrida desde el panel: buscar, guía de pruebas, feedback por paso y MD para la IA local (G1 a G4) | [`../fases/guia-de-pruebas/README.md`](../fases/guia-de-pruebas/README.md) | Hecho; falta la prueba real con `sbx` |
| Procedimiento para mejorar un flujo tras una corrida | [`../guias/mejora-de-flujos.md`](../guias/mejora-de-flujos.md) | Vigente |
| Verificación determinista (V1) y banco de casos (V2, V3, E1 a E3) | [`../fases/verificacion-evaluacion/README.md`](../fases/verificacion-evaluacion/README.md) | V1 hecha; el resto, pendiente |

## Slack

| Requerimiento | Documento | Estado |
|---|---|---|
| Informe de avance cada 5 minutos en el hilo | [`../fases/flujo-desarrollo-jira.md`](../fases/flujo-desarrollo-jira.md), [`../arquitectura.md`](../arquitectura.md) | Terminado |
| Conversar con un flujo en curso: «cómo va», frases válidas, respuestas rápidas y aviso de paso atascado | [slack-conversacion-con-un-flujo.md](slack-conversacion-con-un-flujo.md) | Hecho (14 dic 2026); sin constancia de prueba con el Slack real |

## Multi-proyecto y repos

| Requerimiento | Documento | Estado |
|---|---|---|
| Multi-proyecto (M0 a M6): acceso por proyecto, miembros, clonado | [`../fases/multi-proyecto/README.md`](../fases/multi-proyecto/README.md) | Código terminado; falta la prueba manual con el usuario |
| Perfiles de suscripción de IA por proyecto | [`../fases/multi-proyecto/M4-perfiles-ia.md`](../fases/multi-proyecto/M4-perfiles-ia.md), [`../guias/perfiles-ia.md`](../guias/perfiles-ia.md) | Código terminado; falta prueba real |
| Varios repos por proyecto y carpeta de referencia (R1 a R3) | [`../fases/multi-repo/README.md`](../fases/multi-repo/README.md) | Código terminado; falta prueba con repos reales |
| Estado de los límites de las cuentas de IA en el panel | [`../fases/uso-cuentas-ia.md`](../fases/uso-cuentas-ia.md) | Hecho; falta verlo con una ejecución real |
| Restablecer la contraseña de un usuario | [restablecer-contrasena.md](restablecer-contrasena.md) | Terminado |

## Seguridad, calidad e infraestructura

| Requerimiento | Documento | Estado |
|---|---|---|
| Revisión OWASP Top 10:2025 y fase S1 | [`../revisiones/seguridad-owasp-2026-12.md`](../revisiones/seguridad-owasp-2026-12.md) | S1 hecha; S2 a S7 pendientes |
| Revisión de secretos en el repo, cuentas de IA y AWS | [`../revisiones/secretos-2026-12-21.md`](../revisiones/secretos-2026-12-21.md) | Hecha (21 dic 2026); tres acciones pendientes del usuario |
| code-mill en SonarQube y cobertura | [sonarqube-y-cobertura.md](sonarqube-y-cobertura.md) | En ceros al 12 dic 2026 |
| Runner en un EC2 Mac (mac-runner) | [`../infra/mac-runner-prerequisitos.md`](../infra/mac-runner-prerequisitos.md) | NO-GO: faltan la excepción a la SCP y la red con NAT |
| Documentación ordenada, un documento por requerimiento y contexto protegido | [documentacion-y-contexto.md](documentacion-y-contexto.md) | Hecho (21 dic 2026) |

## Cambios menores sin documento propio

Correcciones que no son un requerimiento; quedan en el historial de git y, si dejaron una regla, en `CLAUDE.md`.

- `4fbafe9` (13 dic 2026): el runner acepta el código de salida 1 de `sbx` 0.55 al comprobar la política de red.
- `b3b7fbc` (4 dic 2026): ajustes tras las pruebas de la 0.1; descritos en [`../fases/README.md`](../fases/README.md).

## Plantilla

Para un requerimiento que no se construye por fases. Corto: lo que no se pueda confirmar en el código se marca «por confirmar», no se inventa.

```markdown
# <Nombre del requerimiento>

- **Pedido:** <fecha y quién>. **Estado:** <hecho, en curso, pendiente> (<fecha>).
- **Commits:** <hash corto>.

## Qué se pidió
## Qué se hizo
## Dónde vive
## Reglas que no se rompen
## Qué falta
```
