# Fase 20. Grabación en el host: branch base

## Objetivo

Que un paso Grabación corra en el Mac del runner una prueba de Maestro del branch base y devuelva video y pantallazos.

## Requisitos previos

Fase 19. **Requiere al usuario:** simulador de iOS con la app de depuración, Maestro y `ffmpeg` instalados; el archivo de credenciales de pruebas en el host; y las pruebas de Maestro del proyecto de referencia **subidas al remoto** (hoy tienen cambios sin commit y una carpeta sin versionar, y un clon no las trae). Leer "Grabación en el host" y las reglas 1 y 10.

## Lo que hay que resolver primero

Dos cosas que el proyecto de referencia no da resueltas y que deciden el resto de la fase:

- **Ingreso.** El ingreso pide un código que llega por correo. Hay que decidir si el runner reutiliza el script de soporte del proyecto (tomado del branch base) o hace el ingreso con un subflujo propio.
- **Pantallazos.** Casi ninguna prueba los toma. Hay que decidir si el runner los captura por su cuenta a intervalos o si se piden en las pruebas.

## Tareas

- [x] `runners.recording_capacity` y `runs.kind` (`agent` | `recording`). `claimRun` entrega grabaciones solo a un runner con cupo y sin contarlas en el tope de sandboxes.
- [x] Estado `waiting_emulator` del flujo mientras la grabación está en cola.
- [x] Receta por proyecto en un archivo del host del runner (formato validado con Zod): carpeta de pruebas, identificador de la app, marca y ambiente, rutas de la huella, archivo de credenciales, dispositivo. Un proyecto sin receta no puede grabar.
- [x] Validación del nombre de la prueba en el runner: un archivo existente dentro de la carpeta de pruebas, sin `..`, sin enlaces simbólicos, con la extensión esperada.
- [x] Módulo de grabación del runner, con `spawnProcess` y argumentos en lista: carpeta de trabajo propia con el branch base, huella de lo nativo, servidor de JavaScript, ingreso con el usuario de pruebas, grabación de video del simulador, Maestro y pantallazos.
- [x] Recompilar solo si la huella cambió. Tiempos máximos: 10 minutos sin recompilar, 40 con recompilación, 5 de video.
- [x] Limpieza garantizada al terminar, fallar, cancelar o vencer: detener grabación, servidor y app, y borrar la carpeta. Al arrancar el runner, limpiar restos de una grabación anterior.
- [x] Video: si supera 50 MiB, recomprimir una vez con `ffmpeg`; si aún no cabe, el paso falla.
- [x] Los valores de las credenciales no aparecen en eventos ni en artefactos.
- [x] Driver falso de grabación para las pruebas.
- [x] Guía `docs/guias/grabacion.md`: cómo preparar el Mac y escribir la receta.

## Fuera de alcance

Grabar un branch escrito por un agente (fase 21). Android. Más de un simulador. Escribir pruebas de Maestro nuevas.

## Criterio de terminado

Un flujo con un paso Grabación devuelve el `.mp4` y los pantallazos de una prueba existente del branch base. Dos flujos que graban a la vez se encolan y el segundo muestra `waiting_emulator`. Un nombre de prueba que no existe, o que apunta fuera de la carpeta, se rechaza sin ejecutar nada. Cancelar a mitad no deja procesos vivos.

## Cómo verificar

Pruebas del módulo con procesos simulados y de la validación del nombre. **Prueba manual con el usuario** en su Mac: grabación rápida, grabación que recompila, cancelación y dos en cola.

## Notas de cierre

**Estado: terminada; prueba manual hecha el 4 dic 2026** (resultado al final). `pnpm lint`, `pnpm typecheck` y `pnpm test` pasan. Se tocó el runner (`runner.ts`, `control-plane.ts`, `main.ts`, `repo-mirror.ts`) y `spawnProcess`, así que se corrió `pnpm test:sbx`: 10 de 10 (no graba: ver abajo), y `sbx ls` quedó sin sandboxes. **Hay migración**: `0010_grabacion`. No cambió nada de Slack.

