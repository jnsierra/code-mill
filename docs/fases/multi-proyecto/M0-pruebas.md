# M0. Comandos usados (sin credenciales)

Todos con sandboxes `cm-spike-*` sobre un repo git vacío temporal. Los valores reales los escribió el usuario en su terminal (`! sbx secret set … --sandbox …`, aviso `Enter secret:`); los ficticios entraron por stdin.

```sh
sbx secret ls > antes-secret.txt; sbx ls > antes-ls.txt
sbx --no-input create --no-progress --name cm-spike-a --clone --skills=off --memory 2g --cpus 1 claude <repo>
sbx policy allow network --sandbox cm-spike-a api.anthropic.com
printf '%s' 'FICTICIO' | sbx --no-input secret set anthropic --sandbox cm-spike-a   # control negativo
sbx exec cm-spike-a -- claude --print --output-format json --max-turns 1 -- "responde solo: ok"
sbx exec cm-spike-o -- codex exec --json --dangerously-bypass-approvals-and-sandbox -- "responde solo: ok"
sbx --no-input secret set openai --sandbox X --command "/bin/cat /ruta/absoluta" --refresh on-demand
sbx --no-input secret rm <servicio> --sandbox X --force      # sin --force imprime un prefijo del valor
sbx --no-input rm --force cm-spike-a
```
