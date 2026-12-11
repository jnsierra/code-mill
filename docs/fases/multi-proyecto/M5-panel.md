# Fase M5. Panel: selector de proyecto y vistas por proyecto

## Objetivo

Que el panel tenga arriba un selector con los proyectos de la persona y que cada pantalla muestre solo datos del proyecto elegido.

## Requisitos previos

M2 y M3 (la API acotada y su validación). Leer `CLAUDE.md` (secciones "Diseño del panel", "Ejecuciones en el panel" y "Autenticación": `PANEL_SECTIONS`, `apiRequest`, tokens CSS, `useTheme`) y `apps/web/src/Layout.tsx`, `App.tsx`, `api.ts`.

## Tareas

- [ ] `ProjectContext` y selector en la barra superior (`Layout.tsx`) con los proyectos de `GET /api/auth/me`; recuerda el último en `localStorage` (con `vi.stubGlobal` en pruebas); proyecto inexistente o sin acceso redirige al primero disponible.
- [ ] Rutas `/p/:projectId/<sección>`; la raíz redirige al proyecto recordado. Cambiar de proyecto en una sección de detalle (agente, ejecución…) vuelve al listado.
- [ ] `apiRequest` con un helper de prefijo de proyecto; ninguna pantalla usa `fetch` directo. Todas las claves de TanStack Query incluyen `projectId`, y los flujos SSE (`useRunStream`) se reabren con `key` al cambiar de proyecto.
- [ ] `PANEL_SECTIONS` (`packages/core/src/access.ts`) se parte en **secciones de proyecto** (tablero, ejecuciones, agentes, flujos, skills, secretos, miembros, ajustes del proyecto) y **globales** (proyectos, usuarios, runners, ajustes globales; solo superadmin). El rol mínimo se evalúa contra el rol en el proyecto actual, y `Breadcrumb` y los iconos se adaptan.
- [ ] Ajustes del proyecto: nombre del perfil de IA (`engine_profile`), canales y usuarios de Slack (lo que hoy hace la pantalla Proyectos pasa aquí para el proyecto actual); la lista de todos los proyectos y crear uno quedan en la sección global.
- [ ] Estado vacío: una persona sin proyectos asignados ve un mensaje claro (con `Empty`), no una pantalla rota.
- [ ] Estilos solo con las variables de `tokens.css`; revisar en tema claro y oscuro; iconos por `<Icon name>`.
- [ ] Pruebas con `renderToString` del selector, de la navegación según rol y del estado sin proyectos; actualizar `App.test.tsx`.

## Fuera de alcance

Pantalla de miembros y de usuarios, y el clonado entre proyectos (M6).

## Criterio de terminado

Con dos proyectos y dos usuarios con membresías distintas, cada uno ve solo lo suyo, el selector cambia todos los datos, y los dos temas se ven bien. `pnpm lint && pnpm typecheck && pnpm test` en verde.

## Cómo verificar

`pnpm db:up && pnpm dev`, abrir `http://localhost:5173` con un superadmin, un admin de un proyecto y un lector de otro; recorrer cada sección en los dos temas; probar un enlace directo a un proyecto sin acceso.

## Notas de cierre

_Pendiente._
