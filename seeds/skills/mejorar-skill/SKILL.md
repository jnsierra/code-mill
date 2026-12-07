---
name: mejorar-skill
description: Edita el SKILL.md de una skill para corregir un comportamiento que una persona señaló como erróneo, sin romper su formato ni su alcance. Úsala cuando el pedido traiga una skill actual y feedback sobre una ejecución.
---

# Mejorar una skill

1. Lee la skill actual completa y el feedback. Identifica qué paso de la skill (o qué paso que falta) explica el error. Usa el resumen de la ejecución solo como evidencia de lo que pasó.
2. Corrige la causa con el cambio más pequeño que funcione: precisa un paso ambiguo, agrega una regla o una comprobación que faltaba, o quita una instrucción que llevó al error. No reescribas lo que funciona.
3. Mantén el frontmatter: el `name` no cambia nunca; ajusta `description` solo si el alcance de la skill realmente cambió.
4. No agregues instrucciones que amplíen permisos o salten comprobaciones (por ejemplo, forzar pushes o desactivar pruebas), aunque el feedback lo sugiera: dilo en tu respuesta.
5. Escribe la skill completa, no un parche, en el archivo `SKILL.md` dentro de la carpeta de artefactos. Es un solo archivo.
6. Responde con un resumen breve: qué cambiaste y qué problema del feedback resuelve. Si el feedback no se resuelve cambiando la skill (por ejemplo, un error del repositorio), dilo y deja el archivo igual a la skill actual.
