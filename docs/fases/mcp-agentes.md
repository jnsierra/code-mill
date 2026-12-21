# MCP por agente

Trabajo añadido, fuera de la numeración (fase B de dos; la A es [mejora-skills.md](mejora-skills.md)).

**Estado: cerrada (7 dic 2026).** Para saber cómo funciona hoy, ve a [Notas de cierre](#notas-de-cierre); lo anterior es el plan original.

## Objetivo

Que cada versión de un agente declare servidores MCP **remotos** (http o sse) y que el motor los use dentro del sandbox, sin romper el cierre por defecto: un agente sin MCP sigue arrancando con `--strict-mcp-config` y sin ningún servidor.

## Decisiones (tomadas con la persona dueña del proyecto)

- Solo servidores remotos `http` y `sse`. Nada de `stdio` (la imagen del sandbox no trae Node y sería ejecución arbitraria con permisos omitidos).
- Solo Claude en esta entrega. Codex no tiene `--strict` y su sintaxis de headers no está verificada: guardar un MCP en un agente Codex responde 400.
- **Excepción acotada a la regla 5:** un MCP con token lo necesita el motor, dentro del sandbox. El valor se guarda cifrado como cualquier secreto; la API y el panel solo ven la referencia (`secretId`). El servidor lo descifra al reclamar el trabajo y viaja únicamente al runner autenticado, que lo escribe en un archivo del sandbox (`SANDBOX_MCP_CONFIG_PATH`, modo 0600) y no en la línea de comandos. Un motor con permisos omitidos puede leerlo: recomendar tokens de mínimo alcance.
- El host de cada MCP debe estar en la lista de red del **proyecto**: se comprueba al crear la ejecución (409 con el host que falta). No se amplía la red en silencio.
- Claude, con permisos omitidos, no tiene lista de permitidas; lo que sí se puede es bloquear: `blockedTools` por servidor se traduce a `mcp__<servidor>__<herramienta>` dentro de `--disallowedTools`.

## Tareas

1. `core/src/mcp.ts` (esquema, topes, host permitido, canonicalización), campo `mcpServers` en `agent_versions` (migración `0014_mcp_agentes`) y en los esquemas de la API.
2. Servidor: `insertAgentVersion`, `sameAgentVersion`/`fingerprint`, restaurar, vista previa, auditoría (solo nombres), `usedBy` y borrado de secretos, comprobación de red en `createRun`, secretos resueltos en `claimRun`.
3. Protocolo del runner: `mcpServers` ya resueltos en el trabajo.
4. Motores: `--mcp-config=<archivo>` junto a `--strict-mcp-config`; bloqueos `mcp__…` en `--disallowedTools`.
5. Runner: revalida, escribe el archivo con permisos 0600, lo copia al sandbox y no lo registra.
6. Panel: editor en la versión del agente, vista previa y diff.
7. Documentación: `arquitectura.md` (reglas 5 y 9, adaptadores), `docs/guias/proyectos-con-agentes.md`, `CLAUDE.md`.

## Fuera de alcance

`stdio`, Codex, un proxy en el host que inyecte los headers, ampliar la lista de red del proyecto desde el agente, redactar los resultados de herramientas MCP en `run_events` (quedan visibles en el panel).

## Criterio de terminado

- Un agente sin MCP produce exactamente el comando de antes y `pnpm test:sbx` sigue exigiendo `mcpServers` vacío.
- Un agente con MCP lo recibe solo si el host está permitido; el valor del secreto no sale por ninguna ruta del panel ni queda en un evento, artefacto o línea de comandos.
- `pnpm typecheck`, `pnpm lint` y `pnpm test` pasan.

## Cómo verificar

Pruebas automáticas de cada capa. Manual (necesita `sbx` y gasta tokens): un agente con un MCP remoto de prueba y `pnpm test:sbx` ampliado.

## Notas de cierre

### Cómo funciona

Recorrido de un servidor MCP, de la base al motor:

1. **Dato.** `agent_versions.mcp_servers` (migración `0014_mcp_agentes`): `name`, `type` (`http`|`sse`), `kind` (`generic`|`atlassian`), `url` (https, sin `?` ni `#`), `headers` (`name`, `secretId`, `prefix`) y `blockedTools`. Nunca valores. Esquema en `packages/core/src/mcp.ts`.
2. **Guardar.** Solo con el motor Claude (Codex: 400). Con `kind: atlassian`: host `mcp.atlassian.com`, `Authorization` con secreto y prefijo `Basic ` o `Bearer `. Un secreto usado por la versión vigente de un agente no se puede borrar.
3. **Crear la ejecución.** `createRun` responde 409 si el host no está en la lista de red del proyecto.
4. **Reclamar.** `resolveMcpServers` descifra los secretos; solo viajan al runner autenticado. Si falta uno, la ejecución pasa a `failed`. El runner no recibe `kind`.
5. **Runner** (`apps/runner/src/job.ts`). Escribe `mcp.json` 0600, lo copia al sandbox y le da la propiedad al usuario `agent` (`SandboxDriver.giveToAgent`). Sin ese paso el motor falla con `EACCES`, porque `sbx cp` conserva el dueño del host.
6. **Motor.** `--strict-mcp-config` siempre, `--mcp-config=<archivo>`, y los bloqueos como `mcp__<servidor>__<herramienta>` en `--disallowedTools`. No hay lista de permitidas.

**Probar conexión** (`POST /api/mcp/check`, solo `admin` y solo Atlassian; `apps/server/src/mcp/check.ts`): `initialize`, `tools/list` y la lectura `getAccessibleAtlassianResources`. Estados: `ok`, `unauthorized`, `forbidden`, `cannot_read`, `unreachable`, `bad_response`. No bloquea el guardado.

### Configurar Jira (Atlassian)

1. En Atlassian: **Crear token de API con alcances**, aplicación **Atlassian MCP** (ni "Legacy" ni "Jira"), solo alcances de lectura y con vencimiento. Un admin de la organización debe permitir la autenticación por API token.
2. En el agente (motor Claude): agregar servidor, tipo "Atlassian (Jira)", URL `https://mcp.atlassian.com/v2/mcp`.
3. En "Crear o actualizar el secreto con tu correo y tu API token": correo y token tal como vienen (el panel arma el base64).
4. "Probar conexión" y bloquear las herramientas de escritura pulsándolas.
5. En el proyecto: agregar `mcp.atlassian.com` a la lista de red.
6. En el pedido, dar el sitio (`<sitio>.atlassian.net`) y la clave del ticket.

Al vencer el token, se reemplaza el valor del secreto desde el mismo formulario.

### Decisiones y hallazgos

- Un argumento se ve en la lista de procesos del host: por eso el valor va en un archivo.
- Postgres reordena las claves de un `jsonb`: la huella de la versión pasa por `mcpServersSchema`, y las filas sin `kind` se leen como `generic`.
- Un valor de secreto que no sirva como encabezado hace fallar esa ejecución con el motivo, sin el valor.
- El 409 por el host que falta también llega a los pasos de un flujo y a Slack.
- Un API token clásico lista herramientas, pero la lectura de sitios responde 401 "missing the scope claim". No se comprobó si con él se puede leer un ticket dando el `cloudId`.

### Probado (7 dic 2026)

- Claude real en `sbx` contra Atlassian por `http`: cargó solo `jira`, no vio las 9 herramientas bloqueadas y leyó un ticket con `getJiraIssue`.
- Archivo `600 agent`; la credencial no apareció en procesos del host, eventos, logs, artefactos ni carpeta del runner.
- Sin MCP: `mcpServers` vacío. Codex con MCP: 400. Borrar secreto en uso: 409. Restaurar conserva los servidores.
- `pnpm test:sbx` 13/13, con un caso MCP contra un host que no responde (no cubre llamadas a herramientas).
- Editor del panel en claro y oscuro.

### Sin probar y fuera de lo hecho

Transporte `sse`; una herramienta con guion contra un servidor real; intentar llamar una herramienta bloqueada; `cannot_read` contra Atlassian real (solo simulado); diff de versiones y vista previa en pantalla; Codex con MCP (sin implementar).

### Escritura en Jira (7 dic 2026, flujo de desarrollo)

El [flujo de desarrollo](flujo-desarrollo-jira.md) necesita escribir en Jira (subtareas, estados, comentarios), así que la recomendación de "solo alcances de lectura" no vale para sus agentes de traza. Cómo queda acotado:

- "Probar conexión" da hoy 26 herramientas. Las que escriben son `createJiraIssue`, `editJiraIssue`, `transitionJiraIssue`, `addOrEditJiraIssueComment`, `executeWrite` (operaciones genéricas, entre ellas subir adjuntos) y `executeDestructive`, más `createConfluenceContent`, `updateConfluenceContent` y `addGraphContext`.
- Bloquear por nombre no basta: lo que acota de verdad son los alcances del token y en qué sandbox vive. Por eso solo los agentes `dev-jira-*` (pasos cortos, de solo lectura del repo) llevan el servidor con escritura, con `editJiraIssue`, `executeWrite`, `executeDestructive` y lo de Confluence bloqueados; quien lee el caso (`dev-caso`) lleva todas las de escritura bloqueadas; quienes programan y revisan no llevan el servidor.
- El servidor se llama `atlassian` para que el agente `jira-gestor` del proyecto reciba sus herramientas (`mcp__atlassian__*`) y el hook del proyecto, que solo deja escribir a ese agente, se aplique. Probado: crear una subtarea, pasarla a "En curso", comentarla y pasarla a "Listo".
- Pendiente del usuario: usar para `dev-caso` un segundo token solo de lectura. Hoy comparte el secreto `jira-mcp-token`, que escribe.
