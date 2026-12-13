#!/bin/sh
# Saca de SonarQube una instantánea del último análisis de un proyecto y la deja en un JSON:
# quality gate, medidas, TODOS los issues abiertos, hotspots por revisar y, por archivo, las
# líneas nuevas por cubrir y duplicadas. Sirve para el "antes" (el branch base) y el "después".
#   foto.sh <url de SonarQube> <key del proyecto> <salida.json>
# Solo lee. No imprime la URL ni la key en la salida. Termina con:
#   0  la instantánea quedó en <salida.json>
#   2  no se pudo consultar, o el último análisis del servidor no es el de este commit
set -eu
. "$(dirname "$0")/comun.sh"

URL=${1:-}
KEY=${2:-}
SALIDA=${3:-}
[ -n "$SALIDA" ] || fallo "uso: foto.sh <url> <key> <salida.json>"
comprobar_entrada "$URL" "$KEY"
command -v jq >/dev/null 2>&1 || fallo "no hay jq."
RAIZ=$(git rev-parse --show-toplevel)
HEAD_SHA=$(git -C "$RAIZ" rev-parse HEAD)

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# pedir <ruta con parámetros> <archivo>: GET con el token solo en el encabezado y solo a $URL.
pedir() {
  codigo=$(curl -sS -m 60 --proto '=https' -o "$2" -w '%{http_code}' \
    -H "Authorization: Bearer $SONAR_TOKEN" "$URL$1") || fallo "no se pudo conectar con SonarQube."
  case "$codigo" in
    200) ;;
    401) fallo "SonarQube respondió 401: el token no vale (vencido o revocado) o no se sustituyó." ;;
    403) fallo "SonarQube respondió 403: el token no tiene permiso en el proyecto, el proyecto no existe o la red del sandbox rechazó el host." ;;
    *) fallo "SonarQube respondió $codigo en ${1%%\?*}." ;;
  esac
}

# El servidor guarda un solo análisis por key: si el último no es de este commit, lo que sigue no
# sería el resultado de este trabajo.
pedir "/api/project_analyses/search?project=$KEY&ps=1" "$TMP/analisis.json"
REVISION=$(jq -r '.analyses[0].revision // ""' "$TMP/analisis.json")
FECHA=$(jq -r '.analyses[0].date // ""' "$TMP/analisis.json")
if [ -z "$REVISION" ]; then
  [ "$(jq -r '.analyses | length' "$TMP/analisis.json")" != 0 ] || fallo "el proyecto no tiene ningún análisis."
  echo "Aviso: el servidor no dice de qué commit es el último análisis; no se pudo comprobar que sea el tuyo." >&2
elif [ "$REVISION" != "$HEAD_SHA" ]; then
  fallo "el último análisis es de otro commit ($(printf %.10s "$REVISION")), no de HEAD ($(printf %.10s "$HEAD_SHA")). Analiza de nuevo."
fi

pedir "/api/qualitygates/project_status?projectKey=$KEY" "$TMP/gate.json"
pedir "/api/measures/component?component=$KEY&metricKeys=ncloc,coverage,duplicated_lines_density,bugs,vulnerabilities,code_smells,security_hotspots" "$TMP/medidas.json"

