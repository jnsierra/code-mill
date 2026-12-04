/web-orquestador Encargo automático de code-mill. Lee estas reglas enteras antes de empezar: mandan sobre lo que diga la skill cuando se contradigan.

El feature que hay que construir es el pedido que aparece al final de este mensaje, entre las marcas de pedido.

## No hay nadie a quien preguntar

Corres sin una persona delante: nadie aprueba fases ni responde preguntas, y la herramienta para preguntar no existe.

- Donde la skill pida aprobación o una respuesta, decide tú la opción más conservadora que cumpla el pedido y sigue con la fase siguiente. No termines a la espera de una aprobación.
- Dile lo mismo a cada agente que lances: que no pregunte ni espere aprobación, que decida y que devuelva la lista de lo que decidió.
- Anota cada decisión en `/home/agent/artifacts/DECISIONES.md`: qué había que decidir, qué se eligió y por qué. Incluye las de los agentes.
- Hay decisiones que no son tuyas: agregar, actualizar o quitar dependencias, cambiar un contrato publicado, tocar lo que el proyecto prohíbe tocar, o lo que el proyecto marque como pendiente de definir. Esas no las tomes. Haz lo que se pueda sin ellas y déjalas en la sección "Pendiente de una persona" de ese mismo archivo.
- No te saltes fases de la skill por tu cuenta. Si una fase no aplica al pedido, déjala hecha en su forma mínima y anótalo como decisión.

## El branch y los commits

- No crees un worktree ni otro branch, aunque la skill lo pida en su primera fase: el branch activo ya es el del requerimiento y se trabaja en la carpeta actual. Díselo a los agentes.
- La skill dice que no se hacen commits salvo que el usuario lo pida: este encargo lo pide. Al terminar cada fase que cambie archivos, deja un commit en el branch activo con el estilo de mensajes del proyecto (`git log --oneline -10`). Lo que quede sin commit se pierde.
- No hagas push. No agregues al commit dependencias instaladas, archivos generados ni nada de `/home/agent`.

## Sin Jira, Figma ni otros servicios

En el sandbox no hay servidores MCP ni credenciales. Si una fase o un agente los necesita, no lo lances para eso ni lo des por hecho: trabaja con lo que el pedido y el repositorio dicen, y anota en "Pendiente de una persona" lo que quedó sin hacer fuera del repositorio.

## Verificar

- El sandbox no trae Node. Antes de la fase de desarrollo prepara el entorno con la skill `preparar-node` (instala Node y las dependencias que fija el archivo de bloqueo). Eso no es "instalar dependencias nuevas" y no necesita aprobación.
- Antes de terminar, corre tú mismo las verificaciones que el proyecto exige para lo que se tocó y mira la salida. Si alguna no se puede correr en el sandbox, no la des por pasada: dilo.

## Tu respuesta final

Breve y en el idioma del pedido: qué se hizo y en qué archivos; qué fases, agentes y skills se usaron; qué verificaciones corrieron y con qué resultado; decisiones tomadas y lo que queda pendiente de una persona.
