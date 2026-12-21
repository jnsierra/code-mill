# Fase M4. Perfiles de suscripción de IA por proyecto

## Objetivo

Que cada proyecto use su propia suscripción de Claude y de Codex: el proyecto nombra un perfil y el runner inyecta esa credencial solo en el sandbox de esa ejecución.

## Requisitos previos

M0 (su decisión define qué credencial vale y el formato del archivo; leer sus notas de cierre completas) y M1 (columna `projects.engine_profile`).

De la M0: OAuth por perfil no es viable con `sbx` v0.55.0; sirve un token o clave por entrada estándar. Codex funcionó con una credencial de suscripción de ChatGPT y probablemente no con una API key de plataforma. Un secreto de sandbox pisa al global, `sbx rm` lo borra pero uno puesto en un sandbox inexistente queda huérfano, y `sbx secret rm` **sin `--force` imprime un prefijo del valor**: usar siempre `--force`. **Requiere al usuario** para la prueba con `sbx` real (`pnpm test:sbx` gasta tokens).

Leer `CLAUDE.md`: regla 5, "APIs externas y parámetros" (`SandboxDriver.setSecret`, `clearSecrets`, la salida de `sbx secret` no se copia) y "Cuenta de git por proyecto" (`apps/runner/src/git-accounts.ts`), cuyo patrón se repite aquí.

**No tocar el login global de `sbx`** salvo para la prueba final, y solo con permiso del usuario.

## Tareas

- [x] `core`: esquema del nombre de perfil (misma regla que `git_account`: minúsculas, números y guiones, empieza por letra, 32 como mucho); `engine_profile` en el esquema de proyecto y en el trabajo del runner (`runner-protocol.ts`), solo el nombre.
- [ ] **Antes de cerrar la fase, probar lo que la M0 dejó sin probar** (con el usuario): `claude setup-token` por sandbox, una API key real de OpenAI y el refresco de una fuente `command`. Según el resultado, ajustar el formato y lo que se promete en la documentación. _Sin hacer: necesita credenciales reales y al usuario. Ver «Pendiente con el usuario»._
- [x] Credenciales de suscripción que caducan: documentar cómo se renueva el archivo o el `command` del perfil, y que un 401 del motor falle la ejecución con un mensaje claro que nombre el perfil (sin el valor). _Hecho y probado con el driver falso; los textos reales de un 401 de cada motor están sin confirmar (ver «Pendiente con el usuario»)._
- [x] Runner: archivo `RUNNER_ENGINE_PROFILES` (ruta absoluta, validado con Zod estricto al arrancar; si no vale, el runner no arranca), con el formato decidido en la M0: `{ "profiles": { "<nombre>": { "anthropic": { "file": "/ruta" }, "openai": { "command": ["/ruta/programa", "arg"] } } } }`. Fuente `file` (0600, fuera de los workspaces montados; se lee en cada ejecución) o `command` (lista de argumentos, ruta absoluta, sin shell); no se usa `sbx secret set --command`. Documentarlo en `.env.example`.
- [x] `runJob`: antes de arrancar el motor, resolver el perfil del motor del agente (si el perfil no trae fuente para él, falla sin sandbox) y registrarlo con `SandboxDriver.setSecret` acotado al sandbox; el valor por entrada estándar, nunca en argumentos, eventos, logs ni artefactos. Sin perfil en el proyecto: comportamiento actual (login global). _Con un método propio, `setEngineCredential` (ver «Desvíos»)._
- [x] Perfil nombrado que el runner no tiene: la ejecución falla **antes** de crear el sandbox, con un mensaje que nombra el perfil (no el valor).
- [x] `removeSandbox` limpia el secreto del sandbox después de `remove` y antes de informar el final (ya existe `clearSecrets`); cubrir también el caso de un sandbox que no llegó a existir.
- [x] Declarar en el reclamo qué perfiles tiene el runner; `claimRun` solo le da ejecuciones cuyos perfiles tiene (y las de proyectos sin perfil). Una ejecución sin runner capaz se queda en cola con un motivo visible en su evento de estado.
- [x] Probar con `FakeSandboxDriver`: perfil presente, ausente, limpieza al fallar y al cancelar durante la preparación.
- [ ] Probar con `pnpm test:sbx` y dos credenciales distintas; comprobar con `sbx ls` y `sbx secret ls` que no queda ningún sandbox `cm-` ni secreto de sandbox. _Sin hacer: las pruebas están escritas en `sbx.integration.test.ts` y no se ejecutaron. Ver «Pendiente con el usuario»._
- [x] Actualizar la regla 5 de `CLAUDE.md` y la sección de credenciales de `docs/arquitectura.md` en el mismo cambio.

