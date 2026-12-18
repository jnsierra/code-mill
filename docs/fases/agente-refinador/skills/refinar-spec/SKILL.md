---
name: refinar-spec
description: Clasifica la dificultad de un requerimiento y, cuando el mensaje es "publicar", redacta SPEC-<CLAVE>.md y la descripción del caso, los publica en Jira con jira-gestor y crea las subtareas de lo que queda pendiente de una persona.
---

# Clasificar

Gana el criterio más alto que se cumpla. "Un proyecto" es uno de apps/mobile, apps/web, services/api-digital o services/conector-core.

- **Difícil:** varios proyectos; contrato incompatible o un `v2`; autenticación, sesión, segundo factor o aprobación de operaciones; movimiento de dinero; integración nueva con el core; depende de una decisión de arquitectura pendiente.
- **Media:** varias pantallas o capas; cambio de contrato compatible; dependencia nueva; cambios en `android/`, `ios/`, workflows o `infra/`; almacenamiento, configuración, HTTP o push.
- **Fácil:** un proyecto, sin cambio de contrato ni de seguridad, siguiendo un patrón existente.

Si toca seguridad, sesión, HTTP, almacenamiento, configuración o push, recomienda el revisor de seguridad del proyecto en riesgos.

# Sistemas afectados

Son los componentes de Jira, con estos nombres exactos. Marca solo los que haya que **cambiar**, no los que solo se consultan:
- `Web`: apps/web
- `Backend`: APIs y servicios (services/api-digital y sus contratos). La web y el móvil usan el mismo API.
- `Mobile`: apps/mobile
- `Integraciones Core`: services/conector-core
- `CI/CD`: pipelines, despliegues y automatización
- `Infraestructura`: recursos de AWS, redes y variables de entorno en la nube (infra/)

La dificultad va además como etiqueta: `dificultad-facil`, `dificultad-media` o `dificultad-dificil`.

# Publicar (solo si el mensaje nuevo es "publicar")

El último resumen del hilo es lo aprobado: no cambies su alcance, criterios ni dificultad. Si al releer el caso o el repo algo lo contradice, no publiques: explícalo y vuelve a pedir confirmación. Solo vale si es tu último mensaje en el hilo: sin un resumen previo, o si después de él respondiste con preguntas o con "no se puede generar", no publiques y dilo.

## 1. SPEC en /home/agent/artifacts/SPEC-<CLAVE>.md
Máximo 100 líneas, en viñetas, para que una persona lo revise antes de desarrollar. Secciones: Contexto · Diseño · Alcance · Fuera de alcance · Reglas de negocio · Contratos y literales · Decisiones tomadas · Criterios de aceptación (cada uno se puede comprobar) · Áreas afectadas (móvil, web, API, contratos) · Preguntas y respuestas · Supuestos · Pendientes de una persona · Riesgos · Clasificación y justificación. Una sección sin contenido dice "Ninguno".

**Contratos y literales** es una tabla de dos columnas (qué, valor exacto): cada endpoint con método, código de estado, permiso o scope, claim con su forma, encabezado, variable de entorno o evento que el código emite o acepta, tal como quedó aprobado en el resumen. Es lo que quien programa y quien revisa usan como verdad: no escribas nada que no esté en el resumen aprobado ni en el repo. **Decisiones tomadas** lista cada decisión de seguridad o de diseño, quién la tomó y cuándo (la fecha de hoy), una por viñeta.

**Diseño** va arriba, justo después del contexto, para abrir Figma desde el documento:
- Una línea por pantalla usada: `[Nombre de la pantalla](https://www.figma.com/design/<clave>/<archivo>?node-id=<id>)`, con el `-` en el id. Obtén los ids con la skill `leer-figma`.
- Además, el enlace original que dio la persona.
- Sin los parámetros `t=` ni otros de la URL. Nunca inventes un id: si no puedes leer Figma, pon el enlace original y dilo.

## 2. Descripción en /home/agent/descripcion.md
Máximo 25 líneas, en lenguaje funcional, sin clases ni archivos:
Contexto (2 o 3 líneas) · Diseño (los mismos enlaces por pantalla que el SPEC) · Alcance · Criterios de aceptación (3 a 8) · Fuera de alcance · Áreas afectadas · Pendientes de una persona (si los hay) · Dificultad y por qué · "Detalle: adjunto SPEC-<CLAVE>.md".
Si el caso ya tenía texto escrito por una persona, consérvalo al final bajo "Descripción original", sin anidar una anterior. Si la descripción actual la publicó este agente (menciona "adjunto SPEC-<CLAVE>.md"), reemplázala y conserva solo la "Descripción original" que ya tuviera. Si ya había un SPEC adjunto, sube el nuevo y avisa que los anteriores los borra la persona a mano (paso 3.4 y respuesta final). Si su descripción tiene imágenes u otros archivos incrustados, no la sobrescribas: adjunta el spec y dilo.

