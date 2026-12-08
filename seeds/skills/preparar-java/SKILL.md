---
name: preparar-java
description: Instala un JDK y Maven dentro del sandbox para compilar y probar servicios Java (pom.xml). Úsala antes de correr mvn en un repo con servicios Java, porque el sandbox no trae Java ni Maven.
---

# Preparar Java y Maven en el sandbox

El sandbox no trae Java ni Maven. Sin este paso no se puede compilar ni probar un servicio Java.

## 1. Instalar

Mira qué versión de Java pide el proyecto (`maven.compiler.release` o `java.version` en el `pom.xml`, o lo que diga su documentación) y pasa la versión mayor:

```bash
sh ~/.claude/skills/preparar-java/scripts/instalar-java.sh 25
```

Si trabajas con Codex, el script está en `~/.agents/skills/preparar-java/scripts/instalar-java.sh`.

El script descarga Amazon Corretto de `corretto.aws` y Maven de `archive.apache.org`, los deja en `~/.local/jdk` y `~/.local/maven`, y pone `java`, `javac`, `mvn` y `mvn25` en `~/.local/bin`, que ya está en el `PATH`: quedan disponibles para los comandos que vengan después, también los de los subagentes. Tarda unos 15 segundos y se puede repetir sin daño.

- `mvn` y `mvn25` ya fijan `JAVA_HOME`: no hace falta exportarlo.
- Si el proyecto escribe sus comandos para macOS (`JAVA_HOME=$(/usr/libexec/java_home -v 25) mvn …`), funcionan tal cual: el script deja un sustituto de `/usr/libexec/java_home`. Si aun así fallan, usa `mvn` a secas.
- No hace falta un `settings.xml` para el proxy: Java lo toma de `JAVA_TOOL_OPTIONS`, que el sandbox ya define.

## 2. Compilar y probar

Con los comandos del proyecto, desde la carpeta que tiene el `pom.xml` raíz. Usa siempre `-B -ntp` para que el log no se llene de barras de progreso:

```bash
mvn -B -ntp verify
```

La primera vez Maven descarga las dependencias que fija el `pom.xml` (de `repo.maven.apache.org`). Eso no es "agregar dependencias": no cambia el repo. Agregar, actualizar o quitar una dependencia en un `pom.xml` sí lo es, y no se hace salvo que el pedido lo diga.

Medido en un monorepo con Spring Boot y unas 3.000 pruebas: 2 min 23 s y 1,4 GB de memoria, en un sandbox de 4 GB.

## Si la red responde 403

El sandbox solo llega a los hosts de la lista de red del proyecto. Un 403 al descargar significa que falta un host, no que el archivo no exista. Los habituales:

- `corretto.aws`: el JDK.
- `archive.apache.org`: Maven.
- `repo.maven.apache.org`: las dependencias y los plugins.

No intentes rodearlo con espejos ni con otra vía. Deja de instalar, sigue con lo que se pueda hacer sin compilar y di en tu respuesta final qué host faltó: lo agrega un administrador en la pantalla Proyectos.

Ojo: las pruebas de un servicio pueden imprimir sus propios `403` o `UnknownHostException` (escenarios de error provocados por la prueba). Solo cuentan los errores de descarga de Maven.

## Límites

- Las carpetas `target/` no se suben al branch: el proyecto ya las ignora. Si no las ignorara, no las agregues al commit.
- Nada de lo instalado sobrevive a la ejecución.
