# code-mill en SonarQube y cobertura

- **Pedido:** 12 dic 2026. **Estado:** en ceros al 12 dic 2026 (0 issues, 0 vulnerabilidades, 0 hotspots, quality gate en verde; cobertura 81 %, 86,9 % en código nuevo). No se ha vuelto a analizar desde entonces: por confirmar con los cambios del 13 al 18 dic.
- **Commits:** `c425405`.

## Qué se pidió

Analizar code-mill en el SonarQube de la POC del banco (no en uno local) y dejarlo sin hallazgos.

## Qué se hizo

- El proyecto existe en ese servidor con la clave `hnba-digitalapp-code-mill`. Lo crea el Terraform del repo `hnba-digitalapp` (`infra/sonarqube-poc/`): si se quita su entrada, el siguiente `apply` borra el proyecto.
- De 30 issues a 0, corrigiendo el código, **sin `NOSONAR` ni exclusiones**:
  - `S2871`: los `sort()` sin comparador usan `compareText` (`packages/core/src/text.ts`).
  - `S8786`: recortes de barras y saltos de línea sin expresiones regulares (`trimTrailingSlashes`, `trimSlashes`) y lectura de `ps` con `parsePsLine`.
  - `S9379`: sin `autoFocus`.
  - `S6853`: texto de la etiqueta de skills al alcance de la etiqueta.
- Cobertura: `pnpm test:coverage` (`@vitest/coverage-v8`) deja `coverage/lcov.info`, que se pasa al scanner con `-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info`.

## Cómo se analiza

La receta está en el repo `hnba-digitalapp` (`infra/sonarqube-poc/ANALISIS-LOCAL.md`): sesión de SSO de AWS, el token del scanner leído de SSM a una variable de entorno y el scanner en Docker con el repo montado de solo lectura. Fuentes: `apps/*/src`, `packages/*/src`, `apps/runner/hooks`, `Dockerfile` y `docker-compose.yml`.

## Reglas que no se rompen

- Nunca se analizan `data/` ni los `.env`.
- El token del scanner no se escribe en ningún archivo del repo ni en un documento: solo en una variable de entorno de la sesión.
- Los órdenes usan `compareText`, nunca `localeCompare`: alimentan huellas y formas canónicas, y el orden por configuración regional las cambiaría.
- Un hallazgo se corrige en el código; no se silencia.

## Qué falta

- Volver a analizar tras los cambios posteriores al 12 dic.
- No hay CI: el análisis es manual (hallazgo 3.1 de [`../revisiones/seguridad-owasp-2026-12.md`](../revisiones/seguridad-owasp-2026-12.md)).
