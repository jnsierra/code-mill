# Sistema visual del panel («azul molino»)

- **Pedido:** 3 dic 2026. **Estado:** terminado (3 dic 2026).
- **Commits:** `7ce446f`, `1840b3e`.

## Qué se pidió

Darle al panel un diseño propio, con modo claro y oscuro, a partir de un diseño hecho en Claude Design.

## Qué se hizo

- Tokens en `apps/web/src/tokens.css`: colores, estados (`--st-*`), radios, espaciado y tamaños como variables CSS, en claro y oscuro. `styles.css` solo usa esas variables.
- Tema en `data-theme` de `<html>` (`light` o `dark`; sin atributo sigue al sistema). Lo maneja `useTheme` (`src/theme.ts`), que lo guarda en `localStorage` (`code-mill-theme`); un script en `index.html` lo aplica antes de pintar.
- Fuentes IBM Plex Sans y Mono servidas desde el propio panel con `@fontsource`.
- Iconos con `<Icon name>` (`src/icons.tsx`); logos de los motores con `EngineLogo` y `EngineMark`.
- Estado de una ejecución con `StatusBadge`: color, icono y texto. Cargas y vacíos, con `Loading` y `Empty`.
- Se rehicieron el inicio de sesión, el Tablero, la lista y el detalle de Ejecuciones y el detalle de Agente; el resto hereda el estilo. Sin cambios en el servidor.

## Dónde vive

`apps/web/src/`: `tokens.css`, `styles.css`, `theme.ts`, `ThemeSwitch.tsx`, `icons.tsx`, `StatusBadge.tsx`, `Loading.tsx`, `Logo.tsx`, `EngineLogo.tsx`. La sección «Diseño del panel» de `CLAUDE.md` tiene las reglas al día.

## Reglas que no se rompen

- Ningún color suelto en un componente ni en un estilo nuevo: siempre una variable de `tokens.css`.
- Todo cambio visual se revisa en los dos temas.
- El panel no carga nada de un CDN.
- Un estado nunca se distingue solo por el color.
- Las pruebas de `apps/web` corren sin DOM (`renderToString`): lo que dependa de `document` o `localStorage` se prueba con `vi.stubGlobal`.

## Qué falta

- Varias fases posteriores dejaron pendiente «revisar en el navegador los dos temas» de sus pantallas (M5, R1, mejora de skills); está en el estado de cada una en [`../fases/README.md`](../fases/README.md).
