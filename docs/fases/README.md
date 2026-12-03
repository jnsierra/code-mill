# Fases de desarrollo

Se trabaja una fase por sesión, en orden. Cada archivo tiene el mismo formato: objetivo, requisitos previos, tareas, fuera de alcance, criterio de terminado, cómo verificar y notas de cierre.

Al cerrar una fase: llena sus "Notas de cierre" y cambia su estado en esta tabla.

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| 0 | [00-descubrimiento.md](00-descubrimiento.md) | Configuración de Slack registrada y `sbx` validado a mano | Terminada |
| 1 | [01-esqueleto-docker.md](01-esqueleto-docker.md) | Monorepo y `docker compose up` con `/health` | Terminada |
| 2 | [02-base-de-datos.md](02-base-de-datos.md) | Esquema, migraciones y datos iniciales | Terminada |
| 3 | [03-autenticacion-panel.md](03-autenticacion-panel.md) | Inicio de sesión, roles y cascarón del panel | Terminada |
| 4 | [04-proyectos-skills.md](04-proyectos-skills.md) | Administración de proyectos y skills | Terminada |
| 5 | [05-agentes.md](05-agentes.md) | Administración de agentes y secretos | Pendiente |
| 6 | [06-runner-cola.md](06-runner-cola.md) | Runner y cola con sandbox falso | Pendiente |
| 7 | [07-sandbox-motores.md](07-sandbox-motores.md) | Ejecuciones reales con Claude Code y Codex | Pendiente |
| 8 | [08-ejecuciones-panel.md](08-ejecuciones-panel.md) | Lanzar, ver en vivo y cancelar desde el panel | Pendiente |
| 9 | [09-slack.md](09-slack.md) | Lanzar desde Slack con la app existente | Pendiente |
| 10 | [10-segundo-agente.md](10-segundo-agente.md) | `agente-question` y `agente-fabric` separados | Pendiente |
| 11 | [11-linux-aws.md](11-linux-aws.md) | Despliegue en el Linux de destino | Pendiente |

Después de la fase 11 se definen, cada uno como fase nueva, el comportamiento de `agente-question` (investigación y pruebas e2e con video) y de `agente-fabric` (ciclo de desarrollo hasta pull request).
