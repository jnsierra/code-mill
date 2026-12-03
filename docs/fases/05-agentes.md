# Fase 5. Administración de agentes

## Objetivo

Definir agentes como datos versionados desde el panel, con sus skills y sus secretos cifrados.

## Requisitos previos

Fase 4 terminada.

## Tareas

- [ ] Cifrado de secretos con clave maestra desde variable de entorno (AES-256-GCM); la API solo devuelve los últimos caracteres.
- [ ] Pantalla de Secretos: crear, rotar, borrar.
- [ ] API y pantallas de agentes: nombre, descripción, motor (`claude` | `codex`), modelo, prompt de rol, límites (tiempo máximo, turnos), activo/inactivo.
- [ ] Asignación de skills fijando versión o "última".
- [ ] Cada guardado crea una `agent_version`; historial, comparación y restauración.
- [ ] Campos de conexión con Slack (token del bot y token de app como secretos); solo se guardan, no se usan todavía.
- [ ] Vista previa: el prompt final y la lista de skills que recibiría una ejecución.

## Fuera de alcance

Lanzar ejecuciones. Listener de Slack. Asistente de creación de apps de Slack (fase 9).

## Criterio de terminado

Se crea un agente con motor, modelo, prompt y skills; al editarlo queda una versión nueva y la anterior sigue consultable; ninguna respuesta de la API contiene un secreto completo.

## Cómo verificar

Pruebas de API que buscan valores de secretos en todas las respuestas. Prueba de cifrado y descifrado con clave correcta e incorrecta. Recorrido manual.

## Notas de cierre

_Pendiente._