**No se probó:** una grabación real. No se corrió el ingreso ni ninguna prueba de Maestro del proyecto de referencia (usan el archivo de credenciales real y algunas mueven dinero en `dev`), ni se compiló la app, ni se arrancó Metro. Sí se comprobó en este Mac, a mano y sin credenciales, que `xcrun simctl io … recordVideo` cortado con `SIGINT` deja un `.mp4` válido y que los tres comandos de `ffmpeg`/`ffprobe` 9.1 que usa el runner (duración, recorte, recompresión con `libx264` y pantallazos) funcionan; los archivos se borraron. No se aplicó la migración a la base del panel ni se reconstruyó `app`.

### Decisiones

Las dos que la fase dejaba abiertas las tomó la persona dueña; el resto se decidió aquí. **Conviene leer 1 a 8.**

1. **Ingreso: el script de soporte del proyecto**, tomado del branch base (decisión de la persona dueña). La receta lo nombra como el comando de la prueba (`test.command`), y se le pasa el archivo de credenciales por su ruta (`env`: `E2E_ENV_FILE`). El runner no hace el ingreso ni conoce su protocolo.
2. **Pantallazos: el runner, a intervalos, sin tocar las pruebas** (decisión de la persona dueña). Se sacan con `ffmpeg` **del video de la prueba** (uno cada `screenshotEverySeconds`, 10 por defecto, hasta 18), no del simulador en vivo: así nunca hay un pantallazo del ingreso, que muestra el usuario de pruebas. Un video de pantalla quieta da pocos pantallazos (el simulador solo graba cuando cambia algo).
3. **El video es el que graba el script de la prueba**, no uno propio del runner. El script del proyecto de referencia graba un video por etapa (`00-ingreso.mp4`, `01-<prueba>.mp4`); el runner toma el de la prueba y **nunca sube** los que la receta excluye (`excludeVideos`). Un grabador propio que arrancara antes captaría el ingreso. Consecuencia: la tarea «grabación de video del simulador» la hace el script del proyecto, no el runner; el runner la recorta a 5 minutos y la recomprime si hace falta.
4. **Una grabación es una ejecución `kind = recording` sin agente.** `agent_id` y `agent_version_id` pasan a admitir nulo, con un `check` (`runs_kind_shape`) que ata el tipo a su forma: una grabación no tiene agente, nombra su prueba (`recording_test`), solo lee, no tiene branch de trabajo y siempre es paso de un flujo. La lista y el detalle de ejecuciones pasan a `leftJoin` y los campos de agente, motor y modelo de `runSummarySchema` admiten nulo. Una grabación no se relanza (409): se relanza su flujo.
5. **El runner dice qué tipos tiene libres al reclamar** (`kinds`; sin cuerpo, solo `agent`, para un runner viejo). `claimRun` busca cada tipo por separado: una grabación en la cabeza de la cola no frena a los agentes ni al revés, y las grabaciones no cuentan para `max_concurrent_runs` ni para la capacidad del runner. Cada runner declara `recordingCapacity` (0 o 1) al registrarse. La pausa general vale para las dos.
6. **`waiting_emulator`**: el flujo pasa a ese estado cuando todo lo que tiene vivo son grabaciones en cola (sin runner). Con una pregunta abierta y una grabación en cola a la vez, queda en `running`. Como `waiting_answer`, no se cierra directo: vuelve antes a `running`.
7. **Entorno de los procesos del host**: explícito y mínimo (`recordingBaseEnv`: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `LC_CTYPE`, `DEVELOPER_DIR`, más `TMPDIR` dentro de la carpeta de trabajo y las variables de la receta). Sin esto, `yarn install`, Metro y el script, que son código del repo, heredaban `RUNNER_TOKEN`. La receta no puede fijar `PATH`, `HOME`, `TMPDIR` ni nada `RUNNER_*`.
8. **Huella sin dato = recompilar.** La huella "de la app instalada" es la que el runner guardó la última vez que compiló bien en ese simulador (`<RUNNER_WORK_DIR>/recording/huellas.json`). **La primera grabación de un runner siempre compila** (hasta 40 min), aunque la app ya esté instalada; también si `simctl get_app_container` dice que no está. Si una compilación falla, la huella guardada se borra.
9. **El código del branch base** sale de `RepoMirror.checkoutBase`: `fetch` del espejo, clon local (`git clone --no-checkout` desde el espejo, objetos enlazados) y `checkout --detach` del commit de `origin/<base>` con `core.hooksPath=/dev/null`. `git` lo sigue invocando solo el espejo, y borrar la carpeta basta para limpiar.
10. **Procesos en grupo propio.** `spawnProcess` gana `cwd`, `env`, `processGroup` y `killGraceMs`. En grupo, cortar manda la señal a todo el grupo, y cuando el principal termina se mata lo que quede de él. Con gracia, primero `SIGTERM` (`SIGINT` desde el defecto de la prueba manual, ver abajo) y a los 10 s `SIGKILL`, para que corra el `trap` del script (que detiene su grabación y borra su carpeta temporal, donde Maestro deja lo tecleado). Por si acaso, `TMPDIR` apunta dentro de la carpeta de trabajo, que se borra siempre.
11. **Limpieza** al terminar, fallar, cancelar o vencer: detener la prueba y Metro, `xcrun simctl terminate` de la app, matar todo proceso cuya línea de comando contenga la carpeta de trabajo (`ps`) y borrarla; recién entonces se informa el final. Al arrancar, el runner hace lo mismo con `recording/work` y cierra la app de cada receta.
12. **Credenciales**: el runner lee el archivo de la receta (líneas `CLAVE=valor`) solo para tachar sus valores de 4 caracteres o más (`[oculto]`) en cada línea de log y en el error final. No lo copia, no lo sube y no lo nombra salvo por su ruta. Si el archivo no existe, la grabación falla antes de preparar nada.
13. **Tiempos**: el reloj arranca al tomar el trabajo, con 10 minutos; al decidir que hay que compilar pasa a 40. El trabajo lleva además `maxDurationSeconds` de 45 minutos como dato. El video se recorta a 5 minutos (`ffprobe` + `ffmpeg -t 300 -c copy`).
14. **Metro** lo arranca el runner antes de compilar y de la prueba, y espera a que `/status` diga `packager-status:running` (2 min). Si el puerto ya responde (un Metro abierto a mano), falla: la app cargaría otro código.
15. **Si la prueba falla**, el video se sube igual y el paso falla con el código de salida del script.
16. **Con el driver falso** (`RUNNER_DRIVER=fake` y `RUNNER_RECORDING=1`) la grabación se simula entera con `FakeRecordingHost` y una receta de mentira para cualquier proyecto: sirve para ver `waiting_emulator` y los archivos en el panel sin un Mac preparado.

