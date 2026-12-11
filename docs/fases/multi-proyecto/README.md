# Multi-proyecto

Cada proyecto (`projects`, un repo) pasa a ser un espacio independiente: agentes, skills, flujos, secretos, ejecuciones, Slack, auditoría y la suscripción de IA (Claude y Codex). En el panel, un selector de proyectos arriba muestra solo los asignados a la persona.

Plan completo y razones: `/Users/jesussierra/.claude/plans/ayudame-con-lo-siguiente-silly-orbit.md`.

## Decisiones tomadas (11 dic 2026)

1. **Proyecto = el `projects` actual** (un repo). No hay un nivel "workspace".
2. **Membresía con rol por proyecto** (`project_members`: lector, operador, admin) y un rol global `superadmin` que crea proyectos y usuarios.
3. **Suscripción de IA por perfiles en el host del runner**, elegidos por proyecto (patrón `git_account`): el proyecto guarda solo el nombre del perfil; la credencial vive en un archivo del host y se registra con `sbx secret set … --sandbox` en cada ejecución. Nada de credenciales en la base.
4. **Migración**: todo lo existente pasa a un proyecto elegido; los demás nacen vacíos.
5. **Confirmado al entrar en la M2**: runners y ajustes de concurrencia/pausa siguen globales, y la API acotada va bajo `/api/p/:projectId/...`. **Confirmado al entrar en la M5**: el panel bajo `/p/:projectId/...`, con las pantallas globales (proyectos, usuarios, runners, ajustes) fuera de ese prefijo.

## Reglas que valen en todas las fases

- Una sola fase por sesión. Al terminar: criterio de terminado, "Notas de cierre" y el estado en la tabla de abajo.
- Cada fase deja `pnpm lint`, `pnpm typecheck` y `pnpm test` en verde y el sistema funcionando con un solo proyecto.
- **No tocar el login global de `sbx`** (secretos `anthropic` y `openai` con OAuth). Ver M0.
- Si una fase choca con una regla de `CLAUDE.md`, no la relajes en silencio: dilo y propón cómo queda.

## Fases

| Fase | Archivo | Entrega | Requiere | Estado |
|---|---|---|---|---|
| M0 | [M0-viabilidad.md](M0-viabilidad.md) | Spike: qué credencial sirve por motor y por proyecto con `sbx` | — | **Terminada** (11 dic) |
| M1 | [M1-modelo-datos.md](M1-modelo-datos.md) | Esquema, migración con backfill y esquemas Zod | — | **Terminada** (11 dic); 0018 aplicada a la base real, `agente-fabric` con la opción 1 |
| M2 | [M2-acceso-api.md](M2-acceso-api.md) | Control de acceso por proyecto y API bajo `/api/p/:projectId` | M1 | **Terminada** (11 dic); migración 0019 (quita `users.role`) sin aplicar a la base real; el panel trabaja con un solo proyecto hasta la M5 |
| M3 | [M3-servicios-slack.md](M3-servicios-slack.md) | Ejecuciones, flujos y Slack con alcance de proyecto | M2 | **Terminada** (11 dic); sin migración; al arrancar el servidor de esta rama, cada proyecto activo recibe sus agentes de sistema; canales y usuarios de Slack pasan al admin del proyecto |
| M4 | [M4-perfiles-ia.md](M4-perfiles-ia.md) | Perfiles de suscripción de IA en el runner | M0, M1 | **Código terminado, falta prueba real** (11 dic); sin migración; pendiente con el usuario: `pnpm test:sbx`, dos credenciales distintas, `claude setup-token`, API key de OpenAI y refresco de una fuente `command` |
| M5 | [M5-panel.md](M5-panel.md) | Selector de proyecto y vistas por proyecto | M2, M3 | **Terminada; falta revisar en navegador los dos temas** (11 dic); sin migración ni cambios en el servidor; desde la M6 el servidor arma los enlaces de Slack con el proyecto y el panel redirige solo los de mensajes viejos |
| M6 | [M6-miembros-cierre.md](M6-miembros-cierre.md) | Miembros, clonado entre proyectos, prueba manual y documentación | M3, M4, M5 | **Código terminado, falta prueba real** (11 dic); sin migración; hechos: miembros por correo, clonado, enlaces de Slack con proyecto, aviso de tokens de Slack repetidos, agentes de sistema al reactivar un proyecto y la documentación; pendiente con el usuario: toda la prueba manual (lista en su archivo) |

Orden: M0 y M1 pueden ir en paralelo; M4 puede correr junto a M2 y M3.

## Estado del conjunto (11 dic 2026)

Todo el código está en la rama `multi-proyecto`, con `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` en verde. **El trabajo no está cerrado**: nada de la rama corrió todavía contra la base real ni con un runner, `sbx` o Slack de verdad, y el panel no se abrió en un navegador.

- La base real está en la migración 0018. La 0019 (borra `users.role`, sin vuelta) se aplica sola al arrancar el servidor de esta rama: antes, un volcado.
- El contenedor `app` sigue con la imagen anterior a la 0018: hay que reconstruirlo. Al arrancar, además, crea en cada proyecto activo sus agentes de sistema.
- La lista completa de lo que falta hacer con el usuario (prueba manual con dos proyectos y lo heredado de M1 a M5) y la de pendientes para después están en [M6-miembros-cierre.md](M6-miembros-cierre.md).
