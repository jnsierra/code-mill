# Fase M5. Panel: selector de proyecto y vistas por proyecto

## Objetivo

Que el panel tenga arriba un selector con los proyectos de la persona y que cada pantalla muestre solo datos del proyecto elegido.

## Requisitos previos

M2 y M3 (la API acotada y su validación). Leer `CLAUDE.md` (secciones "Diseño del panel", "Ejecuciones en el panel" y "Autenticación": `PANEL_SECTIONS`, `apiRequest`, tokens CSS, `useTheme`) y `apps/web/src/Layout.tsx`, `App.tsx`, `api.ts`.

## Tareas

- [x] `ProjectContext` y selector en la barra superior (`Layout.tsx`) con los proyectos de `GET /api/auth/me`; recuerda el último en `localStorage` (con `vi.stubGlobal` en pruebas); proyecto inexistente o sin acceso redirige al primero disponible.
- [x] Rutas `/p/:projectId/<sección>`; la raíz redirige al proyecto recordado. Cambiar de proyecto en una sección de detalle (agente, ejecución…) vuelve al listado.
- [x] `apiRequest` con un helper de prefijo de proyecto; ninguna pantalla usa `fetch` directo. Todas las claves de TanStack Query incluyen `projectId`, y los flujos SSE (`useRunStream`) se reabren con `key` al cambiar de proyecto.
- [x] `PANEL_SECTIONS` (`packages/core/src/access.ts`) se parte en **secciones de proyecto** (tablero, ejecuciones, agentes, flujos, skills, secretos, miembros, ajustes del proyecto) y **globales** (proyectos, usuarios, runners, ajustes globales; solo superadmin). El rol mínimo se evalúa contra el rol en el proyecto actual, y `Breadcrumb` y los iconos se adaptan.
- [x] Ajustes del proyecto: nombre del perfil de IA (`engine_profile`), canales y usuarios de Slack (lo que hoy hace la pantalla Proyectos pasa aquí para el proyecto actual); la lista de todos los proyectos y crear uno quedan en la sección global.
- [x] Estado vacío: una persona sin proyectos asignados ve un mensaje claro (con `Empty`), no una pantalla rota.
- [x] Estilos solo con las variables de `tokens.css`; revisar en tema claro y oscuro; iconos por `<Icon name>`.
- [x] Pruebas con `renderToString` del selector, de la navegación según rol y del estado sin proyectos; actualizar `App.test.tsx`.

## Fuera de alcance

Pantalla de miembros y de usuarios, y el clonado entre proyectos (M6).

## Criterio de terminado

Con dos proyectos y dos usuarios con membresías distintas, cada uno ve solo lo suyo, el selector cambia todos los datos, y los dos temas se ven bien. `pnpm lint && pnpm typecheck && pnpm test` en verde.

## Cómo verificar

`pnpm db:up && pnpm dev`, abrir `http://localhost:5173` con un superadmin, un admin de un proyecto y un lector de otro; recorrer cada sección en los dos temas; probar un enlace directo a un proyecto sin acceso.

## Notas de cierre

**Estado: terminada (11 dic 2026); revisada en navegador en los dos temas como superadmin y como lector.** `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` en verde. Sin migración y **sin ningún cambio en el servidor**: todo está en `apps/web` y en `packages/core/src/access.ts`. Al cerrar la fase no se abrió en un navegador: lo que sigue se comprobó con pruebas `renderToString`, con pruebas de funciones puras y con el build. Después, el 11 dic, el usuario recorrió el panel real (servidor de `app` reconstruido): selector, Agentes, Flujos y Usuarios en claro y oscuro como superadmin, y el menú, el «Sin permiso» y el formulario de un agente como lector.

### Qué quedó

- **Dos listas de pantallas** (`packages/core/src/access.ts`). `PANEL_SECTIONS`, `canSeeSection` y `sectionsForRole` ya no existen:
  - `PROJECT_SECTIONS`, en `/p/<proyecto>/<sección>`: tablero, ejecuciones, agentes, flujos, skills, secretos (`admin`) y ajustes («Ajustes del proyecto»). `projectSectionsForRole(rol)` da las que ve alguien con ese rol **en el proyecto actual**; con `null` (sin proyecto), ninguna.
  - `GLOBAL_SECTIONS`, en `/<sección>`: proyectos, usuarios, runners y ajustes («Ajustes globales»). `globalSectionsFor(isSuperadmin)`: todas o ninguna.
  - `ajustes` existe en los dos ámbitos: `/p/<proyecto>/ajustes` y `/ajustes`.
