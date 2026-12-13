# Revisión de arquitectura y seguridad (OWASP Top 10:2025), 12 dic 2026

La fase S1 ya está hecha, salvo dos pasos que esperan tu confirmación: borrar la caché de build de Docker y mover el volcado de `data/`.

- **Qué se revisó:** el árbol de trabajo de la rama `multi-proyecto`, con sus cambios sin commit. Lectura de código, sin pruebas dinámicas.
- **Qué no se revisó a fondo:** el panel pantalla por pantalla, el motor de flujos, la grabación en el host y el contenido de las skills.
- **Severidad:** **A** alta, **M** media, **B** baja; se indica *hoy / expuesto* (hoy: todo en `127.0.0.1`; expuesto: panel tras un proxy o runner en otra máquina).

## Veredicto

El núcleo está bien defendido y no hay una vulnerabilidad explotable en el despliegue actual. Los riesgos:

1. El runner es de confianza total y global.
2. Falta lo necesario para exponer el panel: TLS, `trustProxy`, CSP, HSTS, MFA o SSO, registro de accesos fallidos.
3. `data/` entraba al build de Docker (corregido en S1).
4. La red cerrada del sandbox dependía de un paso manual sin comprobar (corregido en S1).

## Lo que está bien

| Control | Dónde |
|---|---|
| Un solo punto de control de acceso; una ruta sin `access` impide arrancar; 404 a quien no es miembro | `apps/server/src/auth/access-control.ts:182-254` |
| CSRF doble: origen y token derivado de la sesión, en tiempo constante | `access-control.ts:217-230, 258-270`; `auth/sessions.ts:30-39` |
| Argon2id con parámetros de OWASP; mismo tiempo si el correo no existe | `auth/passwords.ts:5, 26-29`; `routes/auth.ts:86-95` |
| Sesión y token de runner: 32 bytes aleatorios, solo el hash en la base | `sessions.ts:22, 49`; `runner-tokens.ts:18-24` |
| Desactivar un usuario o cambiarle la contraseña cierra sus sesiones | `routes/users.ts:133-135, 171-180` |
| Secretos con AES-256-GCM, IV aleatorio, id del secreto como dato autenticado | `secrets/crypto.ts:30-36` |
| Cada ruta del runner comprueba que la ejecución sea suya | `runs/service.ts:1012-1030` |
| Artefactos: clave generada por el servidor, siempre descarga, nunca HTML ni SVG | `runs/artifacts.ts:16-28`; `routes/runs.ts:335-344` |
| Zip de skills: nunca a disco, topes y rutas validadas | `skills/archive.ts:38-53, 81-82` |
| `git` sin shell, sin transporte `ext`, hook fijado por comando; un solo `spawn` con `shell: false` | `apps/runner/src/repo-mirror.ts:686-693`; `packages/sandbox/src/sbx.ts:74-75` |
| Prueba MCP atada a `mcp.atlassian.com`, sin redirecciones | `routes/mcp-check.ts:37-43`; `mcp/check.ts:110` |
| SQL parametrizado; sin `dangerouslySetInnerHTML` ni `eval` | `packages/db/src/schema/runs.ts:30, 135` |

## Hallazgos

**A01 Broken Access Control**
- 1.1 Runner global sin alcance (M / A). Cualquier runner reclama ejecuciones de cualquier proyecto y recibe los valores de los secretos de MCP y de APIs externas (`routes/runner-protocol.ts:67-77`; `runs/service.ts:831-832`). Los perfiles de IA los declara el propio runner (`runs/service.ts:946-955`). El token no caduca.
- 1.2 Inventario de runners visible a cualquier sesión (B / B). **Corregido en S1.**
- 1.3 SSRF (B / B). La URL de un repo acepta cualquier host (`packages/core/src/api.ts:201-207`); solo la pone un superadmin.

**A02 Security Misconfiguration**
- 2.1 `data/` entra al build de Docker (M / M). **`.dockerignore` corregido en S1**; la caché de build vieja sigue ahí.
- 2.2 Sin `trustProxy` (B / A). `apps/server/src/app.ts:74`; el límite de intentos usa `request.ip` (`routes/auth.ts:69`).
- 2.3 Faltan CSP, HSTS y `Permissions-Policy` (B / M). `app.ts:76-81`; el script en línea de `apps/web/index.html:7-15` necesitará un hash.
- 2.4 Contenedores sin endurecer (B / M). `docker-compose.yml:23-56`; `app` usa el rol dueño de la base.
- 2.5 Sin límite de peticiones fuera del login (B / M).
- 2.6 La política de red base no se comprobaba (M / M). **Corregido en S1** (`SbxDriver.assertNetworkDeniedByDefault`).

**A03 Software Supply Chain Failures**
- 3.1 No hay CI (M / M).
- 3.2 Imágenes y pnpm sin fijar por hash (B / B). `Dockerfile:4, 33`; `package.json:5`.
- 3.3 `preparar-node` y `preparar-java` instalan desde la red en cada sandbox: por comprobar que fijan versión y suma.

