import pg from 'pg';
import type { Messenger } from './adapters/messenger/messenger';
import { RecordingMessenger } from './adapters/messenger/recording-messenger';
import { TelegramMessenger } from './adapters/messenger/telegram-messenger';
import { FakeReveoCrm } from './adapters/reveo/fake-reveo-crm';
import { HttpReveoCrm, type ReveoLogger } from './adapters/reveo/http-reveo-crm';
import type { ReveoCrm } from './adapters/reveo/reveo-crm';
import { buildApp } from './app';
import { systemClock } from './clock';
import { loadConfig } from './config';
import { migrate } from './db/migrate';
import { startRassilkaWorker } from './rassilka/worker';
import { seedSettings } from './settings/settings';
import { createBackups, pgDumper, startBackupSchedule } from './zaxira/zaxira';

const config = loadConfig(process.env);
const db = new pg.Pool({ connectionString: config.databaseUrl });
// An idle client can fail (Postgres restart, network drop). Without a listener Node treats the
// emitted 'error' as uncaught and kills the process; the pool replaces the broken client itself.
db.on('error', (err) => console.error('pg pool: idle client error', err));
process.on('unhandledRejection', (reason) => console.error('unhandled rejection', reason));
await migrate(db);
await seedSettings(db, config.seed, systemClock.now());

const messenger: Messenger = config.miniAppUrl
  ? new TelegramMessenger({ botToken: config.botToken, miniAppUrl: config.miniAppUrl })
  : new RecordingMessenger();

// The API key stays inside the adapter; the app gets the other Reveo settings.
const { apiKey: reveoApiKey, ...reveoSettings } = config.reveo;
// app.log exists only after buildApp: the adapter logs through it lazily.
let log: ReveoLogger | undefined;
const reveoLog: ReveoLogger = {
  info: (obj, msg) => log?.info(obj, msg),
  warn: (obj, msg) => log?.warn(obj, msg),
  error: (obj, msg) => log?.error(obj, msg),
};
const reveo: ReveoCrm = reveoApiKey
  ? new HttpReveoCrm({ baseUrl: reveoSettings.baseUrl, apiKey: reveoApiKey, logger: reveoLog })
  : new FakeReveoCrm({ clock: systemClock });

const app = buildApp(
  {
    config: { ...config, reveo: reveoSettings },
    db,
    clock: systemClock,
    reveo,
    messenger,
  },
  { logger: true },
);
log = app.log;
if (!reveoApiKey) app.log.warn('REVEO_CRM_API_KEY not set: Reveo CRM is an in-memory fake, nothing is sent to Reveo CRM');

// Background jobs (Ariza CRM retries, …): one tick every 30 s.
const stopJobs = app.jobs.start();
if (!config.miniAppUrl) app.log.warn('MINIAPP_URL not set: Messenger is an in-memory fake, nothing is sent to Telegram');

// Rassilka queue: recovers rows interrupted by the last shutdown, then sends ≤ 25/s.
const rassilkaWorker = startRassilkaWorker(
  { db, clock: systemClock, messenger },
  { onError: (e) => app.log.error(e, 'rassilka worker') },
);

let stopBackups = () => {};
if (config.backup.dir) {
  const backups = createBackups({
    dir: config.backup.dir,
    dumper: pgDumper({ databaseUrl: config.databaseUrl, binDir: config.backup.pgBinDir }),
    clock: systemClock,
    at: config.backup.at,
  });
  stopBackups = startBackupSchedule(backups, {
    onBackup: (file) => app.log.info({ file }, 'database backup written'),
    onError: (err) => app.log.error({ err }, 'database backup failed'),
  });
} else {
  app.log.warn('BACKUP_DIR is not set: no daily database backup');
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    stopJobs();
    stopBackups();
    await rassilkaWorker.stop();
    await app.close();
    await db.end();
    process.exit(0);
  });
}

await app.listen({ port: config.port, host: config.host });
