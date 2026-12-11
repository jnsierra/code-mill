import type { SlackConnection } from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { createHash } from 'node:crypto';
import { and, asc, eq, isNotNull, lt } from 'drizzle-orm';
import type { ArtifactStore } from '../runs/artifacts.js';
import { readSecretValue } from '../secrets/store.js';
import type { SlackAction, SlackApi, SlackEnvelope } from './api.js';
import {
  handleSlackAction,
  handleSlackEvent,
  type SlackHandlerContext,
  type SlackOutcome,
} from './handler.js';
import { reportToSlack } from './notifier.js';

const { agents, slackEvents } = schema;

export interface SlackConnectOptions {
  agentName: string;
  botToken: string;
  appToken: string;
  /** Un evento recibido. `botUserId` es el usuario del bot de esta app. */
  onEvent: (envelope: SlackEnvelope) => void;
  /** La pulsación de un botón de una pregunta. */
  onAction: (action: SlackAction) => void;
  /** Cambios de la conexión después de establecerla. */
  onState: (state: 'connected' | 'reconnecting') => void;
}

export interface SlackConnectionHandle {
  api: SlackApi;
  botUserId: string;
  botName: string | null;
  team: string | null;
  stop(): Promise<void>;
}

/** Abre la conexión de un agente con Slack. Rechaza si algún token no sirve. */
export type SlackConnect = (options: SlackConnectOptions) => Promise<SlackConnectionHandle>;

interface Logger {
  info(data: object, message: string): void;
  warn(data: object, message: string): void;
  error(data: object, message: string): void;
}

export interface SlackManagerOptions {
  db: Db;
  secretsKey: Buffer;
  artifacts: ArtifactStore;
  panelUrl: string;
  connect: SlackConnect;
  /** Cliente de Slack solo para publicar, cuando el agente no tiene un listener abierto. */
  createApi: (botToken: string) => SlackApi;
  log: Logger;
  /** Espera antes de reintentar una conexión que falló. */
  retryMs?: number;
}

interface Entry {
  /** Huella de los dos tokens: si cambia, hay que reconectar. */
  fingerprint: string;
  handle: SlackConnectionHandle | null;
  status: SlackConnection;
  failedAt: number | null;
}

const EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Estado de un agente cuyos tokens ya usa otro. Texto fijo: no dice cuál ni de qué proyecto. */
export const DUPLICATE_TOKENS_ERROR =
  'Estos tokens de Slack ya los usa otro agente (puede ser de otro proyecto). Cada agente necesita su propia app de Slack: crea una y guarda aquí sus dos tokens.';

const blank = (state: SlackConnection['state']): SlackConnection => ({
  state,
  error: null,
  team: null,
  botUserId: null,
  botName: null,
  since: new Date(),
});

/**
 * Mantiene un listener de Slack por cada agente activo que tenga sus dos tokens. `sync()` compara
 * lo que hay en la base con lo que está conectado y abre, cierra o reabre lo necesario: se llama
 * al arrancar, cada vez que el panel cambia un agente o un secreto, y cada cierto tiempo.
 */
export class SlackManager {
  private readonly entries = new Map<string, Entry>();
  private syncing: Promise<void> = Promise.resolve();
  private timers: NodeJS.Timeout[] = [];
  private reporting = false;
  private stopped = false;

  constructor(private readonly options: SlackManagerOptions) {}

  /** Arranca la sincronización periódica y la publicación de finales. */
  start(): void {
    void this.sync();
    this.timers.push(
      setInterval(() => void this.sync(), 30_000),
      setInterval(() => void this.reportOnce(), 2000),
      setInterval(() => void this.forgetOldEvents(), 60 * 60 * 1000),
    );
    for (const timer of this.timers) timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    await this.syncing;
    await Promise.all([...this.entries.keys()].map((agentId) => this.disconnect(agentId)));
  }

  /** Las llamadas se encadenan: nunca hay dos sincronizaciones a la vez. */
  sync(): Promise<void> {
    this.syncing = this.syncing
      .then(() => (this.stopped ? undefined : this.syncNow()))
      .catch((error: unknown) => {
        this.options.log.error({ err: error }, 'slack: falló la sincronización de listeners');
      });
    return this.syncing;
  }

