import { defineProject } from 'vitest/config';

export default defineProject({
  // Resuelve @code-mill/core desde su código fuente, sin compilarlo antes.
  resolve: { conditions: ['@code-mill/source'] },
  ssr: { resolve: { conditions: ['@code-mill/source'] } },
  test: { name: 'server', environment: 'node' },
});
