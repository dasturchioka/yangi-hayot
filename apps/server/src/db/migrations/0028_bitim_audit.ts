import type { Migration } from './index';

/**
 * Admin-panel edits of Reveo CRM deals (#35, #36, spec #26 «Kesh sxemasi»).
 *
 * `bitim_audit`: every attempt to change a Bitim from the admin-panel, whether
 * Reveo CRM took it or not (Reveo CRM's own history shows only «API: <key>»).
 * - `action`: `deal` (PATCH /deals/:id), `contact` (PATCH /contacts/:id),
 *   `task` (POST /deals/:id/tasks).
 * - `request`: what was sent to Reveo CRM (the admin's body when it never got there).
 * - `result`: `ok`, or the error code the admin saw (`stage_mismatch`, `reveo_auth`, …).
 */
export const m0028_bitim_audit: Migration = {
  name: '0028_bitim_audit',
  sql: `
    CREATE TABLE bitim_audit (
      id          serial PRIMARY KEY,
      admin_id    integer REFERENCES admin_user(id) ON DELETE SET NULL,
      deal_id     text NOT NULL,
      action      text NOT NULL CHECK (action IN ('deal', 'contact', 'task')),
      request     jsonb NOT NULL,
      result      text NOT NULL,
      created_at  timestamptz NOT NULL
    );
    CREATE INDEX bitim_audit_deal ON bitim_audit (deal_id, created_at DESC, id DESC);
  `,
};
