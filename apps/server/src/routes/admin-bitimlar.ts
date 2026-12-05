import type {
  AdminBitimKartaResponse,
  AdminBitimlarMetaResponse,
  AdminBitimlarResponse,
  AdminBitimXato,
} from '@yh/shared';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { BitimTahrir } from '../reveo/bitim-tahrir';
import {
  BadCursorError,
  BITIMLAR_MAX_PAGE,
  bitimKarta,
  bitimlarMeta,
  bitimMijozlari,
  bitimTarixi,
  listBitimlar,
  muharrirMeta,
} from '../reveo/bitimlar';

const Id = z.string().trim().min(1).max(100);
const Flag = z.enum(['0', '1']).transform((v) => v === '1');
const ListQuery = z.object({
  pipelineId: Id.optional(),
  stageId: Id.optional(),
  assigneeId: Id.optional(),
  botdan: Flag.optional(),
  kiruvchi: Flag.optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(BITIMLAR_MAX_PAGE).optional(),
  cursor: z.string().max(500).optional(),
});
const Params = z.object({ id: Id });

/**
 * Body of PATCH /bitimlar/:id. Shapes only: the values themselves (stage, field
 * values, lost reason, title, amount, currency) are Reveo CRM's to judge, so the
 * admin sees its error codes.
 */
const PatchBody = z
  .object({
    stageId: z.string().max(100).optional(),
    expectStageId: Id.optional(),
    lostReason: z.string().max(1000).optional(),
    fields: z.record(z.string().min(1).max(100), z.unknown()).optional(),
    assigneeId: Id.nullable().optional(),
    title: z.string().max(1000).optional(),
    amount: z.number().nullable().optional(),
    currency: z.string().max(10).optional(),
  })
  .strict();

/** PATCH /bitimlar/:id/contact. The limit of 10 phones and the phone format are Reveo CRM's (`bad_phones`, `bad_phone`). */
const KontaktBody = z
  .object({
    name: z.string().max(1000).nullable().optional(),
    phones: z.array(z.string().max(50)).max(50).optional(),
  })
  .strict();

/** POST /bitimlar/:id/tasks. Empty text, a bad time: Reveo CRM's `task_empty`, `bad_due_at`, … */
const VazifaBody = z
  .object({
    text: z.string().max(5000),
    dueAt: z.string().max(100),
    assigneeId: Id.nullable().optional(),
  })
  .strict();

/**
 * Admin «Bitimlar» (#34–#36; both roles): the Reveo CRM deals list and its
 * filter options read from the cache only; the card and its edits (deal,
 * contact, new task), written to Reveo CRM first. Mounted under /admin/api
 * inside a `requireAdmin` scope.
 */
export async function adminBitimlarRoutes(
  app: FastifyInstance,
  deps: { db: pg.Pool; connected: boolean; tahrir: BitimTahrir },
) {
  app.get('/bitimlar', async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'bad_request' });
    try {
      return (await listBitimlar(deps.db, q.data)) satisfies AdminBitimlarResponse;
    } catch (error) {
      if (error instanceof BadCursorError) return reply.code(400).send({ error: 'bad_request' });
      throw error;
    }
  });

  app.get('/bitimlar/meta', async () => (await bitimlarMeta(deps.db, deps.connected)) satisfies AdminBitimlarMetaResponse);

  app.get('/bitimlar/:id', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'bad_request' } satisfies AdminBitimXato);
    const bitim = await bitimKarta(deps.db, p.data.id);
    if (!bitim) return reply.code(404).send({ code: 'deal_not_found' } satisfies AdminBitimXato);
    const [mijozlar, meta, tarix] = await Promise.all([
      bitimMijozlari(deps.db, bitim.id, bitim.contact?.id ?? null),
      muharrirMeta(deps.db),
      bitimTarixi(deps.db, bitim.id),
    ]);
    return { bitim, mijozlar, meta, tarix } satisfies AdminBitimKartaResponse;
  });

  app.patch('/bitimlar/:id', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'bad_request' } satisfies AdminBitimXato);
    const body = PatchBody.safeParse(req.body ?? {});
    const natija = body.success
      ? await deps.tahrir.patch(req.admin.id, p.data.id, body.data)
      : await deps.tahrir.rad(req.admin.id, p.data.id, 'deal', req.body ?? null);
    return reply.code(natija.status).send(natija.body);
  });

  app.patch('/bitimlar/:id/contact', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'bad_request' } satisfies AdminBitimXato);
    const body = KontaktBody.safeParse(req.body ?? {});
    const natija = body.success
      ? await deps.tahrir.kontakt(req.admin.id, p.data.id, body.data)
      : await deps.tahrir.rad(req.admin.id, p.data.id, 'contact', req.body ?? null);
    return reply.code(natija.status).send(natija.body);
  });

  app.post('/bitimlar/:id/tasks', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'bad_request' } satisfies AdminBitimXato);
    const body = VazifaBody.safeParse(req.body ?? {});
    const natija = body.success
      ? await deps.tahrir.vazifa(req.admin.id, p.data.id, body.data)
      : await deps.tahrir.rad(req.admin.id, p.data.id, 'task', req.body ?? null);
    return reply.code(natija.status).send(natija.body);
  });
}
