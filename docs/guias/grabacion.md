# Grabación en el host

Un paso **Grabación** de un flujo corre en el Mac del runner una prueba de Maestro que ya existe en el repo del proyecto y entrega el video y unos pantallazos como archivos del paso. Graba el **branch base** (`source: base`, desde la fase 20) o el **branch que escribió un agente** (`source: branch`, desde la fase 21).

El diseño está en «Grabación en el host» de [`arquitectura.md`](../arquitectura.md). Esta guía dice cómo preparar el Mac y cómo escribir la receta.

## Qué corre en el host (regla 10)

Solo durante un paso Grabación y solo en un runner con `RUNNER_RECORDING=1`. Siempre:

- `git`, desde el espejo del repo: un clon local del branch base en una carpeta de trabajo propia (`<RUNNER_WORK_DIR>/recording/work/<ejecución>/repo`), sin hooks ni remoto. El espejo se pone al día con la cuenta de git del proyecto, si tiene (perfil de `RUNNER_GIT_ACCOUNTS`, como en una ejecución de agente); si este runner no tiene el perfil, la grabación falla antes de clonar y sin ejecutar nada.
- `xcrun simctl` (comprobar el simulador, ver si la app está instalada, cerrarla), `ffprobe` y `ffmpeg` (recortar, recomprimir y sacar pantallazos del video), y `ps` para limpiar.
- El **script de la prueba del branch base**, que hace el ingreso y corre Maestro con **la prueba del branch base**. Siempre corre en el clon del base, con la prueba y los subflujos del base, también al grabar el branch de un agente: de ese branch nunca se lee la prueba.

Lo demás depende de qué se graba:

| Caso | Qué más corre en el host |
|---|---|
| **Branch base** (`source: base`) | Del branch base: instalar dependencias (`install`), Metro y, solo si cambió lo nativo o la app no está instalada, compilar (`build`). |
| **Branch del agente, sin cambio nativo** | Nada del branch del agente: solo se **sirve su bundle** de JavaScript (generado en su sandbox) con un servidor de archivos del propio runner, sin Metro. La prueba es la del base. Del base, instalar y compilar solo si la app instalada no es la del base. |
| **Branch del agente, cambio nativo, sin autorización** (aún no se respondió, se respondió «sin video», venció la pregunta o el flujo no tiene hilo) | Nada del branch, ni del base: se comparan las huellas, se informa la lista de archivos nativos cambiados y termina sin video. No se instala, no se compila y no se corre la prueba. |
| **Branch del agente, cambio nativo, con «compilar» en Slack** | Del **branch del agente**: instalar dependencias y compilar (sus scripts de instalación y de compilación corren en el Mac). Su bundle, servido igual que arriba. Después de la prueba, del base: instalar y compilar para dejar otra vez la app del base. |

Del clon del branch del agente solo se leen su commit (para comprobar que el bundle es de él) y los archivos de la huella de lo nativo (se hashean, no se interpretan); únicamente se ejecuta algo de él al compilar con autorización.

Del plano de control solo llegan el **nombre de la prueba**, el nombre del branch (`code-mill/…`) y cuál es el bundle. El runner comprueba, antes de ejecutar nada, que la prueba sea un archivo de la carpeta de pruebas de la receta: con la forma admitida, sin `..`, sin enlaces simbólicos en ningún tramo y con la extensión esperada. Los comandos salen de la receta, que vive en un archivo del host.

Todos los procesos corren sin shell, con los argumentos en lista, en un grupo de procesos propio y con un **entorno mínimo**: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `LC_CTYPE`, `DEVELOPER_DIR` (los que tenga el runner), `TMPDIR` dentro de la carpeta de trabajo y las variables de la receta. El token del runner y la dirección del plano de control **no** llegan al código del repo.

## Preparar el Mac, una sola vez

1. **Xcode** con el simulador de iOS. Enciende el simulador en el que se graba y anota su UDID:

   ```sh
   xcrun simctl list devices booted
   ```

   La receta exige el UDID: con varios simuladores encendidos, "el primero" no es estable.