- **Proyecto actual** (`apps/web/src/App.tsx`, `PanelRoutes`). Se resuelve por encima de `Layout`, porque la barra lateral, el selector y el estado de la fábrica lo necesitan también en una pantalla global: es el de la dirección si la persona lo tiene y, si no, el último abierto (`localStorage`, `code-mill-project`) o su primer proyecto activo. `usePanelAccess()` da `{ projects, project, role, isSuperadmin }`; `role` es nulo si no hay proyecto.
- **`useProjectScope()`** (`apps/web/src/project.tsx`): `scope.api('/agents')`, `scope.to('/agentes')` y `scope.key('agents')`. Es el «helper de prefijo de proyecto»: `apiRequest` recibe la ruta completa y ya no reescribe nada. Se quitaron `apiPath`, `setCurrentProject`, `PROJECT_RESOURCES` y `pickProject`.
  - **Toda** petición de un dato de proyecto, todo enlace a una sección de proyecto y toda clave de consulta pasan por él (las claves quedan como `['p', <proyecto>, …]`). Las direcciones sueltas también: el flujo en vivo, los artefactos (`StepFiles`, detalle de una ejecución) y las exportaciones de flujos y skills.
  - `useRunStream` arma la ruta del flujo con el proyecto y lo reabre si cambia; `openRunStream` recibe la ruta ya armada. `RunDetail` y `FlowRunDetail` llevan `key` con el proyecto y el id.
  - `ProjectGate` monta el contenido con `key` del proyecto: al cambiar de proyecto no sobrevive ni un borrador ni un log.
- **Selector** (`Layout.tsx`, `ProjectSwitcher`): un `<select>` al comienzo de la barra superior con los proyectos de la sesión, los inactivos marcados. Elegir otro lleva a la misma pantalla en ese proyecto, **a su listado** (`switchProjectPath`); si ahí la persona no ve esa pantalla, o estaba en una global, a la primera del proyecto. El último proyecto abierto se recuerda al visitarlo.
- **Barra lateral**: las pantallas del proyecto y, para un superadmin, un segundo grupo «Global». La migaja usa `sectionOfPath`. La insignia junto al nombre es el rol en el proyecto actual, o «superadmin».
- **Ajustes del proyecto** (`pages/ProjectSettingsPage.tsx`): pestañas Datos, Canales de Slack y Usuarios de Slack del proyecto actual. Reutiliza `ProjectForm` y `SlackList` de `ProjectsPage.tsx`.
  - Los datos (y entre ellos el **perfil de IA**, `engine_profile`) y activar o desactivar los guarda la ruta global `PATCH /api/projects/:id`, de superadmin: solo un superadmin ve el botón; los demás los ven de solo lectura, con un aviso.
  - Canales y usuarios de Slack: los cambia quien es `admin` **de ese proyecto** (`useCanAdminister`, que ahora es el rol en el proyecto actual, que es el que se edita). Es el pendiente de la M3.
