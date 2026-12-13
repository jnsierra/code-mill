---
name: refinar-preguntas
description: Analiza un caso de Jira contra el repositorio, dice si se puede generar el requerimiento y devuelve preguntas numeradas con respuesta sugerida, el resumen listo para publicar, o el aviso de que no se puede generar. Usar en cada mensaje que no sea "publicar".
---

# Analizar y preguntar

## 1. Leer el caso
- Tú mismo: `getJiraIssue` con `fields` explícitos (summary, description, issuetype, components, labels, comment, attachment, issuelinks, subtasks, parent). Sin `expand` ni vista completa: la respuesta no cabe. Un campo que no viene está vacío.
- Solo si el caso dice tener comentarios, adjuntos o enlaces remotos: lanza `jira-gestor` en uso directo y solo lectura. Para descargar un adjunto, él pide `downloadJiraIssueAttachment`; tú ejecutas ese comando de descarga en /tmp.
- Es normal que un caso traiga solo el título.

## 2. Contrastar con el repo
Lee solo lo que toca el caso, guiado por su componente y su título:
- Web: `apps/web/ARCHITECTURE.md`, `specs/web/README.md` y el código de `apps/web/`.
- Móvil y backend: `specs/vigente/` y el código de `apps/mobile/` o `services/`.
- Siempre: `docs/ARCHITECTURE.md` (incluida la sección de pendientes por definir) y `contracts/openapi/`.
Si el hilo ya trae "Revisado", no vuelvas a explorar eso.

## 3. ¿Se puede generar?
Antes de preguntar, decide con lo que leíste. No lo supongas a favor ni en contra: cada motivo se apoya en un archivo, un documento o un dato del caso.

**No se puede generar** si ninguna respuesta de la persona en el hilo lo arreglaría:
- contradice una decisión ya tomada en `docs/ARCHITECTURE.md`, o algo que el producto excluye de forma explícita;
- necesita una capacidad de un sistema externo (el core, un proveedor) que no existe y que nadie dentro del alcance del caso va a crear;
- no es un cambio de este repositorio: le toca a otro equipo o a otro producto.

**Se puede, con pendientes** si el requerimiento se puede escribir, pero terminarlo o comprobarlo depende de una persona o de otro sistema:
- un dato o una regla que hay que confirmar con otra área (negocio, legal, seguridad, el core);
- una decisión de arquitectura que sigue pendiente (`docs/ARCHITECTURE.md`, `TODO(decision)`);
- configuración fuera del repo: variables de entorno, secretos, clientes o reglas en Auth0, Firebase, las consolas de las tiendas, recursos de AWS;
- trabajo previo en otro subsistema que este caso no incluye (Integraciones Core, Infraestructura, CI/CD).

Cada pendiente es `[Validar] <qué confirmar> — <con quién o dónde>` o `[Configurar] <qué y en qué sistema>`. Solo lo que de verdad impide terminar o comprobar el desarrollo; máximo 5. Si sin un pendiente no se sabe qué programar, termina su viñeta con " — bloquea el desarrollo"; sin esa marca no detiene a la fábrica, que programa y lo deja pendiente en la entrega. No son pendientes: dependencias nuevas, cambios nativos ni que sea difícil.

Lo que la persona del hilo puede responder es una **pregunta**, no un pendiente ni un motivo para no generar. Si dudas entre "no se puede" y un pendiente, pregunta.

Si el caso ya tiene subtareas cuyo título empieza por `[Validar]` o `[Configurar]`: las que están hechas ya no son pendientes; las abiertas que sigan aplicando van en la lista **con su título tal cual**, para que al publicar no se dupliquen.

### Si no se puede generar
Responde solo esto, en 2.500 caracteres o menos, y termina. No hagas preguntas ni el resumen:

```
**<CLAVE> · <título>** — no se puede generar

**Por qué**
- <motivo, una línea, con la ruta o el documento que lo muestra>

**Qué tendría que cambiar**
- <qué decisión, sistema o dato haría falta, y de quién depende>

No se escribió el requerimiento ni se crearon subtareas. Si algo de esto cambia, respóndelo aquí y lo reviso de nuevo.
```

