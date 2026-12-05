import Fastify from 'fastify';
import type pg from 'pg';
import type { Messenger } from './adapters/messenger/messenger';
import type { ReveoCrm } from './adapters/reveo/reveo-crm';
import type { Clock } from './clock';
import type { ReveoSettings } from './config';
import { onlyRol, requireAdmin } from './auth/admin-auth';
import { requireAiKey } from './auth/ai-auth';
import { requireMiniAppUser } from './auth/mini-app-auth';
import { createArizalar, type Arizalar } from './ariza/ariza';
import { foldLegacyArizalar } from './ariza/legacy';
import { hisobotJob } from './hisobot/yuborish-job';
import { davomatHodisasi } from './hodisa/hodisa';
import { Jobs } from './jobs/jobs';
import { createReveoSync } from './reveo/sync';
import { createDojim } from './dojim/dojim';
import { createKalkulyator } from './kalkulyator/kalkulyator';
import { createKatalog } from './katalog/katalog';
import { adminAuthRoutes } from './routes/admin-auth';
import { adminDojimRoutes } from './routes/admin-dojim';
import { adminKatalogRoutes } from './routes/admin-katalog';
import { adminHisobotRoutes } from './routes/admin-hisobot';
import { adminKvizRoutes } from './routes/admin-kviz';
import { adminRassilkaRoutes } from './routes/admin-rassilka';
import { adminRasmRoutes, rasmRoutes } from './routes/rasm';
import { adminVideoRoutes, videoRoutes } from './routes/video';
import { adminTaklifRoutes } from './routes/admin-taklif';
import { arizaRoutes } from './routes/ariza';
import { botInternalRoutes } from './routes/bot-internal';
import { katalogRoutes } from './routes/katalog';
import { adminKalkulyatorRoutes, kalkulyatorRoutes } from './routes/kalkulyator';
import { katalogQiziqishHook } from './routes/katalog-qiziqish';
import { kvizRoutes } from './routes/kviz';
import { adminKontentRoutes, kontentRoutes } from './routes/kontent';
import { miniAppRoutes } from './routes/mini-app';
import { sevimlilarRoutes } from './routes/sevimlilar';
import { yozilishRoutes } from './routes/yozilish';
import { adminYozilishRoutes } from './routes/admin-yozilish';
import { adminBitimlarRoutes } from './routes/admin-bitimlar';
import { createYozilishlar, type Yozilishlar } from './yozilish/yozilish';
import { createSevimlilar } from './sevimlilar/sevimlilar';
import { adminSkoringRoutes } from './routes/admin-skoring';
import { reveoWebhookRoutes } from './routes/reveo-webhook';
import { createBitimTahrir } from './reveo/bitim-tahrir';
import { createDealRefresh, type DealRefresh } from './reveo/deal-refresh';
import { createSkoring, type Skoring } from './skoring/skoring';
import { createTaklif } from './taklif/taklif';
import { createUlashish } from './ulashish/ulashish';

/** Everything the app needs from the outside world. Tests pass fakes. */
export interface AppDeps {
  /**
   * botApiSecret: shared secret apps/bot sends on /internal/bot/*.
   * aiApiKey: Bearer key of the AI-menejer for /ai/*; unset → /ai/* rejects everything.
   * miniAppLink: direct Mini App link (`https://t.me/<bot>/<app>`) «Ulashish» links are built on;
   *   unset → POST /api/ulashish and GET /api/taklif answer 503 (the taklif bot link is derived from it).
   * mediaDir: directory for uploaded video files (MEDIA_DIR); unset → video upload answers 503.
   * reveo: Reveo CRM settings (REVEO_CRM_*) without the API key, which stays inside the adapter.
   */
  config: {
    botToken: string;
    botApiSecret: string;
    aiApiKey?: string;
    miniAppLink?: string;
    mediaDir?: string;
    reveo: ReveoSettings;
  };
  db: pg.Pool;
  clock: Clock;
  /** Reveo CRM `/api/v1` (HttpReveoCrm; FakeReveoCrm in tests and when no key is set). */
  reveo: ReveoCrm;
  messenger: Messenger;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Background jobs; main.ts ticks them, tests call `app.jobs.runAll()`. */
    jobs: Jobs;
    /** Ariza module: every entry point (form, quiz, booking, calculator, AI) creates Arizalar here. */
    arizalar: Arizalar;
    /** Mijoz skoringi (Daraja; #18): `harakat(telegramId)` after any action that may change the Daraja. */
    skoring: Skoring;
    /** Ko'rishga yozilish (#11): `onDavomat` is the hook for dojim (#17) and the funnel (#20). */
    yozilishlar: Yozilishlar;
    /** Reveo CRM deal refresh queue (#32): the webhook kicks it, `reveo-refresh` is its fallback job. */
    reveoRefresh: DealRefresh;
  }
}

