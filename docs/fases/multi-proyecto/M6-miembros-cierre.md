# Fase M6. Miembros, clonado entre proyectos y cierre

## Objetivo

Administrar quién entra a cada proyecto, poder partir de lo ya construido en otro proyecto y cerrar el trabajo con una prueba de punta a punta y la documentación al día.

## Requisitos previos

M3, M4 y M5. **Requiere al usuario** para la prueba manual: Slack real, `sbx` y dos credenciales de IA distintas.

## Tareas

- [ ] Pantalla Miembros (admin del proyecto): agregar, cambiar de rol y quitar usuarios; no se quita al último admin. Pantalla Usuarios (superadmin): crear usuarios, marcar `superadmin`, desactivar.
- [ ] Utilidad "clonar a otro proyecto": copia agentes, skills y flujos elegidos de un proyecto a otro. Pasa siempre por `saveSkill`, `addVersion` y `saveFlow` (nunca inserta versiones a mano), crea una versión nueva en el destino, reubica las referencias por nombre y **nunca copia secretos** (deja las referencias vacías y la lista de lo que falta configurar). Auditoría en el destino.
- [ ] Semillas por proyecto: `bootstrapProject` y `pnpm db:seed` aceptan el proyecto destino; los agentes con MCP o APIs siguen fuera de `seeds/`.
- [ ] Pruebas de aislamiento de punta a punta con `createTestContext`: dos proyectos, dos usuarios, clonado y rechazo de cruces.
- [ ] Prueba manual con el usuario: dos proyectos con perfiles de IA distintos, mismo nombre de agente en ambos, Slack en dos canales, un flujo corto en cada uno. Más los dos casos que fallaron antes: cancelar mientras el sandbox se prepara y reiniciar `app` a mitad de una ejecución.
- [ ] Limpieza tras las pruebas: bases temporales, carpetas, procesos, sandboxes `cm-` y secretos de sandbox.
- [ ] Documentación: actualizar `CLAUDE.md` (esquema, rutas bajo `/api/p/:projectId`, membresías, perfiles de IA, regla 5 y "Estructura") y `docs/arquitectura.md`; pasar cada fase a "Terminada" en `docs/fases/README.md` y en el README de esta carpeta.
- [ ] Lista de pendientes para después (por ejemplo, runners acotados por proyecto o administrar perfiles desde el panel).

## Fuera de alcance

Runners por proyecto, perfiles administrados desde el panel y cualquier otra mejora que salga de la prueba manual: se anota, no se hace.

## Criterio de terminado

Dos proyectos usados por personas distintas, con suscripciones distintas, sin verse entre sí y sin fugas de secretos ni procesos; documentación consistente con el código.

## Cómo verificar

Recorrido manual con el usuario, anotando lo medido; `pnpm lint && pnpm typecheck && pnpm test`; `sbx ls` y `sbx secret ls` sin restos; consultas SQL sin filas huérfanas.

## Notas de cierre

_Pendiente._
