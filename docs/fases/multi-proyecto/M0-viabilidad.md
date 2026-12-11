# Fase M0. Viabilidad: suscripción de IA por proyecto

## Objetivo

Averiguar con `sbx` real qué tipo de credencial de Claude y de Codex se puede acotar a un sandbox, para que cada proyecto use su propia suscripción. Termina en una decisión y en el formato del archivo de perfiles del runner (lo implementa la M4).

## Requisitos previos

Ninguno de fases anteriores. **Requiere al usuario**: una segunda credencial de Claude (API key o token de `claude setup-token` de otra cuenta) y, para Codex, una segunda key de OpenAI. Sin una segunda credencial no se puede comprobar que el secreto de un sandbox pisa al global.

Leer en `docs/arquitectura.md` la sección de credenciales de `sbx` y en `CLAUDE.md` la regla 5 y "APIs externas" (`SbxDriver.setSecret` y `clearSecrets` ya manejan secretos por sandbox).

## Regla absoluta

No tocar el login global de Claude y Codex del host (`sbx secret ls` muestra `(global) service anthropic` y `openai` con `oauth configured`).

- Prohibido: `sbx login`, `/login` de Claude, `sbx secret set` o `sbx secret rm` **sin** `--sandbox`, `sbx secret import`.
- Antes de empezar, guardar la salida de `sbx secret ls` y `sbx ls`; al terminar, compararla: debe ser idéntica.
- Sandboxes de prueba con prefijo `cm-spike-`.
- Si una prueba exige mover el login global (por ejemplo, un OAuth en un perfil aparte), detenerse y pedir permiso al usuario.
- Las credenciales de prueba entran por la entrada estándar; no se escriben en archivos, argumentos ni logs, ni en este documento.

## Tareas

- [ ] Guardar el estado inicial de `sbx secret ls` y `sbx ls`.
- [ ] Anthropic: `sbx secret set anthropic --sandbox cm-spike-a` con API key y con token de `claude setup-token`; comprobar dentro de un sandbox que `claude` responde con esa cuenta y no con la global.
- [ ] OpenAI/Codex: lo mismo con `openai` y una API key.
- [ ] Fuentes dinámicas: `--command` y `--ref` (qué requieren, cuándo refrescan, si sirven para leer un archivo del host del runner).
- [ ] OAuth: ver si un OAuth puede quedar bajo un perfil o ámbito distinto del global sin mover el login (si hay que moverlo, preguntar antes).
- [ ] Comprobar que un secreto `--sandbox` pisa al global, que `sbx rm` de ese sandbox lo limpia o hay que limpiarlo con `clearSecrets`, y qué pasa con un sandbox que nunca llegó a existir.
- [ ] Comprobar que la salida de `sbx secret` no filtra el valor (regla 5).
- [ ] Decidir y documentar: qué credencial vale por motor, el formato del archivo `RUNNER_ENGINE_PROFILES` (nombre de perfil → fuente por servicio) y el plan B si el OAuth no es viable (solo API key o token).
- [ ] Limpiar: borrar los sandboxes y secretos `cm-spike-*` y comparar con el estado inicial.

## Fuera de alcance

Cualquier cambio de código del producto. Solo se escribe este archivo (sus notas de cierre) y, si ayuda, un `docs/fases/multi-proyecto/M0-pruebas.md` con los comandos usados, sin credenciales.

## Criterio de terminado

Las notas de cierre dicen, por motor, qué tipo de credencial se puede acotar por sandbox y cuál no; proponen el formato del archivo de perfiles; y la salida final de `sbx secret ls` y `sbx ls` es igual a la inicial.

## Cómo verificar

`diff` entre el estado inicial y el final de `sbx secret ls` y `sbx ls`; ningún sandbox `cm-` vivo.

## Notas de cierre

**Estado: terminada (11 dic 2026).** Probado con `sbx` v0.55.0, Claude Code y Codex de la imagen de `sbx`. Sin cambios de código. La línea base de `sbx secret ls` y `sbx ls` se guardó antes y se comparó al final: idénticas (salvo la antigüedad de los sandboxes `vigia-*`); no queda ningún sandbox ni secreto `cm-`. Los comandos están en [M0-pruebas.md](M0-pruebas.md).

### Qué credencial se puede acotar por sandbox

