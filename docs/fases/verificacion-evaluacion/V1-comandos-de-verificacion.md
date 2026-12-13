# Fase V1. Comandos de verificación en el paso que escribe

## Objetivo

Que la fábrica ejecute las pruebas del proyecto sobre el trabajo de un agente y anote si pasaron, sin que lo diga el propio agente ni otro LLM.

## Requisitos previos

Las fases 12 (push), 15 (motor y salida estructurada) y R2 (repo por ejecución).

## Tareas

- [x] Prueba de viabilidad con `sbx`: los comandos se encuentran sin shell.
- [x] `config.verify` en el paso Agente, su validación y el campo de salida `verificacion` (`packages/core`).
- [x] El trabajo del runner lleva los comandos y el cierre lleva su resultado (`runner-protocol.ts`).
- [x] El runner los corre después del motor y antes del push (`apps/runner/src/job.ts`).
- [x] Columna `runs.verification` (migración `0021_verificacion`) y la conclusión en `finishRun`.
- [x] El motor simulado responde a la verificación (`RUNNER_FAKE_VERIFY_FAILS`).

## Fuera de alcance

Devolver el trabajo al autor cuando falla (V2), el formulario del diseñador (V2), el CI (V3) y el tope de costo por ejecución.

## Criterio de terminado

Un paso con `verify` deja `verificacion` en su salida y una Condición lo lee; y la prueba de viabilidad pasa con `sbx`.

## Cómo verificar

`pnpm lint`, `pnpm typecheck` y `pnpm test`. Las pruebas nuevas: `packages/core/src/verification.test.ts`, el bloque «verificación de un paso» de `flows.test.ts`, «con comandos de verificación» de `apps/runner/src/runner.test.ts` y «verificación de un paso que escribe» de `apps/server/src/flow-runs.test.ts`.

A mano, sin tokens: un flujo con un paso que escribe y `verify`, con `RUNNER_DRIVER=fake`; con `RUNNER_FAKE_VERIFY_FAILS=1` la salida del paso dice `fallo`.

## Cómo queda

```json
{ "key": "orq-web", "type": "agent",
  "config": { "agent": "padre-orquestador-web", "repoAccess": "write",
    "verify": { "commands": [
      { "name": "tipos",   "run": ["pnpm", "typecheck"], "timeoutSeconds": 300 },
      { "name": "pruebas", "run": ["pnpm", "test"] } ] } } }
```

- **Los comandos** son datos del flujo: hasta 5, cada uno con nombre único, programa y argumentos **en lista** (sin caracteres de control; el programa no empieza por `-`) y un tiempo de 10 s a 1 hora (10 minutos por defecto). Reglas y topes en `packages/core/src/verification.ts`. El runner los valida otra vez antes de ejecutarlos.
- **El runner** los corre en el repo del sandbox, en orden y **hasta el primero que no pase**, detrás de `timeout -s TERM -k 10 <segundos>` (código 124 si lo corta). Corren cuando el motor terminó bien, después de recoger la salida estructurada y el bundle, y antes del push. No reciben los marcadores de las APIs externas. Se cortan al cancelar, porque se elimina el sandbox.
- **Se verifica lo que se sube.** Antes de correr nada, el runner comprueba que el repo no tenga cambios sin commit y esté en el branch del requerimiento (`branchState`, la misma comprobación del bundle). Si no, ningún comando corre y el primero queda como no ejecutado, con el motivo: unas pruebas que pasan sobre archivos sin commit no dicen nada del branch.
- **El tiempo sale del de la ejecución** (regla 6) y nunca se lo lleva entero: cada comando recibe, como mucho, lo que le queda a la ejecución menos 60 s para el push (`VERIFY_PUSH_MARGIN_SECONDS`). Si quedan menos de 10 s, no corre y queda como vencido. Así una verificación larga no deja el trabajo sin subir.
- **El branch sube aunque la verificación falle.** La vuelta siguiente del autor (V2) parte del branch remoto, y una persona puede revisarlo.
- **La conclusión la saca el plano de control** (`verificationResult`), no el runner ni el agente: `paso` (todos con código 0), `fallo` (alguno corrió y terminó mal) o `no-ejecutado` (código 125, 126 o 127, o tiempo vencido: no dice nada del trabajo). `finishRun` la pone en el campo `verificacion` de la salida del paso, también si el paso no declara `output`, y pisa lo que hubiera. Un paso con verificación no puede declarar ese campo (`verify_step`).
- **Un runner que no informa** lo que se le pidió (nada, otros comandos, o comandos después de uno que no pasó) hace fallar el paso: `verificationMismatch`. Así un runner sin actualizar no deja pasar un trabajo como verificado.
- **Lo que se guarda:** `runs.verification`, con el nombre, el código, si venció, la duración y los últimos 4.000 caracteres de la salida de cada comando (o el motivo, si no corrió). Es texto del sandbox: se guarda y se muestra como dato, sin el carácter nulo ni medios pares sustitutos, que `jsonb` rechaza (`cleanVerificationTail`, en el runner y otra vez al leer el cierre). `GET …/runs/:id` lo devuelve.
- **La ejecución termina `succeeded` aunque la verificación falle.** Lo que falló es la comprobación, no la ejecución: el flujo decide qué hacer con una Condición sobre `verificacion` (y, desde V2, el motor devuelve el trabajo al autor).

