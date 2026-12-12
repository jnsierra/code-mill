#!/bin/sh
# Lee de SonarQube el resultado del último análisis de un proyecto y lo separa en lo que es del
# cambio y lo ajeno: quality gate, issues abiertos en código nuevo, cobertura y duplicación. Uso:
#   resultado.sh <url de SonarQube> <key del proyecto> <carpeta analizada> <ref base>
#     carpeta analizada  la del pom raíz o la de la app, relativa a la raíz del repo (services, apps/web…)
#     ref base           el branch del que nace el trabajo (origin/<base>): contra él se mide el cambio
# Solo lee. Termina con:
#   0  nada que corregir en los archivos del cambio (el gate puede fallar por código ajeno: lo dice)
#   1  hay algo que corregir en los archivos del cambio
#   2  no se pudo consultar, o el último análisis del servidor no es el de este commit
set -eu
. "$(dirname "$0")/comun.sh"

URL=${1:-}
KEY=${2:-}
CARPETA=${3:-}
BASE=${4:-}
[ -n "$CARPETA" ] && [ -n "$BASE" ] || fallo "uso: resultado.sh <url> <key> <carpeta analizada> <ref base>"
comprobar_entrada "$URL" "$KEY"
command -v jq >/dev/null 2>&1 || fallo "no hay jq."
CARPETA=${CARPETA%/}
RAIZ=$(git rev-parse --show-toplevel)
git -C "$RAIZ" rev-parse --verify --quiet "$BASE^{commit}" >/dev/null ||
  fallo "el ref base '$BASE' no existe. Mira los que hay con: git branch -r"
DESDE=$(git -C "$RAIZ" merge-base HEAD "$BASE") || fallo "HEAD y '$BASE' no tienen un ancestro común."

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# pedir <ruta con parámetros> <archivo>: GET con el token solo en el encabezado y solo a $URL.
pedir() {
  codigo=$(curl -sS -m 60 --proto '=https' -o "$2" -w '%{http_code}' \
    -H "Authorization: Bearer $SONAR_TOKEN" "$URL$1") || fallo "no se pudo conectar con SonarQube."
  case "$codigo" in
    200) ;;
    401) fallo "SonarQube respondió 401: el token no vale (vencido o revocado) o no se sustituyó." ;;
    403) fallo "SonarQube respondió 403: el token no tiene permiso en $KEY, el proyecto no existe o la red del sandbox rechazó el host." ;;
    *) fallo "SonarQube respondió $codigo en ${1%%\?*}." ;;
  esac
}

# El servidor guarda un solo análisis por key: si el último no es de este commit (la subida falló
# u otra ejecución analizó después), lo que sigue no sería el resultado de este trabajo.
pedir "/api/project_analyses/search?project=$KEY&ps=1" "$TMP/analisis.json"
REVISION=$(jq -r '.analyses[0].revision // ""' "$TMP/analisis.json")
HEAD_SHA=$(git -C "$RAIZ" rev-parse HEAD)
if [ -z "$REVISION" ]; then
  [ "$(jq -r '.analyses | length' "$TMP/analisis.json")" != 0 ] || fallo "el proyecto $KEY no tiene ningún análisis."
  echo "Aviso: el servidor no dice de qué commit es el último análisis; no se pudo comprobar que sea el tuyo."
elif [ "$REVISION" != "$HEAD_SHA" ]; then
  fallo "el último análisis de $KEY es de otro commit ($(printf %.10s "$REVISION")), no de HEAD ($(printf %.10s "$HEAD_SHA")). Analiza de nuevo."
fi

pedir "/api/qualitygates/project_status?projectKey=$KEY" "$TMP/gate.json"
pedir "/api/issues/search?components=$KEY&issueStatuses=OPEN,CONFIRMED&inNewCodePeriod=true&ps=500" "$TMP/issues.json"
pedir "/api/measures/component_tree?component=$KEY&qualifiers=FIL&metricKeys=new_lines_to_cover,new_uncovered_lines,new_duplicated_lines&metricSort=new_lines_to_cover&metricPeriodSort=1&s=metricPeriod&asc=false&ps=500" "$TMP/archivos.json"

# Archivos del cambio: lo que el branch trae sobre su base, dentro de la carpeta analizada. El
# componente de un issue o de una medida es <key>:<ruta relativa a la carpeta analizada>.
git -C "$RAIZ" diff --name-only "$DESDE" HEAD -- "$CARPETA" | sed "s#^$CARPETA/##" >"$TMP/cambio.txt"
echo "Archivos del cambio en $CARPETA (contra $BASE): $(wc -l <"$TMP/cambio.txt" | tr -d ' ')"

GATE=$(jq -r '.projectStatus.status' "$TMP/gate.json")
echo "QUALITY GATE del proyecto: $GATE"
jq -r '.projectStatus.conditions[]? | select(.status != "OK")
  | "  falla: \(.metricKey) = \(.actualValue // "-") (límite \(.comparator) \(.errorThreshold))"' "$TMP/gate.json"
