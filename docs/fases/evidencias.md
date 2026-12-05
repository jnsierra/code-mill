# Evidencias del host (trabajo añadido)

Fuera de la numeración de fases. Decidido por la persona dueña el 4 dic 2026.

## Objetivo

Que un agente verificador entregue un video **ya grabado** de una prueba, en vez de recompilar y grabar otra vez. Los videos viven en una carpeta del host del runner, la **carpeta de evidencias**, y un paso Agente que la pide la recibe de solo lectura en su sandbox.

## Qué se hizo

- **Carpeta en el host, nunca en el panel.** `RUNNER_EVIDENCE_DIR` (ruta absoluta, sin `:`) en `.env.runner`, documentada en `.env.example`. El runner no arranca si la carpeta no existe. Dentro, una subcarpeta por proyecto con el nombre que tiene en el panel; cada evidencia es `<proyecto>/<prueba>/<commit>/` con `grabacion.mp4`, `pantalla-NN.png` y `evidencia.json`. La persona puede dejar ahí documentos a mano: el runner no los toca.
- **`evidencia.json`** (esquema `evidenceManifestSchema`, `packages/core/src/evidence.ts`): `prueba`, `commit` (40 hexadecimales), `origen` (`base`, `branch` o `manual`), `branch`, `fecha` (ISO), `idEjecucion`, `video` y `pantallazos`.
- **El runner la alimenta** (`apps/runner/src/evidence.ts`, `storeEvidence`). Cuando una Grabación (base o branch) **pasa**, copia el video que subió como artefacto (ya recortado o recomprimido) y sus pantallazos, con `evidencia.json`. Nunca copia lo que la receta excluye (los videos de `excludeVideos` no se suben, y solo se copia lo subido) ni nada del archivo de credenciales. El commit es el grabado: el del base o, con `source: branch`, el del branch del requerimiento. Si la prueba falla, o la grabación se cancela o vence, no copia nada. Si copiar falla, la grabación vale igual y queda un evento `warning` en su log.
- **Escritura atómica.** Se arma en `<raíz>/.tmp/` (fuera de toda carpeta de proyecto, que es lo único que se monta; ningún proyecto puede llamarse `.tmp` porque su nombre no empieza por punto) y se mueve con `rename`. Si ya había una evidencia de ese commit, primero se aparta y después se pone la nueva: un sandbox nunca ve una copia a medias. Ningún tramo de la ruta puede ser un enlace simbólico.
- **Retención:** por prueba se conservan las **5 más recientes que escribió el runner de cada origen** (`EVIDENCE_KEEP_PER_TEST`, por `fecha`: 5 de `base` y 5 de `branch`, para que las grabaciones de branches no desplacen las del base). Las manuales y todo lo que no sea una evidencia no se borran nunca.
- **Video puesto a mano:** `pnpm evidencias:agregar` (`apps/runner/src/evidence-cli.ts` y `addManualEvidence`). Ver «Agregar un video a mano» abajo.
- **Opción del paso Agente:** `config.evidence: true` (opcional, sin valor por defecto escrito: las versiones guardadas no cambian). Casilla en el diseñador, con su lugar en `stepAnchors` y `without`.
- **El trabajo del runner lleva un booleano** (`evidence`), nunca una ruta. El runner monta solo `RUNNER_EVIDENCE_DIR/<proyecto>`, de solo lectura, en `/home/agent/evidencias` (`SANDBOX_EVIDENCE_DIR`): `SandboxSpec.readOnlyMounts` y, en `SbxDriver`, un workspace extra `HOST:/home/agent/evidencias:ro` después del repo (sintaxis `PATH[:TARGET][:ro]` de `sbx create`). Las dos rutas se validan como las demás (absolutas, normalizadas, sin `:`).
- **El prompt lo dice** (`buildRunPrompt`, `evidence`): después del prompt de rol y antes de `<pedido>`. Explica la carpeta, que es de solo lectura, el formato de `evidencia.json`, que un video solo vale si su commit es el actual del branch base (el `HEAD` con que arranca el clon, antes de cualquier commit) y que para entregarlo lo copie a `/home/agent/artifacts` (50 MiB por archivo). La vista previa muestra lo mismo, con `<branch-base>` en lugar del nombre.
- **Arquitectura:** regla nueva (añadido a la 5) en `docs/arquitectura.md`.

