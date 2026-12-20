import { z } from 'zod';

const idList = z
  .string()
  .optional()
  .transform((s) =>
    s === undefined || s.trim() === ''
      ? undefined
      : s
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
  )
  .pipe(z.array(z.string().regex(/^-?\d+$/)).optional());

/** Optional string; empty = unset. */
const optional = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  BOT_TOKEN: z.string().min(1),
  /** Shared secret apps/bot sends on /internal/bot/*. */
  BOT_API_SECRET: z.string().min(32),
  /** Initial admins (comma-separated Telegram IDs); written to settings only if not set yet. */
  ADMIN_TELEGRAM_IDS: idList,
  /** Initial managers group chat id; written to settings only if not set yet. */
  MANAGERS_GROUP_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^-?\d+$/).optional()),
  /** Initial recipients of the 19:30 report (comma-separated chat ids); empty = the managers group. */
  HISOBOT_CHAT_IDS: idList,
  /** Mini App URL (web_app buttons in messages the server sends). Unset = messages are not sent to Telegram (dev). */
  MINIAPP_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  AI_API_KEY: z.string().min(16).optional(),
  /** Direct Mini App link, e.g. https://t.me/YangiHayotBot/app («Ulashish» links). */
  MINIAPP_LINK: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .regex(/^https:\/\/t\.me\/[A-Za-z0-9_]+(\/[A-Za-z0-9_]+)?$/)
      .optional(),
  ),
  /** Directory for the daily database backup (TZ 0.3). Unset: no scheduled backups. */
  BACKUP_DIR: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  /** Tashkent time of the daily backup. */
  BACKUP_AT: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('03:00'),
  /** Directory for uploaded video files (admin-panel). Back it up together with the database. */
  MEDIA_DIR: z.preprocess((v) => (v === '' ? undefined : v), z.string().default('./media')),
  /** Directory with pg_dump/pg_restore matching the server's major version; unset: from PATH. */
  PG_BIN_DIR: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  /** Reveo CRM `/api/v1` (docs/reveo-crm-api.md). Unset key: an in-memory fake (dev). */
  REVEO_CRM_BASE_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().default('https://crm.reveo.uz/api/v1')),
  REVEO_CRM_API_KEY: optional,
  REVEO_CRM_WEBHOOK_SECRET: optional,
  /** Sotuv voronkasi bot Arizalari go to; required with the key. */
  REVEO_CRM_PIPELINE_ID: optional,
  /** Deal field ids (`fld_…`); an unset one is not written. */
  REVEO_CRM_FIELD_DARAJA: optional,
  REVEO_CRM_FIELD_ARIZA_TURI: optional,
  REVEO_CRM_FIELD_MANBA: optional,
  REVEO_CRM_FIELD_TELEGRAM: optional,
  /** Task type of booking tasks; unset: Reveo's default (`call`). */
  REVEO_CRM_TASK_TYPE_MEETING: optional,
});

/** Reveo CRM settings the app sees. The API key is not here: it stays inside the HTTP adapter. */
export interface ReveoSettings {
  baseUrl: string;
  /**
   * A real key is configured (HttpReveoCrm). False: the server runs on the in-memory
   * fake and the admin-panel shows «Reveo ulanmagan». Only this flag, never the key.
   */
  connected: boolean;
  /** Signing key of incoming webhooks (`whsec_…`); server-side only. */
  webhookSecret?: string;
  pipelineId?: string;
  fields: { daraja?: string; arizaTuri?: string; manba?: string; telegram?: string };
  taskTypeMeeting?: string;
}

export interface Config {
  databaseUrl: string;
  botToken: string;
  botApiSecret: string;
  miniAppUrl?: string;
  seed: { admins?: string[]; managersGroupId?: string; hisobot?: { qabulQiluvchilar: string[] } };
  port: number;
  host: string;
  /** Key for the AI-menejer's katalog API (/ai/*). Optional: unset disables it. */
  aiApiKey?: string;
  /** Direct Mini App link «Ulashish» links are built on. Optional: unset disables sharing. */
  miniAppLink?: string;
  backup: { dir?: string; at: string; pgBinDir?: string };
  mediaDir: string;
  reveo: ReveoSettings & { apiKey?: string };
}

/** Reads and validates process env. Fails fast on missing secrets. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const e = EnvSchema.parse(env);
  if (e.REVEO_CRM_API_KEY && !e.REVEO_CRM_PIPELINE_ID) {
    throw new Error('REVEO_CRM_PIPELINE_ID is required when REVEO_CRM_API_KEY is set');
  }
  return {
    databaseUrl: e.DATABASE_URL,
    botToken: e.BOT_TOKEN,
    botApiSecret: e.BOT_API_SECRET,
    miniAppUrl: e.MINIAPP_URL,
    seed: {
      admins: e.ADMIN_TELEGRAM_IDS,
      managersGroupId: e.MANAGERS_GROUP_ID,
      hisobot: e.HISOBOT_CHAT_IDS ? { qabulQiluvchilar: e.HISOBOT_CHAT_IDS } : undefined,
    },
    port: e.PORT,
    host: e.HOST,
    aiApiKey: e.AI_API_KEY,
    miniAppLink: e.MINIAPP_LINK,
    backup: { dir: e.BACKUP_DIR, at: e.BACKUP_AT, pgBinDir: e.PG_BIN_DIR },
    mediaDir: e.MEDIA_DIR,
    reveo: {
      baseUrl: e.REVEO_CRM_BASE_URL,
      connected: e.REVEO_CRM_API_KEY !== undefined,
      apiKey: e.REVEO_CRM_API_KEY,
      webhookSecret: e.REVEO_CRM_WEBHOOK_SECRET,
      pipelineId: e.REVEO_CRM_PIPELINE_ID,
      fields: {
        daraja: e.REVEO_CRM_FIELD_DARAJA,
        arizaTuri: e.REVEO_CRM_FIELD_ARIZA_TURI,
        manba: e.REVEO_CRM_FIELD_MANBA,
        telegram: e.REVEO_CRM_FIELD_TELEGRAM,
      },
      taskTypeMeeting: e.REVEO_CRM_TASK_TYPE_MEETING,
    },
  };
}