## Fuera de alcance

Pantalla para administrar perfiles (en el panel solo se escribe el nombre, M5); guardar credenciales en la base; OAuth interactivo desde el panel.

## Criterio de terminado

Dos proyectos con perfiles distintos corren con credenciales distintas (verificable por la cuenta que responde o por el costo), el valor nunca aparece en eventos, logs ni artefactos, y no queda secreto ni sandbox vivo tras terminar, fallar o cancelar.

## Cómo verificar

`pnpm test --project runner --project sandbox`; `pnpm test:sbx`; revisar `sbx ls` y `sbx secret ls` antes y después; buscar el valor de prueba en la base y los logs (no debe aparecer).

## Notas de cierre

**Estado: código terminado, falta prueba real (11 dic 2026).** `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` en verde. Sin migración (`projects.engine_profile` ya existía, 0018). No se ejecutó ningún comando de escritura de `sbx`, ni `pnpm test:sbx`, ni se tocó la base real ni el login global. **El criterio de terminado no está cumplido**: «dos proyectos con perfiles distintos corren con credenciales distintas» solo se comprobó con el driver falso (cada sandbox recibe la credencial de su perfil); con `sbx` y dos cuentas reales no se probó.

### Qué quedó

- **`core`**: `ENGINE_PROFILE_PATTERN` (`enums.ts`) y `engineProfileSchema` (`api.ts`), la misma regla que `git_account`. `engineProfile` en crear y editar proyecto (`null` lo quita; no depende de la URL). En el trabajo de agente, `project.engineProfile` (solo el nombre; por defecto `null`). El trabajo de grabación no lo lleva: una grabación no usa motor. En el reclamo, `engineProfiles` (nombres, 64 como mucho, `MAX_ENGINE_PROFILES`; por defecto ninguno). `ENGINE_CREDENTIAL_SERVICES`: Claude `anthropic`, Codex `openai`.
- **Servidor**: `PATCH` y `POST /api/projects` guardan el nombre y lo auditan (`engineProfile` en `TRACKED`). `buildAgentJob` lo suma al trabajo. `claimRun` recibe `engineProfiles` y filtra **en el `WHERE`** las ejecuciones de agente: proyecto sin perfil o con uno de los declarados. Las grabaciones no se filtran.
- **Motivo visible en cola** (`noteRunsWaitingForProfile`, `runs/service.ts`): cuando un runner con cupo de agente se salta una ejecución porque no tiene su perfil, deja en ella un evento `status` con `status: 'queued'`, `reason: 'el runner X no tiene el perfil de IA «p»: sigue en cola hasta que la pida un runner que lo declare'` y `waitingEngineProfile: 'p'`. Una sola vez por estancia en la cola: no se repite si el último evento de la ejecución ya lo dice para ese perfil (un runner pregunta cada 2 s). La fila se bloquea (`for update of r skip locked`), como en todo lo que llama a `appendEvents`; una que se está cancelando en ese instante se salta. El panel pinta el `reason` de un evento de estado, así que se ve en el detalle de la ejecución sin tocar el panel.
- **Driver** (`packages/sandbox`): `setEngineCredential(nombre, { service, value })`, que con `sbx` es `sbx --no-input secret set <servicio> --sandbox <nombre>` y el valor por la entrada estándar. `clearSecrets` borra además los secretos de servicio de ese sandbox (`sbx --no-input secret rm <servicio> --sandbox <nombre> --force`) y `secretScopes` los cuenta, así que la limpieza de huérfanos al arrancar los recoge. Nunca sale un `set` ni un `rm` sin `--sandbox`, ni se toca el alcance `global`; el servicio sale de una lista cerrada. Los errores no copian la salida de `sbx`.
- **Runner**: `apps/runner/src/engine-profiles.ts` (calcado de `git-accounts.ts`): carga y valida `RUNNER_ENGINE_PROFILES` al arrancar sin leer ni ejecutar ninguna fuente (archivo normal, 0600, 16 KiB como mucho y fuera de `RUNNER_WORK_DIR` y `RUNNER_EVIDENCE_DIR`; el programa de un `command` debe existir), y `readEngineCredential` la lee en cada ejecución. `runJob`: resuelve el perfil y lee la fuente **antes** de `repos.use` (sin clonar ni crear el sandbox si falla), registra la credencial justo después de crear el sandbox y deja `perfil de IA: <nombre> (<servicio>)` en los eventos. `removeSandbox` llama a `clearSecrets` siempre que el proyecto tenga perfil. `Runner` declara los nombres en cada reclamo. Con `RUNNER_DRIVER=fake` también se cargan y se declaran.
- **401**: `looksLikeAuthFailure` mira el error del motor y lo último de su salida de error; con credencial de perfil, la ejecución falla con `engineAuthFailureMessage` (perfil y servicio, sin el texto del motor, que queda en los eventos).
- **Panel**: campo «Perfil de IA del runner» en el formulario de proyectos (era opcional; salió trivial copiando el de la cuenta de git). No se abrió en un navegador.
- **Documentación**: regla 5 y un párrafo en «Sandbox y motores» de `CLAUDE.md`; sección «Perfiles de IA por proyecto», regla 5, el reclamo, el dato del proyecto y «Límites conocidos» en `docs/arquitectura.md`; `.env.example`; y la guía nueva `docs/guias/perfiles-ia.md` (configurar, qué credencial sirve, renovar una que caduca, qué se ve ante un 401 y ante cada fallo, comprobar que no queda nada).

