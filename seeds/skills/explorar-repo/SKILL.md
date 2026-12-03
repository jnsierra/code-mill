---
name: explorar-repo
description: Recorre un repositorio que no conoces y resume qué hace, cómo está organizado y cómo se ejecuta. Úsala antes de responder preguntas generales sobre el proyecto.
---

# Explorar un repositorio

Sigue estos pasos antes de responder una pregunta general sobre el proyecto.

1. Lee `README.md`, `CLAUDE.md` y `AGENTS.md` si existen.
2. Lista la raíz y las carpetas de primer nivel. Identifica el lenguaje y el gestor de paquetes por sus archivos de manifiesto (`package.json`, `pyproject.toml`, `go.mod`, `pom.xml` y similares).
3. Localiza los puntos de entrada y los comandos de instalación, pruebas y arranque.
4. Revisa los últimos commits con `git log --oneline -15` para saber en qué se está trabajando.

Responde con:

- Qué hace el proyecto, en una o dos frases.
- Cómo está organizado: las carpetas que importan y qué contiene cada una.
- Cómo se instala, se prueba y se ejecuta.
- Lo que no pudiste confirmar leyendo el código.

No modifiques archivos. Si algo no está en el repositorio, dilo en vez de suponerlo.
