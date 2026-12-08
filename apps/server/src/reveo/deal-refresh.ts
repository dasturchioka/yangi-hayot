import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { CrmAuthError, CrmUnavailableError, isReveoNotFound } from '../adapters/reveo/errors';
import type { ReveoCrm, ReveoDeal } from '../adapters/reveo/reveo-crm';
import type { Clock } from '../clock';
import { deleteDeal, upsertDeal } from './kesh';

/**
 * Deal refresh queue (`reveo_deal_refresh`): deals a webhook named, re-read
 * with `GET /deals/:id` and written to the cache. The webhook body is never
 * used for the cache (it names fields by name, the API by id).
 *
 * - The webhook kicks the queue right after answering; the `reveo-refresh`
 *   job runs it on every tick as the fallback (lost kick, restart, retries).
 * - 404 → the deal is gone from Reveo CRM: forgotten in the cache too.
 * - Reveo down, rate-limited (429) or the key rejected → stop; the rows stay
 *   due and a later run goes on.
 * - Any other error → the row is tried again later (REFRESH_BACKOFF_MS).
 * - Accepted delivery ids older than 7 days are dropped on each run.
 *
 * One run at a time per process: a run asked for while one is going joins it
 * and makes it go round once more.
 */
export interface DealRefresh {
  /** Queues a deal, due now (inside the webhook's transaction). */
  enqueue(db: pg.PoolClient, dealId: string): Promise<void>;
  /** Works off every due row; rejects only on a database error (the job reports it). */
  run(): Promise<void>;
  /** `run()` in the background (the webhook does not wait for Reveo CRM). */
  kick(): void;
  /** Resolves when no run is going (tests, shutdown). */
  idle(): Promise<void>;
}

/** Waits after the n-th failed try (n = 1, 2, …): 1, 2, 4, … minutes, at most an hour. */
export function refreshBackoffMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);
}

export const WEBHOOK_DELIVERY_KEEP_MS = 7 * 86_400_000;

const BATCH = 50;

export function createDealRefresh(deps: {
  db: pg.Pool;
  clock: Clock;
  reveo: ReveoCrm;
  log: FastifyBaseLogger;
}): DealRefresh {
  const { db, clock, reveo, log } = deps;
  let running: Promise<void> | null = null;
  let again = false;

  /** One pass over the due rows. Returns false if Reveo CRM is unreachable (stop for now). */
  async function pass(): Promise<boolean> {
    const now = clock.now();
    await db.query('DELETE FROM reveo_webhook_delivery WHERE received_at < $1', [
      new Date(now.getTime() - WEBHOOK_DELIVERY_KEEP_MS),
    ]);
    for (;;) {
      const { rows } = await db.query<{ deal_id: string; due_at: Date; attempts: number }>(
        `SELECT deal_id, due_at, attempts FROM reveo_deal_refresh
          WHERE due_at <= $1 ORDER BY due_at, deal_id LIMIT ${BATCH}`,
        [now],
      );
      if (rows.length === 0) return true;
      for (const row of rows) {
        // Only the row as read is done: a webhook that came meanwhile moved `due_at` and stays queued.
        const done = () =>
          db.query('DELETE FROM reveo_deal_refresh WHERE deal_id = $1 AND due_at = $2', [row.deal_id, row.due_at]);
        let deal: ReveoDeal;
        try {
          deal = await reveo.getDeal(row.deal_id);
        } catch (error) {
          if (isReveoNotFound(error)) {
            await deleteDeal(db, row.deal_id);
            await done();
            continue;
          }
          if (error instanceof CrmUnavailableError || error instanceof CrmAuthError) {
            log.warn({ err: error.message, dealId: row.deal_id }, 'Reveo CRM deal refresh stopped');
            return false;
          }
          // Reveo refused the read some other way: try this deal again later, go on with the rest.
          const attempts = row.attempts + 1;
          const err = error instanceof Error ? error.message : String(error);
          log.warn({ err, dealId: row.deal_id, attempts }, 'Reveo CRM deal refresh failed');
          await db.query('UPDATE reveo_deal_refresh SET attempts = $3, due_at = $4 WHERE deal_id = $1 AND due_at = $2', [
            row.deal_id,
            row.due_at,
            attempts,
            new Date(clock.now().getTime() + refreshBackoffMs(attempts)),
          ]);
          continue;
        }
        await upsertDeal(db, deal, clock.now());
        await done();
      }
    }
  }

  async function loop(): Promise<void> {
    do {
      again = false;
      if (!(await pass())) return;
    } while (again);
  }

  function run(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = loop().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    async enqueue(client, dealId) {
      // A new event starts the backoff over: the deal is read right away.
      await client.query(
        `INSERT INTO reveo_deal_refresh (deal_id, due_at, attempts) VALUES ($1, $2, 0)
         ON CONFLICT (deal_id) DO UPDATE SET due_at = EXCLUDED.due_at, attempts = 0`,
        [dealId, clock.now()],
      );
    },
    run,
    kick() {
      run().catch((err: unknown) => log.error({ err }, 'Reveo CRM deal refresh failed'));
    },
    async idle() {
      while (running) await running.catch(() => undefined);
    },
  };
}
