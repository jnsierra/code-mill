# Dar de alta un agente

Un agente nuevo se crea desde el panel y desde Slack, sin tocar código ni reiniciar nada. Hace falta ser `admin` en el panel y poder crear apps en el espacio de Slack. Lleva unos diez minutos.

## 1. Crear el agente en el panel

1. Si el agente necesita una skill que no existe, créala en **Skills**.
2. **Agentes** → nuevo agente: nombre (por ejemplo `agente-revisor`), motor, modelo, prompt de rol y skills.

Desde este momento ya se puede usar en **Ejecuciones → Nueva ejecución**. En su pantalla dirá "Slack: sin tokens".

## 2. Crear su app de Slack

Cada agente tiene su propia app: así Slack entrega cada mención solo al agente mencionado.

1. En la pantalla del agente, abre **Asistente: conectar este agente con Slack** y pulsa **Copiar manifiesto**.
2. En `https://api.slack.com/apps`: **Create New App** → **Paste a manifest** → elige el espacio → pega el manifiesto en la pestaña JSON → **Create**. El resumen debe mostrar 6 permisos y 3 eventos.
3. **Basic Information → App-Level Tokens → Generate Token and Scopes**: nombre `socket-mode`, permiso `connections:write`. Copia el token (`xapp-…`).
4. **Install App → Install to …**. Copia el *Bot User OAuth Token* (`xoxb-…`).

## 3. Conectar

1. **Secretos**: crea `<agente>-app` con el `xapp-…` y `<agente>-bot` con el `xoxb-…`.
2. En la pantalla del agente, elige los dos secretos y pulsa **Guardar ajustes**. En unos segundos debe decir "Slack: conectado como @… en …".
3. En Slack, invita al bot a cada canal donde vaya a trabajar: `/invite @<agente>`.

Si dice "error", el motivo aparece debajo. Lo habitual es haber cruzado los dos tokens.

El nombre que aparece tras "conectado como" es el nombre de usuario interno del bot. Slack no lo cambia al renombrar la app y le quita los guiones (`@agentefabric`). En el canal se ve el nombre correcto.

## 4. Canal y personas

En **Proyectos**, en el proyecto sobre el que debe trabajar:

- agrega el ID del canal (en Slack: clic derecho en el canal → *Ver detalles del canal*, al final; empieza por `C`);
- agrega el ID de cada persona que puede pedirle trabajo (en Slack: perfil → ⋮ → *Copiar ID de miembro*; empieza por `U`).

Un canal pertenece a un solo proyecto. Las menciones de quien no esté en la lista se ignoran sin responder.

## 5. Probar

En el canal: `@<agente> ¿qué hace este repo?`. Debe reaccionar con 👀, responder "⚙️ Recibido…" con un enlace al panel y, al terminar, publicar la respuesta y los archivos que haya dejado en su carpeta de artefactos.

Hace falta al menos un runner en línea (pantalla **Runners**); sin él, la ejecución queda en cola.

## Cómo se comporta en un hilo

| Lo que escribes | Lo que pasa |
|---|---|
| `@agente pedido` | Una ejecución de ese agente, ligada al hilo |
| `@agente-a @agente-b pedido` | Una ejecución por agente, a la vez; cada uno responde |
| Respuesta en el hilo, sin mención | La atiende el agente que respondió el hilo la última vez, con la conversación previa |
| Mención a un agente que ya trabaja en ese hilo | Avisa que ya tiene una en curso |
| `cancelar` en el hilo | Cancela las ejecuciones en curso de todos los agentes del hilo |
| `@agente cancelar` | Cancela solo la de ese agente |

## Cambios posteriores

- **Prompt, motor, modelo o skills:** se editan en el agente y crean una versión nueva. Las ejecuciones ya lanzadas conservan la versión con la que nacieron.
- **Token nuevo:** **Secretos → Rotar**. El agente se reconecta solo.
- **Apagarlo:** **Desactivar agente**. Su listener se cierra y deja de atender menciones.
- **Renombrar o cambiar permisos de la app:** pega el manifiesto en la página **App Manifest** de la app y reinstálala cuando Slack lo pida. Los tokens no cambian.
