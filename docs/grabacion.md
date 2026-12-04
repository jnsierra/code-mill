# Grabación en el host

Un paso **Grabación** de un flujo corre en el Mac del runner una prueba de Maestro que ya existe en el repo del proyecto y entrega el video y unos pantallazos como archivos del paso. Desde la fase 20 se graba el **branch base**; grabar el branch que escribió un agente llega con la fase 21.

El diseño está en «Grabación en el host» de [`arquitectura.md`](arquitectura.md). Esta guía dice cómo preparar el Mac y cómo escribir la receta.

## Qué corre en el host (regla 10)

Solo durante un paso Grabación y solo en un runner con `RUNNER_RECORDING=1`:

- `git`, desde el espejo del repo: un clon local del branch base en una carpeta de trabajo propia (`<RUNNER_WORK_DIR>/recording/work/<ejecución>`), sin hooks ni remoto.
- Del **branch base**, lo que la receta nombra: la instalación de dependencias (`yarn install`), el servidor de JavaScript (Metro), la compilación (solo si cambió lo nativo) y el script de la prueba, que hace el ingreso y corre Maestro.
- `xcrun simctl` (comprobar el simulador, ver si la app está instalada, cerrarla), `ffprobe` y `ffmpeg` (recortar, recomprimir y sacar pantallazos del video), y `ps` para limpiar.

Del plano de control solo llega el **nombre de la prueba**. El runner comprueba, antes de ejecutar nada, que sea un archivo de la carpeta de pruebas de la receta: con la forma admitida, sin `..`, sin enlaces simbólicos en ningún tramo y con la extensión esperada. Los comandos salen de la receta, que vive en un archivo del host.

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
6. El proyecto registrado en el panel con el **branch base** que tiene las pruebas: el runner graba `default_branch`. Si en ese branch no está la carpeta de pruebas, toda grabación falla con «El repo no tiene la carpeta de pruebas…».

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
3. Comprueba que el simulador de la receta esté encendido, calcula la huella de lo nativo y la compara con la de la app que instaló la última vez (`<RUNNER_WORK_DIR>/recording/huellas.json`).
4. Instala dependencias y arranca Metro. Si la huella cambió, la app no está instalada o no hay huella guardada, **compila**.
5. Corre la prueba. El script hace el ingreso con el usuario de pruebas y graba el video de la prueba.
6. Toma el video de la prueba (nunca los de `excludeVideos`). Si dura más de 5 minutos lo recorta; si pesa más de 50 MiB lo recomprime una vez con `ffmpeg`, y si aún no cabe el paso falla. Saca los pantallazos **del video de la prueba**, así que nunca hay un pantallazo del ingreso.
7. Sube `grabacion.mp4` y `pantalla-NN.png` como archivos del paso. Una Entrega de archivos del paso los lleva al hilo.
8. Pase lo que pase: detiene la prueba (primero `SIGTERM` al grupo, para que su limpieza corra; a los 10 s, `SIGKILL`) y Metro, cierra la app, mata todo proceso que siga usando la carpeta de trabajo y la borra. Solo entonces informa el final.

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

## Diagnóstico

- El log de la ejecución de la grabación (Ejecuciones → la del paso) trae cada etapa y la salida de cada comando, con las credenciales tachadas.
- «no está encendido»: el UDID de la receta no figura en `xcrun simctl list devices booted`.
- «ya tiene un servidor»: hay algo escuchando en el puerto de Metro (`lsof -iTCP:8081 -sTCP:LISTEN`).
- «no tiene receta de grabación»: el nombre del proyecto en la receta no coincide con el del panel, o el runner arrancó sin `RUNNER_RECORDING_RECIPES`.
- Para forzar una recompilación, borra la entrada del proyecto en `<RUNNER_WORK_DIR>/recording/huellas.json`.
