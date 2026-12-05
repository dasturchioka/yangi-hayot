import type { Migration } from './index';

/**
 * Reveo CRM cache sync (#31, spec #26 «Kesh sxemasi», «Sinxronlash ishlari»).
 *
 * - Meta cache (`reveo_pipeline`, `reveo_stage`, `reveo_field`, `reveo_member`):
 *   replaced as a whole on every refresh (hourly and before each full reconcile).
 *   A stage is keyed by its pipeline too: Reveo has «shared» stages, and a
 *   repeated stage id must not break the refresh.
 * - `reveo_sync`: the single row with the sync jobs' state; every job decides
 *   whether it is due from it and `clock.now()`.
 *   - `last_pull_started_at`: start of the last successful 5-minute pull; the
 *     next pull asks for changes since this − 1 minute. Null until the first
 *     full reconcile succeeds (that one sets it).
 *   - `last_meta_at`: last successful meta refresh.
 *   - `last_reconcile_ok_at`: start of the last full reconcile that finished;
 *     null = never → the full load runs right away.
 *   - `reconcile_lease_until`: a reconcile is running until then (a second
 *     process skips it; a crashed run's lease simply expires).
 *   - `missing_field_ids`: REVEO_CRM_FIELD_* ids the last meta refresh did not
 *     find in Reveo CRM (also logged as a warning).
 */
export const m0024_reveo_sync: Migration = {
  name: '0024_reveo_sync',
  sql: `
    CREATE TABLE reveo_pipeline (
      id            text PRIMARY KEY,
      name          text NOT NULL,
      sort_order    integer NOT NULL,
      is_default    boolean NOT NULL DEFAULT false,
      lost_reasons  jsonb NOT NULL DEFAULT '[]'
    );

    CREATE TABLE reveo_stage (
      id           text NOT NULL,
      pipeline_id  text NOT NULL REFERENCES reveo_pipeline (id) ON DELETE CASCADE,
      name         text NOT NULL,
      kind         text NOT NULL CHECK (kind IN ('open', 'won', 'lost')),
      sort_order   integer NOT NULL,
      color        text,
      PRIMARY KEY (pipeline_id, id)
    );
    CREATE INDEX reveo_stage_id ON reveo_stage (id);

    CREATE TABLE reveo_field (
      id                  text PRIMARY KEY,
      name                text NOT NULL,
      type                text NOT NULL,
      options             jsonb,
      entity              text NOT NULL CHECK (entity IN ('deal', 'contact')),
      required_stage_ids  text[] NOT NULL DEFAULT '{}',
      group_name          text,
      -- the account's order (GET /fields answers in it)
      sort_order          integer NOT NULL
    );

    CREATE TABLE reveo_member (
      id      text PRIMARY KEY,
      name    text NOT NULL,
      email   text,
      role    text,
      active  boolean NOT NULL DEFAULT true
    );

    CREATE TABLE reveo_sync (
      id                     boolean PRIMARY KEY DEFAULT true CHECK (id),
      last_pull_started_at   timestamptz,
      last_meta_at           timestamptz,
      last_reconcile_ok_at   timestamptz,
      reconcile_lease_until  timestamptz,
      missing_field_ids      text[] NOT NULL DEFAULT '{}'
    );
    INSERT INTO reveo_sync DEFAULT VALUES;

    CREATE INDEX reveo_deal_synced ON reveo_deal (synced_at);
  `,
};
