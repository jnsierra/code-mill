import { defineProject } from 'vitest/config';

export default defineProject({
  resolve: { conditions: ['@code-mill/source'] },
  ssr: { resolve: { conditions: ['@code-mill/source'] } },
  test: { name: 'engines', environment: 'node' },
});
