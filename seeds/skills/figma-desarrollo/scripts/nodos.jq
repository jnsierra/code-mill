# Resume la respuesta de GET /v1/files/<clave>/nodes de Figma: una línea por nodo visible, con
# la posición relativa a su pantalla y las medidas, colores y tipografía que hacen falta para
# programarla. Uso:
#   jq -r --argjson max 7 -f nodos.jq /tmp/nodos.json
# `max` es la profundidad a la que se deja de bajar y hay que pasarlo siempre.

def d2: . as $n | "0123456789ABCDEF" | .[($n / 16 | floor):($n / 16 | floor) + 1] + .[($n % 16):($n % 16) + 1];
def hex: "#" + ([.r, .g, .b] | map((. * 255 | round) | d2) | join(""));
def pct: (. * 100 | round | tostring) + "%";
def n1: (. * 10 | round) / 10 | tostring;

def pinta:
  if .type == "SOLID" then
    (.color | hex)
    + (if ((.opacity // 1) * (.color.a // 1)) < 1 then " " + (((.opacity // 1) * (.color.a // 1)) | pct) else "" end)
  elif (.type | startswith("GRADIENT")) then
    (.type | ascii_downcase) + "(" + ([.gradientStops[]? | (.color | hex) + " " + (.position | pct)] | join(", ")) + ")"
  elif .type == "IMAGE" then "imagen"
  else (.type | ascii_downcase) end;
def pinturas: [.[]? | select(.visible != false) | pinta] | join(" + ");

def sombra:
  [.effects[]? | select(.visible != false)
    | if (.type | endswith("SHADOW")) then
        (.type | ascii_downcase) + " " + (.offset.x | n1) + " " + (.offset.y | n1) + " " + (.radius | n1)
        + " " + (.color | hex) + " " + ((.color.a // 1) | pct)
      else (.type | ascii_downcase) + " " + ((.radius // 0) | n1) end]
  | join("; ");

def radio:
  if .rectangleCornerRadii then (.rectangleCornerRadii | map(n1) | join("/"))
  elif (.cornerRadius // 0) > 0 then (.cornerRadius | n1)
  else "" end;

def disposicion:
  if (.layoutMode // "NONE") == "NONE" then ""
  else
    (if .layoutMode == "HORIZONTAL" then "fila" else "columna" end)
    + " separación " + ((.itemSpacing // 0) | n1)
    + " relleno " + ([.paddingTop, .paddingRight, .paddingBottom, .paddingLeft] | map((. // 0) | n1) | join("/"))
  end;

def tipografia:
  if .type == "TEXT" and .style then
    (.style.fontFamily // "?") + " " + ((.style.fontWeight // 0) | tostring) + " " + ((.style.fontSize // 0) | n1)
    + "/" + ((.style.lineHeightPx // 0) | n1)
    + (if (.style.letterSpacing // 0) != 0 then " espaciado " + (.style.letterSpacing | n1) else "" end)
  else "" end;

def campo($nombre; $valor): if $valor == "" then empty else $nombre + " " + $valor end;

def linea($ox; $oy; $nivel):
  (.absoluteBoundingBox // {}) as $b
  | ("  " * $nivel) + "- " + .type + " «" + (.name // "") + "» "
    + ([
        (if $b.width then
          "x " + (($b.x - $ox) | n1) + " y " + (($b.y - $oy) | n1) + " · " + ($b.width | n1) + "×" + ($b.height | n1)
        else empty end),
        campo("fondo"; (.fills | pinturas)),
        campo("borde"; ((.strokes | pinturas) as $s | if $s == "" then "" else $s + " " + ((.strokeWeight // 1) | n1) end)),
        campo("radio"; radio),
        campo("sombra"; sombra),
        campo("disposición"; disposicion),
        campo("fuente"; tipografia),
        (if .type == "TEXT" then "texto " + ((.characters // "") | gsub("\\s+"; " ") | .[0:80] | tojson) else empty end),
        (if (.opacity // 1) < 1 then "opacidad " + (.opacity | pct) else empty end),
        "id " + .id
      ] | join(" · "));

def baja($ox; $oy; $nivel; $max):
  select(.visible != false)
  | linea($ox; $oy; $nivel),
    (if $nivel < $max and ((.type as $t | ["VECTOR", "BOOLEAN_OPERATION", "TEXT", "LINE", "ELLIPSE", "STAR", "REGULAR_POLYGON"] | index($t)) == null)
     then (.children[]? | baja($ox; $oy; $nivel + 1; $max))
     else empty end);

.nodes | to_entries[] | .value.document
| (.absoluteBoundingBox // {x: 0, y: 0}) as $b
| baja($b.x; $b.y; 0; $max)
