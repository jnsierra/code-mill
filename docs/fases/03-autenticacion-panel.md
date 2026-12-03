# Fase 3. Autenticación y cascarón del panel

## Objetivo

Que el panel exija inicio de sesión, respete roles y tenga la navegación completa con páginas vacías.

## Requisitos previos

Fase 2 terminada.

## Tareas

- [x] Usuarios con contraseña (argon2) y sesión por cookie `HttpOnly`; protección CSRF en las rutas que modifican datos.
- [x] Creación del primer administrador por comando o variable de entorno al arrancar.
- [x] Roles `admin`, `operador`, `lector` aplicados en la API con un único punto de control.
- [x] Registro de auditoría: utilidad que toda ruta administrativa usa.
- [x] Panel: pantalla de inicio de sesión, layout con navegación (Tablero, Ejecuciones, Agentes, Skills, Proyectos, Runners, Secretos, Usuarios, Ajustes), cliente de API con TanStack Query, manejo de sesión vencida.
- [x] Pantalla de Usuarios: crear, cambiar rol, desactivar.

## Fuera de alcance

Contenido de las demás pantallas. Inicio de sesión con Slack.

## Criterio de terminado

Un administrador inicia sesión y gestiona usuarios; un lector no puede entrar a pantallas de administración ni llamar sus rutas; cada cambio de usuario aparece en `audit_log`.

## Cómo verificar

Pruebas de API para cada rol. Recorrido manual en el navegador con un usuario de cada rol.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Dependencias nuevas.** `@node-rs/argon2` 2.2 (argon2id), `@fastify/cookie` 11 y `react-router` 8. `@node-rs/argon2` trae binarios precompilados por plataforma como dependencias opcionales y **no tiene script de instalación**, así que no hizo falta tocar `allowBuilds`. Dentro de la imagen `node:22-alpine` carga la variante `linux-arm64-musl` y se comprobó ahí que genera y verifica hashes. `apps/server` depende ahora directamente de `drizzle-orm` (misma versión que `packages/db`) para escribir consultas.

**Contraseñas.** argon2id con 19 MiB, 2 pasadas y 1 hilo (recomendación de OWASP). Mínimo 12 caracteres, máximo 200; no hay más reglas de composición.

**Sesiones.** El identificador son 32 bytes aleatorios en la cookie `codemill_session`; en `sessions.token_hash` queda su SHA-256. Cookie `HttpOnly`, `SameSite=Lax`, `Path=/`, con `Expires`, y `Secure` salvo que el panel se abra en `localhost`, `127.0.0.1` o `::1`. La sesión dura `SESSION_TTL_HOURS` (12 por defecto) desde que se inicia; no se renueva con el uso. Cerrar sesión borra la fila. Las vencidas no sirven aunque sigan en la base, y se limpian al arrancar y en cada inicio de sesión. En cada petición se lee el usuario de la base: un cambio de rol o una desactivación valen de inmediato.

**CSRF.** Dos comprobaciones en todo método que no sea `GET`, `HEAD` u `OPTIONS`:

1. Si la petición trae `Origin`, debe coincidir con `Host`. Esto cubre también iniciar sesión, que no tiene sesión todavía.
2. Cabecera `X-CSRF-Token` con el token de la sesión. El token es un HMAC-SHA-256 del identificador de la cookie, así que no se guarda en la base; el panel lo recibe al iniciar sesión y en `GET /api/auth/session`.

**Roles.** Jerárquicos: `admin` puede lo de `operador`, y `operador` lo de `lector` (`roleAtLeast` en `packages/core/src/access.ts`). Cada ruta de `/api` declara `config: { access }` con `'public'` o el rol mínimo; `'lector'` equivale a "cualquier sesión". El único punto de control es `installAccessControl` (`apps/server/src/auth/access-control.ts`): un gancho `onRequest` que comprueba origen, sesión, token CSRF y rol, en ese orden. Una ruta bajo `/api` sin `access` hace fallar el arranque, así que no se puede olvidar. La única ruta pública es `POST /api/auth/login`.

**Qué ve cada rol en el panel** (`PANEL_SECTIONS` en `core`): Tablero, Ejecuciones, Agentes, Skills, Proyectos y Runners los ven los tres roles; Secretos, Usuarios y Ajustes solo `admin`. El panel oculta el enlace y muestra "Sin permiso" si se escribe la dirección; quien lo impide es la API.

**Rutas de esta fase.**

| Ruta | Acceso | Auditoría |
|---|---|---|
| `GET /health` | público, fuera de `/api` | no |
| `POST /api/auth/login` | público | `auth.login` |
| `GET /api/auth/session` | cualquier sesión | no |
| `POST /api/auth/logout` | cualquier sesión | `auth.logout` |
| `GET /api/users` | `admin` | no |
| `POST /api/users` | `admin` | `user.create` |
| `PATCH /api/users/:id` (`role`, `active`) | `admin` | `user.change_role`, `user.deactivate`, `user.activate` |

Los errores salen como `{ "error": "texto para la persona", "code": "..." }`; los códigos están en `API_ERROR_CODES` de `core`.

