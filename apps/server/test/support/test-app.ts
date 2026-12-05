import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { inject } from 'vitest';
import { buildApp } from '../../src/app';
import { FakeClock } from '../../src/clock';
import { RecordingCrm } from '../../src/adapters/crm/recording-crm';
import { RecordingMessenger } from '../../src/adapters/messenger/recording-messenger';
import { FAKE_REVEO, FakeReveoCrm } from '../../src/adapters/reveo/fake-reveo-crm';
import type { ReveoSettings } from '../../src/config';
import { TEMPLATE_DB, withDatabase } from './global-setup';
import { TEST_BOT_API_SECRET } from './bot';
import { TEST_BOT_TOKEN } from './init-data';

/** Default fake "now": Monday 2026-11-23 10:00 in Tashkent (05:00 UTC). */
export const DEFAULT_NOW = new Date('2026-11-23T05:00:00Z');

/** API key the AI-menejer uses for /ai/* in tests. */
export const TEST_AI_API_KEY = 'test-ai-api-key-0123456789';

/** Direct Mini App link share links are built on. */
export const TEST_MINIAPP_LINK = 'https://t.me/YangiHayotTestBot/app';

/** Reveo CRM settings of the test app: the fake's default account, every field and the meeting task type set. */
export const TEST_REVEO_SETTINGS: ReveoSettings = {
  baseUrl: 'https://crm.reveo.test/api/v1',
  webhookSecret: 'whsec_test_0123456789abcdef',
  pipelineId: FAKE_REVEO.pipelineId,
  fields: { ...FAKE_REVEO.fields },
  taskTypeMeeting: FAKE_REVEO.taskTypes.meeting,
};

export interface TestApp {
  app: FastifyInstance;
  clock: FakeClock;
  crm: RecordingCrm;
  /** In-memory Reveo CRM on the test clock, seeded with the default account (FAKE_REVEO). */
  reveo: FakeReveoCrm;
  messenger: RecordingMessenger;
  /** Pool on this test's own database (cloned from the migrated template). */
  db: pg.Pool;
  /** Runs every background job once (move `clock` first); fails if a job threw. */
  runJobs(): Promise<void>;
  /**
   * Simulates a server restart: a new app on the same database, clock and
   * adapters. Nothing kept in memory survives.
   */
  restart(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Builds the real HTTP app on a fresh, migrated PostgreSQL database with fake
 * adapters (CRM, Reveo CRM, Messenger) and a fake clock. Call `close()` in afterEach/afterAll.
 * `reveo` overrides TEST_REVEO_SETTINGS (e.g. unset field ids).
 */
export async function createTestApp(opts: { now?: Date; reveo?: Partial<ReveoSettings> } = {}): Promise<TestApp> {
  const adminUrl = inject('pgAdminUrl');
  const dbName = `t_${randomUUID().replaceAll('-', '')}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName} TEMPLATE ${TEMPLATE_DB}`);
  await admin.end();

  const db = new pg.Pool({ connectionString: withDatabase(adminUrl, dbName), max: 4 });
  const clock = new FakeClock(opts.now ?? DEFAULT_NOW);
  const crm = new RecordingCrm();
  const reveo = new FakeReveoCrm({ clock });
  const messenger = new RecordingMessenger();
  const mediaDir = await mkdtemp(join(tmpdir(), 'yh-media-'));
  const build = async () => {
    const app = buildApp({
      config: {
        botToken: TEST_BOT_TOKEN,
        botApiSecret: TEST_BOT_API_SECRET,
        aiApiKey: TEST_AI_API_KEY,
        miniAppLink: TEST_MINIAPP_LINK,
        mediaDir,
        reveo: { ...TEST_REVEO_SETTINGS, ...opts.reveo },
      },
      db,
      clock,
      crm,
      reveo,
      messenger,
    });
    await app.ready();
    return app;
  };

  const t: TestApp = {
    app: await build(),
    clock,
    crm,
    reveo,
    messenger,
    db,
    async runJobs() {
      const failures = await t.app.jobs.runAll();
      if (failures.length > 0) throw failures[0]!.error;
    },
    async restart() {
      await t.app.close();
      t.app = await build();
    },
    async close() {
      await t.app.close();
      await db.end();
      await rm(mediaDir, { recursive: true, force: true });
    },
  };
  return t;
}
