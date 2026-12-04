# Fase 19. Archivos entre pasos y Entrega de archivos

## Objetivo

Que los archivos que deja un paso lleguen al paso siguiente y que un paso Entrega los publique en el hilo.

## Requisitos previos

Fase 16.

## Tareas

- [ ] Insumos de archivo: un paso Agente elige artefactos de pasos anteriores; el runner los descarga del plano de control (ruta nueva del protocolo, solo artefactos de ese flujo) y los copia a una carpeta fija del sandbox, fuera del repo. Topes de cantidad y tamaño.
- [ ] Nota en el prompt con la lista de archivos recibidos.
- [ ] Tipos de contenido: reconocer video, imagen, PDF y Markdown en `contentTypeFor`.
- [ ] Paso Entrega, variante archivo: sube al hilo uno o varios artefactos de un paso anterior, con un texto.
- [ ] Límites: 50 MiB por archivo. Si un archivo no cabe o Slack lo rechaza, el paso falla y el hilo lo dice; no se publica un enlace a medias.
- [ ] Panel: los artefactos de cada paso en la vista del flujo; imágenes y video con vista previa dentro del panel.

## Fuera de alcance

Grabar (fase 20). Recomprimir video (fase 20). Generar PDF.

## Criterio de terminado

Un flujo donde un agente produce imágenes y otro arma un documento que las usa termina con ese documento publicado en el hilo. Un archivo que supera el límite hace fallar la entrega con un mensaje claro.

## Cómo verificar

Pruebas del runner con el driver falso y del notificador con el Slack de mentira. Prueba manual subiendo un archivo real al hilo.

## Notas de cierre

_Pendiente._
