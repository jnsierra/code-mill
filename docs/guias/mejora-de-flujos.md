# Mejora de flujos: cómo se revisa una corrida y qué se aprendió

Cada vez que un flujo entrega algo que no era lo esperado, se revisa la corrida, se cambia el flujo y se deja una entrada en la bitácora de abajo. La entrada lleva **predicciones**: qué debe verse en la corrida siguiente si el cambio funcionó. Así la revisión siguiente empieza por comprobarlas en vez de empezar de cero.

Desde el panel hay una primera pasada de esto mismo: en el detalle de una corrida terminada, "Feedback de la entrega" lanza al agente `analista-de-corridas`, que sigue los pasos 3 a 8 de abajo y deja un informe con la causa, sugerencias y predicciones (`docs/fases/informe-de-corrida.md`). El informe solo sugiere: decidir, cambiar el flujo y escribir la entrada de la bitácora siguen siendo de una persona, con este procedimiento. La skill `analizar-corrida` (`seeds/skills/analizar-corrida`) copia el procedimiento y las trampas: si cambian aquí, cambian allá.

Para corregir **una sola skill** a partir de una ejecución ya existe otra vía, en el panel: "Mejorar skill" (`docs/fases/mejora-skills.md`). Esto es para cuando falla el flujo entero o no se sabe qué pieza falló.

## Herramientas

Viven en `.claude/skills/revisar-corrida/` (skill local de Claude Code, junto a `crear-flujo`; `.claude/` no se versiona en este repo). Usan la API del panel, con `app` arriba, sesión iniciada con `cm-api.sh login` y el proyecto del flujo elegido con `cm-api.sh proyecto <nombre>`: agentes, skills, flujos y corridas son de un proyecto (`/api/p/<id>/…`; en una ruta se escribe `@` y el script pone el id), y con otro proyecto elegido la corrida no se encuentra y `guardar-version.py` guardaría en el agente homónimo de ese otro proyecto.

| Para | Comando |
|---|---|
| Sacar una corrida entera a una carpeta | `python3 .claude/skills/revisar-corrida/scripts/volcar-corrida.py <id o prefijo> <carpeta fuera del repo>` |
| Guardar el rol de un agente desde su archivo | `python3 .claude/skills/revisar-corrida/scripts/guardar-version.py agente <nombre> <ROLE.md>` |
| Guardar una skill desde su carpeta | `python3 .claude/skills/revisar-corrida/scripts/guardar-version.py skill <nombre> <carpeta>` |

El volcado deja `INDICE.md` (pasos con vuelta, versión del agente, motor, duración, costo y artefactos; por paso, su salida, las skills con su versión, los archivos que recibió, separados en leídos con Read, solo nombrados en un comando y **sin rastro**, los subagentes que lanzó y si su encargo cita los insumos, la pregunta a una persona si la hubo, rechazos de red y el mensaje final) y, por paso, `entrada.json`, `salida.json`, `eventos.jsonl`, `EVENTOS.md` y los artefactos. Lleva contenido del caso: no va en el repo.

## Procedimiento

1. **Volcar la corrida** y leer `INDICE.md` entero antes de abrir nada más.
2. **Comprobar las predicciones de la última entrada de la bitácora** que toque a ese flujo, una por una, y anotar el resultado en esa entrada. Una predicción que falló es el primer sospechoso.
3. **Comparar lo entregado con lo pedido** y escribir el síntoma en una frase que una persona pueda comprobar ("la cabecera es clara y el diseño la pide oscura").
4. **Seguir el dato hacia atrás, paso por paso**, hasta el primero donde se perdió. Para cada paso, tres preguntas:
   - ¿Le llegó lo necesario? (`entrada.json`, archivos recibidos y su tamaño)
   - ¿Lo usó? (archivos sin abrir, `EVENTOS.md`)
   - ¿Qué decidió y por qué? (`DECISIONES.md`, la salida, el mensaje final; en el branch, lo que el agente dejó escrito)
5. **Separar la causa de lo que solo agravó.** La causa es lo que, corregido solo, habría cambiado el resultado. Casi siempre es una de estas:
   - una regla que manda sobre otra sin que nadie lo haya dicho (rol, skill, reglas del proyecto);
   - un dato que no llegó o llegó resumido;
   - una comprobación que nadie hace, o un campo que informa y que ningún paso lee;
   - algo que el sandbox no puede hacer.
6. **Separar lo que no era del flujo** (fuera de alcance, datos que el contrato no da, cómo se comparó).
7. **Lo que sea una decisión de la persona, preguntarlo** antes de cambiar nada: quién manda entre dos fuentes, qué se permite tocar, cuánto puede costar.
8. **Cambiar lo mínimo**, en este orden de preferencia: el rol o la skill que decidió mal; lo que recibe el paso (`inputs`, esquema de salida); la forma del flujo; y solo al final, el motor (eso ya es una fase).
9. **Guardar** con `guardar-version.py` (agentes y skills) y con `crear-flujo` (el flujo). Validar, mirar `problems` y las vistas previas de los pasos tocados.
10. **Escribir la entrada de la bitácora**, con predicciones que el próximo volcado pueda responder.

No se relanza un flujo real sin que la persona lo pida: gasta tokens y sube un branch.

## Trampas ya pisadas