2. **La app de depuración** de la variante instalada en ese simulador. Si no está, o el runner no tiene registrada su huella, la primera grabación la compila (hasta 40 minutos).
3. **Maestro** (`~/.maestro/bin/maestro`), **ffmpeg** y **ffprobe** (`brew install ffmpeg`), y lo que el proyecto necesite para Metro y para compilar (Node, Yarn, Ruby/Bundler y CocoaPods). El runner busca `ffmpeg`, `ffprobe` y `xcrun` en su `PATH` al arrancar y no arranca si falta alguno; `RUNNER_FFMPEG` y `RUNNER_FFPROBE` permiten dar la ruta.
4. **El archivo de credenciales de pruebas**, fuera de cualquier repo, con permisos solo para tu usuario (`chmod 600`). Su formato lo pone el script de soporte del proyecto; el runner no lo copia ni lo sube: pasa su ruta a los comandos y lee sus valores solo para tacharlos (`[oculto]`) de los eventos.
5. **Nada escuchando en el puerto de Metro** (8081 por defecto): la grabación arranca su propio Metro sobre el branch base, y si el puerto ya está ocupado, falla. Cierra el Metro que tengas abierto a mano antes de grabar.
6. El proyecto registrado en el panel con el **branch base** que tiene las pruebas: el runner graba el branch base (`default_branch`) del repo de la Grabación, que es el principal del proyecto si el paso no nombra otro (`config.repo`). La receta es una por proyecto: en un proyecto con varios repos, apunta al repo que tiene la app. Si en ese branch no está la carpeta de pruebas, toda grabación falla con «El repo no tiene la carpeta de pruebas…».

## Activar la grabación en el runner

En `.env.runner`:

```sh
RUNNER_RECORDING=1
RUNNER_RECORDING_RECIPES=/Users/<tú>/.config/code-mill/recetas-grabacion.json
# RUNNER_FFMPEG=/opt/homebrew/bin/ffmpeg
# RUNNER_FFPROBE=/opt/homebrew/bin/ffprobe
```

Después `pnpm build` y `pnpm runner`. Al registrarse declara una grabación a la vez (un simulador): la pantalla Runners lo muestra como «graba (simulador)». Las grabaciones tienen ese cupo propio: no cuentan para la concurrencia global ni para `RUNNER_CAPACITY`, que son de sandboxes.

Con `RUNNER_DRIVER=fake` y `RUNNER_RECORDING=1` la grabación se **simula** (no se necesitan simulador, Maestro ni recetas): sirve para recorrer en el panel un flujo con Grabación, ver `waiting_emulator` y los archivos. El repo simulado tiene las pruebas `inicio.yaml` y `auth/ayuda.yaml`.

## La receta

Un archivo JSON con una receta por proyecto, con el **nombre que el proyecto tiene en el panel**. Un proyecto sin receta no puede grabar: su paso falla con ese motivo. El runner valida el archivo al arrancar y no arranca si tiene un error (el mensaje dice el campo, nunca el valor).

Ejemplo, con datos de mentira:

```json
{
  "projects": {
    "mi-app": {
      "appDir": "apps/mobile",
      "testsDir": "apps/mobile/e2e",
      "testExtensions": [".yaml"],
      "appId": "com.ejemplo.app.dev",
      "brand": "marcaA",
      "environment": "dev",
      "device": "00000000-0000-4000-8000-000000000000",
      "credentialsFile": "/Users/tu-usuario/.config/mi-app-e2e/.env",
      "fingerprint": ["apps/mobile/ios", "apps/mobile/package.json", "apps/mobile/yarn.lock"],
      "fingerprintExclude": ["apps/mobile/ios/Pods", "apps/mobile/ios/build"],
      "install": [["yarn", "install", "--immutable"]],
      "metro": { "command": ["yarn", "start"], "port": 8081 },
      "build": [
        ["bundle", "exec", "pod", "install", "--project-directory=ios"],
        ["yarn", "app:run", "--brand", "{brand}", "--env", "{environment}", "--platform", "ios"]
      ],
      "test": {
        "command": ["e2e/soporte/ejecutar.sh", "--app-id", "{appId}", "--device", "{device}", "{test}"],
        "videoDir": "{results}",
        "excludeVideos": ["00-ingreso.mp4"]
      },
      "env": { "E2E_ENV_FILE": "{credentialsFile}", "E2E_RESULTADOS": "{results}" },
      "screenshotEverySeconds": 10
    }
  }
}
```

