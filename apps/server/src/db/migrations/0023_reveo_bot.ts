import type { Migration } from './index';

/**
 * Bot flow → Reveo CRM (#29, spec #26).
 *
 * - Cache of Reveo CRM deals and contacts (`reveo_deal`, `reveo_contact`):
 *   Reveo CRM is the truth, these hold its latest answer. Contact data is not
 *   copied into the deal row: deals join their contact by `contact_id`.
 *   `stage_kind` comes with the deal (`deal.stage.kind`), so skoring needs no
 *   stage table to find an open deal.
 * - `ariza.crm_lead_status`: what `POST /leads` answered (`created` / `joined`
 *   / `duplicate`); replaces `crm_bitim_created` (only a `created` deal gets
 *   its title changed when the booking moves).
 * - `ariza.crm_task_due_at`: the deadline the Ariza's task is sent with,
 *   stored before the first try: Reveo answers `existing` only for the same
 *   text and time, so a retry must send the same time.
 * - `yozilish_crm.task_due_at`: the same for a cancelled booking's call task.
 * - No notes any more (Reveo CRM takes a note only as a lead's comment):
 *   `ariza.crm_note_added` and `yozilish_crm.note_added` go.
 */
export const m0023_reveo_bot: Migration = {
  name: '0023_reveo_bot',
  sql: `
    CREATE TABLE reveo_contact (
      id          text PRIMARY KEY,
      name        text,
      phones      text[] NOT NULL DEFAULT '{}',
      emails      text[] NOT NULL DEFAULT '{}',
      -- null while the contact is known only from a deal (the deal answer has no contact times)
      created_at  timestamptz,
      updated_at  timestamptz,
      synced_at   timestamptz NOT NULL
    );

    CREATE TABLE reveo_deal (
      id           text PRIMARY KEY,
      pipeline_id  text NOT NULL,
      stage_id     text NOT NULL,
      stage_kind   text NOT NULL CHECK (stage_kind IN ('open', 'won', 'lost')),
      title        text NOT NULL,
      amount       numeric,
      currency     text,
      inbox        boolean NOT NULL DEFAULT false,
      source       text,
      lost_reason  text,
      contact_id   text,
      assignee_id  text,
      fields       jsonb NOT NULL DEFAULT '{}',
      tags         text[] NOT NULL DEFAULT '{}',
      created_at   timestamptz NOT NULL,
      updated_at   timestamptz NOT NULL,
      closed_at    timestamptz,
      synced_at    timestamptz NOT NULL
    );
    CREATE INDEX reveo_deal_pipeline_stage ON reveo_deal (pipeline_id, stage_id);
    CREATE INDEX reveo_deal_stage ON reveo_deal (stage_id);
    CREATE INDEX reveo_deal_assignee ON reveo_deal (assignee_id);
    CREATE INDEX reveo_deal_updated ON reveo_deal (updated_at DESC, id DESC);
    CREATE INDEX reveo_deal_contact ON reveo_deal (contact_id);
    CREATE INDEX reveo_deal_title ON reveo_deal (lower(title) text_pattern_ops);

    ALTER TABLE ariza ADD COLUMN crm_lead_status text CHECK (crm_lead_status IN ('created', 'joined', 'duplicate'));
    UPDATE ariza SET crm_lead_status = 'created' WHERE crm_bitim_created;
    ALTER TABLE ariza DROP COLUMN crm_bitim_created;
    ALTER TABLE ariza ADD COLUMN crm_task_due_at timestamptz;
    ALTER TABLE ariza DROP COLUMN crm_note_added;
    CREATE INDEX ariza_crm_bitim ON ariza (crm_bitim_id) WHERE crm_bitim_id IS NOT NULL;

    ALTER TABLE yozilish_crm ADD COLUMN task_due_at timestamptz;
    ALTER TABLE yozilish_crm DROP COLUMN note_added;
  `,
};