## Decisiones

1. **Un paso que escribe también puede pedirla.** El montaje es de solo lectura, así que pedirla no le da al agente ninguna forma de escribir en el host. No hay código de problema nuevo: ninguna combinación es inválida.
2. **Si el paso la pide y el runner no tiene `RUNNER_EVIDENCE_DIR`** (o la del proyecto no se puede usar, por ejemplo porque es un enlace), el paso sigue: `/home/agent/evidencias` se crea **vacía** dentro del sandbox y queda un aviso en el log. Así lo que dice el prompt es cierto y el verificador concluye que no hay video. **Si falta la subcarpeta del proyecto**, el runner la crea vacía. Nunca se monta la raíz.
3. **Retención** de 5 evidencias del runner por prueba y por origen (ver arriba).
4. **El commit de comparación es el `HEAD` con que arranca el clon.** Todo paso de un flujo trabaja sobre el branch `code-mill/…`, también uno que lee: si ese branch aún no existe en el remoto, el espejo lo crea desde `origin/<base>` recién traído, así que `HEAD` es el commit actual del base. **No se usa `origin/<base>` dentro del sandbox**: el clon de `sbx` copia los branches locales del espejo, y el `<base>` local del espejo solo se mueve en ejecuciones sin branch (las sueltas), así que puede estar viejo (no verificado). Consecuencia: **el verificador debe ir antes de todo paso que escriba**; si el branch ya trae commits, `HEAD` no es el base y el prompt le pide decirlo en vez de dar un video por bueno.

## Agregar un video a mano

El script de pruebas del proyecto deja sus videos en `apps/mobile/e2e/resultados/<fecha>/NN-<ruta-con-guiones>.mp4`, sin decir de qué commit son. Para que un verificador pueda reutilizar uno:

1. Averigua el commit con el que se grabó: en el checkout donde corriste la prueba, **en el momento de grabar**, `git rev-parse HEAD` (40 caracteres). Si ya cambiaste de commit desde entonces y no sabes cuál era, no lo agregues.
2. Corre (con `RUNNER_EVIDENCE_DIR` en `.env.runner`, o con `--raiz`):

   ```sh
   pnpm evidencias:agregar --proyecto <nombre-en-el-panel> --prueba movimientos/lista.yaml \
     --commit <sha de 40> \
     --video /Users/<tú>/<repo del proyecto>/apps/mobile/e2e/resultados/<fecha>/02-movimientos-lista.mp4 \
     [--pantallazos /ruta/absoluta/a/una/carpeta/con/png]
   ```

   Usa **rutas absolutas**: el comando corre desde code-mill y una ruta relativa se lee desde la raíz de code-mill, no desde donde estás (`--ayuda` lo dice).

El comando valida el proyecto y la prueba con las mismas reglas que el runner (y, si el host tiene receta del proyecto, sus extensiones), que el commit tenga 40 hexadecimales, que el video sea `.mp4` de 50 MiB como mucho, y **rechaza el video del ingreso** (todo archivo `00-ingreso*` y los `excludeVideos` de la receta, también si se pasa un enlace que apunte a uno): muestra el usuario de pruebas y el MFA. Los pantallazos (`.png` de la carpeta, 18 como mucho) se renombran `pantalla-NN.png`. Lo copia de forma atómica a `<raíz>/<proyecto>/<prueba>/<commit>/` con `evidencia.json` de origen `manual`. No usa shell ni lee el archivo de credenciales.

**Un video con un commit equivocado no se reutiliza bien:** el verificador solo lo entrega si su commit es el actual del branch base; si pusiste otro, o lo descarta (y se graba de nuevo) o, peor, entrega un video que no muestra el código actual. Ante la duda, no lo agregues.

## Ejemplo de flujo «verificar y grabar»

Para la prueba manual; no se cargó en la base. `packages/core/src/flows.test.ts` lo lee de aquí y lo valida.

