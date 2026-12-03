# Fase 7. Sandbox real y motores

## Objetivo

Ejecuciones reales: el runner crea un Docker Sandbox, corre Claude Code o Codex con las skills del agente y devuelve la respuesta.

## Requisitos previos

Fase 6 terminada. Notas de cierre de la fase 0 (comandos de `sbx` validados y rutas de skills por motor).

## Tareas

- [ ] Driver `sbx` de `SandboxDriver`, invocando el CLI con argumentos en lista (nunca interpolando en una cadena de shell).
- [ ] Espejo local de cada repo de proyecto en el host del runner, actualizado antes de cada ejecución; el sandbox se crea con `--clone` sobre ese espejo.
- [ ] `packages/engines`: adaptador por motor que construye el comando headless y convierte su salida en eventos comunes (mensaje, uso de herramienta, resultado, error, uso de tokens y costo).
- [ ] Copia de las skills del agente a la carpeta de usuario del sandbox, fuera del repo.
- [ ] El prompt se arma con el rol del agente y la instrucción del usuario marcada como dato.
- [ ] Política de red: la restrictiva más la lista permitida del proyecto.
- [ ] Recolección de artefactos desde una carpeta acordada del sandbox.
- [ ] Límites: tiempo máximo y turnos; eliminación del sandbox al terminar, fallar o cancelar.

## Fuera de alcance

Push de ramas y pull requests. Pruebas e2e con video. Driver `docker` (fase 11).

## Criterio de terminado

Con cada motor, una ejecución lanzada por API responde una pregunta sobre un repo de ejemplo y el registro de eventos muestra que usó una skill asignada; después no queda ningún sandbox (`sbx ls`).

## Cómo verificar

Pruebas unitarias de los adaptadores con salidas grabadas de cada motor. Prueba de integración real, marcada para correr solo a pedido, con un motor y luego con el otro.

## Notas de cierre

_Pendiente._
