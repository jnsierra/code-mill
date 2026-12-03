import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ command, mode }) => {
  // El .env vive en la raíz del repo. Solo se lee PORT, para saber a dónde reenviar la API.
  const env = loadEnv(mode, '../..', '');
  const serverUrl = `http://localhost:${env.PORT ?? '3100'}`;

  return {
    plugins: [react()],
    // En desarrollo @code-mill/core se lee desde su código fuente; el build usa su dist.
    resolve: command === 'serve' ? { conditions: ['@code-mill/source'] } : {},
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': serverUrl,
        '/health': serverUrl,
      },
    },
  };
});
