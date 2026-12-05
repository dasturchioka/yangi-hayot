import type { AdminBitimlarMetaResponse, AdminBitimlarResponse } from '@yh/shared';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { BadCursorError, BITIMLAR_MAX_PAGE, bitimlarMeta, listBitimlar } from '../reveo/bitimlar';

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

/**
 * Admin «Bitimlar» (#34, both roles): the Reveo CRM deals list and its filter
 * options, read from the cache only. Mounted under /admin/api inside a
 * `requireAdmin` scope.
 */
export async function adminBitimlarRoutes(app: FastifyInstance, deps: { db: pg.Pool; connected: boolean }) {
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
}