### Desvíos del plan

- **El video lo graba el script del proyecto** (decisión 3), no el runner con `simctl`. El módulo del runner sigue sabiendo grabar, recortar y recomprimir; lo que no hace es arrancar `recordVideo` por su cuenta.
- **El trabajo de una grabación es otro esquema** (`runnerRecordingJobSchema`), no el de agente con campos vacíos; `runnerClaimResponseSchema` acepta los dos. El de agente lleva `kind` opcional.
- **`createRecordingRun` es una función aparte** de `createRun` (que exige agente): la regla de CLAUDE.md «quien cree ejecuciones debe llamar a `createRun`» vale para las de agente.
- **No hay tabla nueva para la receta ni nada en el panel**: la receta vive solo en el host, como pide la arquitectura. La pantalla Runners solo dice «graba (simulador)».
- **`pnpm test:sbx` no graba**: grabar necesita el simulador y credenciales; queda para la prueba manual.
- La vista del flujo no muestra el nombre de la prueba en el paso Grabación: está en la ejecución del paso.

### Lo que la fase siguiente necesita saber

- **Fase 21**: `flowExecutionProblems` rechaza `source: 'branch'` (409) y `startRecordingRun` (`flows/service.ts`) también lo cierra como fallido por si llega una versión vieja. El `check` `runs_kind_shape` exige hoy `work_branch` nulo en una grabación: grabar el branch del agente obliga a relajarlo en una migración. `runnerRecordingJobSchema` no trae branch ni bundle.
- La huella se calcula en `recording/fingerprint.ts` (`nativeFingerprint`); para comparar la del branch del agente con la del base basta con llamarla sobre los dos clones. Para la lista de archivos nativos cambiados hará falta otra función.
- El módulo de grabación (`recording/recording.ts`) está escrito como etapas en orden: preparar, validar, simulador, huella, dependencias, Metro, compilar, prueba, video. La fase 21 cambia "Metro" por "servir el bundle".
- `RecordingHost` es la frontera para probar: `FakeRecordingHost` simula todo el host.

