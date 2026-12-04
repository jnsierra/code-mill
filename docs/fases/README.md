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
| 12 | [12-branches-push.md](12-branches-push.md) | Branch por requerimiento y push del runner con sus dos barreras | Terminada, falta prueba manual |
| 13 | [13-agentes-del-proyecto.md](13-agentes-del-proyecto.md) | Agente padre que invoca agentes y skills del proyecto | Terminada, falta prueba manual |
| 14 | [14-flujos-datos.md](14-flujos-datos.md) | Flujos versionados, validación y editor JSON provisional | Terminada, falta prueba manual |
| 15 | [15-motor-flujos.md](15-motor-flujos.md) | Motor con pasos Agente y Condición, salida estructurada y vista en el panel | Terminada, falta prueba manual |
| 16 | [16-flujos-slack.md](16-flujos-slack.md) | Flujos desde Slack y Entrega de texto y de branch | Terminada, falta prueba manual |
| 17 | [17-pregunta.md](17-pregunta.md) | Pregunta con botones | Terminada, falta prueba manual |
| 18 | [18-revision.md](18-revision.md) | Revisión con vueltas y máximo | Terminada, falta prueba manual |
| 19 | [19-entrega-archivos.md](19-entrega-archivos.md) | Archivos entre pasos y Entrega de archivos al hilo | Terminada, falta prueba manual |
| 20 | [20-grabacion-base.md](20-grabacion-base.md) | Grabación en el host sobre el branch base | Pendiente |
| 21 | [21-grabacion-branch.md](21-grabacion-branch.md) | Grabación del branch escrito por el agente | Pendiente |
| 22 | [22-disenador-formulario.md](22-disenador-formulario.md) | Editor por formulario con validación y vista previa | Pendiente |
| 23 | [23-vista-grafico.md](23-vista-grafico.md) | Vista de gráfico, también de una ejecución en curso | Pendiente |
| 24 | [24-flujos-reales.md](24-flujos-reales.md) | Los flujos de Ayuda y de Desarrollo, de punta a punta | Pendiente |

Las fases 17, 20, 21 y 24 necesitan a la persona dueña del Slack y del Mac: no se pueden cerrar solo con pruebas automáticas. La 18 pide además una prueba real con dos agentes, y la 19, subir archivos reales a un hilo.

## Aplazada

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| 11 | [11-linux-aws.md](11-linux-aws.md) | Despliegue en el Linux de destino | Aplazada, fuera de la 0.1 |

## Después de la 0.1

Arrastrar y conectar en el lienzo del diseñador, MCP (Figma, Jira) dentro del sandbox, pull requests y la fase 11.