<!-- flujo-verificar-y-grabar -->
```json
{
  "steps": [
    {
      "key": "verificar",
      "name": "Verificar si ya hay video",
      "type": "agent",
      "config": {
        "agent": "verificador",
        "repoAccess": "read",
        "evidence": true,
        "output": {
          "type": "object",
          "properties": {
            "estado": { "type": "string", "enum": ["no-existe", "video-existente", "grabar"] },
            "prueba": { "type": "string", "description": "Ruta de la prueba, relativa a la carpeta de pruebas" },
            "evidencia": { "type": "string", "description": "Qué encontró y por qué decide eso" }
          },
          "required": ["estado", "prueba", "evidencia"]
        }
      },
      "next": ["decidir"]
    },
    {
      "key": "decidir",
      "type": "condition",
      "config": {
        "step": "verificar",
        "field": "estado",
        "branches": [
          { "values": ["no-existe"], "next": ["sin-prueba"] },
          { "values": ["video-existente"], "next": ["video-guardado"] },
          { "values": ["grabar"], "next": ["grabar"] }
        ],
        "otherwise": []
      }
    },
    {
      "key": "sin-prueba",
      "type": "delivery",
      "config": { "kind": "text", "text": "No hay una prueba para eso: {{verificar.evidencia}}" }
    },
    {
      "key": "video-guardado",
      "type": "delivery",
      "config": { "kind": "files", "step": "verificar", "text": "Video ya grabado de {{verificar.prueba}}." }
    },
    {
      "key": "grabar",
      "type": "recording",
      "config": { "test": { "step": "verificar", "field": "prueba" }, "source": "base" },
      "next": ["video-nuevo"]
    },
    {
      "key": "video-nuevo",
      "type": "delivery",
      "config": { "kind": "files", "step": "grabar", "text": "Video recién grabado de {{verificar.prueba}}." }
    }
  ]
}
```

El agente `verificador` (de solo lectura) necesita en su prompt de rol: busca en el repo la prueba que corresponde al pedido (en la carpeta de pruebas del proyecto); si no hay, `estado: no-existe`; si hay, mira `/home/agent/evidencias/<prueba>/` y, si una evidencia tiene el commit de `git rev-parse HEAD` (el base: este paso va primero), copia su `grabacion.mp4` a `/home/agent/artifacts` y responde `video-existente`; si no, `grabar`. En `prueba`, siempre la ruta relativa a la carpeta de pruebas.

## Notas de cierre

**Estado: terminado; prueba manual hecha el 4 dic 2026** (resultado al final; falta probar `pnpm evidencias:agregar` con un video real). Sin migración: la opción vive en la definición del flujo. No cambió ninguna app de Slack.

Pruebas nuevas: `packages/core` (opción en la definición, nota del prompt, constante, ejemplo de flujo de este archivo), `apps/server/src/flow-runs.test.ts` (el booleano viaja en el trabajo y la vista previa), `packages/sandbox/src/sbx.test.ts` (argumento `:ro` y validación de rutas), `apps/runner/src/evidence.test.ts` (copia atómica, retención, comando manual), `runner.test.ts` (el montaje llega al driver; sin pedirlo no se monta; sin carpeta, vacía y aviso) y `recording/recording.test.ts` (copia tras una grabación que pasa, sin el ingreso; no copia si la prueba falla; aviso si la copia falla). En `sbx.integration.test.ts` hay una prueba sin motor (no gasta tokens) del montaje de solo lectura con `--clone`, **sin correr**: `pnpm test:sbx -t "evidencias"`.

**No verificado:** que `sbx create --clone` acepte el workspace extra con destino y `:ro` (solo se leyó la ayuda y los mensajes del binario v0.55.0: `PATH[:TARGET][:ro]`), ni que `HEAD` del clon del sandbox sea el base recién traído cuando el base avanzó (la prueba de integración nueva lo comprueba e imprime las referencias del clon). Es lo primero de la prueba manual.

**Limitación conocida:** el commit del base solo se sabe bien en un paso que corre antes de que el flujo escriba (decisión 4). Qué referencias trae el clon del sandbox (y si `origin/<base>` está al día) no se verificó; la prueba de integración nueva lo imprime.

### Prueba manual pendiente

1. **Código nuevo.** `pnpm build` (no hay migración; `app` no necesita reconstruirse salvo para la casilla del diseñador y la vista previa: `docker compose up -d --build`).
2. **Configurar el runner.** Crea la carpeta (`mkdir -p ~/code-mill-evidencias`) y agrega a `.env.runner`:

   ```sh
   RUNNER_EVIDENCE_DIR=/Users/<tú>/code-mill-evidencias
   ```

   Reinicia el runner: el log dice `evidencias: …`.
