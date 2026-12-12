# Comprobaciones comunes de los scripts de analizar-sonar. Se carga con `.`, no se ejecuta.

fallo() {
  echo "analizar-sonar: $*" >&2
  exit 2
}

# comprobar_entrada <url> <key>: URL https sin barra final, key con forma de key y marcador presente.
comprobar_entrada() {
  case "$1" in
    https://*/) fallo "la URL de SonarQube va sin barra final." ;;
    https://*) ;;
    *) fallo "la URL de SonarQube debe empezar por https:// (parámetro sonar_url)." ;;
  esac
  case "$2" in
    '' | *[!A-Za-z0-9_.:-]*) fallo "key de proyecto vacía o inválida (parámetro sonar_proyecto_<sistema>)." ;;
  esac
  [ -n "${SONAR_TOKEN:-}" ] || fallo "falta la variable SONAR_TOKEN: el agente no tiene configurada la API de SonarQube."
}

# El análisis toma la copia de trabajo: con cambios sin commit analizaría algo que no va al branch.
exigir_repo_limpio() {
  [ -z "$(git status --porcelain 2>/dev/null)" ] ||
    fallo "hay cambios sin commit. Deja el trabajo en un commit y vuelve a analizar."
}
