import type pg from 'pg';
import { CrmAuthError, CrmUnavailableError } from '../adapters/reveo/errors';
import type { ReveoCrm, ReveoPage, ReveoPipeline } from '../adapters/reveo/reveo-crm';
import { addDays, tashkentInstant, toTashkent, type Clock } from '../clock';
import type { ReveoSettings } from '../config';
import { upsertContact, upsertDeal } from './kesh';

/**
 * Keeps the Reveo CRM cache fresh (spec #26 «Sinxronlash ishlari»,
 * docs/reveo-crm-api.md «Keshni yangilab turish»). Three jobs on the app's
 * `Jobs` runner; each decides from `reveo_sync` and `clock.now()` whether it
 * is due, so ticks and restarts never repeat work:
 *
 * - `reveo-reconcile`: every night at 03:00 Tashkent, and right away while no
 *   full reconcile has ever succeeded (the first connection = the full load).
 *   Meta first, then every pipeline's deals page by page; only when all of
 *   them are in, deals not seen this time are dropped from the cache.
 * - `reveo-meta`: hourly; pipelines, fields and members replaced as a whole.
 * - `reveo-pull`: every 5 minutes; deals and contacts changed since the last
 *   pull's start − 1 minute.
 *
 * Reveo CRM down, rate-limiting (429) or refusing the key: the job stops
 * quietly and its stamp is not moved, so the next tick does it again.
 */
export const REVEO_PULL_EVERY_MS = 5 * 60_000;
/** Overlap of consecutive pulls: what changed while the last one was paging is not lost. */
export const REVEO_PULL_OVERLAP_MS = 60_000;
export const REVEO_META_EVERY_MS = 60 * 60_000;
/** Nightly full reconcile, Tashkent time. */
export const REVEO_RECONCILE_AT = '03:00';
/** How long a running reconcile holds its lease (a crashed one frees it after this). */
const RECONCILE_LEASE_MS = 60 * 60_000;
const PAGE = 100;

/** Env names of the field ids the Ariza flow writes (for the missing-field warning). */
const FIELD_ENV: Record<keyof ReveoSettings['fields'], string> = {
  daraja: 'REVEO_CRM_FIELD_DARAJA',
  arizaTuri: 'REVEO_CRM_FIELD_ARIZA_TURI',
  manba: 'REVEO_CRM_FIELD_MANBA',
  telegram: 'REVEO_CRM_FIELD_TELEGRAM',
};

export interface ReveoSyncDeps {
  db: pg.Pool;
  clock: Clock;
  reveo: ReveoCrm;
  config: { reveo: ReveoSettings };
  log?: { warn(obj: object, msg: string): void; info?(obj: object, msg: string): void };
}

export interface ReveoSync {
  /** Job `reveo-reconcile`. */
  reconcile(): Promise<void>;
  /** Job `reveo-meta`. */
  meta(): Promise<void>;
  /** Job `reveo-pull`. */
  pull(): Promise<void>;
}

interface SyncRow {
  last_pull_started_at: Date | null;
  last_meta_at: Date | null;
  last_reconcile_ok_at: Date | null;
}

