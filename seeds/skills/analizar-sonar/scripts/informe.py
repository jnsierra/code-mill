#!/usr/bin/env python3
"""Arma el informe en PDF de SonarQube, antes y después del cambio, de un sistema.

    informe.py <salida.pdf> --despues despues.json --comparacion comparacion.json
               [--antes antes.json] --sistema backend [--caso DA-69] [--veredicto aprobado]

Solo usa la biblioteca estándar de Python (el sandbox no trae librerías ni red). Sale de los
archivos que dejan foto.sh y comparar.py: no escribe la URL de SonarQube ni la key del proyecto, que
no van a ningún documento. Si no hay `--antes`, lo dice en la primera página y muestra solo el después.
"""
import argparse
import datetime
import json
import sys
import zlib

ANCHO, ALTO = 595, 842
MARGEN = 48

# Anchos de Helvetica (por mil de em) para ajustar el texto; lo que no está se mide como una "n".
_H = (
    " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~"
)
_HW = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
       556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
       667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
       278, 278, 278, 469, 556, 333,
       556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
       334, 260, 334, 584]
ANCHOS = dict(zip(_H, _HW))


def ancho_texto(texto, tam, negrita=False):
    total = sum(ANCHOS.get(c, 556) for c in texto)
    return total * tam / 1000 * (1.06 if negrita else 1)


def ajustar(texto, tam, maximo, negrita=False):
    """Parte `texto` en líneas que caben en `maximo` puntos, por palabras (y por letras si no cabe)."""
    lineas = []
    for parrafo in str(texto).split('\n'):
        actual = ''
        for palabra in parrafo.split(' '):
            while ancho_texto(palabra, tam, negrita) > maximo:  # palabra más larga que la línea
                corte = len(palabra)
                while corte > 1 and ancho_texto(palabra[:corte], tam, negrita) > maximo:
                    corte -= 1
                if actual:
                    lineas.append(actual)
                    actual = ''
                lineas.append(palabra[:corte])
                palabra = palabra[corte:]
            prueba = palabra if not actual else actual + ' ' + palabra
            if ancho_texto(prueba, tam, negrita) <= maximo:
                actual = prueba
            else:
                lineas.append(actual)
                actual = palabra
        lineas.append(actual)
    return lineas


def codificar(texto):
    """Texto -> bytes WinAnsi (cp1252) escapados para una cadena de PDF."""
    b = str(texto).encode('cp1252', errors='replace')
    return b.replace(b'\\', b'\\\\').replace(b'(', b'\\(').replace(b')', b'\\)')


