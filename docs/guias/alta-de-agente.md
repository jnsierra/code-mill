# Dar de alta un agente

Un agente nuevo se crea desde el panel y desde Slack, sin tocar código ni reiniciar nada. Hace falta ser `admin` del proyecto en el que va a vivir (elígelo en el selector de arriba) y poder crear apps en el espacio de Slack. Lleva unos diez minutos.

## 1. Crear el agente en el panel

1. Si el agente necesita una skill que no existe, créala en **Skills**.
2. **Agentes** → nuevo agente: nombre (por ejemplo `agente-revisor`), motor, modelo, prompt de rol y skills.

Desde este momento ya se puede usar en **Ejecuciones → Nueva ejecución**. En su pantalla dirá "Slack: sin tokens".

Si el agente ya existe en otro proyecto del que eres miembro, no hace falta escribirlo de nuevo: en **Ajustes del proyecto → Traer de otro proyecto** se copia su versión vigente con sus skills (elígelas también). Llega sin tokens de Slack, sin los secretos de sus MCP y APIs y sin flujo asignado; la pantalla dice qué falta configurar. Su app de Slack tampoco se comparte: sigue con el paso 2.

## 2. Crear su app de Slack

Cada agente tiene su propia app: así Slack entrega cada mención solo al agente mencionado.

1. En la pantalla del agente, abre **Asistente: conectar este agente con Slack** y pulsa **Copiar manifiesto**.
2. En `https://api.slack.com/apps`: **Create New App** → **Paste a manifest** → elige el espacio → pega el manifiesto en la pestaña JSON → **Create**. El resumen debe mostrar 7 permisos y 3 eventos. El manifiesto activa además la interactividad (los botones de las preguntas de un flujo); con Socket Mode no pide ninguna URL.
3. **Basic Information → App-Level Tokens → Generate Token and Scopes**: nombre `socket-mode`, permiso `connections:write`. Copia el token (`xapp-…`).
4. **Install App → Install to …**. Copia el *Bot User OAuth Token* (`xoxb-…`).

## 3. Conectar

1. **Secretos**: crea `<agente>-app` con el `xapp-…` y `<agente>-bot` con el `xoxb-…`.
2. En la pantalla del agente, elige los dos secretos y pulsa **Guardar ajustes**. En unos segundos debe decir "Slack: conectado como @… en …".
3. En Slack, invita al bot a cada canal donde vaya a trabajar: `/invite @<agente>`.

Si dice "error", el motivo aparece debajo. Lo habitual es haber cruzado los dos tokens.

Si el motivo es "Estos tokens de Slack ya los usa otro agente", pegaste los tokens de una app que ya atiende a otro agente, de este proyecto o de otro (cada proyecto guarda sus propios secretos, así que nada impide repetirlos). Dos agentes no pueden compartir una app: conecta solo el más antiguo. Crea una app nueva para este agente (paso 2) y guarda sus tokens.

El nombre que aparece tras "conectado como" es el nombre de usuario interno del bot. Slack no lo cambia al renombrar la app y le quita los guiones (`@agentefabric`). En el canal se ve el nombre correcto.

## 4. Canal y personas

En **Ajustes del proyecto** (pestañas *Canales de Slack* y *Usuarios de Slack*), con el proyecto sobre el que debe trabajar elegido en el selector de arriba, que tiene que ser **el mismo proyecto del agente** (lo hace un administrador de ese proyecto):

- agrega el ID del canal (en Slack: clic derecho en el canal → *Ver detalles del canal*, al final; empieza por `C`);
- agrega el ID de cada persona que puede pedirle trabajo (en Slack: perfil → ⋮ → *Copiar ID de miembro*; empieza por `U`).

Un canal pertenece a un solo proyecto. Las menciones de quien no esté en la lista se ignoran sin responder.

Un agente solo trabaja en los canales de su proyecto. Si se le menciona en un canal asociado a otro proyecto no lanza nada y responde en el hilo que ese canal es de un proyecto distinto del suyo; para trabajar ahí hace falta un agente de ese proyecto (con su propia app de Slack).

## 5. Probar

En el canal: `@<agente> ¿qué hace este repo?`. Debe reaccionar con 👀, responder "⚙️ Recibido…" con un enlace al panel y, al terminar, publicar la respuesta y los archivos que haya dejado en su carpeta de artefactos.

Hace falta al menos un runner en línea (pantalla **Runners**); sin él, la ejecución queda en cola.

## 6. Asignarle un flujo (opcional)

Un agente de cara puede lanzar un flujo en vez de una ejecución suelta. No hay que tocar su app de Slack.

1. En **Flujos**, crea el flujo (o usa uno que ya exista y esté activo). Los agentes que cita en sus pasos son agentes de fondo: agentes normales, sin tokens de Slack.
2. En la pantalla del agente de cara, en **Ajustes y Slack**, elige el flujo y pulsa **Guardar ajustes**.

Desde ese momento, mencionarlo en Slack o lanzarlo desde **Ejecuciones → Nueva ejecución** corre el flujo. Para volver a ejecuciones sueltas, quita el flujo en el mismo lugar.

Lo que cambia en el hilo:

- Responde "⚙️ Recibido…" con un enlace a la **vista del flujo**, donde se ve cada paso.
- Al hilo llega solo lo que el flujo entregue con sus pasos **Entrega** (un texto o el nombre del branch). La respuesta de texto de cada agente y sus archivos quedan en el panel, en la ejecución de su paso. Un flujo sin ningún paso Entrega solo publica el aviso final.
- Si el flujo tiene un paso **Pregunta**, publica la pregunta con un botón por opción y espera. Responde quien esté permitido en el proyecto, pulsando un botón o escribiendo en el hilo la opción tal cual (su etiqueta o su valor). Cuenta la primera respuesta; el mensaje pierde los botones y dice qué se eligió y quién. Si nadie responde a tiempo, sigue con la opción por defecto si la pregunta la tiene; si no, el flujo queda con el tiempo agotado. En los dos casos el hilo lo avisa.
- Si un paso falla, el hilo lo dice con el nombre del paso.
- Al terminar publica el estado, la duración, el costo total y el enlace.
- Si el flujo está inactivo o dejó de ser válido (por ejemplo, se desactivó un agente que cita), la mención responde por qué no pudo lanzarlo. No cae a una ejecución suelta.

## Cómo se comporta en un hilo

| Lo que escribes | Lo que pasa |
|---|---|
| `@agente pedido` | Una ejecución de ese agente, ligada al hilo |
| `@agente-a @agente-b pedido` | Una ejecución por agente, a la vez; cada uno responde |
| Respuesta en el hilo, sin mención | La atiende el agente que respondió el hilo la última vez, con la conversación previa |
| Mención a un agente que ya trabaja en ese hilo | Avisa que ya tiene una en curso |
| `cancelar` en el hilo | Cancela las ejecuciones en curso de todos los agentes del hilo |
| `@agente cancelar` | Cancela solo la de ese agente |

Con un agente que tiene flujo:

| Lo que escribes | Lo que pasa |
|---|---|
| `@agente pedido` | Una ejecución del flujo, ligada al hilo |
| `@agente-a @agente-b pedido` | Cada agente lanza lo suyo a la vez: su flujo, o una ejecución suelta si no tiene flujo |
| Mención al agente con su flujo en curso en ese hilo | Avisa que ya tiene un flujo en curso |
| Respuesta en el hilo, sin mención, con el flujo en curso | Se ignora, salvo que sea la respuesta a una pregunta abierta |
| Botón de una pregunta, o un texto igual a una de sus opciones (con o sin mención) | Responde la pregunta y el flujo sigue por esa rama. De alguien no permitido en el proyecto, se ignora sin responder |
| Botón de una pregunta que ya se respondió, venció o se cerró | No hace nada |
| Respuesta en el hilo, sin mención, con el flujo terminado | Si fue el último que atendió el hilo, lanza otro flujo con la conversación previa |
| `cancelar` en el hilo | Cancela el flujo entero: el paso en marcha y los que faltaban. Una pregunta abierta se cierra sin respuesta |
| `@agente cancelar` | Cancela solo el flujo de ese agente |

Si una pregunta tiene una opción que se llama igual que la orden de cancelar (por ejemplo "Cancelar"), escribirla responde la pregunta en lugar de cancelar el flujo.

Un flujo con una Pregunta solo tiene sentido lanzado desde Slack: lanzado desde el panel, al llegar a la pregunta falla, porque no hay hilo donde hacerla.

Un agente tiene como mucho un flujo activo por hilo; en otro hilo puede tener otro a la vez.

## Cambios posteriores

- **Prompt, motor, modelo o skills:** se editan en el agente y crean una versión nueva. Las ejecuciones ya lanzadas conservan la versión con la que nacieron.
- **Token nuevo:** **Secretos → Rotar**. El agente se reconecta solo.
- **Apagarlo:** **Desactivar agente**. Su listener se cierra y deja de atender menciones.
- **Renombrar o cambiar permisos de la app:** pega el manifiesto en la página **App Manifest** de la app y reinstálala cuando Slack lo pida. Los tokens no cambian.
- **Apps creadas antes de las preguntas con botones (fase 17):** su manifiesto tenía la interactividad apagada. Copia el manifiesto de nuevo desde la pantalla del agente, pégalo en **App Manifest** de la app (`https://api.slack.com/apps` → la app → *App Manifest*) y guarda. Lo único que cambia es `settings.interactivity.is_enabled`, de `false` a `true`. Los permisos no cambian, así que Slack no debería pedir reinstalar; si lo pide, reinstala. Los tokens siguen valiendo y no hay que tocar nada en el panel. Compruébalo en **Interactivity & Shortcuts**: debe decir que está activada. Sin este paso los botones se ven, pero pulsarlos no llega a code-mill (Slack suele mostrar un aviso junto al botón); escribir la opción en el hilo funciona igual.
- **Apps creadas antes de `users:read` (ajustes tras las pruebas de la 0.1):** con ese permiso el panel muestra el nombre de quien respondió una pregunta, no su identificador `U0…`. Copia el manifiesto de nuevo, pégalo en **App Manifest** y reinstala la app cuando Slack lo pida (cambian los permisos). Los tokens siguen valiendo. Sin este paso todo funciona igual y el panel muestra el identificador.