### Cómo se cubrió el criterio de terminado

| Criterio | Prueba |
|---|---|
| Devuelve el `.mp4` y los pantallazos | `recording.test.ts`, «la primera vez compila; graba la prueba y sube su video y pantallazos, sin el del ingreso»; en el servidor, `flow-runs.test.ts`, «graba una prueba del branch base y entrega el video y los pantallazos» |
| Dos a la vez: se encolan y el segundo muestra `waiting_emulator` | `flow-runs.test.ts`, «dos flujos que graban a la vez: el segundo espera al simulador»; y en el runner, «declara el cupo, pide los dos tipos y no toma otra grabación mientras graba» |
| Prueba inexistente o fuera de la carpeta: rechazada sin ejecutar nada | `recording.test.ts`, «la prueba se valida antes de ejecutar nada» (5 casos) y `resolveTestFile` (enlaces simbólicos, `..`, rutas absolutas); en el motor, «un nombre inválido no encola nada» |
| Cancelar a mitad no deja procesos vivos | `recording.test.ts`, «cancelar a mitad de la prueba detiene todo, mata lo que quede y borra la carpeta»; con procesos de verdad, `sbx.test.ts` («con grupo propio, cortar mata también a los hijos», «con gracia…») y `recording.test.ts`, «un proceso de fondo se encuentra por su carpeta y se detiene con sus hijos» |

Pruebas nuevas: 7 en el servidor (`flow-runs.test.ts`, «paso Grabación»), 46 en `apps/runner/src/recording/recording.test.ts`, 2 en `repo-mirror.test.ts` (`checkoutBase` con `git` de verdad), 4 en `packages/sandbox/src/sbx.test.ts`, 2 en `packages/core/src/flows.test.ts` y 1 en `apps/web/src/App.test.tsx`.

### Prueba manual pendiente

Hace falta: el Mac con el simulador encendido y la app de depuración, Maestro, `ffmpeg`, el archivo de credenciales de pruebas y el panel. Ninguna app de Slack cambia. Los pasos 1 a 3 preparan; del 4 al 8 se graba de verdad (no gasta tokens de motor, pero el ingreso lee el buzón y la prueba llama al ambiente `dev`). **Elige pruebas que solo lean**, como `movimientos/lista.yaml`: varias de `transferencias/` mueven dinero.

