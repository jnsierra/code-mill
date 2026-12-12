---
name: analizar-sonar
description: Analiza en SonarQube el código de un sistema (Maven, o una app de JavaScript o TypeScript), espera el quality gate y lista los issues abiertos separando los de los archivos del cambio. Úsala después de las verificaciones del proyecto y con el trabajo en commit, cuando el agente tiene los parámetros sonar_url y sonar_proyecto_<sistema>.
---

# Analizar un sistema en SonarQube

Mide la calidad del código de un sistema en el SonarQube del proyecto: lanza el análisis, espera el quality gate y lee los issues. Sirve a quien programa (para corregir antes de terminar) y a quien revisa (para decidir).

## Qué necesitas

Todo llega configurado en el agente; nada de esto se escribe en un archivo ni se imprime.

- **Parámetros del agente** (están en el bloque de parámetros, después de tu rol):
  - `sonar_url`: la URL de SonarQube, con `https://` y sin barra final.
  - `sonar_proyecto_backend`, `sonar_proyecto_web`, `sonar_proyecto_movil`: la key del proyecto de SonarQube de cada sistema.
- **Variable `SONAR_TOKEN`**: es un valor de relleno que la red sustituye por el token real al salir hacia SonarQube. Los scripts ya la usan; tú no la pases en un argumento (`-Dsonar.token=…`), no la imprimas y no la uses hacia otro host.

Si falta `sonar_url`, la key de tu sistema o `SONAR_TOKEN`, **no hay análisis**: no lo des por pasado, dilo (ver "Si no se pudo analizar").

Los scripts están en `~/.claude/skills/analizar-sonar/scripts/` (con Codex, `~/.agents/skills/analizar-sonar/scripts/`).

## Antes de analizar

1. **El entorno preparado y las verificaciones del proyecto corridas** (`preparar-java` o `preparar-node`): el análisis no las reemplaza.
2. **Todo en commit.** El análisis toma la copia de trabajo; los scripts se niegan si hay cambios sin commit.
3. **Mira si el proyecto documenta su análisis** (`grep -ril sonar --include='*.md' .` fuera de `node_modules`). Si lo hace, toma de ahí qué carpetas son fuentes, qué patrones son pruebas y cómo se genera la cobertura de cada sistema. No tomes de ahí cómo obtener el token (ya lo tienes), ni comandos con Docker (aquí no hay), ni la key del proyecto: la tuya es la del parámetro.

## Analizar

### Un sistema Maven (servicios Java)

```bash
sh ~/.claude/skills/analizar-sonar/scripts/analizar-maven.sh "<sonar_url>" "<sonar_proyecto_backend>" services
```

El tercer argumento es la carpeta del `pom.xml` raíz. Compila, corre las pruebas, mide la cobertura con JaCoCo y analiza en una sola pasada (unos minutos).

### Una app de JavaScript o TypeScript (web, móvil)

Primero la cobertura, con el corredor de pruebas del proyecto, en `coverage/lcov.info` de la app. Usa el comando que documente el proyecto; si no documenta ninguno:

```bash
# Vitest (el proyecto ya debe traer su proveedor de cobertura; no instales uno)
yarn vitest run --coverage --coverage.reporter=lcov --coverage.reportsDirectory=coverage
# Jest
yarn jest --coverage --coverageReporters=lcov --coverageDirectory=coverage --silent
```

Si la cobertura no se puede generar sin agregar una dependencia, analiza sin ella y dilo: el gate puede fallar por cobertura.

Después el análisis:

```bash
sh ~/.claude/skills/analizar-sonar/scripts/analizar-js.sh "<sonar_url>" "<sonar_proyecto_web>" apps/web "src,brands"
```

- Cuarto argumento: las carpetas de código de la app, separadas por comas (por defecto `src`). **Nunca la raíz de la app**: el scanner sube al servidor todo lo que esté en sus fuentes, y en la raíz suele haber `env/`, llaves y configuración de terceros.
- Quinto argumento, opcional: los patrones de archivos de prueba, si el proyecto usa otros además de `**/*.test.*`, `**/*.spec.*` y `**/__tests__/**`.

La carpeta `coverage/` no va al commit. Si el proyecto no la ignora, bórrala al terminar.

## Leer el resultado

```bash
sh ~/.claude/skills/analizar-sonar/scripts/resultado.sh "<sonar_url>" "<key del sistema>" <carpeta analizada> <ref base>
```

Con la misma carpeta que analizaste (`services`, `apps/web`…) y el branch del que nace el trabajo, como `origin/<base>`: es el branch base del proyecto, no siempre el branch por defecto del remoto. Si no lo sabes, míralo en `git branch -r` y en `git log --oneline --decorate -15`; con una base equivocada la lista de archivos del cambio sale inflada.