| Campo | Qué es |
|---|---|
| `appDir` | Carpeta de la app dentro del repo; ahí corren todos los comandos. `.` es la raíz. |
| `testsDir` | Carpeta de las pruebas dentro del repo. El nombre de la prueba del paso es relativo a ella (`movimientos/lista.yaml`). |
| `testExtensions` | Extensiones admitidas (por defecto `.yaml` y `.yml`). |
| `appId` | Identificador de la app de depuración en el simulador. |
| `brand`, `environment` | Marca y ambiente de la variante, para los comandos que los citen. |
| `device` | UDID del simulador. |
| `credentialsFile` | Ruta absoluta del archivo de credenciales de pruebas. |
| `fingerprint` | Archivos o carpetas (relativos al repo) que forman la **huella de lo nativo**. |
| `fingerprintExclude` | Lo que no cuenta dentro de ellas (artefactos de compilación). |
| `install` | Comandos para instalar dependencias. Corren en cada grabación: el clon es nuevo. |
| `metro` | El servidor de JavaScript y su puerto. El runner espera a que `http://127.0.0.1:<puerto>/status` diga `packager-status:running` (hasta 2 minutos). |
| `build` | Comandos para compilar e instalar la app en el simulador. Solo corren si cambió la huella o la app no está instalada. |
| `test.command` | Un solo comando que hace el ingreso y corre la prueba, grabando su video. Código 0: la prueba pasó. |
| `test.videoDir` | Dónde deja el video (se busca en subcarpetas). |
| `test.excludeVideos` | Videos que **nunca** se suben: el del ingreso, que muestra el usuario de pruebas. |
| `env` | Variables extra de todos los comandos. No se puede fijar `PATH`, `HOME`, `TMPDIR` ni nada `RUNNER_*`. |
| `screenshotEverySeconds` | Cada cuántos segundos del video se saca un pantallazo (hasta 18). |

**Comandos.** Listas de argumentos, sin shell: nada de `&&`, tuberías ni comodines. El primer elemento es el programa: un nombre que se busca en el `PATH` (`yarn`, `bundle`) o una ruta relativa a `appDir`, que debe quedar dentro del repo (`e2e/soporte/ejecutar.sh`). Un argumento puede citar estos valores, que se reemplazan dentro de él sin partirlo:

| Valor | Qué pone |
|---|---|
| `{appId}`, `{device}`, `{brand}`, `{environment}`, `{credentialsFile}` | Los de la receta |
| `{repo}` | La carpeta del clon del branch base |
| `{results}` | La carpeta de resultados de esta grabación |
| `{test}` | La ruta absoluta de la prueba, ya validada. Solo en `test.command` |

## Cómo corre una grabación

1. Un flujo llega a un paso Grabación: el motor crea una ejecución `recording` en cola, sin agente. Mientras no la tome un runner con simulador, el flujo está en **«Esperando simulador»** (`waiting_emulator`).
2. El runner con cupo libre la reclama, deja el branch base al día en su carpeta de trabajo y valida la prueba. Si no vale, el paso falla **sin ejecutar nada**.
3. Comprueba que el simulador de la receta esté encendido y que su grabador de video esté libre (arranca `simctl io … recordVideo` un segundo a un archivo temporal de la carpeta de trabajo y lo detiene con `SIGINT`), calcula la huella de lo nativo y la compara con la de la app que instaló la última vez (`<RUNNER_WORK_DIR>/recording/huellas.json`).
4. Instala dependencias y arranca Metro. Si la huella cambió, la app no está instalada o no hay huella guardada, **compila**.
5. Corre la prueba. El script hace el ingreso con el usuario de pruebas y graba el video de la prueba.
6. Toma el video de la prueba (nunca los de `excludeVideos`). Si dura más de 5 minutos lo recorta; si pesa más de 50 MiB lo recomprime una vez con `ffmpeg`, y si aún no cabe el paso falla. Saca los pantallazos **del video de la prueba**, así que nunca hay un pantallazo del ingreso.
7. Sube `grabacion.mp4` y `pantalla-NN.png` como archivos del paso. Una Entrega de archivos del paso los lleva al hilo.
8. Pase lo que pase: detiene la prueba y Metro (primero `SIGINT` a cada grupo, como un Ctrl-C, para que su limpieza corra y la grabación del simulador se cierre; a los 10 s, `SIGKILL`), cierra la app, mata todo proceso que siga usando la carpeta de trabajo y la borra. Solo entonces informa el final.

**Tiempos máximos**, desde que el runner toma la grabación: 10 minutos si no recompila, 40 si recompila. El video, 5 minutos.

**La primera vez** en un runner no hay huella guardada: compila aunque la app ya esté instalada. Desde la segunda, solo si cambió lo nativo.