## Notas de cierre

Cerrada el 12 dic 2026. `pnpm lint`, `pnpm typecheck` y `pnpm test` (1.984 pruebas) pasan. Nada de esto está en un commit todavía.

**Viabilidad, medida con `sbx` sin motor:**

- El `PATH` de `sbx exec` sin shell ya trae `/home/agent/.local/bin`, donde las skills `preparar-node` y `preparar-java` enlazan sus programas: `node`, `pnpm`, `java` y `mvn` se encuentran sin pasar `PATH` ni `JAVA_HOME`. No hizo falta `ExecOptions.env`.
- La imagen trae `timeout` (GNU). Un programa que no existe da 127 y un comando cortado da 124 a los 2 s pedidos.
- `pnpm` lo descarga Corepack la primera vez que se usa (necesita `registry.npmjs.org` en la lista de red del proyecto).

**Desvíos del plan:**

- `verify.maxRounds` no entra en esta fase: sin las vueltas no hace nada, y `strictObject` lo rechaza hasta V2, donde nace con valor por defecto.
- El runner se detiene en el primer comando que no pasa, en vez de correrlos todos: los siguientes suelen depender de él (instalar antes de probar) y gastarían tiempo de la ejecución.
- La salida de los comandos **no** entra todavía al material del analista de corridas, así que no hubo que pasarla por `redactSecrets`. Cuando entre (V2, con el panel), pasa por ahí.
- El diseñador por formulario no edita `verify`. Hasta V2 se escribe por la API o importando el archivo; un problema de `config.verify` sale arriba del paso. Al pasar un paso a solo lectura el formulario lo quita, como hace con `bundle` (`FlowForm.tsx`). **Sin comprobar:** que duplicar un paso o guardar desde el formulario lo conserve; se vio que los cambios de un paso copian su `config`, pero no se recorrió en el navegador.
- No se sumó nada a `secrets.test.ts` (estaba en el plan): la respuesta de `GET …/runs/:id` no sale de ningún secreto. Queda el riesgo de siempre de los registros: un comando que imprima un secreto que esté en el sandbox lo deja en `runs.verification`, igual que el motor lo dejaría en un evento.
- Tres cosas que no estaban en el plan y salieron de la revisión: comprobar el estado del repo antes de verificar, reservar tiempo para el push y limpiar la salida antes de guardarla.

**`pnpm test:sbx`:** 20 pasan y 2 se omiten, sin sandboxes `cm-` al terminar. Corrió **antes** de los tres arreglos de la revisión en `job.ts`, y no ejercita la verificación: lo que prueba es que el camino de siempre (motor, salida, bundle, push) no se rompió con el primer cambio. Los arreglos solo tienen las pruebas con el driver falso.

**Lo que falta probar:**

- Recorrerlo en el panel con `RUNNER_DRIVER=fake`. No se hizo porque arrancar `app` aplicaría las migraciones pendientes (0019 a 0021) a la base real.
- La verificación de punta a punta con `sbx` y un motor (solo se probaron los comandos sueltos en un sandbox).
- Un proyecto real: los comandos de hnba los da el usuario en V2.
- Cancelar mientras corre la verificación y reiniciar `app` a mitad, con un runner real.

**Para V2:** la fila de un paso verificado termina `succeeded` con `verificacion: fallo`; ahí es donde `advance` tiene que abrir la vuelta en vez de seguir. Lo delicado está en «Lo que cada fase tiene que respetar» del [README](README.md).
