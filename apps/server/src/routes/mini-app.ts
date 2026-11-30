import { EKRANLAR, LANGS, type MeResponse, type TaklifResponse, type UlashishResponse } from '@yh/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app';
import { requireMiniAppUser } from '../auth/mini-app-auth';
import { toTashkent } from '../clock';
import { ekranVaqti, miniAppKirdi } from '../hodisa/dashboard';
import { chooseLang, ensureMijoz } from '../mijoz/mijoz';
import { taklifVisit, type Taklif } from '../taklif/taklif';
import type { Skoring } from '../skoring/skoring';
import type { Ulashish } from '../ulashish/ulashish';

const Id = z.number().int().positive().max(2_147_483_647);
const TilBody = z.object({ lang: z.enum(LANGS) }).strict();
const EkranBody = z
  .object({
    ekran: z.enum(EKRANLAR),
    soniya: z.number().int().min(1).max(1800),
    loyihaId: Id.optional(),
    planirovkaId: Id.optional(),
    xonadonId: Id.optional(),
  })
  .strict();
const UlashishBody = z.union([z.object({ xonadonId: Id }).strict(), z.object({ planirovkaId: Id }).strict()]);

/** Mini App API: every route here requires valid initData. Mounted under /api. */
export async function miniAppRoutes(app: FastifyInstance, deps: AppDeps & { ulashish: Ulashish; taklif: Taklif; skoring: Skoring }) {
  requireMiniAppUser(app, { botToken: deps.config.botToken, clock: deps.clock });

  /**
   * Called once per Mini App launch: records the Mijoz and the Manba of this
   * launch's signed start parameter (`src_<nomi>` tag or «Ulashish» link) and
   * names the screen to open.
   */
  app.get('/me', async (req): Promise<MeResponse> => {
    const telegramId = String(req.telegramUser.id);
    const taklif = await taklifVisit(deps.db, req.startParam, telegramId);
    const visit = taklif
      ? { start: null, manba: taklif.manba, ulashishId: null }
      : await deps.ulashish.visit(req.startParam, telegramId);
    const m = await ensureMijoz(deps.db, req.telegramUser, deps.clock.now(), {
      manba: visit.manba,
      ulashishId: visit.ulashishId,
      taklifQilganId: taklif?.taklifQilganId,
    });
    await deps.skoring.kirish(m.telegramId); // a Mini App launch on a new day is a re-entry (UF-4)
    await miniAppKirdi(deps.db, m.telegramId, toTashkent(deps.clock.now()).date); // Dashboard: users per month
    return {
      mijoz: { telegramId: m.telegramId, name: m.name, lang: m.lang, ...(m.yashashShahri ? { yashashShahri: m.yashashShahri } : {}) },
      manba: { first: m.firstManba, last: m.lastManba },
      start: visit.start,
    };
  });

  /** Dashboard: how long a screen was visible (sent when the Mijoz leaves it or hides the app). */
  app.post('/ekran', async (req, reply) => {
    const body = EkranBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    await ekranVaqti(deps.db, { mijozId: String(req.telegramUser.id), ...body.data }, deps.clock.now());
    return reply.code(204).send();
  });

  /** Profil → «Til»: the Mijoz picks RU/UZ in the Mini App; the bot answers in it from now on too. */
  app.put('/me/til', async (req, reply) => {
    const body = TilBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'lang' });
    const m = await ensureMijoz(deps.db, req.telegramUser, deps.clock.now());
    await chooseLang(deps.db, m.telegramId, body.data.lang, deps.clock.now());
    return reply.code(204).send();
  });

  /** «Do'stingni taklif qil»: the Mijoz's personal bot link and how many friends came by it. */
  app.get('/taklif', async (req, reply): Promise<TaklifResponse | void> => {
    if (!deps.config.miniAppLink) return reply.code(503).send({ error: 'taklif_sozlanmagan' });
    const m = await ensureMijoz(deps.db, req.telegramUser, deps.clock.now());
    return deps.taklif.link(m.telegramId);
  });

  /** «Ulashish»: a link to send this Xonadon or Planirovka into a Telegram chat. */
  app.post('/ulashish', async (req, reply): Promise<UlashishResponse | void> => {
    const body = UlashishBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    if (!deps.config.miniAppLink) return reply.code(503).send({ error: 'ulashish_sozlanmagan' });
    const now = deps.clock.now();
    const m = await ensureMijoz(deps.db, req.telegramUser, now);
    const link = await deps.ulashish.create(m.telegramId, body.data, now);
    if (!link) return reply.code(404).send({ error: 'not_found' });
    return link;
  });
}