- **Proyectos** (global, superadmin): la lista de todos y «Nuevo proyecto». Cada fila lleva a los ajustes de ese proyecto; ya no hay ficha propia (`/proyectos/<id>` redirige ahí). Crear, renombrar, activar o desactivar refrescan la sesión (`refreshSession`), porque el selector y la puerta de un proyecto se alimentan de ella: sin eso, al crear un proyecto el panel rebotaría al superadmin fuera del proyecto recién creado.
- **Lo global, oculto a quien no es superadmin** (pendiente de la M2): Runners y Proyectos deciden sus botones con `useIsSuperadmin`, y las cuatro pantallas globales no aparecen en la navegación ni se abren escribiendo la dirección. En el Tablero, «Ir a Ajustes globales» y «Crea uno en Runners» solo se le ofrecen a un superadmin.
- **Ejecuciones**: se quitaron el filtro y el selector de proyecto (pendiente de la M2) y la columna «Proyecto» de las dos listas. «Nueva ejecución» muestra el proyecto actual de solo lectura (y dice si está inactivo); el cuerpo ya no lleva `projectId`.
- **Sin proyectos**: quien no tiene ninguno ve «Todavía no tienes proyectos asignados» con `Empty`, sin navegación ni selector, y no se hace ninguna petición de proyecto. Un superadmin sin proyectos va a `/proyectos` y solo ve lo global.
- **Agentes de sistema** (pendiente de la M3): `mejorador-de-skills` y `analista-de-corridas` llevan la insignia «de sistema» en la lista de Agentes, con la explicación en su `title`. No se avisa si están desactivados (ver «Pendientes»).
- **Direcciones viejas** (`apps/web/src/lib/project-routes.ts`):
  - `/tablero`, `/ejecuciones…`, `/agentes…`, `/flujos…`, `/skills…`, `/secretos…` llevan a lo mismo dentro del proyecto actual, con su `?…`.
  - `/ejecuciones/<id>` y `/ejecuciones/flujos/<id>` son las que el servidor publica en Slack (`runUrl` y `flowRunUrl`, en `slack/handler.ts`) y no dicen de qué proyecto son: `LegacyRunRedirect` pregunta en cada proyecto de la persona, empezando por el actual (`GET /api/p/<proyecto>/runs/<id>` o `flow-runs/<id>`; el 404 de los que no la tienen es lo esperado), y lleva al que la tiene. Si no está en ninguno: «No existe, o es de un proyecto al que no tienes acceso».
  - `/proyectos` (el enlace del aviso «canal sin proyecto»): para un superadmin es la lista global; a los demás los lleva a `/p/<actual>/ajustes?tab=canales`.
- **Estilos**: lo nuevo en `styles.css` es `.nav-heading`, `.project-switch` (y su `select`), la separación entre los dos grupos de la barra lateral (`.sidebar nav + nav`) y sus ajustes en el `@media` de 900 px, todo con variables de `tokens.css`; ningún color suelto, ningún icono fuera de `<Icon>`, nada de un CDN.
- **Documentación**: `docs/guias/alta-de-agente.md` (el paso «Canal y personas» apunta a Ajustes del proyecto, como el asistente de Slack de un agente), `docs/arquitectura.md` («Panel web»: proyecto actual, las dos clases de pantallas, direcciones viejas y Ajustes del proyecto) y, en `CLAUDE.md`, solo el párrafo «Panel» de «Autenticación, roles y auditoría», uno nuevo debajo («Proyecto actual en el panel») y la frase del `key` de `useRunStream`. Lo demás de `CLAUDE.md` sigue siendo de la M6.

### Pruebas

- `packages/core/src/access.test.ts`: las dos listas, que solo `ajustes` está en las dos, las de proyecto según el rol, ninguna sin proyecto, y las globales solo para superadmin.
- `apps/web/src/lib/project-routes.test.ts` (nuevo, 24): proyecto recordado (con `vi.stubGlobal('localStorage', …)`, también sin almacenamiento y con uno que lanza); proyecto actual (el de la dirección manda; **uno que no existe o sin acceso cae en el primero disponible**; una dirección global usa el recordado); la raíz en sus tres casos; en qué pantalla está una dirección; el destino al cambiar de proyecto (misma pantalla, **de un detalle al listado**, pantalla que no ve en el nuevo, desde una global); las redirecciones de las direcciones viejas, `/proyectos` y la ficha vieja; y los enlaces viejos de Slack (`legacyRunTarget` y `findProjectOf`: orden, no pregunta de más, ninguno, y un fallo que no es 404 corta).
- `apps/web/src/App.test.tsx` (76): todas las rutas pasan a `/p/<proyecto>/…` y las claves de la caché se siembran con el mismo constructor que usan las pantallas (`testKey`). Casos nuevos: los enlaces de la barra van dentro del proyecto y los globales fuera; el **selector** (ofrece los proyectos de la persona, marca el de la dirección, marca los inactivos); la **navegación según el rol en el proyecto actual** (admin en uno y lector en otro: Secretos y la insignia cambian con el proyecto); en una pantalla global el proyecto es el último abierto; un proyecto ajeno no se pinta; **sin proyectos** (lector y superadmin); Ajustes del proyecto (superadmin, admin del proyecto, operador, lector, y admin de *otro* proyecto que aquí es lector); la lista global de proyectos solo para superadmin; el Tablero sin enlaces globales para quien no es superadmin; la insignia «de sistema».
- `api.test.ts` (lo que da `projectScope`, que `apiRequest` no reescribe la ruta, y `panelAccess` con dirección y recordado), `run-stream.test.ts` (la ruta ya lleva el proyecto), y `FlowRunFeedback.test.tsx`, `SaveStatus.test.tsx` y `FlowForm.test.tsx`, que pintan componentes sueltos dentro de `InTestProject` (`apps/web/src/test-project.tsx`).
- **Límite de estas pruebas**: `<Navigate>` no pinta nada con `renderToString`. Por eso cada redirección se prueba dos veces: su destino, como función pura, y en `App.test.tsx` que la pantalla de origen **no** se pinta (siempre junto a una aserción positiva de la misma página, para que no pase en vacío). Que el navegador llegue de verdad al destino solo se ve a mano. Tampoco corren los efectos: recordar el proyecto al visitarlo, la búsqueda de un enlace viejo de Slack y el refresco de la sesión tras crear un proyecto están probados por sus funciones, no de punta a punta.