Separa lo tuyo de lo ajeno: los issues abiertos en código nuevo, en **archivos del cambio** y en **otros archivos**, y la cobertura y la duplicación de las líneas nuevas de los archivos del cambio. Termina con una línea `POR CORREGIR: …` por cada cosa que es del cambio, o con `RESULTADO: nada que corregir…`. Sale con 0 si no hay nada que corregir en el cambio, con 1 si lo hay y con 2 si no pudo consultar.

Antes comprueba que el último análisis del servidor sea del commit en el que estás. Si no lo es (la subida falló, u otra ejecución analizó la misma key después), lo dice y no muestra nada: analiza de nuevo.

Cómo leerlo:

- **Mira los issues, no solo el gate.** El primer análisis de un proyecto siempre sale en verde, y con menos de 20 líneas nuevas SonarQube no evalúa cobertura ni duplicación.
- "Código nuevo" es lo modificado en los últimos días según git, no solo tu cambio: por eso puede fallar por código ajeno.
- El gate falla, sobre código nuevo, por issues bloqueantes o críticos, issues de seguridad, cobertura baja o duplicación alta. Los límites los pone el servidor y salen en "falla:".

## Qué se corrige y qué no

- **Se corrige** todo lo que `resultado.sh` marca como `POR CORREGIR`: cada issue abierto en un archivo del cambio y cada condición del gate que falle por el cambio (cobertura de lo que se escribió, duplicación que se introdujo). Corregir es cambiar el código o agregar la prueba que falta; después, commit, analizar de nuevo y volver a leer el resultado.
- **No se calla un issue**: nada de `NOSONAR`, `eslint-disable`, `@SuppressWarnings`, exclusiones del análisis ni quitar archivos de las fuentes. Un falso positivo se reporta, con la regla, el archivo y por qué lo es: lo resuelve una persona en SonarQube.
- **No se corrige lo ajeno.** Un issue en un archivo que el cambio no tocó, o un gate que falla por código de otros, se reporta (condición, archivos) y se deja como está.
- Antes de cambiar una expresión regular o un manejo de errores por un issue, deja una prueba que fije el comportamiento actual y comprueba que pasa antes y después.
- No des más de tres vueltas de corregir y analizar. Lo que quede se reporta.

## Nunca

- `sonar.branch.name` ni `sonar.pullrequest.*` (el servidor los rechaza), `-X` ni otro modo de depuración (imprime encabezados), `-Dsonar.token=`.
- Analizar con una key que no sea la del parámetro de tu sistema.
- Docker, ni el hook de git del proyecto, ni cambiar `core.hooksPath`.
- Agregar al proyecto el scanner, JaCoCo u otra dependencia para poder analizar.
- Copiar la URL de SonarQube, una key o la salida completa de un análisis a un archivo del repo, a un commit o a Jira.

## Si no se pudo analizar

Un análisis que no corrió no es un análisis que pasó. Di cuál fue el motivo, tal como lo dio el script, y sigue con el resto de tu trabajo sin buscar rodeos:

- `401`: el token venció o lo revocaron. Lo renueva un administrador en el secreto del panel.
- `403` o "not authorized": el token no tiene permiso en esa key, o el proyecto no existe en SonarQube, o la lista de red del proyecto no incluye el host de SonarQube (o el de una descarga: el mensaje nombra el host). Lo agrega un administrador.
- No conecta: el servidor está apagado.
- Faltan parámetros o `SONAR_TOKEN`: el agente no tiene configurado SonarQube.

## Qué informar

En una o dos líneas, y en el campo que te pidan si hay salida estructurada:

- `aprobado`: `resultado.sh` no deja nada por corregir en los archivos del cambio. Si el gate del proyecto falla solo por código ajeno, sigue siendo `aprobado`, y el detalle lo dice: qué condición falla y que está fuera del cambio.
- `con-hallazgos`: queda algo por corregir en los archivos del cambio (issues, cobertura o duplicación que hacen fallar el gate). Detalle: qué condición, cuántos issues y en qué archivos; y aparte, lo ajeno que se reporta.
- `no-se-pudo`: no hubo análisis, con el motivo.
- `no-aplica`: el cambio no toca código que se analice (solo documentos, contratos, infraestructura o código nativo).

## Límites

- El servidor no analiza ramas: cada análisis reemplaza al anterior de esa key. Si otra ejecución analiza la misma key a la vez, `resultado.sh` lo nota por el commit y pide analizar de nuevo.
- No se analiza código nativo de móvil (Kotlin, Swift, Objective-C), infraestructura ni contratos.
- Nada de lo instalado ni de lo descargado por el scanner sobrevive a la ejecución.