1. **Migración y código nuevo.** `docker compose up -d --build` (aplica `0010_grabacion` al arrancar) y `curl -f http://localhost:3100/health`. Después `pnpm build` (el runner compilado no se actualiza solo).
2. **Branch base del proyecto de referencia.** En el remoto, `DEV` (el `HEAD`) solo trae `.github`; las pruebas y `e2e/soporte/ejecutar.sh` están en `feature/mvp-v1`. El runner graba `default_branch`, así que con `DEV` toda grabación falla con «El repo no tiene la carpeta de pruebas…». Cambiarlo en el panel (Proyectos) afecta también al branch del que nacen los `code-mill/…` de los flujos que escriben: **es una decisión tuya**. Para esta prueba basta un proyecto aparte con la misma URL y `feature/mvp-v1` como base.
3. **Receta y runner.** Escribe la receta (formato en `docs/guias/grabacion.md`; un borrador para el proyecto de referencia va en el informe de la fase) en un archivo fuera del repo, por ejemplo `~/.config/code-mill/recetas-grabacion.json`, con el **nombre del proyecto tal como está en el panel**, el UDID del simulador (`xcrun simctl list devices booted`), `credentialsFile` apuntando al archivo de credenciales, `ENVFILE` en `env` (relativo a `apps/mobile`, como pide el README del proyecto para Metro) y un comando de compilar que apunte a ese simulador. En `.env.runner`: `RUNNER_DRIVER=sbx`, `RUNNER_RECORDING=1`, `RUNNER_RECORDING_RECIPES=<ruta>`. Cierra cualquier Metro abierto (puerto 8081). `pnpm runner`: el log debe decir `grabaciones: activas (1 recetas)` y la pantalla Runners, «graba (simulador)».
4. **Grabación que recompila** (la primera en este runner siempre compila: no hay huella guardada). Crea un flujo con un paso Grabación (`"test": "movimientos/lista.yaml"`) seguido de una Entrega de archivos del paso, asígnalo a `agente-question` y menciónalo en el canal del proyecto. Mientras espera al runner el flujo dice «Esperando simulador». El log de la ejecución del paso debe recorrer: branch base, simulador, «no hay huella… se compila», instalar, Metro listo, compilar, la prueba (con las credenciales como `[oculto]`), y el hilo recibe `grabacion.mp4` y los pantallazos. Anota cuánto tardó. Comprueba que **ningún pantallazo ni el video muestran la pantalla de ingreso**.
5. **Grabación rápida.** Lanza el mismo flujo otra vez: el log dice «lo nativo no cambió: solo se carga el JavaScript» y no compila. Anota cuánto tardó.
6. **Cancelar a mitad.** Lánzalo y escribe `cancelar` en el hilo mientras corre la prueba. El flujo queda «Cancelado». Después: `ps -A -o pid,command | grep recording/work` no debe mostrar nada, `ls <RUNNER_WORK_DIR>/recording/work` debe estar vacía, `lsof -iTCP:8081 -sTCP:LISTEN` sin nada, y la app cerrada en el simulador.
7. **Dos a la vez.** Lanza el flujo desde dos hilos casi a la vez: el segundo muestra «Esperando simulador» en el panel hasta que termina el primero, y luego graba.
8. **Prueba inexistente.** Cambia la prueba del flujo por `no/existe.yaml`: el paso falla con «La prueba no/existe.yaml no existe en la carpeta de pruebas…» y el log no muestra ni simulador ni Metro.
9. Al final, devuelve `.env.runner` a como estaba si no quieres dejar la grabación activa.

Si todo pasa, cambiar el estado de la fase a «Terminada» en `docs/fases/README.md`.

### Decisiones del usuario para la prueba manual (4 dic 2026)

- **Acepta el desvío del video:** lo graba el script de soporte del proyecto y el runner descarta el del ingreso. Queda aceptado el riesgo de que una prueba que muestre el perfil deje ver el correo del usuario de pruebas en el video. La fase 21 no debe revertirlo.
- **Acepta un proyecto aparte para la prueba**, con la URL del proyecto de referencia y `feature/mvp-v1` como branch base. Solo lee. El proyecto de referencia no cambia.
- **Canal:** uno nuevo que crea el usuario e invita a `agente-question`. Pendiente.
- **App:** Banco B, ambiente `dev`. El borrador de receta del informe decía `bancoA` y `banco-a.dev.env`, así que al armar la receta real hay que poner la marca y el `ENVFILE` de Banco B y comprobar el bundle id con `xcrun simctl listapps <UDID>` (solo lectura).
- **Simulador:** iPhone 18 Pro (`CBAEB5A3-EBAF-4048-905B-E1DC2E522998`). El usuario apaga el otro antes de grabar y la receta usa `yarn app:run` tal cual.
- **Credenciales:** `/Users/jesussierra/.config/banca-digital-e2e/.env`. Nadie lo ha abierto.
- El usuario autorizó construir las fases 21 a 23 antes de esta prueba. Si la prueba encuentra defectos, la 21 puede necesitar retoques.

