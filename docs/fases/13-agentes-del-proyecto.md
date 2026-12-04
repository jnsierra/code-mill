# Fase 13. Agentes y skills del proyecto

## Objetivo

Comprobar y dejar documentado cómo un agente padre de code-mill invoca en modo headless a los agentes y skills que trae el proyecto, y qué necesita el sandbox para que funcionen.

## Requisitos previos

Fase 12 (para que el trabajo quede en un branch). Acceso de solo lectura al proyecto de referencia, registrado como proyecto en el panel. Leer "Agentes y skills del proyecto" y la regla 12.

## Tareas

- [ ] Registrar el proyecto de referencia con su branch base, sus branches prohibidos y la lista de red que necesite para instalar dependencias. Medir cuánto tarda la instalación dentro del sandbox y si cabe en la memoria fijada.
- [ ] Probar, con ejecuciones sueltas desde el panel, que un agente padre puede: (a) delegar en un agente de `.claude/agents` por su nombre; (b) usar una skill invocable por el modelo; (c) invocar con la barra una skill que tiene `disable-model-invocation: true`. Anotar qué funciona con cada motor.
- [ ] Comprobar qué pasa con un agente o skill del proyecto que intenta preguntar a la persona, y cómo redactar el prompt padre para que decida solo y lo deje anotado.
- [ ] Comprobar que los hooks del proyecto se ejecutan dentro del sandbox y con qué herramientas cuentan; instalar lo que falte o documentar el límite.
- [ ] Comprobar qué ve el agente del proyecto cuando le falta un MCP (Jira, Figma) y redactar la instrucción del padre para trabajar sin ellos.
- [ ] Escribir uno o dos agentes padre de ejemplo (prompt de rol y skills) y guardarlos en `seeds/`.
- [ ] Guía `docs/proyectos-con-agentes.md`: cómo escribir un agente padre, qué tipos de skill se pueden invocar, y el aviso de que registrar un proyecto es confiar en su contenido. Poner ese aviso también en la pantalla Proyectos.
- [ ] Si algo de lo probado contradice el diseño, actualizar `docs/arquitectura.md` y las fases afectadas.

## Fuera de alcance

Flujos. MCP y secretos dentro del sandbox. Modificar el proyecto de referencia. Compilar iOS o Android dentro del sandbox.

## Criterio de terminado

Una ejecución "escribe" con un agente padre hace que un agente del proyecto implemente un cambio pequeño, y el resultado queda en su branch `code-mill/<id>`. La guía dice qué se puede invocar y qué no, con lo observado.

## Cómo verificar

Ejecuciones reales con `sbx` contra el proyecto de referencia (gastan tokens). Revisar en el log del panel las llamadas al agente o skill del proyecto. No hay pruebas automáticas nuevas salvo las de los seeds.

## Notas de cierre

_Pendiente._