### Regla 5

El cambio a la regla 5 estaba previsto en la fase y no la relaja en silencio: se añadió la excepción acotada **(Perfiles de IA)** en `CLAUDE.md` y en `docs/arquitectura.md`. En rigor no es una excepción a «no entran al sandbox» (como en las APIs externas, el valor se queda en el proxy del host), sino una fuente nueva de «las credenciales de los motores las inyecta el proxy de `sbx` desde el host»: ahora puede ser la del perfil del proyecto. Lo que cambia de verdad es que el runner **lee** una credencial de motor (antes solo `sbx` la conocía) y la tiene en memoria desde que la lee hasta que termina la ejecución. No la escribe en ningún sitio.

### Pruebas (todas con valores inventados)

- `apps/runner/src/engine-profiles.test.ts` (nuevo, 12): formato del archivo, lo que se rechaza, archivo 0600 y fuera de las carpetas de los sandboxes, lectura en cada llamada (renovación sin reiniciar), fuente `command` sin shell y sin el token del runner, errores sin el valor ni la salida de la fuente, la heurística del 401 y `RUNNER_ENGINE_PROFILES` en la configuración.
- `apps/runner/src/runner.test.ts` (18 nuevas, «perfil de IA del proyecto»): perfil presente (orden crear → registrar → motor → eliminar → borrar → informar), Codex con fuente `command`, dos proyectos con perfiles distintos a la vez, sin perfil, perfil ausente (con y sin archivo de perfiles: sin `create`), nombre inválido, fuente ilegible, perfil sin fuente para el motor (falla sin sandbox; Claude y Codex), limpieza al fallar y al cancelar a mitad, **cancelar durante la preparación** (mientras `create` sigue en marcha y justo mientras se registra), **sandbox que no llegó a existir**, registro que falla, el 401 (por el resultado y por la salida de error; sin perfil o con otro fallo no cambia el mensaje), el reclamo declara los nombres y los huérfanos al arrancar. En cada caso con perfil se comprueba que el valor no aparece en las llamadas al driver, en lo que se pidió al crear, en los eventos, en el cierre, en los artefactos ni en el registro.
- `packages/sandbox/src/sbx.test.ts` (6 nuevas) y `fake.test.ts` (1): argumentos exactos de `set` y `rm`, valor solo por la entrada estándar, todo `rm` con `--sandbox` y `--force`, nunca los globales ni los de otro sandbox, errores sin la salida de `sbx`.
- `apps/server/src/runs.test.ts` (6 nuevas): el trabajo lleva solo el nombre; un runner sin el perfil (sin cuerpo, lista vacía u otro perfil) no recibe la ejecución y uno que lo declara sí; diez reclamos dejan un solo evento con el motivo, visible por `GET …/runs/:id/events`; un runner sin cupo no anota nada; una ejecución que nadie puede tomar no frena a la de otro proyecto que va detrás; el reclamo rechaza nombres inválidos. `projects.test.ts` (2) y `core/src/api.test.ts` (4).
- Se comprobó quitando la barrera un momento, en tres sitios: sin `engineProfile !== null` en `removeSandbox` fallan 9 pruebas; sin la comprobación del perfil ausente en `runJob`, la suya; sin el filtro de `claimRun`, 3 de `runs.test.ts`.
- **Sin prueba**: que una grabación en cola de un proyecto con perfil se entrega igual a un runner que no lo declara (el filtro solo se aplica a `kind = 'agent'`; se lee en el código, no hay una prueba que lo recorra).
- `apps/runner/src/sbx.integration.test.ts` tiene un bloque nuevo que **no se ejecutó** y solo corre con `pnpm test:sbx` (`SBX_INTEGRATION=1`); ver abajo.

