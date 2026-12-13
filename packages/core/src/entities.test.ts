import { describe, expect, it } from 'vitest';
import { runSchema, secretSchema, userSchema } from './entities.js';

const run = {
  id: '0b2f6c1e-6d0a-4b8e-9d55-0a4a3f0c9f11',
  kind: 'agent',
  agentId: '0b2f6c1e-6d0a-4b8e-9d55-0a4a3f0c9f12',
  agentVersionId: '0b2f6c1e-6d0a-4b8e-9d55-0a4a3f0c9f13',
  projectId: '0b2f6c1e-6d0a-4b8e-9d55-0a4a3f0c9f14',
  repoId: '5d1f6c1e-6d0a-4b8e-9d55-0a4a3f0c9f15',
  origin: 'slack',
  instruction: '¿Qué hace este repo?',
  status: 'queued',
  repoAccess: 'read',
  workBranch: null,
  slackChannelId: 'C0C9LQHURJS',
  slackThreadTs: '1796314019.000100',
  slackUserId: 'U123',
  slackReportedAt: null,
  requestedByUserId: null,
  runnerId: null,
  attempt: 0,
  runnerEventCursor: 0,
  error: null,
  costUsd: null,
  flowRunStepId: null,
  output: null,
  verification: null,
  recordingTest: null,
  createdAt: '2026-12-03T16:00:00.000Z',
  updatedAt: '2026-12-03T16:00:00.000Z',
  claimedAt: null,
  startedAt: null,
  finishedAt: null,
};

describe('esquemas de entidades', () => {
  it('valida una ejecución recibida como JSON y convierte las fechas', () => {
    const parsed = runSchema.parse(run);

    expect(parsed.createdAt).toBeInstanceOf(Date);
    expect(parsed.finishedAt).toBeNull();
  });

  it('rechaza estados y orígenes desconocidos', () => {
    expect(runSchema.safeParse({ ...run, status: 'en cola' }).success).toBe(false);
    expect(runSchema.safeParse({ ...run, origin: 'correo' }).success).toBe(false);
  });

  it('los esquemas no dejan pasar campos sensibles', () => {
    const now = new Date();
    const user = userSchema.parse({
      id: run.id,
      email: 'admin@example.com',
      name: 'Admin',
      role: 'admin',
      isSuperadmin: true,
      active: true,
      createdAt: now,
      updatedAt: now,
      passwordHash: '$argon2id$…',
    });
    const secret = secretSchema.parse({
      id: run.id,
      projectId: run.id,
      name: 'slack-bot-token',
      hint: '…abcd',
      createdAt: now,
      updatedAt: now,
      encryptedValue: 'no debe salir',
    });

    expect(user).not.toHaveProperty('passwordHash');
    expect(secret).not.toHaveProperty('encryptedValue');
  });
});