### Desvíos y decisiones

0. **El selector se llena con `projects` de la sesión** (`GET /api/auth/session`, que el panel ya pedía y refresca solo), no con `GET /api/auth/me` como decía la tarea: traen la misma lista (`listUserProjects`) y así no hay una segunda consulta que mantener al día.
1. **«Ajustes del proyecto» se ve desde `lector`**, de solo lectura, y no solo desde `admin`. Antes de multi-proyecto la pantalla Proyectos (repo, branch base, red permitida, canales y usuarios de Slack) la veían los tres roles, y `GET /api/projects/:id` sigue siendo de cualquier miembro: dejarla solo para el admin le quitaba a un operador saber a qué hosts llega su sandbox o qué canal lanza en su proyecto. Lo que cada quien **cambia** es lo decidido: Slack el admin del proyecto, los datos un superadmin. Si se quiere solo para admin, es cambiar `minRole` de `ajustes` en `PROJECT_SECTIONS`.
2. **El servidor sigue armando los enlaces viejos y el panel los redirige**, en vez de que el servidor arme `/p/<proyecto>/…`. Era la preferencia del encargo, porque `slack/handler.ts`, `core/src/slack.ts` y `slack.test.ts` tienen cambios sin commit de otra tarea. Costo: abrir un enlace de Slack hace hasta una petición por proyecto de la persona antes de llegar. Queda para la M6 (abajo).
3. **Miembros no se declaró** en `PROJECT_SECTIONS`. La pantalla es de la M6 y una sección sin contenido útil solo estorba en la navegación; se agrega con ella.
4. **Sin ruta nueva en el servidor.** El perfil de IA y los demás datos de un proyecto no tienen ruta de proyecto, y la decisión era no cambiar permisos en esta fase: un admin de proyecto los ve y no los edita.
5. **Las pantallas globales no llevan proyecto en la dirección**, pero el selector sigue visible en ellas con el último proyecto abierto; elegir uno desde ahí lleva a su tablero.
6. **El estado de la fábrica de la barra lateral** sale del tablero del proyecto actual (la ruta del tablero es de proyecto): «en curso» y «en cola» son los de ese proyecto, y la pausa es global. Sin proyecto no se muestra.
7. **Se borró `pages/EmptyPage.tsx`**: era el relleno de una sección sin contenido y ya no queda ninguna.
8. **Se quitó la columna «Proyecto»** de las listas de ejecuciones y de corridas: todas las filas son del proyecto del selector. El detalle la conserva.
9. **No hay pantalla de auditoría** (la M2 la dejó «si se quiere»): no estaba en las tareas de esta fase.

### Pendiente con el usuario

Nada de esto se pudo hacer sin un navegador. `pnpm db:up && pnpm dev` y abrir `http://localhost:5173` (ojo antes de arrancar: según las notas de la M2 y de la M3, el servidor de esta rama aplica al arrancar la migración 0019, que borra `users.role` y no tiene vuelta, y crea en cada proyecto activo sus agentes de sistema; aquí no se arrancó, así que no se comprobó).

