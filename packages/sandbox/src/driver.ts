import type { Engine } from '@code-mill/core';

/** Lo que hace falta para crear el sandbox de una ejecución. */
export interface SandboxSpec {
  /** Nombre único; el runner usa `cm-<id de la ejecución>`. */
  name: string;
  engine: Engine;
  /** Carpeta del host con el repo del proyecto; el sandbox trabaja sobre un clon de ella. */
  repoDir: string;
  /** Tope de memoria, por ejemplo `4g`. Siempre se fija: sin tope un sandbox toma media RAM. */
  memory: string;
  cpus: number;
  /** Hosts que el sandbox puede alcanzar además del proveedor de su motor. */
  allowedNetworkHosts: string[];
  /**
   * Carpetas del host montadas de solo lectura en el sandbox, además del repo: la de evidencias
   * del proyecto, en un paso que la pide, y la de referencia del proyecto (los demás repos), en
   * un proyecto con más de un repo. Nunca se montan escribibles.
   */
  readOnlyMounts?: readonly ReadOnlyMount[];
}

export interface ReadOnlyMount {
  /** Carpeta del host, absoluta y normalizada. */
  hostPath: string;
  /** Dónde queda dentro del sandbox, absoluta y normalizada. */
  sandboxPath: string;
}

export interface ExecOptions {
  /** Se llama con cada trozo de la salida estándar, a medida que llega. */
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Directorio de trabajo dentro del sandbox. */
  cwd?: string;
  /**
   * Variables de entorno solo para este comando. Nunca un secreto: van como argumentos del
   * programa del host. De una API externa llevan el marcador, no el token.
   */
  env?: Readonly<Record<string, string>>;
}

/**
 * Secreto de una API externa para un sandbox. El valor se queda en el proxy del host: dentro del
 * sandbox solo existe `placeholder`, que el proxy sustituye en `header` al salir hacia `host`.
 */
export interface SandboxSecret {
  host: string;
  header: string;
  placeholder: string;
  value: string;
}

/** Servicios de `sbx` que llevan la credencial de un motor: `anthropic` (Claude) y `openai` (Codex). */
export const ENGINE_CREDENTIAL_SERVICE_NAMES = ['anthropic', 'openai'] as const;
export type EngineCredentialServiceName = (typeof ENGINE_CREDENTIAL_SERVICE_NAMES)[number];

/**
 * Credencial de un motor para un solo sandbox (perfil de IA del proyecto). Como la de una API
 * externa, se queda en el proxy del host: pisa al login global solo para ese sandbox.
 */
export interface EngineCredential {
  service: EngineCredentialServiceName;
  value: string;
}

export interface ExecResult {
  /** Código de salida del comando. 137 si el sandbox se eliminó mientras corría. */
  exitCode: number;
}

export interface SandboxInfo {
  name: string;
  status: 'running' | 'stopped';
}

/**
 * Lo único que el runner sabe de un sandbox. Hay un driver por tecnología (`sbx`, `docker`) y
 * uno falso para pruebas.
 *
 * Los comandos van siempre como lista de argumentos, nunca como una cadena para un shell.
 */
export interface SandboxDriver {
  readonly kind: string;
  create(spec: SandboxSpec): Promise<void>;
  /** Ejecuta un comando y entrega su salida a medida que llega. No lanza por un código distinto de cero. */
  exec(name: string, argv: readonly string[], options?: ExecOptions): Promise<ExecResult>;
  /** Copia un archivo o carpeta del host al sandbox. */
  copyIn(name: string, hostPath: string, sandboxPath: string): Promise<void>;
  /**
   * Da al usuario del agente la propiedad de una carpeta o archivo copiado con `copyIn`. `sbx cp`
   * conserva el dueño numérico del host, así que un archivo 0600 no lo podría leer el motor. No
   * cambia los permisos.
   */
  giveToAgent(name: string, sandboxPath: string): Promise<void>;
  /** Copia un archivo o carpeta del sandbox al host. */
  copyOut(name: string, sandboxPath: string, hostPath: string): Promise<void>;
  /**
   * Elimina el sandbox y corta lo que esté ejecutando. Es la forma de cancelar. No falla si el
   * sandbox ya no existe.
   */
  remove(name: string): Promise<void>;
  list(): Promise<SandboxInfo[]>;
  /**
   * Registra un secreto para un sandbox que ya existe. El valor no entra al sandbox ni sale en
   * un argumento, un error o un registro.
   */
  setSecret(name: string, secret: SandboxSecret): Promise<void>;
  /**
   * Registra la credencial de un motor solo para ese sandbox, exista ya o no: pisa a la global
   * mientras dure. El valor va por la entrada estándar y no sale en un argumento, un error o un
   * registro. Se borra con `clearSecrets`.
   */
  setEngineCredential(name: string, credential: EngineCredential): Promise<void>;
  /**
   * Borra todos los secretos registrados para ese sandbox (de APIs externas y de motor), exista
   * o no el sandbox. Nunca toca los globales. Eliminar el
   * sandbox no basta: uno registrado para un sandbox que no llegó a crearse se queda en el host.
   */
  clearSecrets(name: string): Promise<void>;
  /** Nombres de sandbox que tienen algún secreto registrado, de API externa o de motor. */
  secretScopes(): Promise<string[]>;
}