| | Claude (`anthropic`) | Codex (`openai`) |
|---|---|---|
| `sbx secret set <servicio> --sandbox <n>` con el valor por stdin | **Sí.** Probado con una credencial real de otra cuenta: `claude` respondió. | **Sí**, con una credencial de **suscripción de ChatGPT** (la usada en la prueba): `codex exec` respondió. |
| Pisa al login global | **Sí.** Con un valor ficticio, `claude` dejó de usar el OAuth global (0 tokens, costo 0). | **Sí.** Con una clave ficticia, 401 `api_key_not_supported`. |
| API key de plataforma (`sk-…`) | No se probó con una real (la credencial del usuario no era de ese tipo). | **Probablemente no sirve:** el Codex del sandbox llama a `chatgpt.com/backend-api/codex`, que rechazó la clave ficticia con `api_key_not_supported`. Sin probar con una real. |
| Token de `claude setup-token` | **No probado** (el usuario no tenía uno a mano). | — |
| OAuth acotado a un sandbox o perfil | **No.** `sbx secret set --oauth` es «openai/global only»; el login de Claude (`/login`) es global. No se probó para no tocar el login. | **No** por la misma razón: `--oauth` solo guarda el global. |
| Fuentes dinámicas | Ver abajo. | Ver abajo. |

En la prueba de Anthropic no se dijo si la credencial era API key o de suscripción; ambas entran igual por stdin.

### Fuentes dinámicas (`--command`, `--ref`)

- `--command` guarda un comando, no el valor. Se verifica al guardar (`✓ command resolved`) y se ejecuta en el host desde un directorio temporal nuevo: **la ruta del programa debe ser absoluta** (`cat archivo` relativo falla). `--command "/bin/cat /ruta/absoluta"` sirve para leer un archivo del host. Refresco: `--refresh on-demand` o una duración (55 min por defecto). Con `--no-verify` se guarda sin resolver.
- `--ref` exige `op` (1Password) o `aws` ya autenticados; aquí no hay `op`, no se probó. No hace falta para este diseño.
- **Sin probar de punta a punta:** que un cambio en el archivo llegue a un sandbox ya en marcha tras el refresco. Una credencial de suscripción caduca; la M4 debe decidir cómo se renueva (ver plan abajo).

### Limpieza y fugas (regla 5)

- `sbx rm` de un sandbox existente borra su secreto (`--sandbox`).
- `secret set --sandbox X` **funciona con un sandbox que no existe** y deja el secreto huérfano: hace falta `clearSecrets` (confirma lo que ya dice CLAUDE.md). Se borra con `sbx --no-input secret rm <servicio> --sandbox X --force`.
- **Fuga:** `sbx secret rm` **sin `--force` imprime un prefijo del valor** (`sk-ant*********`). Usar siempre `--force`, y no copiar su salida a eventos ni logs. `set` y `ls` no muestran el valor.
- Dentro del sandbox el archivo `~/.claude/.credentials.json` tiene forma de OAuth con tokens que sustituye el proxy; `SBX_CRED_ANTHROPIC_MODE=none`. No se pudo demostrar que sean marcadores (se miraron recortados).

### Decisión y formato propuesto

Cada proyecto nombra un perfil (`projects.engine_profile`, solo el nombre) y el runner, antes de arrancar el motor, ejecuta `sbx secret set <servicio> --sandbox <n>` con el valor por stdin (igual que `setSecret` de las APIs externas) y lo limpia en `removeSandbox` con `clearSecrets`. Un servicio sin fuente en el perfil usa el login global (comportamiento de hoy). _Nota (11 dic 2026): el usuario cambió esta decisión en la M4; ahora esa ejecución falla antes de crear el sandbox. Solo un proyecto sin perfil usa el login global._

`RUNNER_ENGINE_PROFILES` apunta a un JSON, validado con Zod estricto al arrancar (rutas absolutas; si no vale, el runner no arranca; nunca se leen valores al validar):

```json
{
  "profiles": {
    "banco":    { "anthropic": { "file": "/Users/ana/.code-mill/banco.anthropic" },
                  "openai":    { "file": "/Users/ana/.code-mill/banco.openai" } },
    "personal": { "anthropic": { "command": ["/usr/local/bin/mi-token", "personal"] } }
  }
}
```

- Fuente `file`: el runner lee el archivo en cada ejecución (así una renovación externa se recoge sin reiniciar) y lo pasa por stdin. Fuente `command`: lista de argumentos, ruta absoluta, sin shell. No se usa `sbx secret set --command`: el runner controla cuándo se lee y no depende de la caché de 55 min.
- Nombre de perfil con la misma regla que `git_account` (minúsculas, números, guiones, 32 como máximo).
- El archivo de la fuente debe ser 0600 y estar fuera de los workspaces montados.

### Plan B y puntos abiertos para la M4

- OAuth por perfil **no es viable** con `sbx` v0.55.0 (solo hay un login global). Lo que sirve es un token o clave por stdin, que caduca si es de suscripción: la M4 debe documentar cómo renovar el archivo del perfil (o un `command` que lo obtenga) y fallar con mensaje claro cuando el motor responda 401.
- Codex: usar credencial de suscripción; no prometer API key de plataforma hasta probarla con una real.
- Antes de cerrar la M4: probar `claude setup-token` por sandbox, una API key real de OpenAI y el refresco de una fuente `command`.
