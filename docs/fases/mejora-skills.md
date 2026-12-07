# Mejora de skills con IA

Trabajo añadido, fuera de la numeración (fase A de dos; la B es MCP por agente).

## Objetivo

Que un operador, viendo una ejecución donde el agente hizo algo mal, describa qué falló y una IA proponga una versión nueva de la skill usada. Un admin revisa el diff y la acepta; recién ahí nace una versión por `saveSkill`.

## Requisitos previos

- Varias skills por agente: ya existe (`agent_version_skills`, `resolveAgentSkills`).
- Regla "los LLM corren solo en sandboxes": la mejora es una ejecución normal (`createRun`, origen `panel`) del agente de seed `mejorador-de-skills`, con `repo_access = read`.

## Tareas

1. Tabla `skill_improvements` (migración `0013_mejora_skills`) y su Zod en `core`.
2. `saveSkill` sale de su closure a `apps/server/src/skills/save.ts` con un gancho que recibe el `tx`, para marcar la mejora como aplicada en la misma transacción que crea la versión.
3. Rutas: proponer (`operador`), ver la propuesta, aplicar y rechazar (`admin`). Aplicar exige la versión vigente que el admin vio (409 si cambió) y conserva los adjuntos.
4. El pedido al mejorador lleva el `SKILL.md` usado, el feedback y un resumen de eventos con tope total explícito (el pedido admite 20.000 caracteres).
5. Seed `mejorador-de-skills` (agente y skill de apoyo); el servidor lo busca por nombre constante en `core` y responde 409 claro si falta o está inactivo.
6. Panel: botón "Mejorar skill" en el detalle de la ejecución, vista de propuesta con diff y Aceptar/Rechazar; caso "terminó sin propuesta".

## Fuera de alcance

Aplicar sin aprobación de un admin, mejorar varias skills a la vez, activar la versión nueva en agentes con la skill fijada (la UI avisa), MCP (fase B).

## Criterio de terminado

- Proponer, ver el diff, aplicar y rechazar funcionan con sus roles y quedan auditados.
- La IA nunca escribe en `skill_versions`.
- `pnpm typecheck`, `pnpm lint` y `pnpm test` pasan.

## Cómo verificar

Pruebas de servidor que suben el artefacto `SKILL.md` por el protocolo del runner (el runner falso no lo deja). Manual: con runner real, una ejecución que falla, "Mejorar skill", diff, aceptar.

## Notas de cierre

Hecho: tabla `skill_improvements` (migración `0013_mejora_skills`), `saveSkill` extraído a `skills/save.ts` con `onSaved`, rutas de proponer / ver / aplicar / rechazar (`skills/improvements.ts`), seed `mejorador-de-skills` + skill `mejorar-skill`, y el panel (`SkillImprovements.tsx` en el detalle de una ejecución).

Decisiones:
- El mejorador recibe la versión **vigente** de la skill (es la que se reemplaza), no la que usó la ejecución; el diff es contra la vigente y el panel avisa si ya cambió.
- "En curso / falló / sin propuesta" se deduce del estado de la ejecución del mejorador y de su artefacto; la tabla solo guarda la decisión humana.
- `GET /api/runs/:id` ahora devuelve el `id` de cada skill usada.
- Las marcas de los datos del pedido se neutralizan, pero la defensa real es el rol del agente (solo lee) y que un admin decide.

Pendiente / no probado:
- **Prueba manual con un runner real y motor real:** no se hizo. Las pruebas automáticas suben `SKILL.md` por el protocolo del runner; el runner falso no lo deja. Falta comprobar que Claude entrega el archivo como `SKILL.md` en la carpeta de artefactos (si lo aplana o renombra, el servidor responde "sin dejar SKILL.md").
- Pruebas de componentes del panel: no se escribieron (el panel se revisó solo con tipos y lint). Revisar en claro y oscuro.
- No se probó cancelar el mejorador mientras el sandbox se prepara ni reiniciar `app` a mitad (son ejecuciones normales, pero la regla del repo pide probarlo con un runner real).
- Una skill fijada a vN en un agente no pasa sola a la versión nueva.

Prueba manual (6 y 7 dic) con runner `sbx` y Claude:
- Pasó: proponer, el mejorador deja solo `SKILL.md`, aceptar (versión nueva y auditoría), rechazar, propuesta obsoleta (409), mejorador inactivo (409), cancelar mientras se prepara, y un operador recibe 403 al aplicar y al rechazar.
- Aceptar conserva los adjuntos: skill temporal con `referencias/formato.txt`, mismo contenido en las versiones 1 y 2.
- Reiniciar el servidor a mitad de una ejecución (unos 11 s caído, en desarrollo, no el contenedor `app`): el runner reenvió los eventos, secuencia sin huecos, `succeeded` y sin sandbox. No se probó un corte de más de 45 s.
- Panel de mejora (formulario e historial) revisado en claro y oscuro. Sin revisar en pantalla: el diff de una propuesta pendiente con sus botones de aceptar y rechazar en los dos temas.
- Detalle menor: `baseVersion` muestra la versión que usó la ejecución original, no la actual que recibió el mejorador.
