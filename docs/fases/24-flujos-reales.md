# Fase 24. Los dos flujos reales

## Objetivo

Armar desde el panel los flujos de Ayuda y de Desarrollo sobre el proyecto de referencia y probarlos de punta a punta desde Slack.

## Requisitos previos

Fases 12 a 23. **Requiere al usuario** durante toda la fase: su Mac con el simulador, Slack y el repo real.

De la fase 13 (leer `docs/guias/proyectos-con-agentes.md`): los agentes padre usan Claude, porque Codex no conoce los agentes ni las skills del proyecto. Ya hay dos de ejemplo en `seeds/agents/`: `padre-desarrollo` (delega en los agentes del proyecto) y `padre-orquestador-web` (lanza `/web-orquestador`; para la app móvil hace falta otro igual con `/movil-orquestador`, que además espera una tarea de Jira que en el sandbox no se puede leer). El proyecto de referencia necesita en su lista de red `nodejs.org`, `repo.yarnpkg.com` y `registry.yarnpkg.com`, y el runner `RUNNER_SANDBOX_MEMORY=8g` para correr las pruebas de la app móvil.

## Tareas

- [ ] Agentes de fondo para Ayuda: validador (¿existe lo pedido y qué prueba lo recorre?, a partir de las especificaciones vigentes del proyecto) y redactor del manual (pasos numerados con imagen).
- [ ] Flujo de Ayuda, asignado a `agente-question`: validador → si no existe, Entrega de la explicación y fin → Pregunta "¿manual o video?" → Grabación del branch base → Entrega del video, o redactor y Entrega del manual.
- [ ] Agentes de fondo para Desarrollo: los padres que invocan a los agentes del proyecto y los revisores.
- [ ] Flujo de Desarrollo, asignado a `agente-fabric`: pasos que escriben con Revisión entre ellos y push en cada uno → Grabación del branch del requerimiento → Entrega del nombre del branch y del video.
- [ ] Retirar la skill `entregar-parche` y el prompt de pruebas de `agente-fabric`.
- [ ] Guardar los dos flujos y sus agentes en `seeds/` como ejemplos.
- [ ] Recorrido completo de cada flujo, con sus caminos alternos: lo pedido no existe; observaciones del revisor; máximo de vueltas; cambio nativo; cancelar a mitad; pregunta sin respuesta.
- [ ] Reunir en `docs/arquitectura.md` la verificación de la 0.1 y quitar las marcas "(0.1)" de las reglas ya vigentes. Actualizar `CLAUDE.md` con las reglas definitivas.
- [ ] Lista de lo que quedó pendiente para después de la 0.1.

## Fuera de alcance

Arrastrar y conectar en el lienzo. MCP. Pull requests. Despliegue en Linux (fase 11).

## Criterio de terminado

Desde Slack: una pregunta de ayuda termina con un video o un manual en el hilo; un requerimiento de desarrollo termina con el nombre de un branch `code-mill/<id>` revisable y su video. Ningún push fuera del prefijo, ningún sandbox ni proceso de grabación vivo al final.

## Cómo verificar

Recorrido manual con el usuario, anotando duración y costo de cada flujo. Revisar en el remoto que solo existan branches `code-mill/` nuevos.

## Notas de cierre

_Pendiente._