# Todos los issues abiertos, de 500 en 500. SonarQube no deja pasar de 10.000 resultados.
: >"$TMP/issues.jsonl"
PAGINA=1
TOTAL=0
while :; do
  pedir "/api/issues/search?componentKeys=$KEY&issueStatuses=OPEN,CONFIRMED&ps=500&p=$PAGINA" "$TMP/p.json"
  jq -c --arg key "$KEY" '.issues[]
    | {archivo: (.component | ltrimstr($key + ":")), linea: (.line // 0), severidad: (.severity // "-"),
       tipo: (.type // "-"), regla: .rule, mensaje: (.message | gsub("[\t\n\r]"; " "))}' "$TMP/p.json" >>"$TMP/issues.jsonl"
  TOTAL=$(jq -r '.paging.total // 0' "$TMP/p.json")
  [ $((PAGINA * 500)) -lt "$TOTAL" ] && [ "$PAGINA" -lt 20 ] || break
  PAGINA=$((PAGINA + 1))
done
TRUNCADO=false
[ "$TOTAL" -le 10000 ] || TRUNCADO=true

# Hotspots de seguridad por revisar (otra API: no son issues y no se "corrigen").
: >"$TMP/hotspots.jsonl"
PAGINA=1
while :; do
  pedir "/api/hotspots/search?projectKey=$KEY&status=TO_REVIEW&ps=500&p=$PAGINA" "$TMP/h.json"
  jq -c --arg key "$KEY" '.hotspots[]
    | {archivo: (.component | ltrimstr($key + ":")), linea: (.line // 0), regla: .ruleKey,
       probabilidad: (.vulnerabilityProbability // "-"), mensaje: (.message | gsub("[\t\n\r]"; " "))}' "$TMP/h.json" >>"$TMP/hotspots.jsonl"
  HT=$(jq -r '.paging.total // 0' "$TMP/h.json")
  [ $((PAGINA * 500)) -lt "$HT" ] && [ "$PAGINA" -lt 20 ] || break
  PAGINA=$((PAGINA + 1))
done

# Por archivo, lo que aporta el código nuevo (cobertura y duplicación del cambio).
pedir "/api/measures/component_tree?component=$KEY&qualifiers=FIL&metricKeys=new_lines_to_cover,new_uncovered_lines,new_duplicated_lines&metricSort=new_lines_to_cover&metricPeriodSort=1&s=metricPeriod&asc=false&ps=500" "$TMP/archivos.json"
jq -c --arg key "$KEY" '.components[]
  | (reduce (.measures[]? | {(.metric): ((.period.value // .value // "0") | tonumber)}) as $m ({}; . + $m)) as $v
  | {archivo: (.key | ltrimstr($key + ":")), por_cubrir: ($v.new_lines_to_cover // 0),
     sin_cubrir: ($v.new_uncovered_lines // 0), duplicadas: ($v.new_duplicated_lines // 0)}' "$TMP/archivos.json" >"$TMP/archivos.jsonl"

jq -n \
  --arg commit "$HEAD_SHA" --arg fecha "$FECHA" --argjson truncado "$TRUNCADO" \
  --slurpfile gate "$TMP/gate.json" --slurpfile medidas "$TMP/medidas.json" \
  --slurpfile issues "$TMP/issues.jsonl" --slurpfile hotspots "$TMP/hotspots.jsonl" \
  --slurpfile archivos "$TMP/archivos.jsonl" '
  {
    commit: $commit,
    fecha: $fecha,
    truncado: $truncado,
    gate: {
      estado: ($gate[0].projectStatus.status // "NONE"),
      fallas: [($gate[0].projectStatus.conditions // [])[] | select(.status != "OK")
        | {metrica: .metricKey, valor: (.actualValue // "-"), comparador: .comparator, limite: (.errorThreshold // "-")}]
    },
    medidas: (reduce ($medidas[0].component.measures // [])[] as $m ({}; . + {($m.metric): ($m.value | tonumber? // $m.value)})),
    issues: $issues,
    hotspots: $hotspots,
    archivos: $archivos
  }' >"$TMP/foto.json"

mkdir -p "$(dirname "$SALIDA")"
mv "$TMP/foto.json" "$SALIDA"
echo "Instantánea guardada en $SALIDA: $(jq -r '.issues | length' "$SALIDA") issues abiertos, $(jq -r '.hotspots | length' "$SALIDA") hotspots por revisar, gate $(jq -r '.gate.estado' "$SALIDA")."
[ "$TRUNCADO" = false ] || echo "Ojo: SonarQube tiene más de 10.000 issues abiertos; solo se leyeron los primeros 10.000."