**Inicio de sesión.** Correo desconocido, usuario inactivo y contraseña errónea responden el mismo 401 y gastan una verificación de argon2 (contra un hash señuelo cuando no hay usuario). Límite de fallos en memoria: 5 por correo y 30 por dirección de origen cada 15 minutos; después responde 429 con `Retry-After`, exista o no el correo. Los fallos no se escriben en `audit_log`, solo los inicios correctos.

**Primer administrador.** `ADMIN_EMAIL` y `ADMIN_PASSWORD`. Al arrancar, si `users` está vacía, se crea con rol `admin` y queda la entrada `user.bootstrap_admin` sin actor. Con algún usuario ya creado se ignoran. Si faltan y no hay usuarios, `app` arranca igual y lo avisa en el log. Si van incompletas o la contraseña es corta, `app` no arranca y el error nombra la variable sin mostrar su valor.

**Auditoría.** `recordAudit(db o transacción, { actorUserId, action, entityType, entityId, details })` en `apps/server/src/audit.ts`. Se llama dentro de la misma transacción que el cambio. Antes de guardar quita de `details`, a cualquier profundidad, toda clave que parezca un secreto (`pass`, `token`, `secret`, `hash`, `cookie`, `credential`, `authorization`).

**Último administrador.** `PATCH /api/users/:id` bloquea las filas de los administradores activos dentro de la transacción y responde 409 (`last_admin`) si el cambio dejaría cero. Hay prueba con dos cambios simultáneos.

**Panel.** `apiRequest` (`apps/web/src/api.ts`) es la única puerta a `/api`: agrega el token CSRF y convierte los errores. Un 401 de sesión en cualquier consulta o cambio, o la llegada de la hora de vencimiento, borra lo cargado y muestra el inicio de sesión con "Tu sesión terminó". El inicio de sesión no es una ruta: se muestra en la dirección que se pidió, y al entrar se queda ahí.

**Pruebas de API contra Postgres real.** Las de `apps/server` usan ahora el Postgres de Docker igual que las de `packages/db` (`createTestContext` en `apps/server/src/testing.ts`). `@code-mill/db/testing` se exporta solo desde el código fuente.

### Desvíos del plan

- **No hay rutas de nivel `operador` todavía.** Ninguna tarea de esta fase las necesita. El nivel se prueba en el punto de control con dos rutas registradas solo dentro de la prueba (`access.test.ts`).
- **`PATCH /api/users/:id` también reactiva** (`active: true`). La tarea pedía desactivar; sin reactivar, un error no tendría vuelta atrás desde el panel.
- **No se pueden borrar usuarios ni cambiar contraseñas.** La tarea pedía crear, cambiar rol y desactivar. Ver pendientes.
- **`apps/web/src/health.ts` se eliminó.** La página de la fase 1 que mostraba `/health` se reemplazó por el panel; `/health` sigue igual en el servidor.
- **Recorrido en el navegador automatizado.** Se hizo con Chrome 158 real controlado por un script de Playwright (un usuario de cada rol, 53 comprobaciones, sin fallas), no a mano.
- `docs/arquitectura.md`: solo se precisó la fila de autenticación (correo, argon2id, CSRF). Sin cambios de estructura ni de esquema; no hubo migración nueva.

### Pendientes para la fase 4

- Proteger una ruta nueva: `app.get('/api/projects', { config: { access: 'lector' } }, ...)`; para escribir, `'operador'` o `'admin'`. Sin `access` el servidor no arranca. Dentro del manejador, `requireAuth(request).user` es quien llama.
- Toda ruta que cambie algo llama a `recordAudit` dentro de su transacción. Convención de `action`: `entidad.verbo` (`project.create`, `skill.update`).
- Validar cuerpos con un esquema Zod de `packages/core/src/api.ts` y `schema.parse(request.body)`; el manejador de errores convierte el fallo en un 400.
- Decidir qué rol crea y edita proyectos y skills. En `PANEL_SECTIONS` los tres roles ven esas pantallas; falta definir quién escribe (lo esperable: `admin`, o `operador` si se quiere delegar).
- Para dar contenido a una pantalla: agregar su componente al mapa `PAGES` de `apps/web/src/App.tsx`. La ruta y el control de rol ya existen.
- La importación de skills sube archivos: Fastify solo acepta JSON por ahora. Si se agrega `multipart`, la comprobación CSRF ya lo cubre porque va en `onRequest`, antes de leer el cuerpo.
- Falta una forma de cambiar la contraseña (la propia y la de otro usuario por un administrador). Hoy, si alguien la olvida, hay que desactivarlo y crear otro usuario con otro correo.
- Falta una pantalla para leer `audit_log`; por ahora se consulta en la base.
- El límite de intentos vive en memoria: se reinicia con `app` y, detrás de Docker, todas las peticiones llegan con la dirección de la red de Docker, así que el límite por dirección es en la práctica global. La fase 11 debe configurar `trustProxy` junto con el proxy TLS.
- La cookie no lleva `Secure` en `localhost`. Al publicar el panel con otro nombre (fase 11) hace falta TLS, o el navegador no enviará la cookie.