# Límite de una condición del gate, si falla; vacío si no falla o no existe.
limite() {
  jq -r --arg m "$1" '.projectStatus.conditions[]? | select(.metricKey == $m and .status != "OK") | .errorThreshold' "$TMP/gate.json" | head -1
}

# --- Issues
jq -r --arg key "$KEY" '.issues[]
  | [(.component | ltrimstr($key + ":")), (.line // 0 | tostring), (.severity // "-"), .rule, (.message | gsub("[\t\n]"; " "))]
  | @tsv' "$TMP/issues.json" >"$TMP/issues.tsv"
TOTAL=$(jq -r '.paging.total // (.issues | length)' "$TMP/issues.json")
PROPIOS=0
AJENOS=0
echo "Issues abiertos en código nuevo: $TOTAL"
echo "--- En archivos del cambio (se corrigen):"
while IFS='	' read -r archivo linea severidad regla mensaje; do
  if grep -qxF "$archivo" "$TMP/cambio.txt"; then
    PROPIOS=$((PROPIOS + 1))
    echo "  [$severidad] $CARPETA/$archivo:$linea $regla: $mensaje"
  fi
done <"$TMP/issues.tsv"
[ "$PROPIOS" -gt 0 ] || echo "  ninguno"
echo "--- En otros archivos (se reportan, no se corrigen):"
while IFS='	' read -r archivo linea severidad regla mensaje; do
  if ! grep -qxF "$archivo" "$TMP/cambio.txt"; then
    AJENOS=$((AJENOS + 1))
    if [ "$AJENOS" -le 30 ]; then echo "  [$severidad] $CARPETA/$archivo:$linea $regla: $mensaje"; fi
  fi
done <"$TMP/issues.tsv"
[ "$AJENOS" -gt 0 ] || echo "  ninguno"
[ "$AJENOS" -le 30 ] || echo "  … y $((AJENOS - 30)) más"
[ "$TOTAL" -le 500 ] || echo "Ojo: hay más de 500 issues; solo se leyeron los primeros 500."

# --- Cobertura y duplicación de los archivos del cambio
jq -r --arg key "$KEY" '.components[]
  | (reduce (.measures[]? | {(.metric): ((.period.value // .value // "0") | tonumber)}) as $m ({}; . + $m)) as $v
  | [(.key | ltrimstr($key + ":")), ($v.new_lines_to_cover // 0), ($v.new_uncovered_lines // 0), ($v.new_duplicated_lines // 0)]
  | @tsv' "$TMP/archivos.json" >"$TMP/archivos.tsv"
POR_CUBRIR=0
SIN_CUBRIR=0
DUPLICADAS=0
echo "--- Cobertura y duplicación en archivos del cambio (líneas nuevas):"
while IFS='	' read -r archivo por_cubrir sin_cubrir duplicadas; do
  if grep -qxF "$archivo" "$TMP/cambio.txt"; then
    POR_CUBRIR=$((POR_CUBRIR + por_cubrir))
    SIN_CUBRIR=$((SIN_CUBRIR + sin_cubrir))
    DUPLICADAS=$((DUPLICADAS + duplicadas))
    if [ "$sin_cubrir" -gt 0 ] || [ "$duplicadas" -gt 0 ]; then
      echo "  $CARPETA/$archivo: $sin_cubrir de $por_cubrir sin cubrir, $duplicadas duplicadas"
    fi
  fi
done <"$TMP/archivos.tsv"
COBERTURA=100
[ "$POR_CUBRIR" -eq 0 ] || COBERTURA=$(((POR_CUBRIR - SIN_CUBRIR) * 100 / POR_CUBRIR))
echo "  total del cambio: $POR_CUBRIR líneas por cubrir, cobertura $COBERTURA %, $DUPLICADAS líneas duplicadas"

# --- Veredicto sobre el cambio
CORREGIR=0
if [ "$PROPIOS" -gt 0 ]; then
  CORREGIR=1
  echo "POR CORREGIR: $PROPIOS issues en archivos del cambio."
fi
LIMITE=$(limite new_coverage)
if [ -n "$LIMITE" ] && [ "$POR_CUBRIR" -gt 0 ] && [ "$COBERTURA" -lt "${LIMITE%%.*}" ]; then
  CORREGIR=1
  echo "POR CORREGIR: el gate falla por cobertura y la del cambio ($COBERTURA %) está bajo el límite ($LIMITE %)."
fi
if [ -n "$(limite new_duplicated_lines_density)" ] && [ "$DUPLICADAS" -gt 0 ]; then
  CORREGIR=1
  echo "POR CORREGIR: el gate falla por duplicación y el cambio aporta $DUPLICADAS líneas duplicadas."
fi

if [ "$CORREGIR" -eq 1 ]; then
  exit 1
fi
if [ "$GATE" = OK ]; then
  echo "RESULTADO: nada que corregir; el gate pasa."
else
  echo "RESULTADO: nada que corregir en los archivos del cambio; el gate falla por código ajeno (se reporta)."
fi
exit 0
