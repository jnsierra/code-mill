# Fase 5. Administración de agentes

## Objetivo

Definir agentes como datos versionados desde el panel, con sus skills y sus secretos cifrados.

## Requisitos previos

Fase 4 terminada.

## Tareas

- [x] Cifrado de secretos con clave maestra desde variable de entorno (AES-256-GCM); la API solo devuelve los últimos caracteres.
- [x] Pantalla de Secretos: crear, rotar, borrar.
- [x] API y pantallas de agentes: nombre, descripción, motor (`claude` | `codex`), modelo, prompt de rol, límites (tiempo máximo, turnos), activo/inactivo.
- [x] Asignación de skills fijando versión o "última".
- [x] Cada guardado crea una `agent_version`; historial, comparación y restauración.
- [x] Campos de conexión con Slack (token del bot y token de app como secretos); solo se guardan, no se usan todavía.
- [x] Vista previa: el prompt final y la lista de skills que recibiría una ejecución.

## Fuera de alcance

Lanzar ejecuciones. Listener de Slack. Asistente de creación de apps de Slack (fase 9).

## Criterio de terminado

Se crea un agente con motor, modelo, prompt y skills; al editarlo queda una versión nueva y la anterior sigue consultable; ninguna respuesta de la API contiene un secreto completo.

## Cómo verificar

Pruebas de API que buscan valores de secretos en todas las respuestas. Prueba de cifrado y descifrado con clave correcta e incorrecta. Recorrido manual.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Cifrado de secretos.** AES-256-GCM con la clave de `SECRETS_MASTER_KEY` (32 bytes, en base64 o hexadecimal; obligatoria: sin ella `app` no arranca). En `secrets.encrypted_value` queda `versión (1 byte = 1) | vector de inicialización (12) | etiqueta (16) | texto cifrado`. El identificador del secreto entra como dato autenticado, así que un valor cifrado copiado a otra fila no descifra. Al arrancar, `app` intenta descifrar un secreto guardado y **no arranca si la clave no es la misma**, para no mezclar secretos cifrados con claves distintas. No hay rotación de la clave maestra.

**Qué devuelve la API de un secreto.** Nombre, fechas y `hint`: los últimos 4 caracteres, o vacío si el valor mide menos de 12. El valor se recorta al guardar (espacios y saltos de línea del pegado). `readSecretValue` (`apps/server/src/secrets/store.ts`) es la única función que descifra y ninguna ruta la usa todavía.

**Secretos: solo `admin`**, también para listarlos. Rotar (`PUT /api/secrets/:id/value`) conserva el identificador, así los agentes que lo usan no se tocan. No se puede borrar un secreto que usa un agente (409 con el nombre del agente).

**Agentes: qué se versiona.** Motor, modelo, prompt de rol, tiempo máximo, turnos y skills asignadas. Nombre, descripción, activo y los dos secretos de Slack no se versionan (`PATCH /api/agents/:id`). Editar y restaurar pasan por `addVersion` (`routes/agents.ts`), que bloquea la fila del agente; guardar sin cambios responde 409. Los agentes no se borran, se desactivan.

**Límites y validación.** Tiempo máximo entre 30 s y 4 h; hasta 500 turnos; hasta 50 skills. El modelo es texto libre pero no puede empezar con guion ni llevar espacios, porque acaba como argumento del CLI del motor. El nombre del agente: minúsculas, números y guiones.

**Skills de un agente.** Cada una va fijada a una versión o en "la última". `resolveAgentSkills` (`apps/server/src/agents/service.ts`) las resuelve a versiones concretas; la usa la vista previa y debe usarla la creación de ejecuciones para llenar `run_skills`.

**Prompt final.** `buildRunPrompt` en `packages/core/src/prompt.ts`: el prompt de rol y, después, el pedido entre `<pedido>` y `</pedido>` con el aviso de que es un dato. El pedido no puede cerrar su propia marca. La vista previa (`GET /api/agents/:id/preview`) usa esa misma función.

**Rutas.**

| Ruta | Acceso | Auditoría |
|---|---|---|
| `GET /api/secrets` | `admin` | no |
| `POST /api/secrets`, `PUT /api/secrets/:id/value`, `DELETE /api/secrets/:id` | `admin` | `secret.create`, `secret.rotate`, `secret.delete` (solo el nombre) |
| `GET /api/agents`, `GET /api/agents/:id`, `GET /api/agents/:id/versions/:version`, `GET /api/agents/:id/preview` | `lector` | no |
| `POST /api/agents` | `admin` | `agent.create` |
| `POST /api/agents/:id/versions`, `POST /api/agents/:id/restore` | `admin` | `agent.update`, `agent.restore` |
| `PATCH /api/agents/:id` | `admin` | `agent.settings`, `agent.activate`, `agent.deactivate` |

Los secretos de Slack de un agente salen como referencia (`id` y nombre), nunca con su pista ni su valor. En auditoría el cambio de token aparece como `slackBot` y `slackApp` con el nombre del secreto.

### Desvíos del plan

- **Los tokens de Slack se crean en Secretos y en el agente solo se eligen.** La tarea decía "campos de conexión con Slack"; así un token se rota en un solo lugar.
- **Se puede renombrar un agente** (`PATCH`), aunque no se pedía; el nombre no es parte de ninguna versión.
- **Recorrido en el navegador automatizado** con Chrome real y Playwright (24 comprobaciones, sin fallas).
- Sin cambios de esquema ni de `docs/arquitectura.md`.

### Pendientes para la fase 6

- Crear una ejecución: tomar `latestAgentVersion`, `resolveAgentSkills` y `buildRunPrompt`; guardar la versión del agente en `runs` y las de las skills en `run_skills`.
- Un agente o un proyecto inactivo no debería aceptar ejecuciones nuevas.
- El token del runner se guarda como hash (`runners.token_hash`), igual que las sesiones; no es un secreto cifrado.
- `.env` necesita `SECRETS_MASTER_KEY`; las pruebas generan la suya.
- La prueba de fugas (`secrets.test.ts`) captura todas las respuestas del servidor con un gancho `onSend`; conviene sumar ahí las rutas nuevas que toquen agentes.
