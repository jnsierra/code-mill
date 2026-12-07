# APIs externas y parámetros por agente

Trabajo añadido, fuera de la numeración.

**Estado: pendiente.** Plan aprobado el 7 dic 2026; no se ha programado nada.

## Objetivo

`agente-refinador` ya lee Figma, pero con un secreto puesto a mano en `sbx` (global, invisible
desde el panel) y con el sitio de Jira escrito dentro del rol. Se quiere configurar ambas cosas
desde el panel.

## Requisitos previos

[MCP por agente](mcp-agentes.md), cuyo recorrido se repite para los campos nuevos.

## Diseño

Dos campos nuevos en la versión de un agente (`agent_versions`, migración `0015`):

- **`external_apis`**: `{ name, host, header, secretId, env }`. Host exacto (sin comodín ni
  puerto), nunca el de un motor; `env` en mayúsculas y fuera de una lista reservada (`PATH`,
  `HOME`, `ANTHROPIC_*`, `OPENAI_*`, `GIT_*`, proxies); encabezado validado como en
  `core/src/mcp.ts`. Topes: 5 por agente.
- **`parameters`**: pares `{ clave: valor }` no secretos (`sitio_jira`…). Topes de cantidad y
  largo, una línea cada uno.

**Skill que la usa (decidido el 7 dic 2026).** Cada API lleva además `skillId`, una skill asignada
en la misma versión (si se quita, no deja guardar). Se repite en comparación, restaurar, vista
previa y diff; no viaja al runner. Es informativa: no restringe quién usa la API durante la
ejecución, y el panel lo dice. En el panel las APIs van en su pestaña **APIs**, junto a la de
**MCP** (ya hecha), sobre el mismo borrador (`VersionEditor`); los parámetros, en Configuración.

**El token nunca entra al sandbox.** En cada ejecución el runner:
1. Genera un marcador aleatorio.
2. `sbx secret set-custom --sandbox <cm-…> --host --header --placeholder <marcador>
   --value-stdin`.
3. Pasa `ENV=<marcador>` al motor con `sbx exec -e`.
4. Al terminar, pase lo que pase, `sbx secret rm --placeholder <marcador>`.

El valor viaja como en MCP: `claimRun` lo descifra, solo al runner autenticado; nunca en un
argumento, evento o registro. `createRun` responde 409 si el host no está en la red del proyecto
(los hosts de descarga, como el S3 de Figma, se agregan en el proyecto como hoy).

Los parámetros los agrega `buildRunPrompt` en un bloque "Parámetros del agente", después del rol
y antes del pedido (el rol sigue primero y el pedido al final). Las skills los citan por nombre.
Funciona con Claude y Codex.

## Tareas

0. **Prueba de viabilidad (antes de programar).** Con `sbx` a mano y un token de prueba:
   - ¿se puede registrar el secreto para un sandbox, antes o después de crearlo?
   - ¿el proxy sustituye un marcador pasado por `sbx exec -e`?
   - ¿otro sandbox queda sin él? ¿qué pasa si hay además un secreto global para el mismo host?
   - ¿`sbx rm` borra los secretos del sandbox o hay que borrarlos aparte?
   Si falla, parar y replantear (no meter el token en el sandbox sin decidirlo).
1. `core`: esquemas (`external-apis.ts`, `parameters`), campos en `api.ts`, `entities.ts` y
   `runner-protocol.ts`; bloque de parámetros en `prompt.ts`.
2. `db`: columnas y migración.
3. `server`: lo mismo que se hizo con MCP: `insertAgentVersion`, `fingerprint`/
   `sameAgentVersion` (normalizando el `jsonb`), restaurar, vista previa, auditoría (solo
   nombres), `usedBy` y bloqueo al borrar un secreto, red en `createRun`, valores en `claimRun`,
   versiones de pasos de un flujo.
4. `sandbox`: `spawnProcess` admite entrada estándar; `SandboxDriver` gana registrar y borrar
   un secreto, y `exec` acepta variables; `FakeSandboxDriver` igual.
5. `runner` (`job.ts`): registrar antes del motor, borrar en la misma limpieza que elimina el
   sandbox (antes de informar el final) y barrer al arrancar los que dejó un runner muerto.
6. `web`: editor en la versión del agente, vista previa y diff; claro y oscuro.
7. Documentación: `arquitectura.md` (regla 5), `CLAUDE.md`, `proyectos-con-agentes.md`.
8. Migrar el refinador: API `figma` y parámetro `sitio_jira`; quitar el sitio del rol y de las
   skills; borrar el secreto global de `sbx`.

## Fuera de alcance

Pasar APIs externas a los agentes del proyecto como MCP; parámetros por proyecto o por canal;
parámetros editables desde Slack; comodines de host; refrescar tokens OAuth; escritura en Jira
del refinador (sigue su propio pendiente).

## Riesgos

- `set-custom` es experimental en `sbx`: una versión nueva puede romperlo.
- El agente no ve el token, pero puede **usarlo** contra ese host con cualquier método: el
  límite son los alcances del token.
- El valor queda en el almacén de `sbx` del host mientras dura la ejecución.

## Criterio de terminado

- Un agente sin APIs ni parámetros produce el mismo comando y el mismo prompt que hoy.
- Con una API: el sandbox solo ve el marcador, la llamada autentica, y no queda secreto en
  `sbx secret ls` al terminar, fallar o cancelar.
- El valor no sale por la API del panel, eventos, artefactos ni registros (`secrets.test.ts`).
- El refinador lee Figma sin el secreto global.
- `pnpm typecheck`, `pnpm lint`, `pnpm test` y `pnpm test:sbx` pasan.

## Cómo verificar

Pruebas por capa con `FakeSandboxDriver` (incluido que el secreto se borra en cada final), y una
manual con `sbx`: el hilo de DA-62 leyendo Figma, cancelar mientras se prepara el sandbox, y
`sbx secret ls` limpio después.

## Notas de cierre

Pendiente.
