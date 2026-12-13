#!/usr/bin/env python3
"""Compara la instantánea de SonarQube de después del cambio con la de antes y dice qué falta.

    comparar.py <despues.json> <cambio.txt> [--antes antes.json] [--salida comparacion.json]

`cambio.txt` lista los archivos que el cambio toca (una ruta por línea, relativa a la carpeta
analizada). Sin red: solo lee archivos. Termina con:
    0  nada por corregir
    1  hay algo por corregir

Qué es "por corregir" (la regla es la misma para todos los sistemas):
  - Cada issue abierto en un archivo del cambio, sea nuevo o ya existiera: si se toca el archivo,
    se deja limpio.
  - Cada issue nuevo en un archivo que el cambio no tocó (el cambio lo causó): solo se puede saber
    con la instantánea de antes.
  - La cobertura o la duplicación de las líneas nuevas, si el quality gate falla por ellas.
Lo demás se reporta y no se toca: issues viejos en otros archivos y hotspots de seguridad (estos
los revisa una persona: no se corrigen, se juzgan).
"""
import argparse
import json
import sys
from collections import Counter


def cargar(ruta):
    with open(ruta, encoding='utf-8') as f:
        return json.load(f)


def clave3(i):
    return (i['archivo'], i['regla'], i['mensaje'])


def clave2(i):
    return (i['archivo'], i['regla'])


def etiqueta(i):
    return f"[{i['severidad']}] {i['archivo']}:{i['linea']} {i['regla']}: {i['mensaje']}"