### Desvíos y decisiones

1. **`setEngineCredential` en vez de `setSecret`.** La tarea decía «registrarlo con `SandboxDriver.setSecret`», pero ese método es `sbx secret set-custom` (host, encabezado y marcador), que no es lo que midió la M0: la credencial de un motor es `sbx secret set <servicio> --sandbox`. Método aparte, con el servicio de una lista cerrada. La limpieza sí es la de siempre (`clearSecrets`), ampliada.
2. **Un perfil sin fuente para el motor del agente hace fallar la ejecución** (decisión del usuario, 11 dic 2026; **cambia** la de la M0, que lo mandaba al login global, y la primera versión de esta fase). Motivo: la razón de ser del perfil es que cada proyecto use su suscripción; caer al login global gastaría la de otro proyecto sin que nadie lo note. `runJob` falla antes de crear el sandbox, con un mensaje que nombra el perfil, el servicio y el motor (nunca valores), como el perfil ausente. Sin `engineProfile` en el proyecto no cambia nada: login global. Consecuencia: en un proyecto cuyo perfil solo trae `openai`, los agentes de Claude, y entre ellos los de sistema (`mejorador-de-skills`, `analista-de-corridas`), **fallan**; para que corran, el perfil necesita también fuente `anthropic` (o el proyecto, quedarse sin perfil). Cierra el pendiente de la M3: el bootstrap no mira el perfil. Pruebas: Claude con un perfil solo `openai` y Codex con uno solo `anthropic` fallan sin `create`; un perfil con solo `openai` sigue sirviendo a un agente Codex.
3. **Los perfiles se declaran en cada reclamo, no al registrarse**, y no se guardan en la base (sin migración). El plano de control no sabe qué perfiles tiene cada runner: por eso el motivo dice qué runner se saltó la ejecución y no «ningún runner lo tiene», y la pantalla Runners no los muestra.
4. **Una ejecución sin runner capaz espera en cola sin vencer.** Es lo que pide la tarea («se queda en cola»). Si es un paso de un flujo, lo corta el tiempo máximo del flujo. Se cancela a mano.
5. **El filtro mira el perfil vigente del proyecto**, no el de cuando se creó la ejecución (como las barreras del push): cambiar o quitar el perfil de un proyecto afecta a lo que ya está en cola.
6. **Si el runner declara un perfil pero no puede leer su fuente, la ejecución falla** (no vuelve a la cola): otro runner con el perfil habría servido, pero reintentar a ciegas escondería un perfil roto.
7. **El 401 es una heurística** (`looksLikeAuthFailure`) y solo decide el mensaje, nunca si la ejecución falló. Límite conocido: mira el error del motor y los últimos 4.000 caracteres de su salida de error, así que una ejecución con credencial de perfil que falla por otra causa pero dejó un «401» o un «unauthorized» en esa salida (el de una API que llamó el agente, por ejemplo) sale con el mensaje del perfil en `runs.error`; el texto del motor sigue en los eventos. No se añadieron grabaciones a `packages/engines/src/fixtures/` (son salidas reales): los patrones salen de los textos conocidos de cada motor y de lo que anotó la M0 (`api_key_not_supported`).
8. **La credencial se lee antes de crear el sandbox** y se registra después. Así un perfil roto no cuesta un sandbox; a cambio el valor está en memoria del runner durante la creación.
9. **`ENGINE_PROFILE_PATTERN` vive en `core/src/enums.ts`**, no en `api.ts` junto a `GIT_ACCOUNT_PATTERN`: `runner-protocol.ts` lo necesita y `api.ts` ya depende de él indirectamente (ciclo de importación).
10. **`docs/guias/perfiles-ia.md`** es un archivo nuevo: la fase pedía documentar la renovación y el 401 y no había una guía del host donde ponerlo.

