# Documentación ordenada y contexto protegido

- **Pedido:** 21 dic 2026. **Estado:** hecho (21 dic 2026).
- **Commits:** sin commit todavía.

## Qué se pidió

1. Ordenar en una carpeta todo el contexto del proyecto.
2. Que cada requerimiento tenga un documento que lo describa, para tener el contexto claro al hacer algo nuevo o responder una pregunta.
3. Que al final de cada cambio se actualice la documentación, forzado por un hook.
4. Quitar el id de la cuenta de AWS de los documentos y dejarlo en un `.env` que solo se abra con autorización.
5. Revisar el código buscando tokens o datos que afecten las cuentas de IA o la seguridad de AWS.

## Qué se hizo

- **Estructura de `docs/`**, con [`../README.md`](../README.md) como entrada: `requerimientos/` (catálogo y documentos sueltos), `fases/` (sin mover), `guias/`, `revisiones/` e `infra/`. Se movieron las cinco guías, la revisión OWASP y los prerrequisitos del mac-runner, y se corrigieron todas las referencias (`CLAUDE.md`, `.env.example`, `apps/runner/src/engine-profiles.ts`, `arquitectura.md`, las fases y las skills locales).
- **Catálogo** en [`README.md`](README.md): cada requerimiento del historial de git con su documento. Faltaban cinco y se escribieron a partir del código: conversación con un flujo en Slack, restablecer contraseña, cuenta de git, SonarQube y sistema visual.
- **Hook de documentación** (`.claude/hooks/docs-al-dia.sh`, evento `Stop`): si hay cambios sin commit en `apps/`, `packages/`, `seeds/`, `Dockerfile`, `docker-compose.yml` o `.env.example` (sin contar archivos de prueba) y ninguno en `docs/` ni en `CLAUDE.md`, no deja terminar y pide actualizar la documentación. Avisa una vez por parada.
- **`.env.aws`** en la raíz: 17 identificadores de la cuenta y la red, 0600 y sin versionar (lo cubre `.env.*` del `.gitignore`). El documento de infraestructura cita `${AWS_…}`.
- **Hook de protección** (`.claude/hooks/proteger-env-aws.sh`, evento `PreToolUse`): cualquier uso de `Read`, `Bash`, `Grep`, `Glob`, `Edit` o `Write` que nombre `.env.aws` pide la autorización de la persona.
- **Revisión de secretos**: [`../revisiones/secretos-2026-12-21.md`](../revisiones/secretos-2026-12-21.md). Sin tokens reales en el repo ni en el historial; `.env` pasó de 0644 a 0600.

## Dónde vive

| Pieza | Archivo |
|---|---|
| Entrada y reglas de la carpeta | `docs/README.md` |
| Catálogo y plantilla | `docs/requerimientos/README.md` |
| Hooks | `.claude/hooks/`, registrados en `.claude/settings.json` |
| Regla para quien trabaje en el repo | sección «Documentación» de `CLAUDE.md` |
| Identificadores de AWS | `.env.aws` |

## Reglas que no se rompen

- Un requerimiento nuevo empieza por su documento y su fila en el catálogo.
- Ningún documento lleva credenciales, ids de cuenta ni ids de recursos de red.
- `docs/arquitectura.md` y `docs/fases/` no se mueven: los citan `CLAUDE.md`, las skills y los seeds.

## Qué falta

- `.claude/` está excluida de git en este equipo (`.git/info/exclude`): **los dos hooks solo existen aquí**. Para que valgan en otro clon hay que versionar `.claude/settings.json` y `.claude/hooks/`.
- El hook de protección mira si el pedido nombra `.env.aws`; una orden que lo lea sin nombrarlo (`cat .env.*`) no lo dispara. Es una barrera contra el descuido, no contra un intento deliberado; la protección real es el permiso 0600 y que no se versiona.
- Los hooks se cargan al abrir la sesión: en la sesión en que se crearon hay que abrir `/hooks` una vez o reiniciar.
- Las acciones pendientes de la revisión de secretos.
