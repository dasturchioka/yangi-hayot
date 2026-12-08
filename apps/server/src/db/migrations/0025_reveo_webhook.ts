import type { Migration } from './index';

/**
 * Reveo CRM webhook (#32, spec #26).
 *
 * - `reveo_webhook_delivery`: `x-reveo-crm-delivery` ids already accepted, so a
 *   redelivery is answered `200` without work. Rows older than 7 days go
 *   (Reveo stops redelivering after about an hour).
 * - `reveo_deal_refresh`: deals to re-read with `GET /deals/:id` (one row per
 *   deal, whatever the event). `due_at`: when to try next; `attempts`: failed
 *   tries since the last webhook (drives the backoff).
 */
export const m0025_reveo_webhook: Migration = {
  name: '0025_reveo_webhook',
  sql: `
    CREATE TABLE reveo_webhook_delivery (
      id           text PRIMARY KEY,
      received_at  timestamptz NOT NULL
    );
    CREATE INDEX reveo_webhook_delivery_received ON reveo_webhook_delivery (received_at);

    CREATE TABLE reveo_deal_refresh (
      deal_id   text PRIMARY KEY,
      due_at    timestamptz NOT NULL,
      attempts  integer NOT NULL DEFAULT 0
    );
    CREATE INDEX reveo_deal_refresh_due ON reveo_deal_refresh (due_at);
  `,
};
