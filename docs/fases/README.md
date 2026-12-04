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
| 20 | [20-grabacion-base.md](20-grabacion-base.md) | Grabación en el host sobre el branch base | Pendiente |
| 21 | [21-grabacion-branch.md](21-grabacion-branch.md) | Grabación del branch escrito por el agente | Pendiente |
| 22 | [22-disenador-formulario.md](22-disenador-formulario.md) | Editor por formulario con validación y vista previa | Pendiente |
| 23 | [23-vista-grafico.md](23-vista-grafico.md) | Vista de gráfico, también de una ejecución en curso | Pendiente |
| 24 | [24-flujos-reales.md](24-flujos-reales.md) | Los flujos de Ayuda y de Desarrollo, de punta a punta | Pendiente |

### Pruebas manuales del 4 dic 2026

Se probaron las fases 12 a 19 con el Slack real, `sbx` y un repo propio de GitHub, en tres pruebas: un flujo completo con el runner falso (Agente, Pregunta, Condición, Entrega de texto y de archivos); un flujo que escribe con motores reales (autor, Revisión con dos vueltas y Entrega de branch); y rechazos y cortes (push rechazado por prefijo de commit, cancelar mientras el sandbox se prepara y reiniciar `app` a mitad de un paso). Lo que se probó y lo que no está al final de las "Notas de cierre" de cada fase.

Quedan con prueba manual pendiente la 13 (los agentes padre sobre el proyecto de referencia) y la 14 (recorrer el editor y el historial en el panel: el flujo de las pruebas se creó por la API).

Pendientes que dejaron las pruebas, ninguno bloquea la fase 20:

- **Decisión de seguridad:** Claude Code conserva en el sandbox herramientas propias que actúan con la cuenta del host (`WebSearch`, `RemoteTrigger`, `CronCreate`…). Está en "Riesgos conocidos" de `../arquitectura.md`.
- **Decisión:** el autor de los commits es `agent <agent@cm-….docker.internal>`, el usuario interno del sandbox.
- **Decisión:** los workflows del proyecto de referencia corren con un push a cualquier branch que no sea `main`; un `code-mill/<id>` los dispararía.
- Terminado un flujo, una respuesta sin mención en el hilo lanza otro flujo (decisión 1 de la fase 16).
- El panel muestra el identificador de Slack (`U0…`) de quien respondió una pregunta, no su nombre.
- La vista de un flujo muestra "Branch del requerimiento" aunque ningún paso escriba y el branch no exista.
- Si Slack tarda más de 15 s en mostrar el mensaje de archivos, el final puede salir antes y no queda aviso en el log.
- El revisor de un flujo real debe comprobar el pedido: en las pruebas, un flujo terminó "aprobado" sin hacer lo pedido porque el revisor de prueba solo miraba una formalidad.

Las fases 17, 20, 21 y 24 necesitan a la persona dueña del Slack y del Mac: no se pueden cerrar solo con pruebas automáticas. La 18 pide además una prueba real con dos agentes, y la 19, subir archivos reales a un hilo.

## Aplazada

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| 11 | [11-linux-aws.md](11-linux-aws.md) | Despliegue en el Linux de destino | Aplazada, fuera de la 0.1 |

## Después de la 0.1

Arrastrar y conectar en el lienzo del diseñador, MCP (Figma, Jira) dentro del sandbox, pull requests y la fase 11.
