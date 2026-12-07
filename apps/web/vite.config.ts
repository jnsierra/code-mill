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
      // Con la forma corta (`'/api': url`) Vite activa `changeOrigin` y el servidor ve
      // `Host: localhost:3100` frente al `Origin: localhost:5173` del navegador: su comprobación
      // de origen rechaza el inicio de sesión. Se deja el `Host` original.
      proxy: {
        '/api': { target: serverUrl, changeOrigin: false },
        '/health': { target: serverUrl, changeOrigin: false },
      },
    },
  };
});
