import type { Engine } from '@code-mill/core';
import type { EngineAdapter } from './adapter.js';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';

export * from './adapter.js';
export { claudeAdapter } from './claude.js';
export { codexAdapter } from './codex.js';

export const ENGINE_ADAPTERS: Record<Engine, EngineAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
};
