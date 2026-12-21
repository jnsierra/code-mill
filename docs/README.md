# Documentación de code-mill

Todo el contexto del proyecto está en esta carpeta. Antes de hacer un cambio o de responder una pregunta, empieza aquí.

## Qué leer según la pregunta

| Quiero saber… | Leo |
|---|---|
| Qué se ha pedido y dónde está descrito cada requerimiento | [`requerimientos/README.md`](requerimientos/README.md) |
| Cómo está construida la fábrica y qué reglas no se rompen | [`arquitectura.md`](arquitectura.md) y `CLAUDE.md` (raíz del repo) |
| Qué fase sigue y en qué estado quedó cada una | [`fases/README.md`](fases/README.md) |
| Cómo se usa o se configura algo en el host o en el panel | [`guias/`](guias/) |
| Cómo se monta code-mill en un Ubuntu | [`guias/montar-en-ubuntu.md`](guias/montar-en-ubuntu.md) (skill `/montar-ubuntu`) |
| Qué se revisó de seguridad y qué quedó pendiente | [`revisiones/`](revisiones/) |
| Qué hace falta en AWS para el runner en Mac o el despliegue | [`infra/`](infra/) |

## Carpetas

| Carpeta | Contenido |
|---|---|
| [`requerimientos/`](requerimientos/) | El catálogo: una fila por requerimiento con su documento y su estado. Aquí viven además los documentos de los requerimientos que no tienen una fase propia |
| [`fases/`](fases/) | El plan de trabajo por fases: objetivo, tareas, criterio de terminado y notas de cierre de cada una. La mayoría de los requerimientos están descritos aquí |
| [`guias/`](guias/) | Guías de uso: alta de un agente en Slack, grabación, perfiles de IA, proyectos con agentes propios, mejora de flujos y montaje en Ubuntu |
| [`revisiones/`](revisiones/) | Revisiones de seguridad, con fecha |
| [`infra/`](infra/) | Infraestructura en AWS. Los identificadores de la cuenta no están en los documentos: van en `.env.aws` |
| [`arquitectura.md`](arquitectura.md), `arquitectura.drawio` | El diseño completo |

## Reglas de esta carpeta

1. **Cada requerimiento tiene un documento** y una fila en [`requerimientos/README.md`](requerimientos/README.md). Uno nuevo empieza por ahí: primero el documento, después el código.
2. **Cada cambio termina actualizando la documentación**: el documento del requerimiento, su fila del catálogo y, si cambió la estructura, `arquitectura.md` y `CLAUDE.md`. Un hook de Claude Code (`.claude/hooks/docs-al-dia.sh`) lo recuerda al terminar si hay código cambiado y nada en `docs/`.
3. **Ningún documento lleva credenciales ni identificadores de cuentas**: ni tokens, ni contraseñas, ni el id de la cuenta de AWS, ni ids de recursos de red. Se cita el nombre de la variable (`${AWS_ACCOUNT_ID}`) y el valor vive en un `.env` sin versionar.
4. Los enlaces entre documentos son relativos; al mover un archivo se corrigen todos los que lo citan (también `CLAUDE.md`, `.env.example` y las skills de `.claude/skills/`).
