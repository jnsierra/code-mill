# Fase 4. Administración de proyectos y skills

## Objetivo

Administrar proyectos y skills desde el panel, con historial de versiones de las skills.

## Requisitos previos

Fase 3 terminada.

## Tareas

### Proyectos

- [x] API y pantallas para crear, editar y desactivar: nombre, URL del repo, rama por defecto, motor por defecto, lista de red permitida.
- [x] Canales de Slack asociados y usuarios de Slack permitidos (se guardan los identificadores; la conexión real llega en la fase 9).

### Skills

- [x] API y pantallas para crear y editar: nombre, descripción, editor de `SKILL.md`, archivos adjuntos.
- [x] Cada guardado crea una versión nueva; se puede ver el historial, comparar dos versiones y restaurar una anterior.
- [x] Validar el frontmatter de `SKILL.md` (`name`, `description`) y los nombres de archivo (sin rutas que salgan de la carpeta).
- [x] Importar una skill desde un archivo comprimido y exportarla igual.
- [x] Mostrar qué agentes usan cada skill.

## Fuera de alcance

Agentes. Copiar skills a un sandbox (fase 7).

## Criterio de terminado

Se crea una skill en el panel, se edita y se ven sus dos versiones; se exporta, se borra, se vuelve a importar y queda igual; todo queda en auditoría.

## Cómo verificar

Pruebas de API de versionado e importación, incluido un archivo con rutas maliciosas que debe rechazarse. Recorrido manual en el panel.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Quién puede qué.** Los tres roles consultan proyectos y skills (y exportan skills); solo `admin` crea, edita, importa, restaura, borra o desactiva. El panel deja los formularios en solo lectura para `operador` y `lector`.

**Rutas.**

| Ruta | Acceso | Auditoría |
|---|---|---|
| `GET /api/projects`, `GET /api/projects/:id` | `lector` | no |
| `POST /api/projects` | `admin` | `project.create` |
| `PATCH /api/projects/:id` | `admin` | `project.update` (solo los campos que cambiaron, con valor anterior y nuevo), `project.activate`, `project.deactivate` |
| `POST` y `DELETE /api/projects/:id/slack-channels[/:childId]` | `admin` | `project.slack_channel_add`, `project.slack_channel_remove` |
| `POST` y `DELETE /api/projects/:id/slack-users[/:childId]` | `admin` | `project.slack_user_add`, `project.slack_user_remove` |
| `GET /api/skills`, `GET /api/skills/:id`, `GET /api/skills/:id/versions/:version`, `GET /api/skills/:id/export[?version=N]` | `lector` | no |
| `POST /api/skills` | `admin` | `skill.create` |
| `POST /api/skills/:id/versions` | `admin` | `skill.update` |
| `POST /api/skills/:id/restore` | `admin` | `skill.restore` |
| `POST /api/skills/import` (cuerpo `application/zip`) | `admin` | `skill.import` |
| `DELETE /api/skills/:id` | `admin` | `skill.delete` |

**Proyectos: qué se acepta.** Los proyectos no se borran, se desactivan. La URL del repo solo puede ser `https://…`, `ssh://…` o `git@host:ruta`: se rechaza todo lo que git podría tomar por una opción (`--upload-pack=…`), por un transporte que ejecuta comandos (`ext::`) o por una ruta local. La rama no puede empezar con guion ni contener `..`. Los hosts de red son nombres de host con comodín inicial y puerto opcionales, y se guardan en minúsculas. Esto importa en la fase 7, que pasa estos valores a `git` y a `sbx`. Los identificadores de Slack se validan por forma (`C…`/`G…` para canales, `U…`/`W…` para usuarios); no se consulta a Slack.

**Skills: identidad y versiones.** El nombre sale del `name` del frontmatter (minúsculas, números y guiones, hasta 64) y no se puede cambiar después; la descripción sale de `description` y se actualiza con cada versión. Crear, editar, importar y restaurar pasan por una sola función (`saveSkill` en `routes/skills.ts`) que bloquea la fila de la skill, calcula el número siguiente y escribe la auditoría. Guardar sin cambios responde 409 y no crea versión. Restaurar crea una versión nueva con el contenido de la elegida.

**Adjuntos.** En las peticiones JSON viajan en base64; un adjunto sin `contentBase64` se copia de la versión vigente, así el panel no tiene que volver a subir lo que no cambió. Límites (`SKILL_LIMITS` en `core`): 200 archivos, 2 MiB por archivo, 8 MiB por skill. Las rutas admiten solo letras sin acento, números, `.`, `-` y `_` por segmento; no pueden ser absolutas, contener `..`, `\\` o espacios, empezar un segmento con guion, ni llamarse `SKILL.md`. Dos rutas que solo difieren en mayúsculas se rechazan. La regla vive en `skillFilePathProblem` (`core`) y la usan el servidor y el panel.

**Importar y exportar.** Zip con `fflate` (sin script de instalación). Se exporta como `<nombre>/SKILL.md` más adjuntos. Al importar se acepta `SKILL.md` en la raíz o dentro de una única carpeta, y se ignora lo que agrega macOS (`__MACOSX/`, `.DS_Store`). Nada del zip se escribe a disco. Una sola ruta no admitida rechaza el archivo entero. Los tamaños se comprueban con lo que el zip declara, antes de descomprimir. Importar una skill cuyo nombre ya existe crea una versión nueva de esa skill.

**Borrar una skill.** Borra todas sus versiones. La base lo impide (409) si alguna versión de un agente la tiene asignada o si una ejecución la usó.

**"Agentes que la usan"** muestra los agentes cuya versión vigente tiene la skill, con la versión fijada o "la última".

**Comparación de versiones.** La hace el panel con una diferencia por líneas (`apps/web/src/lib/diff.ts`); de los adjuntos binarios solo dice si cambiaron y su tamaño.

**Panel.** Las secciones aceptan ahora subrutas (`/proyectos/nuevo`, `/skills/:id`); cada página define las suyas con `<Routes>`.

### Desvíos del plan

- **Las skills no se pueden renombrar.** El nombre es la identidad, la carpeta en el sandbox y el `name` del frontmatter; cambiarlo sería otra skill.
- **Nombres de archivo restringidos** (sin espacios ni acentos). Es más estricto de lo que pedía la tarea, a cambio de que copiar al sandbox no dependa de comillas.
- **Recorrido en el navegador automatizado** con Chrome real y Playwright (32 comprobaciones, sin fallas), no a mano.
- Sin cambios de esquema ni de `docs/arquitectura.md`.

### Pendientes para la fase 5

- La pantalla de agentes necesita elegir skills y versión: `GET /api/skills` da `latestVersion`, y `GET /api/skills/:id` la lista de versiones.
- Al crear versiones de agente, reutilizar el patrón de `saveSkill`: bloquear la fila del agente, número siguiente, auditoría en la misma transacción.
- `apps/server/src/skills/service.ts` exporta `DbOrTx` (conexión o transacción) para los servicios nuevos.
- En `select` con subconsultas correlacionadas, Drizzle escribe las columnas sin calificar: usar SQL literal con alias, como en `routes/skills.ts`.
- La prueba `access.test.ts` recorre sola todas las rutas registradas y exige 401 sin sesión; no hay que mantener una lista.
- Sigue sin existir cambio de contraseña ni pantalla para leer `audit_log`.
