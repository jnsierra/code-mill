---
name: preparar-node
description: Instala Node dentro del sandbox e instala las dependencias de un proyecto de JavaScript o TypeScript con su gestor (npm, yarn o pnpm). Úsala antes de correr pruebas, lint, typecheck o build en un repo con package.json, porque el sandbox no trae Node.
---

# Preparar Node en el sandbox

El sandbox no trae Node, npm, yarn ni pnpm. Sin este paso no corre ninguna verificación de un proyecto de JavaScript.

## 1. Instalar Node

Mira qué versión pide el proyecto (`engines.node` en `package.json`, `.nvmrc` o `.node-version`) y pasa la versión mayor:

```bash
sh ~/.claude/skills/preparar-node/scripts/instalar-node.sh 22
```

Si trabajas con Codex, el script está en `~/.agents/skills/preparar-node/scripts/instalar-node.sh`.

El script descarga Node de `nodejs.org`, lo deja en `~/.local/node` y enlaza `node`, `npm`, `npx`, `yarn` y `pnpm` en `~/.local/bin`, que ya está en el `PATH`: quedan disponibles para los comandos que vengan después, también los de los subagentes. Se puede repetir sin daño.

Si después de correrlo `node` no aparece, antepón `export PATH="$HOME/.local/bin:$PATH"` al comando.

## 2. Instalar las dependencias

Desde la carpeta que tiene el `package.json` (en un monorepo puede haber varias; instala solo en las que vayas a tocar), con el gestor que indique el archivo de bloqueo y sin cambiarlo:

| Archivo | Comando |
|---|---|
| `yarn.lock` y `.yarnrc.yml` (Yarn 2 o superior) | `yarn install --immutable` |
| `yarn.lock` sin `.yarnrc.yml` (Yarn 1) | `yarn install --frozen-lockfile` |
| `pnpm-lock.yaml` | `pnpm install --frozen-lockfile` |
| `package-lock.json` | `npm ci` |

Instalar lo que ya fija el archivo de bloqueo no es "agregar dependencias": no cambia el repo. Agregar, actualizar o quitar un paquete sí lo es, y no se hace salvo que el pedido lo diga.

## Si la red responde 403

El sandbox solo llega a los hosts de la lista de red del proyecto. Un 403 al descargar significa que falta un host, no que el paquete no exista. Los habituales:

- `nodejs.org`: Node.
- `registry.npmjs.org`: paquetes con npm y pnpm.
- `registry.yarnpkg.com`: paquetes con Yarn.
- `repo.yarnpkg.com`: el propio Yarn, cuando `corepack` tiene que bajarlo.

No intentes rodearlo con espejos ni con otra vía. Deja de instalar, sigue con lo que se pueda hacer sin dependencias y di en tu respuesta final qué host faltó: lo agrega un administrador en la pantalla Proyectos.

## Límites

- No hay Java, Maven, Ruby, CocoaPods, Xcode, Android SDK ni emulador. No se compila iOS ni Android dentro del sandbox.
- `node_modules` no se sube al branch: el proyecto ya lo ignora. Si no lo ignorara, no lo agregues al commit.