def conteo_por_archivo(issues):
    c = Counter(i['archivo'] for i in issues)
    return dict(c)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('despues')
    ap.add_argument('cambio')
    ap.add_argument('--antes')
    ap.add_argument('--salida')
    a = ap.parse_args()

    despues = cargar(a.despues)
    antes = cargar(a.antes) if a.antes else None
    with open(a.cambio, encoding='utf-8') as f:
        cambio = {linea.strip() for linea in f if linea.strip()}

    issues = despues['issues']
    # Cuántos había de cada (archivo, regla, mensaje) y de cada (archivo, regla) antes del cambio.
    previos3 = Counter(clave3(i) for i in antes['issues']) if antes else None
    previos2 = Counter(clave2(i) for i in antes['issues']) if antes else None

    propios = []
    vistos3 = Counter()
    for i in issues:
        if i['archivo'] not in cambio:
            continue
        origen = 'sin-base'
        if previos3 is not None:
            vistos3[clave3(i)] += 1
            origen = 'previo' if vistos3[clave3(i)] <= previos3[clave3(i)] else 'nuevo'
        propios.append({**i, 'origen': origen})

    nuevos_ajenos = []
    ajenos = []
    ahora2 = Counter(clave2(i) for i in issues if i['archivo'] not in cambio)
    pasados2 = Counter()
    for i in issues:
        if i['archivo'] in cambio:
            continue
        if previos2 is not None:
            pasados2[clave2(i)] += 1
            if pasados2[clave2(i)] > previos2[clave2(i)]:
                nuevos_ajenos.append(i)
                continue
        ajenos.append(i)

    resueltos = []
    if antes is not None:
        quedan = Counter(clave3(i) for i in issues)
        restantes = Counter(quedan)
        for i in antes['issues']:
            k = clave3(i)
            if restantes[k] > 0:
                restantes[k] -= 1
            else:
                resueltos.append(i)

    hotspots_cambio = [h for h in despues['hotspots'] if h['archivo'] in cambio]
    hotspots_otros = [h for h in despues['hotspots'] if h['archivo'] not in cambio]

    por_cubrir = sin_cubrir = duplicadas = 0
    for f in despues['archivos']:
        if f['archivo'] in cambio:
            por_cubrir += f['por_cubrir']
            sin_cubrir += f['sin_cubrir']
            duplicadas += f['duplicadas']
    cobertura = 100 if por_cubrir == 0 else (por_cubrir - sin_cubrir) * 100 // por_cubrir
    fallas = {x['metrica']: x for x in despues['gate']['fallas']}

    por_corregir = []
    if propios:
        n_nuevos = sum(1 for i in propios if i['origen'] == 'nuevo')
        por_corregir.append(
            f"{len(propios)} issues abiertos en archivos del cambio"
            + (f" ({n_nuevos} nuevos, {len(propios) - n_nuevos} que ya existían)" if antes else '')
        )
    if nuevos_ajenos:
        por_corregir.append(f"{len(nuevos_ajenos)} issues nuevos en archivos que el cambio no tocó")
    lim = fallas.get('new_coverage')
    if lim and por_cubrir > 0:
        try:
            if cobertura < int(float(lim['limite'])):
                por_corregir.append(
                    f"el gate falla por cobertura y la del cambio ({cobertura} %) está bajo el límite ({lim['limite']} %)"
                )
        except ValueError:
            pass
    if 'new_duplicated_lines_density' in fallas and duplicadas > 0:
        por_corregir.append(f"el gate falla por duplicación y el cambio aporta {duplicadas} líneas duplicadas")

    print(f"Archivos del cambio: {len(cambio)}")
    print(f"QUALITY GATE después: {despues['gate']['estado']}" + (f" (antes: {antes['gate']['estado']})" if antes else ''))
    for x in despues['gate']['fallas']:
        print(f"  falla: {x['metrica']} = {x['valor']} (límite {x['comparador']} {x['limite']})")
    if antes is None:
        print("Aviso: no hay instantánea de antes; no se puede separar lo nuevo de lo que ya existía fuera del cambio.")
    print(f"Issues abiertos: {len(issues)}" + (f" (antes: {len(antes['issues'])}, corregidos: {len(resueltos)})" if antes else ''))
    print("--- En archivos del cambio (se corrigen, nuevos o no):")
    for i in propios:
        marca = {'nuevo': 'NUEVO', 'previo': 'ya existía', 'sin-base': ''}[i['origen']]
        print(f"  {etiqueta(i)} {('(' + marca + ')') if marca else ''}".rstrip())
    if not propios:
        print("  ninguno")
    print("--- Nuevos en archivos que el cambio no tocó (se corrigen):")
    for i in nuevos_ajenos:
        print(f"  {etiqueta(i)}")
    if not nuevos_ajenos:
        print("  ninguno")
    print("--- Ya existían en otros archivos (se reportan, no se tocan):")
    for i in ajenos[:10]:
        print(f"  {etiqueta(i)}")
    if not ajenos:
        print("  ninguno")
    elif len(ajenos) > 10:
        print(f"  … y {len(ajenos) - 10} más")
    print(f"--- Hotspots de seguridad por revisar: {len(hotspots_cambio)} en archivos del cambio, {len(hotspots_otros)} en otros")
    for h in hotspots_cambio:
        print(f"  PENDIENTE DE UNA PERSONA: {h['archivo']}:{h['linea']} {h['regla']}: {h['mensaje']}")
    print(f"--- Líneas nuevas del cambio: {por_cubrir} por cubrir, cobertura {cobertura} %, {duplicadas} duplicadas")

    resultado = {
        'por_corregir': por_corregir,
        'propios': propios,
        'nuevos_ajenos': nuevos_ajenos,
        'ajenos': ajenos,
        'resueltos': resueltos,
        'hotspots_cambio': hotspots_cambio,
        'hotspots_otros': hotspots_otros,
        'cambio': sorted(cambio),
        'cambio_lineas': {'por_cubrir': por_cubrir, 'sin_cubrir': sin_cubrir, 'duplicadas': duplicadas, 'cobertura': cobertura},
        'hay_base': antes is not None,
    }
    if a.salida:
        with open(a.salida, 'w', encoding='utf-8') as f:
            json.dump(resultado, f, ensure_ascii=False)

    for p in por_corregir:
        print(f"POR CORREGIR: {p}.")
    if por_corregir:
        return 1
    print("RESULTADO: nada que corregir en el cambio" + ('; el gate pasa.' if despues['gate']['estado'] == 'OK' else '; el gate falla por código ajeno (se reporta).'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