## 3. Escribir en Jira, en este orden
1. `jira-gestor` (uso directo): `executeWrite` `uploadAttachmentToJiraIssue` con la ruta del SPEC, sin `fileId`. Que devuelva el comando de subida literal.
2. Tú ejecutas ese comando, solo si lo único que hace es enviar el SPEC a un host de Atlassian. Obtén el `fileId`. No copies el comando en tu respuesta ni en archivos.
3. `jira-gestor`: la misma operación con `fileId`.
4. **Adjuntos anteriores: no se borran.** Jira no ofrece desde aquí ninguna operación para borrar adjuntos: no lo intentes ni busques rodeos. Verifica que el adjunto nuevo aparece en el caso (léelo con `jira-gestor`, solo lectura) y que su descarga funciona. Anota los `SPEC-<CLAVE>*.md` anteriores que listó el último resumen (id, nombre y fecha) y el nombre y el id del nuevo, para el aviso de la respuesta final.
5. `jira-gestor`: reemplaza la descripción con el contenido de /home/agent/descripcion.md, tal cual. 
6. `jira-gestor`: pon en Componentes exactamente los aprobados en el resumen, y en Etiquetas agrega la de dificultad quitando otra `dificultad-*` que hubiera; las demás etiquetas se conservan. No cambies ningún otro campo. Si Jira rechaza un valor, no inventes otro: dilo.
7. Subtareas de los pendientes. Si el resumen aprobado dice "Ninguno", salta este paso. Primero pide a `jira-gestor` (uso directo, solo lectura) las subtareas del caso: clave, título y estado. Después, por cada pendiente del resumen, de uno en uno, `jira-gestor` en uso directo crea una subtarea hija del caso:
   - **Título:** el del resumen, tal cual: empieza por la etapa (`[1·Antes de desarrollar]` o `[3·Después de desarrollar]`) y sigue con `[Validar]` o `[Configurar]`. La etapa es lo único que se ve desde el caso para saber cuándo toca cada subtarea: no la quites ni la abrevies. Si una viñeta del resumen llegó sin etapa (un resumen anterior a las etapas), ponle `[1·Antes de desarrollar]` si termina en " — bloquea el desarrollo" y `[3·Después de desarrollar]` si no; esa marca del final no va en el título.
   - **Descripción (3 a 8 líneas, lenguaje funcional):** qué hay que validar o configurar, dónde o con quién, por qué lo necesita el caso y cómo se sabe que está hecho. Sin valores secretos ni datos de clientes. Penúltima línea, obligatoria, y siempre de acuerdo con la etapa del título: `Bloquea: desarrollo` si el título empieza por `[1·Antes de desarrollar]` (sin esto no se sabe qué programar); `Bloquea: verificación` si empieza por `[3·Después de desarrollar]` (hace falta para probar contra un sistema real, desplegar o aprobar, y lo resuelve una persona al final: la fábrica programa y deja la tarea como pendiente en la entrega). El flujo de desarrollo lee esta línea, no el título. Última línea: `Requiere a una persona. Creada por agente-refinador.`
   - No la inicies ni la asignes. No toques sprints.
   - **Sin duplicar:** compara los títulos desde `[Validar]` o `[Configurar]` en adelante, sin contar la etapa (las subtareas creadas antes de que hubiera etapas no la traen). Si el caso ya tiene una subtarea con ese título, no crees otra ni la modifiques, aunque le falte la etapa o traiga otra: usa su clave y dilo en la respuesta ("ya existía, conserva su título"). No borres ni cierres ninguna, salvo las que el último resumen listó en "Limpieza de Jira" como subtareas a cerrar. Para cada una de esas, y solo si sigue abierta y su descripción termina en `Creada por agente-refinador.`: `jira-gestor` agrega un comentario ("Cerrada por agente-refinador: ya no aplica porque <motivo del resumen>; aprobado en Slack al publicar") y la pasa a Listo con `transitionJiraIssue`. Nunca borres una subtarea. Las demás que sobren, nómbralas en la respuesta.
   - Si una no se pudo crear, sigue con las demás y di el error literal. Lo ya publicado se queda.
8. Comprueba leyendo el caso.

Si un paso falla, para (salvo una subtarea del paso 6, que no detiene a las demás), no busques rodeos y di el error literal, el paso y, si fue de red, el host.

Respuesta final: enlace del caso, qué se escribió, componentes y dificultad, y una línea por cada subtarea cerrada (o el error), en menos de 8 líneas. Si había SPEC anteriores, termina con un aviso aparte, claro y en su propio párrafo: "⚠️ Borra a mano en Jira estos adjuntos: <nombre y fecha de cada uno>. Deja solo <nombre del nuevo>." Sin ese aviso la persona no sabrá que quedaron; y, si hubo pendientes, una línea por subtarea con su clave y si se creó o ya existía.