### Defecto de la prueba manual (4 dic 2026)

**Qué pasó.** Se canceló una grabación durante el ingreso. El runner cortó el grupo de la prueba con `SIGTERM` (a los 10 s, `SIGKILL`) y barrió con `SIGKILL` lo que usaba la carpeta de trabajo. El script del proyecto graba con `xcrun simctl io <udid> recordVideo … &` y lo detiene con `kill -INT`, también en su `trap EXIT`. `recordVideo` solo cierra la grabación del lado del simulador con `SIGINT`: el `SIGTERM` al grupo le llegó a él directamente, murió y la grabación quedó abierta **dentro del simulador**. Desde entonces cada `recordVideo` fallaba con «A recording is already in progress» (código 16). El script lo ignora, así que la prueba pasaba (RESULTADO: OK) sin video, y el paso terminaba con «no dejó video». Así fallaron las dos grabaciones siguientes. Se arregla reiniciando el simulador (Device > Restart).

**Corrección.**

1. `spawnProcess` acepta `graceSignal`, la señal de la gracia (por defecto `SIGTERM`: `sbx` no cambia). `HostRecordingHost` usa **`SIGINT` para todo programa de una grabación**: la prueba, Metro, instalar, compilar y `ffmpeg`. Es el Ctrl-C de una terminal, para el que están hechos el script, yarn, Metro y `ffmpeg`. La gracia sigue siendo de 10 s, con `SIGKILL` después.
2. Durante esa gracia, `spawnProcess` ya no mata el grupo en cuanto termina el principal. Antes lo hacía, y un script que sale enseguida con `SIGINT` dejaba a `recordVideo` sin tiempo para cerrar. Ahora el resto del grupo tiene lo que quede de la gracia, y el proceso no se da por terminado hasta que el grupo entero terminó (o vence la gracia y se mata). Fuera de un corte con gracia, todo sigue igual.
3. El orden gracia → barrido ya se cumplía: `cleanup` espera a la prueba (en primer plano) y a Metro antes de `killLeftovers`. Ahora lo fija una prueba.
4. **Comprobación del grabador** (`RecordingHost.checkRecorder`). Corre después de comprobar el simulador y de la salida sin video por cambio nativo, y antes de instalar, de Metro, de compilar y de la prueba. Arranca `xcrun simctl io <udid> recordVideo --codec h264 --force <trabajo>/tmp/sonda-grabador.mp4`, lo detiene con `SIGINT` en cuanto dice «Recording started» (o a los 1,5 s) y borra el archivo. Si sale con código 16 o con «already in progress»/«Resource busy», o si no cierra con `SIGINT` y hay que matarla (entonces la sonda misma pudo dejar la grabación abierta), el paso falla sin ejecutar nada del repo: «El simulador tiene una grabación abierta de una corrida anterior; reinícialo (Device > Restart) y vuelve a lanzar». Un fallo de otro tipo no se toma por ocupado: deja un aviso en el log y la grabación sigue. Va fuera de `run` para que `FakeRecordingHost` lo simule (`recorder`) sin cambiar la lista de programas de las pruebas.
5. Si la prueba pasa sin video, el error ahora nombra la causa probable (el grabador del simulador ocupado) y pide reiniciar el simulador. Si la salida de la prueba dijo «already in progress», lo da por hecho.