export function buildApp(deps: AppDeps, opts: { logger?: boolean } = {}) {
  const app = Fastify({
    logger: opts.logger
      ? { redact: ['req.headers.authorization', 'req.headers.cookie'] } // initData, the bot secret and admin sessions must not reach the logs
      : false,
  });

  const katalog = createKatalog({ db: deps.db, clock: deps.clock });
  const jobs = new Jobs((name, err) => app.log.error({ err, job: name }, 'job failed'));
  const skoring = createSkoring({ ...deps, log: app.log });
  const arizalar = createArizalar({ ...deps, log: app.log, skoring });
  jobs.register('ariza-legacy', async () => void (await foldLegacyArizalar(deps.db)));
  jobs.register('ariza-crm-retry', () => arizalar.retryDue());
  app.decorate('jobs', jobs);
  app.decorate('arizalar', arizalar);
  app.decorate('skoring', skoring);
  const yozilishlar = createYozilishlar({ ...deps, arizalar, log: app.log, skoring });
  // Attendance (keldi / kelmadi) is an action too: recompute (rules may use it later).
  yozilishlar.onDavomat((e) => skoring.harakat(e.mijozId).then(() => undefined));
  jobs.register('yozilish-crm', () => yozilishlar.syncCrm()); // after ariza-crm-retry: a move waits for its Ariza
  app.decorate('yozilishlar', yozilishlar);
  yozilishlar.onDavomat((e) => davomatHodisasi(deps.db, e)); // funnel «keldi» (#15/#20)
  jobs.register('hisobot', hisobotJob(deps)); // 19:30 daily, Monday weekly (#15)
  const dojim = createDojim({ ...deps, log: app.log });
  yozilishlar.onDavomat((e) => dojim.davomat(e));
  jobs.register('dojim', () => dojim.run());
  // Reveo CRM cache (#31): the full reconcile first (it refreshes the meta too), then meta, then the pull.
  const reveoSync = createReveoSync({ ...deps, log: app.log });
  jobs.register('reveo-reconcile', () => reveoSync.reconcile());
  jobs.register('reveo-meta', () => reveoSync.meta());
  jobs.register('reveo-pull', () => reveoSync.pull());
  const kalkulyator = createKalkulyator({ db: deps.db, clock: deps.clock, arizalar });
  const sevimlilar = createSevimlilar({ db: deps.db, katalog });
  const ulashish = createUlashish({ db: deps.db, katalog, miniAppLink: deps.config.miniAppLink });

  const reveoRefresh = createDealRefresh({ ...deps, log: app.log });
  jobs.register('reveo-refresh', () => reveoRefresh.run());
  app.decorate('reveoRefresh', reveoRefresh);
  app.addHook('onClose', () => reveoRefresh.idle()); // a background run must not outlive the pool

  const taklif = createTaklif({ db: deps.db, miniAppLink: deps.config.miniAppLink });
  const bitimTahrir = createBitimTahrir(deps);

  app.get('/health', async () => ({ ok: true }));
  app.register(
    (scope) =>
      reveoWebhookRoutes(scope, {
        db: deps.db,
        clock: deps.clock,
        webhookSecret: deps.config.reveo.webhookSecret,
        refresh: reveoRefresh,
      }),
    { prefix: '/webhooks' },
  );
  app.register((scope) => rasmRoutes(scope, deps), { prefix: '/api' });
  app.register((scope) => videoRoutes(scope, { mediaDir: deps.config.mediaDir }), { prefix: '/api' });
  app.register(
    async (scope) => {
      requireAdmin(scope, deps);
      scope.addHook('preHandler', onlyRol('administrator'));
      await adminRasmRoutes(scope, deps);
      await adminVideoRoutes(scope, { mediaDir: deps.config.mediaDir });
    },
    { prefix: '/admin/api' },
  );
  app.register((scope) => miniAppRoutes(scope, { ...deps, ulashish, taklif, skoring }), { prefix: '/api' });
  app.register((scope) => botInternalRoutes(scope, { ...deps, skoring }), { prefix: '/internal/bot' });
  app.register((scope) => adminAuthRoutes(scope, deps), { prefix: '/admin/api' });
  app.register((scope) => adminKatalogRoutes(scope, deps, katalog), { prefix: '/admin/api' });
  app.register(
    async (scope) => {
      requireAdmin(scope, deps); // both roles: yozilishlar are the Menejer's work too
      await adminYozilishRoutes(scope, { db: deps.db, clock: deps.clock, yozilishlar });
    },
    { prefix: '/admin/api' },
  );
  app.register(
    async (scope) => {
      requireAdmin(scope, deps); // both roles: Bitimlar are the Menejer's daily work (#34, #35)
      await adminBitimlarRoutes(scope, { db: deps.db, connected: deps.config.reveo.connected, tahrir: bitimTahrir });
    },
    { prefix: '/admin/api' },
  );
  app.register(
    async (scope) => {
      requireMiniAppUser(scope, { botToken: deps.config.botToken, clock: deps.clock });
      scope.addHook('preSerialization', katalogQiziqishHook(deps, katalog));
      await katalogRoutes(scope, katalog, deps);
    },
    { prefix: '/api/katalog' },
  );
  app.register(
    async (scope) => {
      requireMiniAppUser(scope, { botToken: deps.config.botToken, clock: deps.clock });
      await arizaRoutes(scope, { db: deps.db, clock: deps.clock, arizalar });
    },
    { prefix: '/api/arizalar' },
  );
  app.register(
    async (scope) => {
      requireMiniAppUser(scope, { botToken: deps.config.botToken, clock: deps.clock });
      await kvizRoutes(scope, { db: deps.db, clock: deps.clock, arizalar });
    },
    { prefix: '/api/kviz' },
  );
  app.register(
    async (scope) => {
      requireMiniAppUser(scope, { botToken: deps.config.botToken, clock: deps.clock });
      await sevimlilarRoutes(scope, { db: deps.db, clock: deps.clock, sevimlilar });
    },
    { prefix: '/api' },
  );
  app.register(
    async (scope) => {
      requireMiniAppUser(scope, { botToken: deps.config.botToken, clock: deps.clock });
      await kontentRoutes(scope, deps);
      await yozilishRoutes(scope, { db: deps.db, clock: deps.clock, yozilishlar, dojim });
    },
    { prefix: '/api' },
  );
  app.register(
    async (scope) => {
      requireAdmin(scope, deps);
      scope.addHook('preHandler', onlyRol('administrator'));
      await adminKontentRoutes(scope, deps);
    },
    { prefix: '/admin/api' },
  );
  app.register(
    async (scope) => {
      requireAiKey(scope, deps.config.aiApiKey);
      await katalogRoutes(scope, katalog, deps);
    },
    { prefix: '/ai/katalog' },
  );
  app.register(
    async (scope) => {
      requireAdmin(scope, deps);
      scope.addHook('preHandler', onlyRol('administrator'));
      await adminRassilkaRoutes(scope, deps);
      await adminKalkulyatorRoutes(scope, deps);
      await adminDojimRoutes(scope, deps);
      await adminTaklifRoutes(scope, taklif);
      await adminHisobotRoutes(scope, deps);
      await adminSkoringRoutes(scope, deps);
    },
    { prefix: '/admin/api' },
  );
  app.register(
    async (scope) => {
      requireAdmin(scope, deps);
      scope.addHook('preHandler', onlyRol('administrator'));
      await adminKvizRoutes(scope, deps, katalog);
    },
    { prefix: '/admin/api' },
  );
  app.register(
    async (scope) => {
      requireMiniAppUser(scope, { botToken: deps.config.botToken, clock: deps.clock });
      await kalkulyatorRoutes(scope, { ...deps, kalkulyator, skoring });
    },
    { prefix: '/api' },
  );

  return app;
}
