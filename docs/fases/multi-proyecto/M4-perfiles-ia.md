# Fase M4. Perfiles de suscripción de IA por proyecto

## Objetivo

Que cada proyecto use su propia suscripción de Claude y de Codex: el proyecto nombra un perfil y el runner inyecta esa credencial solo en el sandbox de esa ejecución.

## Requisitos previos

M0 (su decisión define qué credencial vale y el formato del archivo; leer sus notas de cierre completas) y M1 (columna `projects.engine_profile`).

De la M0: OAuth por perfil no es viable con `sbx` v0.55.0; sirve un token o clave por entrada estándar. Codex funcionó con una credencial de suscripción de ChatGPT y probablemente no con una API key de plataforma. Un secreto de sandbox pisa al global, `sbx rm` lo borra pero uno puesto en un sandbox inexistente queda huérfano, y `sbx secret rm` **sin `--force` imprime un prefijo del valor**: usar siempre `--force`. **Requiere al usuario** para la prueba con `sbx` real (`pnpm test:sbx` gasta tokens).

Leer `CLAUDE.md`: regla 5, "APIs externas y parámetros" (`SandboxDriver.setSecret`, `clearSecrets`, la salida de `sbx secret` no se copia) y "Cuenta de git por proyecto" (`apps/runner/src/git-accounts.ts`), cuyo patrón se repite aquí.

**No tocar el login global de `sbx`** salvo para la prueba final, y solo con permiso del usuario.

## Tareas

- [ ] `core`: esquema del nombre de perfil (misma regla que `git_account`: minúsculas, números y guiones, empieza por letra, 32 como mucho); `engine_profile` en el esquema de proyecto y en el trabajo del runner (`runner-protocol.ts`), solo el nombre.
- [ ] **Antes de cerrar la fase, probar lo que la M0 dejó sin probar** (con el usuario): `claude setup-token` por sandbox, una API key real de OpenAI y el refresco de una fuente `command`. Según el resultado, ajustar el formato y lo que se promete en la documentación.
- [ ] Credenciales de suscripción que caducan: documentar cómo se renueva el archivo o el `command` del perfil, y que un 401 del motor falle la ejecución con un mensaje claro que nombre el perfil (sin el valor).
- [ ] Runner: archivo `RUNNER_ENGINE_PROFILES` (ruta absoluta, validado con Zod estricto al arrancar; si no vale, el runner no arranca), con el formato decidido en la M0: `{ "profiles": { "<nombre>": { "anthropic": { "file": "/ruta" }, "openai": { "command": ["/ruta/programa", "arg"] } } } }`. Fuente `file` (0600, fuera de los workspaces montados; se lee en cada ejecución) o `command` (lista de argumentos, ruta absoluta, sin shell); no se usa `sbx secret set --command`. Documentarlo en `.env.example`.
- [ ] `runJob`: antes de arrancar el motor, resolver el perfil del motor del agente y registrarlo con `SandboxDriver.setSecret` acotado al sandbox; el valor por entrada estándar, nunca en argumentos, eventos, logs ni artefactos. Sin perfil en el proyecto: comportamiento actual (login global).
- [ ] Perfil nombrado que el runner no tiene: la ejecución falla **antes** de crear el sandbox, con un mensaje que nombra el perfil (no el valor).
- [ ] `removeSandbox` limpia el secreto del sandbox después de `remove` y antes de informar el final (ya existe `clearSecrets`); cubrir también el caso de un sandbox que no llegó a existir.
- [ ] Declarar en el reclamo qué perfiles tiene el runner; `claimRun` solo le da ejecuciones cuyos perfiles tiene (y las de proyectos sin perfil). Una ejecución sin runner capaz se queda en cola con un motivo visible en su evento de estado.
- [ ] Probar con `FakeSandboxDriver`: perfil presente, ausente, limpieza al fallar y al cancelar durante la preparación.
- [ ] Probar con `pnpm test:sbx` y dos credenciales distintas; comprobar con `sbx ls` y `sbx secret ls` que no queda ningún sandbox `cm-` ni secreto de sandbox.
- [ ] Actualizar la regla 5 de `CLAUDE.md` y la sección de credenciales de `docs/arquitectura.md` en el mismo cambio.

## Fuera de alcance

Pantalla para administrar perfiles (en el panel solo se escribe el nombre, M5); guardar credenciales en la base; OAuth interactivo desde el panel.

## Criterio de terminado

Dos proyectos con perfiles distintos corren con credenciales distintas (verificable por la cuenta que responde o por el costo), el valor nunca aparece en eventos, logs ni artefactos, y no queda secreto ni sandbox vivo tras terminar, fallar o cancelar.

## Cómo verificar

`pnpm test --project runner --project sandbox`; `pnpm test:sbx`; revisar `sbx ls` y `sbx secret ls` antes y después; buscar el valor de prueba en la base y los logs (no debe aparecer).

## Notas de cierre

_Pendiente._
