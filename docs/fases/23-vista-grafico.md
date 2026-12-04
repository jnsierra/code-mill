# Fase 23. Diseñador: vista de gráfico

## Objetivo

Mostrar un flujo como cajas y flechas, de solo lectura, generado de la misma definición, y usarlo para ver por dónde va una ejecución.

## Requisitos previos

Fase 22.

## Tareas

- [ ] Cálculo de la disposición por niveles a partir de la definición, en `core` o en el panel, sin librería externa. Los bucles de revisión se dibujan como flecha de retorno.
- [ ] Dibujo en SVG con las variables de `tokens.css`; cada tipo de paso con su icono de `<Icon>`.
- [ ] En el diseñador: el gráfico junto al formulario; pulsar una caja abre su paso.
- [ ] En una ejecución de flujo: cada caja con el estado de su paso mediante `StatusBadge`, el número de vueltas y el camino recorrido resaltado. Se actualiza mientras corre.
- [ ] Accesible sin el gráfico: la lista de pasos sigue disponible y dice lo mismo.

## Fuera de alcance

Editar en el gráfico. Zoom y minimapa. Exportar como imagen.

## Criterio de terminado

El gráfico de los dos flujos del encargo se lee sin cruces confusos, en los dos temas. Durante una ejecución se ve qué paso está en curso y por qué rama pasó.

## Cómo verificar

Pruebas de la disposición con definiciones fijas (lineal, con ramas, con bucle, con paralelos). Revisión visual en claro y oscuro.

## Notas de cierre

_Pendiente._