  /** Estado de la conexión de un agente, para el panel. */
  async status(agentId: string): Promise<SlackConnection> {
    const entry = this.entries.get(agentId);
    if (entry) return entry.status;
    const [agent] = await this.options.db.select().from(agents).where(eq(agents.id, agentId));
    if (agent?.slackBotTokenSecretId == null || agent.slackAppTokenSecretId == null) {
      return blank('not_configured');
    }
    return blank(agent.active ? 'connecting' : 'inactive');
  }

  /** Cliente para publicar en nombre de un agente, aunque su listener no esté abierto. */
  async apiFor(agentId: string): Promise<SlackApi | null> {
    const handle = this.entries.get(agentId)?.handle;
    if (handle) return handle.api;
    const [agent] = await this.options.db
      .select({ projectId: agents.projectId, secretId: agents.slackBotTokenSecretId })
      .from(agents)
      .where(eq(agents.id, agentId));
    if (agent?.secretId == null) return null;
    // El token se lee en el proyecto del agente, no en el de lo que se publica: así el agente de
    // cara de una corrida vieja de otro proyecto sigue pudiendo publicar su final.
    const token = await readSecretValue(
      this.options.db,
      this.options.secretsKey,
      agent.projectId,
      agent.secretId,
    );
    return token === null ? null : this.options.createApi(token);
  }

  async reportOnce(): Promise<void> {
    if (this.reporting || this.stopped) return;
    this.reporting = true;
    try {
      await reportToSlack({
        db: this.options.db,
        artifacts: this.options.artifacts,
        panelUrl: this.options.panelUrl,
        apiFor: (agentId) => this.apiFor(agentId),
        log: this.options.log,
      });
    } catch (error) {
      this.options.log.error({ err: error }, 'slack: falló la publicación de finales');
    } finally {
      this.reporting = false;
    }
  }

  private async forgetOldEvents(): Promise<void> {
    try {
      await this.options.db
        .delete(slackEvents)
        .where(lt(slackEvents.receivedAt, new Date(Date.now() - EVENT_RETENTION_MS)));
    } catch (error) {
      this.options.log.warn({ err: error }, 'slack: no se pudieron limpiar eventos viejos');
    }
  }

  private async syncNow(): Promise<void> {
    const { db, secretsKey } = this.options;
    const rows = await db
      .select()
      .from(agents)
      .where(
        and(
          eq(agents.active, true),
          isNotNull(agents.slackBotTokenSecretId),
          isNotNull(agents.slackAppTokenSecretId),
        ),
      )
      // Orden fijo: de dos agentes con los mismos tokens, conecta siempre el más antiguo.
      .orderBy(asc(agents.createdAt), asc(agents.id));

    const wanted = new Set<string>();
    /** Huella de cada token ya tomado por un agente en esta pasada. Solo vive en memoria. */
    const taken = new Set<string>();
    const digest = (token: string) => createHash('sha256').update(token).digest('hex');
    for (const agent of rows) {
      if (agent.slackBotTokenSecretId === null || agent.slackAppTokenSecretId === null) continue;
      // Los dos tokens se buscan solo en el proyecto del agente: uno de otro proyecto no existe.
      const botToken = await readSecretValue(
        db,
        secretsKey,
        agent.projectId,
        agent.slackBotTokenSecretId,
      );
      const appToken = await readSecretValue(
        db,
        secretsKey,
        agent.projectId,
        agent.slackAppTokenSecretId,
      );
      if (botToken === null || appToken === null) continue;
      wanted.add(agent.id);

      const fingerprint = createHash('sha256').update(`${botToken}\n${appToken}`).digest('hex');
      // Una app de Slack por agente. Los mismos tokens en dos agentes (del mismo proyecto o de
      // dos: cada proyecto guarda sus secretos y nada impide pegar el mismo par) serían dos
      // conexiones de una misma app, y Slack repartiría los eventos entre ellas. El segundo no
      // conecta y lo dice en su estado, sin nombrar al otro agente ni a su proyecto. Se mira
      // aquí, con los valores ya descifrados, porque cubre todos los caminos: asignar los
      // secretos, rotar su valor y activar el agente.
      const tokens = [digest(botToken), digest(appToken)];
      if (tokens.some((token) => taken.has(token))) {
        const duplicated = `duplicado:${fingerprint}`;
        if (this.entries.get(agent.id)?.fingerprint !== duplicated) {
          await this.disconnect(agent.id);
          this.entries.set(agent.id, {
            fingerprint: duplicated,
            handle: null,
            status: { ...blank('error'), error: DUPLICATE_TOKENS_ERROR },
            failedAt: null,
          });
          this.options.log.warn(
            { agent: agent.name },
            'slack: sus tokens ya los usa otro agente, no se conecta',
          );
        }
        continue;
      }
      for (const token of tokens) taken.add(token);

      const entry = this.entries.get(agent.id);
      if (entry?.fingerprint === fingerprint) {
        const retryMs = this.options.retryMs ?? 60_000;
        const retry = entry.failedAt !== null && Date.now() - entry.failedAt >= retryMs;
        if (!retry) continue;
      }
      await this.disconnect(agent.id);
      await this.connect(agent.id, agent.name, fingerprint, botToken, appToken);
    }

    for (const agentId of [...this.entries.keys()]) {
      if (!wanted.has(agentId)) await this.disconnect(agentId);
    }
  }