**Si el runner muere a mitad**, al arrancar de nuevo mata los procesos que sigan usando `recording/work`, cierra la app de cada receta y borra esa carpeta.

**Si la prueba falla**, el video se sube igual (sirve para ver qué pasó) y el paso falla con el código de salida del script.

## En un flujo

```json
{ "key": "grabar", "type": "recording", "config": { "test": "movimientos/lista.yaml" }, "next": ["entregar"] },
{ "key": "entregar", "type": "delivery", "config": { "kind": "files", "step": "grabar", "text": "El video de la prueba." } }
```

La prueba también puede salir de la salida de un paso anterior: `"test": { "step": "elegir", "field": "prueba" }`. Ese valor lo escribió un agente: el motor comprueba su forma y el runner, que exista en la carpeta de pruebas.

Elige pruebas que **solo lean**. Una prueba que mueve dinero o cambia datos en el ambiente de pruebas lo hace igual cuando la lanza un flujo.

## Grabar el branch del requerimiento (fase 21)

Para grabar lo que escribió un agente, el flujo necesita dos cosas:

1. Que **todo paso Agente que escribe antes de la Grabación** lleve `"bundle": true`. Al terminar, el agente genera el bundle de JavaScript de desarrollo para iOS en `/home/agent/bundle` (`main.jsbundle` y las imágenes con `--assets-dest`); el prompt se lo pide con el comando de React Native. Lo propio de la variante (por ejemplo `ENVFILE`, que lee la configuración de Metro del proyecto de referencia) lo tiene que saber el agente por su prompt de rol o por el proyecto. El agente necesita Node (la skill `preparar-node`) y la lista de red del proyecto con `nodejs.org` y el registro de paquetes. Si al terminar falta el bundle, o quedan cambios sin commit, el paso falla sin subir el branch.
2. Una Grabación con `"source": "branch"`, y algo que decida qué hacer si no hay video.

```json
{ "key": "desarrollar", "type": "agent", "config": { "agent": "padre-desarrollo", "repoAccess": "write", "bundle": true }, "next": ["grabar"] },
{ "key": "grabar", "type": "recording", "config": { "test": "movimientos/lista.yaml", "source": "branch" }, "next": ["decidir"] },
{ "key": "decidir", "type": "condition", "config": { "step": "grabar", "field": "video", "branches": [{ "values": ["grabado"], "next": ["video"] }], "otherwise": ["sin-video"] } },
{ "key": "video", "type": "delivery", "config": { "kind": "files", "step": "grabar", "text": "El video con el cambio." }, "next": ["branch"] },
{ "key": "branch", "type": "delivery", "config": { "kind": "branch" } },
{ "key": "sin-video", "type": "delivery", "config": { "kind": "branch", "text": "Sin video: el cambio toca lo nativo ({{grabar.cambiosNativos}})." } }
```

Cómo corre:

1. La Grabación toma el bundle del último paso que escribió y terminó bien. El runner saca el branch base y busca en él la prueba: **la prueba sale siempre del branch base**, como los subflujos que cite y el script de soporte. Si la prueba solo existe en el branch del agente, la grabación falla sin ejecutar nada en el host («… debe existir en él»): una prueba nueva tiene que llegar antes al base.
2. Saca el branch del requerimiento (como está en el remoto) y exige que el bundle sea del commit en que está el branch: si algo subió después, falla.
3. Compara la huella de lo nativo del branch con la del base.
   - **Igual:** sirve el bundle en el puerto de Metro y corre la prueba. La app de depuración instalada lo carga como si fuera Metro. El log de la ejecución dice cuándo la app pidió el bundle y qué pidió que el servidor no tiene.
   - **Distinta:** termina sin video con la lista de archivos. Con hilo, el flujo pregunta «Compilar en el host» o «Entregar sin video» (24 horas, o hasta 5 minutos antes de que venza el flujo; sin respuesta, sin video). Con «compilar», otra vuelta compila el branch con los comandos `install` y `build` de la receta, en el clon del branch, graba y vuelve a compilar el base. Sin hilo no se pregunta ni se compila.
4. La salida del paso dice `video` (`grabado` o `sin-video`) y `cambiosNativos`.

El servidor del bundle responde `/status` con `packager-status:running` y la carpeta de la app en `X-React-Native-Project-Root`, como Metro: así `react-native run-ios` (si la receta lo usa para compilar) no abre otro Metro. Si tu comando de compilar arranca su propio servidor por otro camino, agrégale la opción que lo evita (`--no-packager`).