1. **Recorrido en los dos temas, claro y oscuro**, con tres personas: un superadmin, un admin de un proyecto y un lector de otro. En cada sección: que el selector, el grupo «Global» de la barra lateral y la insignia de rol se lean bien en los dos temas, y con la ventana angosta (por debajo de 900 px la barra lateral se pliega: el título «Global» se oculta y el selector se acorta).
2. **El selector cambia todos los datos**: con dos proyectos, pasar de uno a otro en cada sección y comprobar que la lista es la del otro; desde el detalle de un agente o de una ejecución, que vuelve al listado; y que al recargar en una pantalla global el selector sigue en el último proyecto.
3. **Enlace directo a un proyecto sin acceso** (`/p/<id de otro>/agentes` con el lector): debe llevar a su propio proyecto sin mostrar nada del ajeno. Y con un id que no existe.
4. **Alguien sin proyectos** (un usuario nuevo, que nace sin ninguno): debe ver el aviso y no una pantalla con errores.
5. **Los enlaces de Slack**: abrir `…/ejecuciones/<id>` y `…/ejecuciones/flujos/<id>` de una ejecución de cada proyecto, estando el selector en el otro; y el enlace del aviso «canal sin proyecto» (`…/proyectos`) como superadmin y como admin de un proyecto.
6. **Crear un proyecto como superadmin**: debe aparecer en el selector y abrirse en sus ajustes sin rebotar. Renombrarlo y desactivarlo, y ver el cambio en el selector.
7. **Ajustes del proyecto**: como admin del proyecto, agregar y quitar un canal y un usuario de Slack, y comprobar que los datos están de solo lectura; como superadmin, cambiar el perfil de IA y guardarlo. La pestaña abierta va en `?tab=`.
8. **Log en vivo**: abrir una ejecución en curso, cambiar de proyecto y volver; el log debe reabrirse y no mezclar eventos.
9. **Decidir el desvío 1** (Ajustes del proyecto visible para lector y operador, de solo lectura).

### Pendientes

**M6**
- **Que el servidor arme los enlaces con el proyecto** (`/p/<proyecto>/ejecuciones/<id>`): `runUrl` y `flowRunUrl` (`slack/handler.ts`, que también usa `notifier.ts`) tienen el proyecto de la ejecución a mano. Cuando se haga, `LegacyRunRedirect` queda solo para los mensajes ya publicados; no hay que quitarlo.
- **El texto del aviso «canal sin proyecto»** (`buildChannelWithoutProjectText`, `core/src/slack.ts`) dice «en Proyectos → Canales de Slack: `{panelUrl}/proyectos`». El enlace sigue llevando a un sitio que existe (la lista global para un superadmin; los canales del proyecto actual para los demás), pero el texto está desfasado: ahora es «Ajustes del proyecto → Canales de Slack», y quien lo resuelve es el admin del proyecto al que se quiera asociar el canal. Como el canal no es de ningún proyecto, el enlace no puede nombrar uno: lo razonable es dejar `{panelUrl}/proyectos` y cambiar solo las palabras.
- **Pantalla de Miembros** (sección `miembros` en `PROJECT_SECTIONS`, `admin`) y la de Usuarios completa.
- **Un agente de sistema desactivado o renombrado** no avisa: la lista solo lo marca «de sistema» por su nombre. Un aviso en la ficha («sin este agente no hay mejora de skills en este proyecto») iría bien con la documentación de administración que pide la M3.
- **Runners no muestra los perfiles de IA** de cada runner (no se guardan, M4) y **una ejecución en cola por falta de perfil** solo lo dice en su detalle, no en la lista ni en el tablero.
- **Pantalla de auditoría** del proyecto (`GET /api/p/:id/audit` existe desde la M2), si se quiere.
- **`CLAUDE.md`**: sigue pendiente la revisión amplia (listas de la M2 y la M3). De esta fase ya está el panel; falta, si se quiere, decir en «Proyectos y skills» que la ficha de un proyecto es ahora «Ajustes del proyecto».
- **Prueba manual con dos proyectos** (M3): sumarle el recorrido de arriba.
