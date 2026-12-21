# APIs externas y parámetros por agente

Trabajo añadido, fuera de la numeración.

**Estado: terminado (7 dic 2026).** Programado, probado con `sbx` y los dos motores, y el refinador migrado. Ver Notas de cierre.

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
7. Documentación: `arquitectura.md` (regla 5), `CLAUDE.md`, `docs/guias/proyectos-con-agentes.md`.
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
- Una API cuyo host sea el del repositorio del proyecto (GitHub, por ejemplo) daría al agente un
  token con el que subir cambios sin pasar por las dos barreras del push (regla 11). El panel no
  lo impide: no declares como API externa el host de git del proyecto.
- `pnpm test:sbx` depende ahora de que `postman-echo.com` responda.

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

**Tarea 0 (viabilidad), con `sbx` 0.55 y valores de prueba contra un servicio de eco:**

- Un secreto se puede registrar para un sandbox antes o después de crearlo, y el proxy sustituye
  un marcador pasado con `sbx exec -e`. Otro sandbox no lo tiene: su petición sale con el
  marcador.
- Un secreto global para el mismo host no estorba: cada marcador se sustituye por su valor. Y si
  el global ya pone la misma variable, gana la de `exec -e`.
- `sbx rm` borra los secretos de un sandbox **que existe**. Uno registrado para un sandbox que no
  llegó a crearse se queda: por eso el runner registra después de crear y borra explícitamente.
- `sbx secret rm --placeholder` necesita `--sandbox` para uno con alcance, y sale 0 aunque no
  exista. `sbx secret ls --json` da `custom_secrets[].scope` y `.placeholder`; los globales
  salen con el alcance `global`.
- El valor debe tener 8 caracteres o más. El proxy quita el valor de una respuesta que lo repita.
- `sbx secret ls` muestra el principio y el final del valor: su salida no se copia a ningún lado.

**Desvíos del plan:**

- `external_apis` no lleva prefijo: el proxy cambia el marcador dentro del encabezado, así que un
  `Bearer ` lo escribe la skill delante de la variable.
- `parameters` es una lista `{ name, value }` ordenada por nombre, no un objeto: se compara igual
  aunque Postgres reordene un `jsonb`.
- No se usa `--env` de `sbx secret set-custom` (pondría la variable en todo el sandbox): la
  variable va solo al comando del motor.
- El marcador lleva el prefijo `cm-api-`. El barrido al arrancar no depende de él: borra todo
  secreto con alcance de un sandbox `cm-…`.
- `mcpSecretUsage` pasó a llamarse `versionSecretUsage` (cuenta MCP y APIs).
- La skill que usa una API no se puede borrar: ya lo impedía estar asignada al agente.

**Probado:** `pnpm typecheck`, `pnpm lint`, `pnpm test`; y con `sbx` real (`pnpm test:sbx`, 16
pruebas), Claude y Codex llaman a un servicio de eco que solo responde 200 con la credencial:
responde 200, el motor solo ve el marcador (`cm-api-…`), el valor no sale en eventos ni artefactos
y no queda secreto ni sandbox. Codex no filtra una variable que se llame `…_TOKEN`. También con
`sbx` real: cancelar mientras el sandbox se prepara no deja secreto, y el de un sandbox que no
llegó a existir se lista y se borra sin tocar el global.

**Tarea 8, hecha el 7 dic 2026.** `agente-refinador` v4: API `figma` (`api.figma.com`,
`X-Figma-Token`, `FIGMA_TOKEN`, secreto `figma-token` del panel, skill `leer-figma`) y parámetro
`sitio_jira`; el rol cita el parámetro en vez de llevar el sitio escrito (las skills no lo
mencionaban). Dos ejecuciones reales sobre DA-62 desde el panel, con runner `sbx` y Claude: la
segunda, ya borrado el secreto global de `sbx`, llamó a Jira con el sitio del parámetro, leyó las
dos pantallas de Figma y terminó sin dejar sandbox ni secreto; ni el marcador ni el token salen en
los eventos. Las versiones v1 a v3 del agente ya no leen Figma (dependían del secreto global).

**Sin probar:** el recorrido en el panel en un navegador (crear la API, guardar, vista previa y
diff, en los dos temas; la v4 se guardó por la API); cancelar desde el panel con el runner y el
plano de control reales; reiniciar `app` a mitad de una ejecución con API; y una mención desde
Slack con la v4 (las pruebas se lanzaron desde el panel).
