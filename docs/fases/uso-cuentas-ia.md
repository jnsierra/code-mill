# Uso de las cuentas de IA (modo pasivo)

Pantalla «Cuentas de IA» (global, superadmin) con el estado de los límites de las suscripciones.

## Decisión

Solo modo **pasivo**: se aprovecha lo que Claude y Codex ya informan durante las ejecuciones. No se
consulta ninguna cuenta ni se leen credenciales (el `/usage` de Claude Code es interactivo y un
sondeo activo dependería de un endpoint no documentado). La pantalla lo dice en un letrero fijo.

## Qué se hizo

- Capturado con Claude 2.1.346: `rate_limit_event` trae `unifiedWindows` (`five_hour`, `seven_day`) con
  `utilization`, `resetsAt` y `status`. Fixture: `packages/engines/src/fixtures/claude-rate-limit.jsonl`.
- Evento común `rate_limit` (`core/src/engine-usage.ts`); adaptadores Claude y Codex.
- Tabla `engine_usage` (migración 0022): una foto por (perfil o global, motor, ventana).
- `recordRateLimits` en `appendRunnerEvents`; `GET /api/engine-usage`; `EngineUsagePage`.
- El motor falso emite un `rate_limit_event` con cifras inventadas.

## Límites conocidos

- Codex no informa uso mientras anda bien: solo un rechazo, detectado por el texto «usage limit» (no hay
  fixture real de ese rechazo; si el texto cambia, no se detecta).
- El dato es de la última ejecución de esa cuenta; sin ejecuciones, está viejo.
- Una cuenta compartida por dos perfiles con el mismo login global aparece como la cuenta global.

## Fuera de alcance

Sondeo activo, alertas por Slack, pausar un perfil, enrutar por cuota, historial y gráficas.

## Notas de cierre

Pendiente de probar con el usuario: abrir la pantalla tras una ejecución real con y sin perfil.
