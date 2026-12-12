#!/bin/sh
# Analiza un proyecto Maven en SonarQube: compila, prueba, mide cobertura con JaCoCo y espera el
# quality gate. Uso:
#   analizar-maven.sh <url de SonarQube> <key del proyecto> <carpeta del pom raíz>
# Termina con 0 si el gate pasa, 1 si fallan las pruebas, el análisis o el gate (la salida dice
# cuál) y 2 si ni siquiera se pudo empezar.
# El token no se pasa: el plugin lo toma de SONAR_TOKEN.
set -eu
. "$(dirname "$0")/comun.sh"

URL=${1:-}
KEY=${2:-}
DIR=${3:-}
[ -n "$DIR" ] && [ -f "$DIR/pom.xml" ] || fallo "uso: analizar-maven.sh <url> <key> <carpeta con pom.xml>"
comprobar_entrada "$URL" "$KEY"
exigir_repo_limpio
command -v mvn >/dev/null 2>&1 || fallo "no hay mvn: prepara el entorno con la skill preparar-java."

JACOCO=org.jacoco:jacoco-maven-plugin:0.8.16
SONAR=org.sonarsource.scanner.maven:sonar-maven-plugin:5.9.0.7382

cd "$DIR"
# El análisis deja una carpeta .sonar junto al pom; si no existía, se borra al terminar.
habia_sonar=no
[ -e .sonar ] && habia_sonar=si

salida=0
# `clean` evita importar un reporte de cobertura viejo. JaCoCo va en la línea de comandos porque
# el pom puede no traerlo; si lo trae, no estorba.
mvn -B -ntp clean \
  "$JACOCO:prepare-agent" verify "$JACOCO:report" \
  "$SONAR:sonar" \
  -Dsonar.host.url="$URL" \
  -Dsonar.projectKey="$KEY" \
  -Dsonar.qualitygate.wait=true </dev/null || salida=1

[ "$habia_sonar" = si ] || rm -rf .sonar
exit "$salida"