3. **El montaje, sin gastar tokens:** `pnpm test:sbx -t "evidencias"`, y después `sbx ls` sin sandboxes `cm-`. A mano, el equivalente:

   ```sh
   mkdir -p /tmp/evid-prueba && echo hola > /tmp/evid-prueba/nota.txt
   sbx create --name evid-prueba --clone shell <un repo git> /private/tmp/evid-prueba:/home/agent/evidencias:ro
   sbx exec evid-prueba -- cat /home/agent/evidencias/nota.txt      # hola
   sbx exec evid-prueba -- touch /home/agent/evidencias/x            # debe fallar: Read-only file system
   sbx exec evid-prueba -- git -C <ruta del repo> rev-parse HEAD
   sbx rm --force evid-prueba
   ```
4. **La grabación alimenta la carpeta.** Corre un flujo con una Grabación del base que pase. En su log, `evidencia guardada en el host: …`. En el host, `<raíz>/<proyecto>/<prueba>/<commit>/` con `grabacion.mp4`, `pantalla-NN.png` y `evidencia.json`; **sin `00-ingreso.mp4`** en ningún lado (`find <raíz> -name '00-ingreso*'` vacío) y `.tmp/` vacía.
5. **Un video a mano.** Con `pnpm evidencias:agregar` (sección de arriba, rutas absolutas), agrega un video del script del proyecto con el commit de `git rev-parse HEAD`. Comprueba que rechaza `00-ingreso.mp4`.
6. **El flujo de ejemplo.** Crea el agente `verificador` (lectura, prompt de rol de arriba) y el flujo de este archivo. Pide algo con un video ya guardado del commit actual del base: entrega el video sin grabar (en el log del paso, `evidencias: /home/agent/evidencias (solo lectura…)`). Pide otra prueba sin evidencia: graba y entrega. Pide algo sin prueba: entrega el texto.
7. **Sin `RUNNER_EVIDENCE_DIR`:** el mismo flujo responde `grabar` y en el log del verificador queda el aviso de carpeta vacía.

### Resultado de la prueba manual (4 dic 2026)

Con el usuario, en su Mac, sobre el proyecto `grabacion-prueba` (repo de referencia, base `feature/mvp-v1` en `2912dc2`), `RUNNER_EVIDENCE_DIR=~/code-mill-evidencias`, agente `verificador` (Claude Sonnet, lectura) y el flujo de ejemplo (`verificar-y-grabar`, con `maxCostUsd: 2`) asignado a `agente-question` en #agente-grabacion.

| Paso | Resultado |
|---|---|
| Montaje de solo lectura | `pnpm test:sbx -t "evidencias"` pasa (se lee, `touch` y `rm` fallan, `HEAD` es el base actual); `sbx ls` sin sandboxes `cm-`. |
| Grabación real que pasa | Deja `grabacion-prueba/movimientos/lista.yaml/<commit>/` con video, pantallazos y `evidencia.json`; ningún `00-ingreso`; `.tmp/` vacía. |
| Rama «video existente» | «¿Cómo veo la lista de movimientos?»: encontró la funcionalidad en specs y código, la prueba y la evidencia del mismo commit, y entregó ese video sin grabar. 21 s de agente, US$ 0,22. |
| Rama «grabar» | «¿Cómo filtro los movimientos?»: eligió `movimientos/filtros.yaml`, sin evidencia, y grabó; video y 3 pantallazos, 2 min 58 s, US$ 0,20, y quedó como evidencia. El primer intento falló en el ingreso del script del proyecto (`tabbar-inicio` no visible tras entrar): no es de code-mill y el reintento pasó. |
| Rama «no existe» | «¿Cómo pago un servicio público?»: respondió que no existe; citó la pestaña «Pagos» y el botón «Pagar» que solo muestran «Próximamente», la spec que dice que no hay módulo de pagos, y descartó «Pago de servicios» de los datos de prueba. 26 s, US$ 0,19. |

Gasto total de la prueba: US$ 0,83 (cuatro pasos de agente, uno repetido).

Observaciones: cuando falla el ingreso del script, el error del paso dice «La prueba … falló (código 1)», aunque no se llegó a la prueba; el runner no distingue las etapas del script. No se probó `pnpm evidencias:agregar` con un video real.
