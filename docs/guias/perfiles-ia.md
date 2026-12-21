# Perfiles de IA por proyecto

Para quien administra el host de un runner. Un perfil de IA hace que las ejecuciones de un proyecto corran con una suscripción de Claude y de Codex distinta del login global de `sbx`. El diseño está en [`arquitectura.md`](../arquitectura.md#perfiles-de-ia-por-proyecto) y lo medido con `sbx`, en [`fases/multi-proyecto/M0-viabilidad.md`](../fases/multi-proyecto/M0-viabilidad.md).

> **Estado (11 dic 2026):** el código está terminado y probado con el driver falso. Falta la prueba con `sbx` y credenciales reales; lo pendiente está en [`fases/multi-proyecto/M4-perfiles-ia.md`](../fases/multi-proyecto/M4-perfiles-ia.md). Hasta entonces, lo que esta guía dice de qué credencial sirve sale de la M0.

## Qué vive dónde

| Dónde | Qué hay |
|---|---|
| Panel y base (`projects.engine_profile`) | Solo el **nombre** del perfil, como `banco`. |
| Trabajo que recibe el runner | Solo el nombre. |
| Host del runner (`RUNNER_ENGINE_PROFILES`) | De dónde sale la credencial de cada motor: un archivo o un programa. |
| Proxy de `sbx`, mientras dura la ejecución | La credencial, registrada solo para el sandbox de esa ejecución. |
| Sandbox, eventos, registro del runner, artefactos | Nunca el valor. En los eventos queda `perfil de IA: banco (anthropic)`. |

El login global de `sbx` (`sbx secret ls` muestra `anthropic` y `openai` con alcance `global`) no se toca: sigue siendo la credencial de los proyectos sin perfil.

## Configurar un perfil

1. Guarda cada credencial en un archivo de **una sola línea**, fuera del repo, de `RUNNER_WORK_DIR`, de `RUNNER_EVIDENCE_DIR` y de `RUNNER_REFERENCE_DIR`, con permisos 0600:

   ```sh
   mkdir -p ~/.code-mill && chmod 700 ~/.code-mill
   pbpaste > ~/.code-mill/banco.anthropic      # o escríbela con un editor; no la pongas en un comando
   chmod 600 ~/.code-mill/banco.anthropic
   ```

2. Escribe el archivo de perfiles (JSON; no lleva ningún valor) y apunta a él con `RUNNER_ENGINE_PROFILES` (ruta absoluta) en `.env.runner`:

   ```json
   {
     "profiles": {
       "banco": {
         "anthropic": { "file": "/Users/ana/.code-mill/banco.anthropic" },
         "openai": { "file": "/Users/ana/.code-mill/banco.openai" }
       },
       "personal": { "anthropic": { "command": ["/usr/local/bin/mi-token", "personal"] } }
     }
   }
   ```

   - Nombre del perfil: minúsculas, números y guiones, empieza por letra, 32 como mucho; 64 perfiles como mucho.
   - `anthropic` es la credencial de Claude y `openai` la de Codex. Un perfil puede traer una o las dos.
   - Fuente `file`: ruta absoluta a un archivo normal, 0600.
   - Fuente `command`: programa con ruta absoluta y sus argumentos **en lista**. No pasa por un shell y corre con un entorno mínimo (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `TMPDIR`), sin el token del runner. Debe imprimir la credencial en una línea y terminar con código 0 en menos de 30 s.

3. Reinicia el runner. Al arrancar valida el archivo (si no vale, **no arranca** y dice por qué) y escribe `perfiles de IA: banco, personal`. No lee ninguna credencial al arrancar: solo comprueba que cada fuente exista.

4. En el panel, en el proyecto, escribe el nombre en «Perfil de IA del runner» (o `PATCH /api/projects/:id` con `engineProfile`; `null` lo quita). Solo un superadmin edita un proyecto.

Todos los runners que deban tomar ejecuciones de ese proyecto necesitan el perfil con ese mismo nombre.

## Qué credencial sirve

De la M0, con `sbx` v0.55.0:

- **Claude (`anthropic`)**: funcionó una credencial real por la entrada estándar. El token de `claude setup-token` no se probó.
- **Codex (`openai`)**: funcionó una credencial de **suscripción de ChatGPT**. Una API key de plataforma (`sk-…`) probablemente no sirve (el Codex del sandbox llama a `chatgpt.com/backend-api/codex`); no se probó con una real.
- **OAuth por perfil no existe**: `sbx` solo guarda un login OAuth, el global.

## Renovar una credencial que caduca

Una credencial de suscripción caduca. El runner lee la fuente **en cada ejecución**, así que:

- **Fuente `file`**: reescribe el archivo con la credencial nueva (sigue en 0600). Vale desde la siguiente ejecución; no hay que reiniciar el runner ni tocar el panel.
- **Fuente `command`**: el programa decide; si devuelve siempre una credencial vigente (por ejemplo, leyéndola de un gestor de secretos), no hay nada que renovar a mano.

Una ejecución que ya está corriendo sigue con la credencial que se registró al empezar: no se refresca a mitad.

Después de renovar, vuelve a lanzar lo que falló. No hace falta limpiar nada: cada ejecución borra su credencial del proxy al terminar.

## Qué se ve cuando algo falla

| Qué pasa | Qué se ve | Qué hacer |
|---|---|---|
| El motor rechaza la credencial (401, caducada, revocada o de un tipo que no sirve) | La ejecución falla con «El motor rechazó la credencial del perfil de IA «banco» (anthropic): puede haber caducado o no servir para este motor…». El texto que dio el motor está en los eventos de la ejecución. | Renueva la fuente de ese perfil y ese servicio, y vuelve a lanzar. |
| Ningún runner tiene el perfil | La ejecución se queda **en cola**, y en sus eventos hay un estado «en cola» con el motivo: «el runner X no tiene el perfil de IA «banco»: sigue en cola hasta que la pida un runner que lo declare». No vence sola. | Agrega el perfil al runner y reinícialo, corrige el nombre en el proyecto o cancela la ejecución. |
| El runner declaró el perfil pero ya no puede leer la fuente (archivo borrado, permisos abiertos, programa que falla) | La ejecución falla sin crear el sandbox: «No se pudo obtener la credencial del perfil de IA «banco» (anthropic): …». | Arregla la fuente de ese perfil y ese servicio; el mismo motivo queda en el registro del runner. |
| El perfil no trae fuente para el motor del agente | La ejecución **falla** antes de crear el sandbox, sin usar el login global: «El perfil de IA «banco» no tiene credencial de openai, que necesita el motor codex…». | Agrega esa fuente al perfil, o quita el perfil del proyecto. |
| El archivo de perfiles no vale | El runner no arranca. | Corrige lo que diga el mensaje. |

El mensaje de un 401 se decide con una heurística sobre el texto del motor (`looksLikeAuthFailure`). Si el motor rechaza la credencial con un texto que no reconoce, la ejecución falla igual, con el error del motor tal cual.

Los agentes de sistema de cada proyecto (`mejorador-de-skills` y `analista-de-corridas`) son de Claude: en un proyecto cuyo perfil solo trae `openai`, fallan. El perfil debe traer también `anthropic`.

## Ver el estado de las cuentas (pantalla «Cuentas de IA»)

Pantalla global, solo para superadmin. Muestra, por cuenta (el login global y cada perfil) y por motor,
las ventanas de límite de la suscripción: estado, porcentaje usado y hora de reinicio.

**De dónde sale el dato (modo pasivo).** Lo informan Claude y Codex durante las ejecuciones reales:
el adaptador de Claude copia su `rate_limit_event` (`unifiedWindows`: `five_hour`, `seven_day`…) a un
evento `rate_limit`, y el servidor guarda lo último visto en `engine_usage` (`recordRateLimits`). La
cuenta sale del `engine_profile` del proyecto de la ejecución y el motor, de la versión del agente.

- code-mill **no consulta ninguna cuenta ni lee credenciales** para esto: no equivale al `/usage` de Claude Code.
- Solo se actualiza cuando esa cuenta ejecuta algo; la pantalla marca el dato viejo (más de 6 horas, o
  una ventana que ya se reinició).
- Codex no informa el uso mientras anda bien: solo aparece un «Límite alcanzado» sin porcentaje cuando
  rechaza una ejecución por haber llegado al límite (detectado por el texto «usage limit» del error).
- El letrero que dice todo esto no se puede cerrar (`UsageSourceNotice`).

## Comprobar que no queda nada

```sh
sbx ls           # ningún sandbox cm-
sbx secret ls    # solo los de alcance global; ninguno con alcance cm-…
```

Si un runner murió con `kill -9` a mitad de una ejecución, puede quedar la credencial de ese sandbox: el runner la borra al volver a arrancar. A mano: `sbx --no-input secret rm <anthropic|openai> --sandbox <nombre> --force`. **Siempre con `--sandbox` y con `--force`**: sin `--sandbox` se borra el login global, y sin `--force` `sbx` imprime un prefijo del valor.
