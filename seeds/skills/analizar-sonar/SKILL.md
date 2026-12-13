---
name: analizar-sonar
description: Mide en SonarQube la calidad de un sistema (Maven, o una app de JavaScript o TypeScript) antes y después del cambio, espera el quality gate, deja limpio todo archivo que el cambio toca y entrega un informe en PDF con el antes y el después. Úsala en el paso de línea base (sonar-base) y, al final, en quien programa y en quien revisa, cuando el agente tiene los parámetros sonar_url y sonar_proyecto_<sistema>.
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

## Medir antes y después

SonarQube Community no analiza ramas: guarda un solo análisis por key. Por eso el cambio se mide con **dos instantáneas** del mismo proyecto, tomadas una tras otra:

1. **Antes** (la hace el paso `sonar-base`, no quien programa): analiza el branch base tal como está, con el árbol limpio, y guarda la instantánea:

   ```bash
   sh ~/.claude/skills/analizar-sonar/scripts/foto.sh "<sonar_url>" "<key del sistema>" /home/agent/artifacts/sonar-antes-<sistema>.json
   ```

   Es el artefacto `sonar-antes-<sistema>.json`: lo reciben quien programa y quien revisa en `/home/agent/insumos/sonar-base-<sistema>/`. Si no existe (el paso no pudo analizar), se sigue sin base y se dice.
2. **Después** (quien programa, y luego quien revisa): con todo en commit, analiza y lee el resultado contra la instantánea de antes (abajo).

Un "antes" sin cobertura y un "después" con ella no se comparan: se genera igual las dos veces, o ninguna.

## Leer el resultado

```bash
sh ~/.claude/skills/analizar-sonar/scripts/resultado.sh "<sonar_url>" "<key del sistema>" <carpeta analizada> <ref base> <antes.json>
```

Con la misma carpeta que analizaste (`services`, `apps/web`…), el branch del que nace el trabajo (`origin/<base>`: es el branch base del proyecto, no siempre el branch por defecto del remoto; si no lo sabes, míralo en `git branch -r` y en `git log --oneline --decorate -15`) y la instantánea de antes (`/home/agent/insumos/sonar-base-<sistema>/sonar-antes-<sistema>.json`; sin ella, omite el último argumento).

Deja en `~/sonar/` la instantánea de después (`despues.json`), los archivos del cambio (`cambio.txt`) y `comparacion.json`. Sale con 0 si no hay nada por corregir, con 1 si lo hay y con 2 si no pudo consultar. Antes comprueba que el último análisis del servidor sea del commit en el que estás; si no lo es (la subida falló, u otra ejecución analizó la misma key después), lo dice: analiza de nuevo.

Qué separa:

- **Por corregir:** cada issue abierto en un **archivo del cambio**, sea nuevo o ya existiera; cada issue **nuevo** en un archivo que el cambio no tocó (el cambio lo causó); y cobertura o duplicación de las líneas nuevas si el gate falla por ellas.
- **Solo se reporta:** los issues que ya existían en archivos que el cambio no tocó, y los **hotspots de seguridad** (no son issues: no se corrigen, los juzga una persona; van a los pendientes).
- "Código nuevo" para SonarQube es lo de los últimos días en todo el proyecto, no solo tu cambio: por eso el gate puede fallar por código ajeno y no por eso se corrige lo ajeno. Mira los issues, no solo el gate: el primer análisis de un proyecto sale en verde y con menos de 20 líneas nuevas no se evalúa cobertura ni duplicación.

## Qué se corrige y qué no

