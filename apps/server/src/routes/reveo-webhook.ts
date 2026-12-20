import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { Clock } from '../clock';
import type { DealRefresh } from '../reveo/deal-refresh';

/** A webhook whose `x-reveo-crm-timestamp` is further than this from now (either way) is refused. */
export const WEBHOOK_MAX_AGE_SEC = 300;

/**
 * Signature check of docs/reveo-crm-api.md «Webhook»: HMAC-SHA256 over
 * `<timestamp>.<rawBody>` → `sha256=<hex>`, compared in constant time; the
 * timestamp (unix seconds) must be within 5 minutes of the app clock.
 */
export function reveoSignatureOk(
  secret: string,
  timestamp: string | undefined,
  rawBody: Buffer,
  signature: string | undefined,
  now: Date,
): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  const ageSec = Math.abs(now.getTime() / 1000 - Number(timestamp));
  if (!Number.isFinite(ageSec) || ageSec > WEBHOOK_MAX_AGE_SEC) return false;
  const expected = Buffer.from(
    'sha256=' + createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex'),
  );
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

function header(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** `deal.id` of the body, if any (`ping` and some events have none). Nothing else of the body is used. */
function dealIdOf(rawBody: Buffer): string | null {
  try {
    const body: unknown = JSON.parse(rawBody.toString('utf8'));
    const deal = (body as { deal?: unknown } | null)?.deal;
    const id = (deal as { id?: unknown } | null | undefined)?.id;
    return typeof id === 'string' && id.length > 0 && id.length <= 100 ? id : null;
  } catch {
    return null;
  }
}

/**
 * `POST /webhooks/reveo-crm` (spec #26 «Webhook»). Every event is handled the
 * same (echoes of our own writes and `ping` too): the deal is queued for
 * `GET /deals/:id`, the answer is `200` right away, the queue runs in the
 * background.
 *
 *   no secret configured → 503; bad signature or stale timestamp → 401;
 *   delivery id seen before → 200 without work.
 *
 * Register in its own scope: the body is read raw (the signature is over the
 * exact bytes), which replaces the JSON parser of this scope only.
 */
export async function reveoWebhookRoutes(
  app: FastifyInstance,
  deps: { db: pg.Pool; clock: Clock; webhookSecret?: string; refresh: DealRefresh },
): Promise<void> {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.post('/reveo-crm', async (req, reply) => {
    const secret = deps.webhookSecret;
    if (!secret) return reply.code(503).send({ error: 'webhook_sozlanmagan' });

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const ok = reveoSignatureOk(
      secret,
      header(req.headers['x-reveo-crm-timestamp']),
      rawBody,
      header(req.headers['x-reveo-crm-signature']),
      deps.clock.now(),
    );
    if (!ok) return reply.code(401).send({ error: 'unauthorized' });

    const deliveryId = header(req.headers['x-reveo-crm-delivery']);
    const dealId = dealIdOf(rawBody);
    const client = await deps.db.connect();
    let queued = false;
    try {
      await client.query('BEGIN');
      // Without a delivery id there is nothing to dedupe on; a refresh is harmless to repeat.
      const fresh = deliveryId
        ? (
            await client.query(
              'INSERT INTO reveo_webhook_delivery (id, received_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
              [deliveryId, deps.clock.now()],
            )
          ).rowCount === 1
        : true;
      if (fresh && dealId) {
        await deps.refresh.enqueue(client, dealId);
        queued = true;
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    if (queued) deps.refresh.kick();
    return reply.code(200).send({ ok: true });
  });
}
