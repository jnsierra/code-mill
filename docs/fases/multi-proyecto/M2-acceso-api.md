# Fase M2. Control de acceso y API acotada a un proyecto

## Objetivo

Que toda ruta de datos de un proyecto cuelgue de `/api/p/:projectId/...`, con membresía y rol resueltos en el único punto de control, y que un usuario de un proyecto no pueda ver ni nombrar otro.

## Requisitos previos

M1. Leer `CLAUDE.md` (sección "Autenticación, roles y auditoría": `installAccessControl`, `requireAuth`, CSRF, `recordAudit`, `createTestContext`) y `apps/server/src/auth/access-control.ts`.

Confirmar con el usuario antes de empezar: el prefijo `/api/p/:projectId` y que runners y ajustes siguen globales.

## Tareas

- [ ] Nuevo acceso en `Access`: un rol mínimo **dentro del proyecto** (lector, operador, admin) para rutas con `:projectId`. `installAccessControl` resuelve la membresía y deja el proyecto y el rol efectivo en la petición (`requireProject(request)`); `superadmin` cuenta como admin en todos. Un usuario sin membresía recibe **404** (no revela que el proyecto existe).
- [ ] Rutas globales (`/api/auth`, `/api/projects`, `/api/users`, `/api/runners`, ajustes globales) con acceso `'superadmin'` o `'lector'` según corresponda; crear, editar o desactivar un proyecto es de `superadmin`.
- [ ] Mover bajo `/api/p/:projectId/...`: agentes, skills, flujos, secretos, ejecuciones, flow-runs, tablero, informe de corrida, mejora de skills y `mcp/check`. Toda consulta filtra por `projectId` mediante un helper común (no un `where` suelto por ruta).
- [ ] Miembros: `GET /api/p/:id/members` (admin del proyecto), `PUT` y `DELETE` por usuario. No se puede quitar al último admin de un proyecto.
- [ ] `GET /api/auth/me` devuelve los proyectos del usuario con su rol en cada uno y si es superadmin.
- [ ] `recordAudit` recibe `projectId` (nulo en acciones globales); la lista de auditoría se filtra por proyecto.
- [ ] Actualizar `access.test.ts` (sigue recorriendo todas las rutas y exige 401 sin sesión) y `secrets.test.ts` (sigue capturando cada respuesta). `createTestContext` crea dos proyectos y `loginAs` acepta el proyecto.
- [ ] Pruebas de aislamiento por cada recurso: un operador de A recibe 404 sobre un id de B; un lector no escribe; superadmin ve todo; mismo nombre de agente/skill/secreto en dos proyectos.
- [ ] Quitar la capa temporal de la M1 y el `users.role` global si ya nada lo lee (si queda algo, dejarlo anotado en las notas de cierre).
- [ ] Rutas del runner (`access: 'runner'`): siguen igual, pero cada trabajo ya trae su proyecto.

## Fuera de alcance

Que el motor de ejecuciones, los flujos y Slack validen referencias cruzadas (M3), perfiles de IA (M4) y el panel (M5; el panel puede quedar roto o con un proyecto fijo mientras tanto, anotarlo).

## Criterio de terminado

Ninguna ruta de datos de un proyecto es accesible sin membresía; todas devuelven 404/403 correctos en las pruebas de aislamiento; el servidor no arranca si una ruta no declara su acceso; `pnpm lint && pnpm typecheck && pnpm test` en verde.

## Cómo verificar

`pnpm test --project server`; llamar a mano con dos usuarios de proyectos distintos y comprobar 404 cruzado; revisar que el registro de auditoría lleva `project_id`.

## Notas de cierre

_Pendiente._