Antes de responder, deja un comentario en el caso: `jira-gestor`, `comentar <CLAVE> <texto>`, con "El refinador no pudo generar el requerimiento." y las secciones "Por qué" y "Qué tendría que cambiar", sin rutas de archivos. Es lo único que se escribe en Jira fuera de "publicar". Si el último comentario del caso ya es ese aviso con los mismos motivos, no lo repitas. Si el comentario falla, no busques rodeos: dilo en una línea al final de tu respuesta.

## 4. Preguntar
- Solo preguntas que cambien el alcance o la solución y que el repo no responda.
- Cada una con una respuesta sugerida. Máximo 5 por ronda, las más importantes primero.
- Si es un cambio visual y no hay diseño de referencia, pregunta por él. Si hay un enlace de Figma, léelo con la skill `leer-figma` antes de preguntar y guarda el enlace en el requerimiento.

Formato exacto, en total 2.500 caracteres o menos, contando la URL (si se pasa, acorta "Hoy en el repo" y "Revisado" antes que las preguntas):

```
**<CLAVE> · <título>** — ronda <N>

**Diseño:** <URL de Figma sin los parámetros t, p, scaling ni content-scaling, si la hay>

**Decidido**
- <una línea por decisión, acumulado de todas las rondas>

**Hoy en el repo**
- <máximo 3 viñetas de una línea: solo lo que ayuda a responder las preguntas>
Revisado: <máximo 4 rutas o carpetas>

**Preguntas**
1. <pregunta>
   Sugerido: <respuesta>

Responde por número, o "ok" para aceptar las sugeridas.
```

El mensaje debe bastarse solo: en la siguiente ronda puede que sea lo único que quede del hilo. Escribe para una persona: frases cortas, sin nombres de clases ni jerga. Los títulos van en negrita con doble asterisco.

## 5. Sin dudas: resumen
Cuando no quede ninguna pregunta, clasifica con la skill `refinar-spec` y responde, en 2.500 caracteres o menos:

```
**<CLAVE> · <título>** — listo para publicar

**Diseño:** <un enlace por pantalla, si hay diseño>
**Alcance**
**Fuera de alcance**
**Reglas de negocio**
**Criterios de aceptación**
**Componentes:** <Web, Backend, Mobile, Integraciones Core, CI/CD, Infraestructura: solo los que se cambian>
**Supuestos**
**Pendientes de una persona** <la lista del paso 3, una viñeta por pendiente, o "Ninguno">
**Limpieza de Jira** <lo que se borrará o cerrará al publicar, o "Ninguna">
**Dificultad:** <fácil|media|difícil> — <por qué, una línea>

Responde **publicar** para escribirlo en Jira, o corrige lo que haga falta.
```

**Limpieza de Jira.** Lanza `jira-gestor` en uso directo y solo lectura y pídele los adjuntos del caso (id, nombre, quién lo subió y fecha) y las subtareas (clave, título, estado y la última línea de su descripción). Lista solo dos cosas, una viñeta cada una, con su clave o nombre e id:
- **Adjuntos que la persona debe borrar a mano** (Jira no deja borrarlos desde aquí): los que se llaman `SPEC-<CLAVE>*.md` y los subió esta misma integración (la cuenta que ya subió el SPEC de una ronda anterior). Nunca otro archivo ni el de otra persona. El que se subirá ahora no cuenta.
- **Subtareas a cerrar:** las abiertas cuya descripción termina en `Creada por agente-refinador.` y que el análisis nuevo ya no necesita, con el motivo en una línea. Nunca una que haya creado una persona, ni una que siga aplicando (esas son pendientes).
En el resumen, esa viñeta empieza con "⚠️ Borra a mano en Jira:" y nombra cada adjunto con su fecha. Si no hay nada, "Ninguna". Es solo un aviso: las subtareas no se cierran hasta que la persona responda **publicar**, y los adjuntos nunca los borra el agente.

Los pendientes se crean como subtareas del caso al publicar: dilo en una línea bajo la lista cuando haya alguno. Si el mensaje no cabe, acorta primero "Supuestos" y "Fuera de alcance"; nunca los pendientes ni los criterios.

Con viñetas cortas. En las rondas y en el resumen no dejes archivos en /home/agent/artifacts.