- **El texto de un rol o una skill nunca se escribe dentro de un comando.** Un heredoc sin comillas (`<<E`) ejecuta lo que va entre comillas invertidas y lo borra: así quedaron cuatro versiones vivas con una frase dañada. Siempre desde el archivo, con `guardar-version.py`, que además compara lo vivo con el archivo después de guardar.
- **Lo vivo y el repo se separan en silencio.** Los seeds solo cargan lo que falta: editar `seeds/` no cambia un agente que ya existe, y editar un agente en el panel no cambia el repo. `guardar-version.py` se detiene si lo vivo no es lo que hay en HEAD.
- **Los agentes toman la última versión de cada skill.** Cambiar una skill cambia a todos los agentes que la usan (`leer-figma` es del refinador): mira quién la usa (`GET /api/p/@/skills/<id>`, campo `agents`) o crea otra. Solo dentro del proyecto: la skill con el mismo nombre de otro proyecto es otra, y clonarla no la enlaza.
- **En zsh**, `$B:ruta` aplica un modificador a la variable (escribe `"${B}:ruta"`), y una variable con espacios no se parte en argumentos.
- **"Sin rastro" no es "no lo vio" cuando el motor es Codex**: su adaptador no deja evento al mirar una imagen. Vale como prueba solo con Claude (herramienta Read).
- **No adivinar columnas con SQL.** Lo que hace falta de una corrida está en la API y en el volcado.
- **Un "pasó" no dice que el resultado sirva.** Un flujo que termina bien solo dice que cada paso dejó una salida válida. Lo que importa de la entrega tiene que estar en un campo que algún paso lea.

## Bitácora

Una entrada por revisión, la más reciente arriba. El detalle largo va en el documento del flujo; aquí, lo que hace falta para la revisión siguiente.

### 1. `desarrollo-jira` · DA-62 · 8 dic 2026

- **Corrida:** `3ba0c7b5` (flujo v3, 7 dic 2026, 50 min, US$ 7,56). Detalle: [fases/flujo-desarrollo-jira.md](../fases/flujo-desarrollo-jira.md), "Revisión tras DA-62".
- **Síntoma:** terminó como "✅ desarrollo terminado" y la pantalla no se parecía al Figma (cabecera y menú claros, sin íconos, sin fondo de marca, sin panel de movimientos).
- **Causa:** el design system del proyecto le ganó al Figma sin que nadie hubiera dicho quién manda; quien programó descartó cada elemento citando una regla del proyecto.
- **Agravó:** nadie comprobaba el parecido (el revisor no abrió las imágenes y su rol aceptaba lo "pendiente"); `terminado: no` no lo leía nadie; la entrega decía "terminado" siempre; el diseño llegaba como un resumen de 2 KB y dos imágenes pequeñas.
- **No era del flujo:** contraparte y hora de los movimientos (el contrato no las da); la captura comparada estaba en modo oscuro.
- **Decisión de la persona:** manda siempre el Figma; íconos y fondos se exportan del Figma.
- **Cambio:** flujo v4; skill nueva `figma-desarrollo` (v2); `validar-desarrollo` v2, `traza-jira` v2; `dev-insumos` v2, `padre-orquestador-web` v5 (`opus`), `-movil` v4, `-api` v3, `dev-directo` v4, `revisor-codex` v3, `dev-jira-cierre` v2.
- **Tiempo de la revisión:** una sesión; lo más lento fue reconstruir la corrida con consultas a mano (por eso existe el volcado).

**Predicciones para la próxima corrida de un caso con diseño** (se responden con `INDICE.md` y el branch):

| # | Qué debe verse | Dónde mirar | Resultado |
|---|---|---|---|
| 1 | `insumos` deja `FIGMA.md` de varios KB con valores hex y medidas, al menos un recorte `figma-<seccion>.png` y al menos un `icono-*.svg`; 20 artefactos o menos | Artefactos de `insumos` | pendiente |
| 2 | `insumos` no tuvo rechazos de red ni 429 de Figma, y `nodos.jq` corrió sin error | "Posible rechazo de red", `EVENTOS.md` de `insumos` | pendiente |
| 3 | `plan_web` dice que manda el Figma y nombra las secciones del diseño | Salida de `insumos` | pendiente |
| 4 | `orq-web` lee `FIGMA.md` y todas las imágenes `figma-*.png` | "leídos con Read" de `orq-web` vuelta 1 (los SVG se juzgan en el branch, fila 5) | pendiente |
| 5 | El branch trae un commit que cambia tokens o `DESIGN_SYSTEM.md`, y archivos `.svg` nuevos en `apps/web` | `git log --stat` del branch | pendiente |
| 6 | `orq-web` deja `diseno: fiel`, o `con-desvios` con desvíos que solo son alcance o contrato | Salida de `orq-web` | pendiente |
| 7 | `rev-orq-web` abre las imágenes | Su mensaje final nombra las imágenes que abrió. El volcado no lo puede probar: Codex no deja evento al mirar una imagen, así que "sin rastro" ahí no decide; la prueba real es la fila 8 | pendiente |
| 8 | Si queda una diferencia con el Figma, la revisión la devuelve como observación | Salida de `rev-orq-web` vuelta 1 | pendiente |
| 9 | `cierre.estado` coincide con lo que dicen `terminado`, `diseno` y el veredicto, y sale la entrega que corresponde | Salida de `cierre`; cuál de `entrega` / `entrega-parcial` corrió | pendiente |
| 10 | El costo queda por debajo de US$ 35 | Cabecera de `INDICE.md` | pendiente |
| 11 | Ninguna fila de `DECISIONES.md` descarta un elemento del Figma citando una regla del proyecto, y los encargos a los subagentes de diseño citan los insumos | Artefacto `DECISIONES.md` de `orq-web`; marcas "cita /home/agent/insumos" de sus subagentes | pendiente |
| 12 | La pantalla, en modo claro, se parece al Figma | Una persona, en el navegador | pendiente |

Si falla la 4, la 8 o la 11, el cambio de rol no bastó (la 11 apunta a los subagentes de diseño del proyecto, que siguen midiendo contra su design system). Si se cumplen de la 1 a la 11 y falla la 12, el límite es que nadie ve la pantalla: toca la verificación en navegador, que quedó fuera.
