# Fase 21. Grabación del branch del agente

## Objetivo

Grabar la app con el código que escribió un agente, corriendo en el host lo mínimo posible de ese código.

## Requisitos previos

Fases 17 y 20. Leer la regla 10 y "Riesgos conocidos".

De la fase 13: el sandbox no trae Node. Para generar el bundle dentro del sandbox el agente necesita la skill `preparar-node` y el proyecto, `nodejs.org`, `repo.yarnpkg.com` y `registry.yarnpkg.com` en su lista de red. Instalar las dependencias de la app móvil del proyecto de referencia tarda unos 30 s y cabe en 4 GB; sus pruebas unitarias no (necesitan 8 GB). No se midió cuánta memoria pide generar el bundle.

## Tareas

- [ ] **Primero, una prueba de viabilidad:** generar el bundle de JavaScript dentro del sandbox y servirlo desde el host a la app de depuración con un servidor de archivos mínimo. Si la app no lo acepta, detener la fase y consultar al usuario antes de usar el servidor de desarrollo del host con código del agente.
- [ ] Paso Agente que escribe: opción para generar el bundle al terminar y dejarlo como artefacto.
- [ ] Paso Grabación, modo "branch del requerimiento": descarga el bundle, lo sirve y graba. Los scripts de soporte y los subflujos de Maestro salen siempre del branch base; del branch del agente solo se acepta la prueba indicada, dentro de la carpeta de pruebas.
- [ ] Huella de lo nativo del branch del agente comparada con la del base. Si cambió: Pregunta en el hilo con la lista de archivos nativos cambiados y dos opciones, compilar en el host o entregar sin video.
- [ ] Compilar el branch del agente solo con esa respuesta afirmativa, registrada en la bitácora con quién la dio. Al terminar, reinstalar la app del branch base para que la siguiente grabación parta de un estado conocido.
- [ ] Lanzado desde el panel, sin hilo donde preguntar: nunca se compila; se entrega sin video.
- [ ] Dejar escrita en `docs/grabacion.md` la lista de qué corre en el host en cada caso.

## Fuera de alcance

Aislar el simulador de la red. Revisar automáticamente el código nativo. Android.

## Criterio de terminado

Un flujo de desarrollo que solo cambia JavaScript graba el resultado sin instalar dependencias ni compilar nada del agente en el host. Uno que cambia lo nativo pregunta y obedece. La respuesta "entregar sin video" termina el flujo con el branch y un aviso.

## Cómo verificar

Pruebas del motor para las tres ramas (sin cambio nativo, compilar, no compilar). **Prueba manual con el usuario** en su Mac con un cambio de JavaScript y otro nativo.

## Notas de cierre

_Pendiente._
