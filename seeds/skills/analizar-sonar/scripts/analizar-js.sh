#!/bin/sh
# Analiza una app de JavaScript o TypeScript en SonarQube con el scanner de npm (sin Docker) y
# espera el quality gate. Uso:
#   analizar-js.sh <url de SonarQube> <key del proyecto> <carpeta de la app> [fuentes] [pruebas]
#     fuentes  carpetas con código, separadas por comas y relativas a la app (por defecto: src)
#     pruebas  patrones de archivos de prueba, separados por comas
#              (por defecto: **/*.test.*,**/*.spec.*,**/__tests__/**)
# Antes hay que generar la cobertura en <app>/coverage/lcov.info; sin ese archivo el análisis
# corre, pero sin cobertura.
# Termina con 0 si el gate pasa, 1 si falla el análisis o el gate (la salida dice cuál) y 2 si ni
# siquiera se pudo empezar.
# El token no se pasa: el scanner lo toma de SONAR_TOKEN.
set -eu
. "$(dirname "$0")/comun.sh"

URL=${1:-}
KEY=${2:-}
APP=${3:-}
FUENTES=${4:-src}
PRUEBAS=${5:-'**/*.test.*,**/*.spec.*,**/__tests__/**'}
[ -n "$APP" ] && [ -f "$APP/package.json" ] || fallo "uso: analizar-js.sh <url> <key> <carpeta con package.json> [fuentes] [pruebas]"
comprobar_entrada "$URL" "$KEY"
exigir_repo_limpio
command -v npx >/dev/null 2>&1 || fallo "no hay npx: prepara el entorno con la skill preparar-node."

# Nunca la raíz de la app como fuente: ahí suele haber env/, llaves y configuración de terceros,
# y el scanner sube al servidor todo lo que esté en sus fuentes.
case ",$FUENTES," in
  *,.,* | *,./,* | *..* | *,/*) fallo "las fuentes son carpetas dentro de la app (src, brands…), nunca la raíz ni una ruta de fuera." ;;
esac

APP=$(cd "$APP" && pwd)
TRABAJO=$(mktemp -d)
trap 'rm -rf "$TRABAJO"' EXIT

# Con un JDK ya instalado (preparar-java) el scanner lo usa; si no, descarga el suyo del servidor.
JRE=
if command -v java >/dev/null 2>&1; then
  JRE=-Dsonar.scanner.skipJreProvisioning=true
fi
LCOV=
[ -f "$APP/coverage/lcov.info" ] && LCOV=-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info

# Se lanza desde una carpeta vacía para que npx no lea el package.json ni el gestor del proyecto.
cd "$TRABAJO"
salida=0
# shellcheck disable=SC2086
npx --yes @sonar/scan@5 \
  -Dsonar.host.url="$URL" \
  -Dsonar.projectKey="$KEY" \
  -Dsonar.projectBaseDir="$APP" \
  -Dsonar.working.directory="$TRABAJO/scannerwork" \
  -Dsonar.sources="$FUENTES" \
  -Dsonar.tests="$FUENTES" \
  -Dsonar.exclusions="$PRUEBAS" \
  -Dsonar.test.inclusions="$PRUEBAS" \
  -Dsonar.sourceEncoding=UTF-8 \
  -Dsonar.qualitygate.wait=true \
  $LCOV $JRE </dev/null || salida=1
exit "$salida"