- **Se corrige** todo lo `POR CORREGIR`: cambiar el código o agregar la prueba que falta; después, commit, analizar de nuevo y volver a leer el resultado. La meta es que **todo archivo que tocas quede sin issues abiertos**: si lo abres, lo dejas limpio, aunque el problema ya estuviera.
- **Los issues que ya estaban** en un archivo que tocas van en **un commit aparte** del cambio funcional (mensaje que empiece por `Sonar:`), para que quien revise vea separado lo que pedía el caso. En código de autenticación, sesión o pagos, ese commit no cambia comportamiento: cada corrección lleva antes una prueba que fije el comportamiento actual (pasa antes y después).
- **No se calla un issue**: nada de `NOSONAR`, `eslint-disable`, `@SuppressWarnings`, exclusiones del análisis ni quitar archivos de las fuentes. Un falso positivo se reporta, con la regla, el archivo y por qué lo es: lo resuelve una persona en SonarQube.
- **No se corrige lo ajeno.** Un issue viejo en un archivo que el cambio no tocó se reporta y se deja como está.
- No des más de tres vueltas de corregir y analizar. Lo que quede se reporta.

## El informe en PDF

Al terminar (con el último análisis, ya limpio o con lo que quede), deja el informe del antes y el después como artefacto de tu paso, para que quien mire la corrida lo descargue:

```bash
python3 ~/.claude/skills/analizar-sonar/scripts/informe.py /home/agent/artifacts/sonar-<sistema>.pdf \
  --antes <antes.json> --despues ~/sonar/despues.json --comparacion ~/sonar/comparacion.json \
  --sistema <backend|web|movil> --caso <CLAVE>
```

Sin `--antes` el informe lo dice y muestra solo el después. Sale de los archivos que ya generaron los scripts: no lleva la URL de SonarQube ni la key. Es solo para leer: no lo edites ni lo copies al repo.

## Nunca

- `sonar.branch.name` ni `sonar.pullrequest.*` (el servidor los rechaza), `-X` ni otro modo de depuración (imprime encabezados), `-Dsonar.token=`.
- Analizar con una key que no sea la del parámetro de tu sistema.
- Docker, ni el hook de git del proyecto, ni cambiar `core.hooksPath`.
- Agregar al proyecto el scanner, JaCoCo u otra dependencia para poder analizar.
- Copiar la URL de SonarQube, una key o la salida completa de un análisis a un archivo del repo, a un commit o a Jira. (Las instantáneas y el PDF van a `~/sonar/` y a `/home/agent/artifacts/`, nunca dentro del repo.)

## Si no se pudo analizar

Un análisis que no corrió no es un análisis que pasó. Di cuál fue el motivo, tal como lo dio el script, y sigue con el resto de tu trabajo sin buscar rodeos:

- `401`: el token venció o lo revocaron. Lo renueva un administrador en el secreto del panel.
- `403` o "not authorized": el token no tiene permiso en esa key, o el proyecto no existe en SonarQube, o la lista de red del proyecto no incluye el host de SonarQube (o el de una descarga: el mensaje nombra el host). Lo agrega un administrador.
- No conecta: el servidor está apagado.
- Faltan parámetros o `SONAR_TOKEN`: el agente no tiene configurado SonarQube.

## Qué informar

En una o dos líneas, y en el campo que te pidan si hay salida estructurada:

- `aprobado`: `resultado.sh` no deja nada por corregir. Si el gate del proyecto falla solo por código ajeno, sigue siendo `aprobado`, y el detalle lo dice. Los hotspots de seguridad por revisar se nombran aparte: son de una persona.
- `con-hallazgos`: queda algo por corregir en el cambio (issues, cobertura o duplicación). Detalle: qué condición, cuántos issues y en qué archivos; y aparte, lo ajeno que se reporta.
- `no-se-pudo`: no hubo análisis, con el motivo.
- `no-aplica`: el cambio no toca código que se analice (solo documentos, contratos, infraestructura o código nativo).

## Límites

- El servidor no analiza ramas: cada análisis reemplaza al anterior de esa key. Si otra ejecución analiza la misma key a la vez, `foto.sh` y `resultado.sh` lo notan por el commit y piden analizar de nuevo.
- No se analiza código nativo de móvil (Kotlin, Swift, Objective-C), infraestructura ni contratos.
- Nada de lo instalado ni de lo descargado por el scanner sobrevive a la ejecución.