class Documento:
    def __init__(self, titulo):
        self.titulo = titulo
        self.paginas = []
        self.nueva_pagina()

    def nueva_pagina(self):
        self.paginas.append([])
        self.y = ALTO - MARGEN

    def _op(self, cadena):
        self.paginas[-1].append(cadena if isinstance(cadena, bytes) else cadena.encode('latin-1'))

    def espacio(self, alto):
        self.y -= alto

    def asegurar(self, alto):
        if self.y - alto < MARGEN + 20:
            self.nueva_pagina()

    def texto(self, x, texto, tam=10, fuente='F1', color=(0, 0, 0)):
        self._op(f"BT /{fuente} {tam} Tf {color[0]} {color[1]} {color[2]} rg {x:.1f} {self.y:.1f} Td (".encode('latin-1') + codificar(texto) + b") Tj ET")

    def linea(self, texto, tam=10, fuente='F1', x=MARGEN, color=(0, 0, 0), maximo=None, interlineado=1.35):
        maximo = maximo or (ANCHO - MARGEN - x)
        for parte in ajustar(texto, tam, maximo, fuente == 'F2'):
            self.asegurar(tam * interlineado)
            self.y -= tam * interlineado
            self.texto(x, parte, tam, fuente, color)

    def caja(self, x, ancho, alto, color):
        self._op(f"{color[0]} {color[1]} {color[2]} rg {x:.1f} {self.y - alto:.1f} {ancho:.1f} {alto:.1f} re f")

    def raya(self):
        self.asegurar(6)
        self._op(f"0.8 0.8 0.8 RG 0.5 w {MARGEN} {self.y - 3:.1f} m {ANCHO - MARGEN} {self.y - 3:.1f} l S")
        self.y -= 8

    def fila(self, columnas, xs, tam=10, fuente='F1', color=(0, 0, 0)):
        """Una fila de tabla: cada columna en su x; la primera se ajusta a su ancho y marca la altura."""
        limites = list(xs[1:]) + [ANCHO - MARGEN]
        partes = [ajustar(c, tam, limites[i] - xs[i] - 6, fuente == 'F2') for i, c in enumerate(columnas)]
        alto = max(len(p) for p in partes)
        self.asegurar(tam * 1.35 * alto)
        for n in range(alto):
            self.y -= tam * 1.35
            for i, p in enumerate(partes):
                if n < len(p):
                    self.texto(xs[i], p[n], tam, fuente, color)

    def guardar(self, ruta):
        objetos = []

        def agregar(cuerpo):
            objetos.append(cuerpo)
            return len(objetos)

        catalogo = agregar(b'')  # se llena al final
        arbol = agregar(b'')
        fuentes = [
            agregar(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
            agregar(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'),
            agregar(b'<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'),
        ]
        total = len(self.paginas)
        ids_paginas = []
        for n, ops in enumerate(self.paginas, 1):
            pie = f"BT /F1 8 Tf 0.45 0.45 0.45 rg {MARGEN} 28 Td (".encode('latin-1') + codificar(
                f"{self.titulo}  ·  página {n} de {total}"
            ) + b") Tj ET"
            flujo = zlib.compress(b'\n'.join(ops + [pie]))
            contenido = agregar(
                b'<< /Length ' + str(len(flujo)).encode() + b' /Filter /FlateDecode >>\nstream\n' + flujo + b'\nendstream'
            )
            ids_paginas.append(agregar(
                f'<< /Type /Page /Parent {arbol} 0 R /MediaBox [0 0 {ANCHO} {ALTO}] '
                f'/Resources << /Font << /F1 {fuentes[0]} 0 R /F2 {fuentes[1]} 0 R /F3 {fuentes[2]} 0 R >> >> '
                f'/Contents {contenido} 0 R >>'.encode('latin-1')
            ))
        objetos[arbol - 1] = (
            f'<< /Type /Pages /Kids [{" ".join(f"{i} 0 R" for i in ids_paginas)}] /Count {total} >>'.encode('latin-1')
        )
        objetos[catalogo - 1] = f'<< /Type /Catalog /Pages {arbol} 0 R >>'.encode('latin-1')
        info = agregar(b'<< /Title (' + codificar(self.titulo) + b') /Producer (code-mill analizar-sonar) >>')

        salida = bytearray(b'%PDF-1.4\n')
        posiciones = []
        for n, cuerpo in enumerate(objetos, 1):
            posiciones.append(len(salida))
            salida += f'{n} 0 obj\n'.encode() + cuerpo + b'\nendobj\n'
        inicio = len(salida)
        salida += f'xref\n0 {len(objetos) + 1}\n0000000000 65535 f \n'.encode()
        for p in posiciones:
            salida += f'{p:010d} 00000 n \n'.encode()
        salida += (
            f'trailer\n<< /Size {len(objetos) + 1} /Root {catalogo} 0 R /Info {info} 0 R >>\nstartxref\n{inicio}\n%%EOF\n'.encode()
        )
        with open(ruta, 'wb') as f:
            f.write(salida)


def cargar(ruta):
    with open(ruta, encoding='utf-8') as f:
        return json.load(f)


def num(valor, decimales=0):
    if valor is None:
        return 'no medida'
    try:
        return f'{float(valor):.{decimales}f}'.rstrip('0').rstrip('.') if decimales else f'{int(float(valor))}'
    except (TypeError, ValueError):
        return str(valor)


def severidades(issues):
    orden = ['BLOCKER', 'CRITICAL', 'MAJOR', 'MINOR', 'INFO']
    cuenta = {s: 0 for s in orden}
    for i in issues:
        cuenta[i['severidad']] = cuenta.get(i['severidad'], 0) + 1
    return ', '.join(f'{n} {s.lower()}' for s, n in cuenta.items() if n) or 'ninguno'


def construir(a):
    despues = cargar(a.despues)
    comp = cargar(a.comparacion)
    antes = cargar(a.antes) if a.antes else None
    limpio = not comp['por_corregir']
    veredicto = a.veredicto or ('aprobado' if limpio else 'con-hallazgos')
    ok = veredicto == 'aprobado'

    doc = Documento(f"Informe de SonarQube · {a.caso + ' · ' if a.caso else ''}{a.sistema}")
    doc.linea('Informe de SonarQube: antes y después del cambio', 17, 'F2')
    doc.linea(
        f"{'Caso ' + a.caso + ' · ' if a.caso else ''}Sistema: {a.sistema} · Generado el "
        f"{datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M')} UTC por code-mill",
        9, color=(0.35, 0.35, 0.35),
    )
    doc.espacio(6)
    doc.asegurar(34)
    doc.caja(MARGEN, ANCHO - 2 * MARGEN, 26, (0.84, 0.95, 0.86) if ok else (0.99, 0.88, 0.86))
    doc.espacio(18)
    doc.texto(MARGEN + 8, 'APROBADO: no queda nada por corregir en el cambio.' if ok else 'CON HALLAZGOS: queda trabajo por corregir en el cambio.',
              11, 'F2', (0.1, 0.4, 0.15) if ok else (0.65, 0.12, 0.1))
    doc.espacio(10)
    for pendiente in comp['por_corregir']:
        doc.linea('• ' + pendiente, 9, color=(0.65, 0.12, 0.1))
    doc.espacio(4)
    if antes is None:
        doc.linea('No hay instantánea de antes: no se pudo medir el estado del código antes del cambio. '
                  'Solo se muestra el después, y los issues nuevos fuera de los archivos tocados no se pueden distinguir.', 9,
                  color=(0.65, 0.12, 0.1))
        doc.espacio(4)

    xs = (MARGEN, 250, 370)
    doc.linea('Resumen', 13, 'F2')
    doc.espacio(2)
    doc.fila(('', 'Antes', 'Después'), xs, 10, 'F2')
    doc.raya()
    mA = antes['medidas'] if antes else {}
    mD = despues['medidas']
    filas = [
        ('Quality gate', antes['gate']['estado'] if antes else '-', despues['gate']['estado']),
        ('Issues abiertos', len(antes['issues']) if antes else '-', len(despues['issues'])),
        ('  por severidad', severidades(antes['issues']) if antes else '-', severidades(despues['issues'])),
        ('Issues en archivos del cambio', '-', len(comp['propios'])),
        ('Issues nuevos por el cambio', '-', sum(1 for i in comp['propios'] if i['origen'] == 'nuevo') + len(comp['nuevos_ajenos'])
         if antes else 'sin base'),
        ('Issues corregidos', '-', len(comp['resueltos']) if antes else 'sin base'),
        ('Hotspots de seguridad por revisar', len(antes['hotspots']) if antes else '-', len(despues['hotspots'])),
        ('Cobertura del proyecto (%)', num(mA.get('coverage'), 1) if antes else '-', num(mD.get('coverage'), 1)),
        ('Duplicación del proyecto (%)', num(mA.get('duplicated_lines_density'), 1) if antes else '-', num(mD.get('duplicated_lines_density'), 1)),
        ('Líneas de código', num(mA.get('ncloc')) if antes else '-', num(mD.get('ncloc'))),
        ('Cobertura de las líneas nuevas (%)', '-', f"{comp['cambio_lineas']['cobertura']}" if comp['cambio_lineas']['por_cubrir'] else 'sin líneas por cubrir'),
        ('Commit analizado', (antes['commit'][:10] if antes else '-'), despues['commit'][:10]),
    ]
    for etiqueta_, a_, d_ in filas:
        doc.fila((etiqueta_, str(a_), str(d_)), xs, 10)
    doc.espacio(8)

    for x in despues['gate']['fallas']:
        doc.linea(f"El gate falla por {x['metrica']}: {x['valor']} (límite {x['comparador']} {x['limite']}).", 9, color=(0.65, 0.12, 0.1))

    def seccion(titulo, items, pintar, vacio='Ninguno.', tope=60):
        doc.espacio(8)
        doc.asegurar(40)
        doc.linea(f'{titulo} ({len(items)})', 13, 'F2')
        if not items:
            doc.linea(vacio, 10, color=(0.35, 0.35, 0.35))
            return
        for it in items[:tope]:
            doc.linea('• ' + pintar(it), 9, x=MARGEN + 6)
        if len(items) > tope:
            doc.linea(f'… y {len(items) - tope} más (la lista completa está en SonarQube).', 9, color=(0.35, 0.35, 0.35))

    def p(i):
        return f"[{i['severidad']}] {i['archivo']}:{i['linea']} {i['regla']}: {i['mensaje']}"

    seccion('Corregidos por el cambio', comp['resueltos'], p, 'Ninguno: no había issues que corregir.' if antes else 'Sin base de comparación.')
    seccion('Por corregir en archivos del cambio', comp['propios'], lambda i: p(i) + {'nuevo': '  (NUEVO)', 'previo': '  (ya existía)', 'sin-base': ''}[i['origen']],
            'Ninguno.')
    seccion('Nuevos en archivos que el cambio no tocó', comp['nuevos_ajenos'], p, 'Ninguno.')
    seccion('Hotspots de seguridad en archivos del cambio (los revisa una persona)', comp['hotspots_cambio'],
            lambda h: f"{h['archivo']}:{h['linea']} {h['regla']}: {h['mensaje']}", 'Ninguno.')
    seccion('Issues que ya existían en otros archivos (se reportan, no se tocan)', comp['ajenos'], p, 'Ninguno.', 25)
    seccion('Archivos del cambio', comp['cambio'], lambda f: f, 'Ninguno.', 80)
    return doc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('salida')
    ap.add_argument('--despues', required=True)
    ap.add_argument('--comparacion', required=True)
    ap.add_argument('--antes')
    ap.add_argument('--sistema', required=True)
    ap.add_argument('--caso', default='')
    ap.add_argument('--veredicto', choices=['aprobado', 'con-hallazgos'])
    a = ap.parse_args()
    construir(a).guardar(a.salida)
    print(f'Informe guardado en {a.salida}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