### Pendiente con el usuario

Nada de esto se hizo. Hace falta `sbx` real, credenciales reales y permiso para gastar tokens.

1. **`pnpm test:sbx`** (antes y después: `sbx ls` y `sbx secret ls`, que deben quedar iguales). El bloque nuevo «perfiles de IA en Docker Sandboxes (M4)» trae, sin credencial real y sin gastar tokens:
   - una credencial inventada registrada para un sandbox que no existe se lista y se borra (**confirma dos cosas que no se han visto**: que `sbx secret ls --json` lista un secreto de servicio acotado como `{ scope: <sandbox>, type: 'service', name }`, que es la forma vista solo en los globales, y que `sbx secret rm … --force` y `sbx secret set` por la entrada estándar con `--no-input` funcionan como se escribió);
   - un control negativo por motor: con una credencial inventada el motor falla y el error debe nombrar el perfil. **Si falla con el texto del motor, hay que ampliar `looksLikeAuthFailure`** con el texto real del 401 de ese motor.
2. **Dos credenciales distintas**: `SBX_TEST_ENGINE_PROFILES=/ruta/perfiles.json SBX_TEST_ENGINE_PROFILE_A=… SBX_TEST_ENGINE_PROFILE_B=… pnpm test:sbx` (y `SBX_TEST_ENGINE_PROFILE_CODEX=…` para Codex). Qué cuenta respondió se comprueba fuera, por el consumo en cada cuenta: es el criterio de terminado.
3. **`claude setup-token`** como credencial `anthropic` de un perfil.
4. **Una API key real de OpenAI** (`sk-…`) como credencial `openai`: la M0 cree que no sirve. Según salga, corregir «Qué credencial sirve» en `docs/guias/perfiles-ia.md`.
5. **Refresco de una fuente `command`**: que un programa que cambia de valor entre dos ejecuciones dé a cada una el suyo (con el driver falso se probó la lectura por ejecución de un archivo; con `sbx` real, no). No se prueba el refresco a mitad de una ejecución: el diseño no lo hace.
6. **Caducidad real**: dejar caducar (o revocar) una credencial de suscripción y ver el mensaje.
7. **Recorrido a mano** con un runner real: un proyecto con perfil y otro sin él; cancelar **mientras el sandbox se prepara** y reiniciar `app` a mitad de una ejecución (los dos casos que `CLAUDE.md` pide repetir tras tocar el ciclo de una ejecución), y comprobar con `sbx secret ls` que no queda ningún secreto `cm-`. Buscar después el valor en la base y en los registros.
8. **El campo del panel** («Perfil de IA del runner») no se abrió en un navegador, ni en claro ni en oscuro.
9. ~~Decisión: login global cuando el perfil no trae el motor~~ **Resuelta**: falla (ver «Desvíos», punto 2).

### Para las fases siguientes

- **M5**: el campo del perfil ya está en la pantalla Proyectos; al mover los ajustes del proyecto, que vaya con ellos. La pantalla Runners no muestra qué perfiles tiene cada runner (no se guardan). Una ejecución en cola por falta de perfil solo lo dice en su detalle, no en la lista.
- **M5 o M6 (Slack)**: una ejecución nacida en Slack que se queda en cola por falta de perfil no dice nada en el hilo: el motivo solo está en sus eventos, en el panel. El informe de avance de un flujo tampoco lo cuenta.
- **M6**: en la prueba manual con dos proyectos, usar dos perfiles. `CLAUDE.md` ya tiene la regla 5 y el párrafo de perfiles; falta, si se quiere, citarlos en «Runner y cola».