  private async connect(
    agentId: string,
    agentName: string,
    fingerprint: string,
    botToken: string,
    appToken: string,
  ): Promise<void> {
    const { log } = this.options;
    const entry: Entry = { fingerprint, handle: null, status: blank('connecting'), failedAt: null };
    this.entries.set(agentId, entry);
    const isCurrent = () => this.entries.get(agentId) === entry;
    /** Atiende algo que llegó de Slack con la conexión vigente y deja el resultado en el log. */
    const handle = (
      what: 'evento' | 'acción',
      detail: object,
      run: (context: SlackHandlerContext) => Promise<SlackOutcome>,
    ) => {
      const current = entry.handle;
      if (!isCurrent() || !current) return;
      run({
        db: this.options.db,
        api: current.api,
        agentId,
        botUserId: current.botUserId,
        panelUrl: this.options.panelUrl,
        log,
      })
        .then((outcome) => {
          log.info({ agent: agentName, ...detail, ...outcome }, `slack: ${what}`);
        })
        .catch((error: unknown) => {
          log.error({ err: error, agent: agentName }, `slack: falló el manejo de: ${what}`);
        });
    };
    try {
      const connection = await this.options.connect({
        agentName,
        botToken,
        appToken,
        onEvent: (envelope) => {
          handle('evento', { eventId: envelope.eventId }, (context) =>
            handleSlackEvent(context, envelope),
          );
        },
        onAction: (action) => {
          handle('acción', { slackUser: action.userId }, (context) =>
            handleSlackAction(context, action),
          );
        },
        onState: (state) => {
          if (isCurrent() && entry.status.state !== state) {
            entry.status = { ...entry.status, state, since: new Date() };
          }
        },
      });
      entry.handle = connection;
      entry.status = {
        state: 'connected',
        error: null,
        team: connection.team,
        botUserId: connection.botUserId,
        botName: connection.botName,
        since: new Date(),
      };
      log.info({ agent: agentName, team: connection.team }, 'slack: listener conectado');
    } catch (error) {
      entry.failedAt = Date.now();
      entry.status = { ...blank('error'), error: describeError(error) };
      log.warn({ agent: agentName, reason: entry.status.error }, 'slack: no se pudo conectar');
    }
  }

  private async disconnect(agentId: string): Promise<void> {
    const entry = this.entries.get(agentId);
    if (!entry) return;
    this.entries.delete(agentId);
    try {
      await entry.handle?.stop();
    } catch (error) {
      this.options.log.warn({ err: error }, 'slack: error al cerrar un listener');
    }
  }
}

const KNOWN_ERRORS: Record<string, string> = {
  invalid_auth: 'Slack rechazó un token (invalid_auth). Revisa que sean los de esta app.',
  not_authed: 'Falta un token.',
  account_inactive: 'El token fue revocado o la app se desinstaló (account_inactive).',
  token_revoked: 'El token fue revocado (token_revoked).',
  not_allowed_token_type:
    'Los tokens están cruzados: el del bot empieza por xoxb- y el de app por xapp-.',
};

/** Motivo legible de un fallo de conexión. Nunca incluye un token. */
function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  for (const [code, message] of Object.entries(KNOWN_ERRORS)) {
    if (text.includes(code)) return message;
  }
  return text.replace(/x(?:ox[a-z]|app)-[A-Za-z0-9-]+/g, '[token]').slice(0, 300);
}