export function createReveoSync(deps: ReveoSyncDeps): ReveoSync {
  const { db, clock, reveo } = deps;

  async function state(): Promise<SyncRow> {
    const r = await db.query<SyncRow>(
      'SELECT last_pull_started_at, last_meta_at, last_reconcile_ok_at FROM reveo_sync',
    );
    return r.rows[0]!;
  }

  /** Reveo CRM unavailable / 429 / key refused: stop until the next tick; anything else is a real failure. */
  async function quietly(job: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      if (!(err instanceof CrmUnavailableError || err instanceof CrmAuthError)) throw err;
      deps.log?.warn({ job, err: `${err.name}: ${err.message}` }, 'Reveo CRM sync stopped until the next tick');
    }
  }

  /** Fetches the meta, replaces the meta tables in one transaction and checks the env field ids. */
  async function refreshMeta(now: Date): Promise<ReveoPipeline[]> {
    const pipelines = await reveo.getPipelines();
    const fields = await reveo.getFields();
    const members = await reveo.getMembers();

    const known = new Set(fields.map((f) => f.id));
    const missing = (Object.entries(deps.config.reveo.fields) as Array<[keyof ReveoSettings['fields'], string | undefined]>)
      .filter((e): e is [keyof ReveoSettings['fields'], string] => e[1] !== undefined && !known.has(e[1]));

    await tx(async (c) => {
      await c.query('DELETE FROM reveo_stage');
      await c.query('DELETE FROM reveo_pipeline');
      await c.query('DELETE FROM reveo_field');
      await c.query('DELETE FROM reveo_member');
      for (const p of pipelines) {
        await c.query(
          `INSERT INTO reveo_pipeline (id, name, sort_order, is_default, lost_reasons) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO NOTHING`,
          [p.id, p.name, p.sortOrder, p.isDefault, JSON.stringify(p.lostReasons ?? [])],
        );
        for (const s of p.stages) {
          await c.query(
            `INSERT INTO reveo_stage (id, pipeline_id, name, kind, sort_order, color) VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (pipeline_id, id) DO NOTHING`,
            [s.id, p.id, s.name, s.kind, s.sortOrder, s.color],
          );
        }
      }
      for (const [i, f] of fields.entries()) {
        await c.query(
          `INSERT INTO reveo_field (id, name, type, options, entity, required_stage_ids, group_name, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
          [f.id, f.name, f.type, f.options === null ? null : JSON.stringify(f.options), f.entity, f.requiredStageIds ?? [], f.groupName, i],
        );
      }
      for (const m of members) {
        await c.query(
          `INSERT INTO reveo_member (id, name, email, role, active) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
          [m.id, m.name, m.email, m.role, m.active],
        );
      }
      await c.query('UPDATE reveo_sync SET last_meta_at = $1, missing_field_ids = $2', [now, missing.map(([, id]) => id)]);
    });

    for (const [key, id] of missing) {
      deps.log?.warn({ env: FIELD_ENV[key], fieldId: id }, 'Reveo CRM has no field with this id: check the env');
    }
    return pipelines;
  }

  /** Runs `fn` in one transaction (a page of upserts is one commit, not hundreds). */
  async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
  }

  /** Calls `fetch` with each page's cursor until `nextCursor` is null, handing every page to `each`. */
  async function allPages<T>(
    fetch: (cursor: string | undefined) => Promise<ReveoPage<T>>,
    each: (items: T[]) => Promise<void>,
  ): Promise<void> {
    let cursor: string | undefined;
    do {
      const page = await fetch(cursor);
      await each(page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
  }

  /** The latest 03:00 Tashkent at or before `now`. */
  function lastNightly(now: Date): Date {
    const today = toTashkent(now).date;
    const at = tashkentInstant(today, REVEO_RECONCILE_AT);
    return at.getTime() <= now.getTime() ? at : tashkentInstant(addDays(today, -1), REVEO_RECONCILE_AT);
  }

  async function reconcile(): Promise<void> {
    const start = clock.now();
    const s = await state();
    if (s.last_reconcile_ok_at && s.last_reconcile_ok_at.getTime() >= lastNightly(start).getTime()) return;

    const leaseUntil = new Date(start.getTime() + RECONCILE_LEASE_MS);
    const lease = await db.query(
      `UPDATE reveo_sync SET reconcile_lease_until = $2
        WHERE reconcile_lease_until IS NULL OR reconcile_lease_until <= $1`,
      [start, leaseUntil],
    );
    if (lease.rowCount === 0) return; // another process is reconciling

    try {
      await quietly('reveo-reconcile', async () => {
        const pipelines = await refreshMeta(start);
        // Every deal seen now is written with synced_at = start; what is older afterwards was not seen.
        for (const p of pipelines) {
          await allPages(
            (cursor) => reveo.listDeals({ pipelineId: p.id, limit: PAGE, cursor }),
            (deals) =>
              tx(async (c) => {
                for (const d of deals) await upsertDeal(c, d, start);
              }),
          );
        }
        // Every page of every pipeline is in: only now forget what Reveo CRM no longer lists.
        // A deal written meanwhile (Ariza, webhook) has synced_at ≥ start and stays.
        const removed = await tx(async (c) => {
          const gone = await c.query('DELETE FROM reveo_deal WHERE synced_at < $1', [start]);
          await c.query(
            `UPDATE reveo_sync SET last_reconcile_ok_at = $1,
                    last_pull_started_at = COALESCE(last_pull_started_at, $1)`,
            [start],
          );
          return gone.rowCount;
        });
        deps.log?.info?.({ removed }, 'Reveo CRM full reconcile done');
      });
    } finally {
      await db.query('UPDATE reveo_sync SET reconcile_lease_until = NULL WHERE reconcile_lease_until = $1', [leaseUntil]);
    }
  }

  async function meta(): Promise<void> {
    const now = clock.now();
    const s = await state();
    if (s.last_meta_at && now.getTime() - s.last_meta_at.getTime() < REVEO_META_EVERY_MS) return;
    await quietly('reveo-meta', async () => void (await refreshMeta(now)));
  }

  async function pull(): Promise<void> {
    const start = clock.now();
    const s = await state();
    // Before the first full reconcile there is nothing to pull from: the full load brings everything.
    if (!s.last_pull_started_at) return;
    if (start.getTime() - s.last_pull_started_at.getTime() < REVEO_PULL_EVERY_MS) return;
    const updatedSince = new Date(s.last_pull_started_at.getTime() - REVEO_PULL_OVERLAP_MS).toISOString();

    await quietly('reveo-pull', async () => {
      await allPages(
        (cursor) => reveo.listDeals({ updatedSince, limit: PAGE, cursor }),
        (deals) =>
          tx(async (c) => {
            for (const d of deals) await upsertDeal(c, d, start);
          }),
      );
      // After the deals: a contact's own answer is newer than the copy embedded in a deal.
      await allPages(
        (cursor) => reveo.listContacts({ updatedSince, limit: PAGE, cursor }),
        (contacts) =>
          tx(async (c) => {
            for (const x of contacts) await upsertContact(c, x, start);
          }),
      );
      await db.query('UPDATE reveo_sync SET last_pull_started_at = $1', [start]);
    });
  }

  return { reconcile, meta, pull };
}
