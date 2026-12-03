# Fase 4. Administración de proyectos y skills

## Objetivo

Administrar proyectos y skills desde el panel, con historial de versiones de las skills.

## Requisitos previos

Fase 3 terminada.

## Tareas

### Proyectos

- [ ] API y pantallas para crear, editar y desactivar: nombre, URL del repo, rama por defecto, motor por defecto, lista de red permitida.
- [ ] Canales de Slack asociados y usuarios de Slack permitidos (se guardan los identificadores; la conexión real llega en la fase 9).

### Skills

- [ ] API y pantallas para crear y editar: nombre, descripción, editor de `SKILL.md`, archivos adjuntos.
- [ ] Cada guardado crea una versión nueva; se puede ver el historial, comparar dos versiones y restaurar una anterior.
- [ ] Validar el frontmatter de `SKILL.md` (`name`, `description`) y los nombres de archivo (sin rutas que salgan de la carpeta).
- [ ] Importar una skill desde un archivo comprimido y exportarla igual.
- [ ] Mostrar qué agentes usan cada skill.

## Fuera de alcance

Agentes. Copiar skills a un sandbox (fase 7).

## Criterio de terminado

Se crea una skill en el panel, se edita y se ven sus dos versiones; se exporta, se borra, se vuelve a importar y queda igual; todo queda en auditoría.

## Cómo verificar

Pruebas de API de versionado e importación, incluido un archivo con rutas maliciosas que debe rechazarse. Recorrido manual en el panel.

## Notas de cierre

_Pendiente._