**A04 Cryptographic Failures**
- 4.1 Sin TLS en tránsito (B / A). El runner acepta `http://` hacia cualquier host (`apps/runner/src/config.ts:6`).
- 4.2 Clave maestra única y sin rotación (M / M). `secrets/crypto.ts:12, 41-43`.
- 4.3 Respaldo en claro dentro del repo (B / M). `data/respaldo-antes-de-limpieza-2026-12-03.sql`.
- 4.4 El dato autenticado no incluye el proyecto (B / B). `crypto.ts:33`.

**A05 Injection.** Sin hallazgos de SQL, comandos ni XSS. La inyección de instrucciones va en «Frontera de confianza de los agentes».

**A06 Insecure Design**
- 6.1 Bloqueo de cuenta por terceros (B / M). `auth/login-throttle.ts:30, 39-44`.
- 6.2 Nadie cambia su propia contraseña (M / M). `routes/users.ts:153-192`.
- 6.3 Un solo runner para proyectos de distinta confidencialidad (M / M).

**A07 Authentication Failures**
- 7.1 Sin MFA ni SSO (B / A).
- 7.2 Sin vencimiento por inactividad (B / M). `apps/server/src/config.ts:24-28`; `sessions.ts:89-91`.
- 7.3 Tokens de runner eternos (B / M). `routes/runners.ts:93`.

**A08 Software or Data Integrity Failures**
- 8.1 Auditoría modificable por el rol de `app` (B / M).
- 8.2 Rutas protegidas por defecto cortas: solo `.github/` (B / B). `packages/core/src/branches.ts:80`.

**A09 Security Logging and Alerting Failures**
- 9.1 Los fallos de acceso no quedan en ningún lado (M / A). `routes/auth.ts:69-95`; `access-control.ts:211-212`.
- 9.2 Sin alertas ni pantalla de auditoría (M / M).
- 9.3 Los eventos de una ejecución no se limpian de secretos (M / M). `runs/service.ts:1058-1084`; `apps/runner/src/event-sender.ts:9-18, 40-43`.

**A10 Mishandling of Exceptional Conditions**
- 10.1 Sin manejadores de errores no capturados (B / B). `apps/server/src/main.ts:119-120`; `apps/runner/src/main.ts:204-207`. Los caminos revisados sí capturan sus errores.

**Frontera de confianza de los agentes.** El pedido de Slack va delimitado (`packages/core/src/prompt.ts:109-112`), pero el agente lee Jira, Figma, el repo y la carpeta de referencia, que son texto de terceros. Lo contienen la red por lista, las dos barreras del push y la revisión con otro motor. Falta: la limpieza de eventos (9.3), evitar comodines `*.` en la lista de red (`packages/core/src/api.ts:254-262`) y tokens de Jira de alcance mínimo.

## Fases candidatas

Una por sesión, cada una con su archivo en `docs/fases/`.

**S1. Higiene inmediata.** Hecha: `.dockerignore`, `GET /api/runners` a superadmin y la comprobación de la política de red al arrancar el runner. Pendiente de tu confirmación: `docker builder prune` y mover el volcado fuera del repo.

**S2. Registro y limpieza (pequeña-media).**
- Auditar `auth.login_failed` y `auth.locked` y dejar en el log los 401 de runner y los 403 (`routes/auth.ts`, `auth/access-control.ts`, `audit.ts`).
- En el runner, reemplazar en cada evento los valores de secretos MCP antes de enviarlo (`apps/runner/src/job.ts`, `event-sender.ts`), con la idea de `redactSecrets` de `packages/core/src/flow-feedback.ts`.
- Manejadores `unhandledRejection` y `uncaughtException` en los dos `main.ts`.

**S3. Alcance del runner (media; toca la regla 2 y `docs/arquitectura.md`).**
- Lista de proyectos permitidos por runner y perfiles de IA fijados por el superadmin en la base (`packages/db/src/schema/`, `claimRun`, `routes/runners.ts`, pantalla Runners).
- Caducidad opcional del token y última IP vista.
- El runner rechaza `http://` salvo hacia `127.0.0.1` o `localhost`.

**S4. Preparar la exposición (media; es la fase 11 pendiente).**
- Proxy con TLS, `trustProxy` configurable, HSTS y CSP con el hash del script del tema.
- Compose endurecido: `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, límites de memoria.
- Límite de peticiones por sesión con `@fastify/rate-limit`.
- Bloqueo de login por par correo e IP con espera creciente.

**S5. Identidad (media).**
- Cambio de contraseña propio y cambio obligado tras un restablecimiento.
- Vencimiento por inactividad con `lastSeenAt`.
- SSO por OIDC o, si no, TOTP.

**S6. Cadena de suministro (pequeña).**
- CI con lint, typecheck, pruebas, `pnpm audit --prod` y búsqueda de secretos.
- Imágenes por digest y `packageManager` con hash; Renovate o Dependabot.
- Revisar `preparar-node` y `preparar-java`.

**S7. Cifrado e integridad (media).**
- Identificador de clave en el formato del secreto y comando de rotación (formato versión 2, sin romper la 1).
- Rol de base separado para operar, con `audit_log` de solo inserción.
- Ampliar las rutas protegidas por defecto en las dos barreras.
