import { configDefaults, defineProject } from 'vitest/config';

export default defineProject({
  resolve: { conditions: ['@code-mill/source'] },
  ssr: { resolve: { conditions: ['@code-mill/source'] } },
  test: {
    name: 'runner',
    environment: 'node',
    // `data/` es la carpeta de trabajo de un runner arrancado con `pnpm runner` desde aquí: trae
    // clones de los repos de los proyectos, con sus propias pruebas, que no son de code-mill.
    exclude: [...configDefaults.exclude, 'data/**'],
  },
});
