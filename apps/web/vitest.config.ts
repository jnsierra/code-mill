import react from '@vitejs/plugin-react';
import { defineProject } from 'vitest/config';

export default defineProject({
  plugins: [react()],
  resolve: { conditions: ['@code-mill/source'] },
  ssr: { resolve: { conditions: ['@code-mill/source'] } },
  test: { name: 'web', environment: 'node' },
});