**Pruebas.** En `sbx.test.ts`, con procesos de verdad: un script que sale en el acto con `SIGINT` y un hijo de fondo (node, porque un `sh` no interactivo arranca sus trabajos de fondo con `SIGINT` ignorado) que atrapa `SIGINT` y tarda en cerrar. Sin el cambio del punto 2, esa prueba falla. Otra prueba cubre el `SIGKILL` al vencer la gracia. En `recording.test.ts`: `HostRecordingHost.run` corta con `SIGINT`; `checkRecorder` contra un `simctl` simulado (libre, ocupado con código 16, otro fallo); el barrido llega después de la prueba y de Metro; con el grabador ocupado se falla sin instalar, compilar ni correr la prueba; con estado desconocido se avisa y se graba; y los dos mensajes de «pasó pero no dejó video».

**Pendiente a mano.** Hay que recompilar el runner (`pnpm build`) y reiniciarlo para que tome el cambio. Si el simulador sigue con la grabación abierta, se reinicia una vez (Device > Restart). Después, repetir el paso 6 (cancelar a mitad) y lanzar otra grabación: debe dejar video.

**De paso.** `apps/runner/vitest.config.ts` y `eslint.config.js` ignoran `data/`, la carpeta de trabajo de un runner arrancado desde `apps/runner`. Con un runner vivo, sus clones (con pruebas y configuración de ESLint propias) hacían fallar `pnpm test` y `pnpm lint`.

### Resultado de la prueba manual (4 dic 2026)

Con el usuario, en su Mac: proyecto aparte `grabacion-prueba` (repo de referencia, base `feature/mvp-v1` en `2912dc2`), receta de Banco B dev en el iPhone 18 Pro, canal #agente-grabacion, flujo `grabacion-base` (Grabación de `movimientos/lista.yaml` y Entrega de archivos) asignado a `agente-question`. No gastó tokens.

| Paso | Resultado |
|---|---|
| 3. Runner | `grabaciones: activas (1 recetas)` y «graba (simulador)» en Runners. |
| 4. Grabación que recompila | Bien: 4 min 24 s (compilar e instalar, unos 2 min). Llegaron `grabacion.mp4` y 2 pantallazos; `00-ingreso.mp4` no se subió y el usuario confirmó que ni el video ni los pantallazos muestran el ingreso. |
| 5. Grabación rápida | Bien: 2 min 10 s, «lo nativo no cambió: solo se carga el JavaScript». |
| 6. Cancelar a mitad | Limpieza bien (sin procesos, carpeta vacía, 8081 libre, app cerrada), pero dejaba una grabación abierta dentro del simulador: ver «Defecto de la prueba manual». Con la corrección (`d0595a5`) y el simulador reiniciado una vez, se repitió: cancelado a los 31 s y el grabador quedó libre. |
| 7. Dos a la vez | Antes de la corrección, la cola funcionó (`waiting_emulator`) pero las dos fallaron sin video por el defecto. Después: las dos dejaron video, 2 min 24 s y 4 min 31 s (la segunda esperó al simulador y arrancó sola). |
| 8. Prueba inexistente | Bien: falla en 2 s con «La prueba no/existe.yaml no existe en la carpeta de pruebas (apps/mobile/e2e) del branch base», sin simulador ni Metro. |

Observaciones que no se corrigieron:

- La compilación llena el log con más de mil líneas «Building the app…» (la animación de React Native); el runner las corta con «se omiten las líneas siguientes», pero ensucian el log.
- El script del proyecto imprime «RESULTADO: OK» cuando se lo interrumpe; no afecta (la ejecución queda `cancelled` y no sube nada). El repo de referencia es de solo lectura.
- Una vez, tras reiniciar el runner, la grabación falló porque algo respondía en el puerto 8081; un momento después no había nada escuchando y el reintento fue bien. No se identificó qué era.
- Con `RUNNER_EVIDENCE_DIR` activo, la grabación que pasó dejó su evidencia en la carpeta del host (`grabacion-prueba/movimientos/lista.yaml/<commit>/`), sin `00-ingreso`.
