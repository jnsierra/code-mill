# Fase 10. Segundo agente

## Objetivo

Tener `agente-question` y `agente-fabric` como dos agentes independientes, cada uno con su app de Slack, y comprobar que agregar un agente no requiere código.

## Requisitos previos

Fase 9 terminada.

## Tareas

- [ ] Crear la segunda app de Slack con el asistente del panel y conectarla.
- [ ] Definir en el panel los dos agentes con prompts de rol y skills distintos (versiones iniciales sencillas; su comportamiento completo es posterior).
- [ ] Comprobar que dos listeners conviven, que cada mención llega solo a su agente y que mencionar a ambos en un mismo mensaje crea una ejecución por agente sin violar la regla de una activa por hilo (definir y documentar el comportamiento).
- [ ] Corregir lo que el segundo agente revele como acoplado al primero.
- [ ] Escribir en `docs/` una guía corta: cómo dar de alta un agente nuevo de principio a fin.

## Fuera de alcance

Etapas internas de `agente-fabric`, pruebas e2e con video, pull requests.

## Criterio de terminado

Cada mención lanza su propio agente con su prompt y sus skills, y el alta del segundo se hizo completa desde el panel y Slack sin cambiar código.

## Cómo verificar

Prueba manual en `#agente-poc` con ambos agentes y revisión de las ejecuciones resultantes en el panel.

## Notas de cierre

_Pendiente._