**Tiempos:** 10 minutos si no compila, 40 si compila el base, 80 si compila el branch y reinstala el base.

## Carpeta de evidencias

Si el runner tiene `RUNNER_EVIDENCE_DIR` (ruta absoluta de una carpeta que exista), cada grabación que **pasa** deja una copia del video y los pantallazos que subió en `<raíz>/<proyecto>/<prueba>/<commit>/`, con `evidencia.json` (prueba, commit grabado, origen `base` o `branch`, branch, fecha e id de la ejecución). Nunca copia los videos de `excludeVideos` ni nada del archivo de credenciales; si la prueba falla, no copia nada. La copia es atómica y, si falla, la grabación vale igual con un aviso en su log. Se conservan las 5 más recientes del runner por prueba y por origen.

Un paso Agente con `"evidence": true` recibe la carpeta de su proyecto, de solo lectura, en `/home/agent/evidencias`: así un agente verificador puede entregar un video ya grabado en vez de grabar otra vez. Solo vale un video cuyo commit sea el actual del branch base. Diseño, ejemplo de flujo y prueba manual: [`fases/evidencias.md`](../fases/evidencias.md).

### Agregar un video a mano

El script del proyecto deja sus videos en `apps/mobile/e2e/resultados/<fecha>/NN-<ruta-con-guiones>.mp4`, sin decir de qué commit son. Para reutilizar uno:

1. El commit es el `git rev-parse HEAD` del checkout **con el que se grabó**, en el momento de grabar. Si no lo sabes con certeza, no lo agregues: un video con el commit equivocado se descarta o, peor, se entrega como si mostrara el código actual.
2. `pnpm evidencias:agregar --proyecto <nombre-en-el-panel> --prueba movimientos/lista.yaml --commit <sha de 40> --video <ruta absoluta .mp4> [--pantallazos <carpeta absoluta>]` (la raíz sale de `RUNNER_EVIDENCE_DIR` en `.env.runner`, o de `--raiz`). Usa rutas absolutas: una relativa se lee desde la raíz de code-mill.

Valida proyecto, prueba (con las extensiones de la receta si la hay), commit (40 hexadecimales) y video (`.mp4`, hasta 50 MiB), y **rechaza el video del ingreso** (`00-ingreso*` y los `excludeVideos` de la receta, también a través de un enlace). Queda con origen `manual`; la retención no lo borra.

## Diagnóstico

- El log de la ejecución de la grabación (Ejecuciones → la del paso) trae cada etapa y la salida de cada comando, con las credenciales tachadas.
- «no está encendido»: el UDID de la receta no figura en `xcrun simctl list devices booted`.
- «El simulador tiene una grabación abierta de una corrida anterior»: una grabación del simulador quedó abierta, porque a un `simctl io … recordVideo` lo mataron sin `SIGINT` (un runner anterior a la corrección, un `kill` a mano o un runner muerto con `kill -9`). Desde entonces todo `recordVideo` falla con «A recording is already in progress» (código 16). Reinicia el simulador (Device > Restart) y vuelve a lanzar. El runner lo comprueba antes de instalar o compilar nada.
- «pasó pero no dejó video»: el script de la prueba ignoró un fallo de su grabación. Casi siempre es el mismo grabador ocupado: busca «already in progress» en el log de la prueba y reinicia el simulador. Si no aparece, revisa que `test.videoDir` sea donde el script deja el video.
- Tu script de prueba debe detener su grabación con `kill -INT` y esperarla (`wait`), también en su `trap`: el runner le manda `SIGINT` a todo el grupo y le da 10 s antes de `SIGKILL`.
- «ya tiene un servidor»: hay algo escuchando en el puerto de Metro (`lsof -iTCP:8081 -sTCP:LISTEN`).
- «no tiene receta de grabación»: el nombre del proyecto en la receta no coincide con el del panel, o el runner arrancó sin `RUNNER_RECORDING_RECIPES`.
- Para forzar una recompilación, borra la entrada del proyecto en `<RUNNER_WORK_DIR>/recording/huellas.json`.
- «el bundle de JavaScript es del commit…»: el branch recibió commits después del paso que generó el bundle (otro paso que escribe sin `bundle`, o un push a mano).
- «la app pidió …, que el servidor del bundle no tiene»: la app pidió algo que Metro sabría servir y un bundle generado no trae. Si es una imagen, revisa que el agente haya usado `--assets-dest`.
