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

- [ ] `runners.recording_capacity` y `runs.kind` (`agent` | `recording`). `claimRun` entrega grabaciones solo a un runner con cupo y sin contarlas en el tope de sandboxes.
- [ ] Estado `waiting_emulator` del flujo mientras la grabación está en cola.
- [ ] Receta por proyecto en un archivo del host del runner (formato validado con Zod): carpeta de pruebas, identificador de la app, marca y ambiente, rutas de la huella, archivo de credenciales, dispositivo. Un proyecto sin receta no puede grabar.
- [ ] Validación del nombre de la prueba en el runner: un archivo existente dentro de la carpeta de pruebas, sin `..`, sin enlaces simbólicos, con la extensión esperada.
- [ ] Módulo de grabación del runner, con `spawnProcess` y argumentos en lista: carpeta de trabajo propia con el branch base, huella de lo nativo, servidor de JavaScript, ingreso con el usuario de pruebas, grabación de video del simulador, Maestro y pantallazos.
- [ ] Recompilar solo si la huella cambió. Tiempos máximos: 10 minutos sin recompilar, 40 con recompilación, 5 de video.
- [ ] Limpieza garantizada al terminar, fallar, cancelar o vencer: detener grabación, servidor y app, y borrar la carpeta. Al arrancar el runner, limpiar restos de una grabación anterior.
- [ ] Video: si supera 50 MiB, recomprimir una vez con `ffmpeg`; si aún no cabe, el paso falla.
- [ ] Los valores de las credenciales no aparecen en eventos ni en artefactos.
- [ ] Driver falso de grabación para las pruebas.
- [ ] Guía `docs/grabacion.md`: cómo preparar el Mac y escribir la receta.

## Fuera de alcance

Grabar un branch escrito por un agente (fase 21). Android. Más de un simulador. Escribir pruebas de Maestro nuevas.

## Criterio de terminado

Un flujo con un paso Grabación devuelve el `.mp4` y los pantallazos de una prueba existente del branch base. Dos flujos que graban a la vez se encolan y el segundo muestra `waiting_emulator`. Un nombre de prueba que no existe, o que apunta fuera de la carpeta, se rechaza sin ejecutar nada. Cancelar a mitad no deja procesos vivos.

## Cómo verificar

Pruebas del módulo con procesos simulados y de la validación del nombre. **Prueba manual con el usuario** en su Mac: grabación rápida, grabación que recompila, cancelación y dos en cola.

## Notas de cierre

_Pendiente._
