# Fase 22. Diseñador: editor por formulario

## Objetivo

Reemplazar el editor JSON provisional por un formulario para configurar cada paso y sus conexiones.

## Requisitos previos

Fase 21, para que el formulario cubra la configuración definitiva de los seis tipos de paso.

## Tareas

- [ ] Lista de pasos con agregar, duplicar, reordenar y quitar; un formulario por tipo de paso.
- [ ] Conexiones: a dónde sigue cada paso y cada rama, eligiendo de una lista de pasos existentes.
- [ ] Editor del esquema de salida de un paso Agente (campos, tipos, enumerados), sin escribir JSON.
- [ ] Insumos: elegir salidas, campos y archivos de pasos anteriores; solo se ofrecen los que existen.
- [ ] Validación en vivo con el validador de `core`, con cada problema junto al campo que lo causa. No se puede guardar con problemas.
- [ ] Vista previa de lo que recibiría cada paso: el prompt completo con datos de ejemplo, usando las mismas funciones que la ejecución.
- [ ] Comparar dos versiones de un flujo.
- [ ] El JSON sigue disponible como vista avanzada, para importar y exportar.

## Fuera de alcance

Arrastrar y conectar en un lienzo. Plantillas de flujos. Probar un paso suelto desde el diseñador.

## Criterio de terminado

Los dos flujos del encargo (Ayuda y Desarrollo) se arman completos desde el formulario, sin tocar el JSON. Cada error que detecta el validador se ve junto a su campo.

## Cómo verificar

Pruebas de los componentes con `renderToString`. Recorrido en el panel en tema claro y oscuro.

## Notas de cierre

_Pendiente._
