import type { Migration } from './index';

/**
 * Switch-over to Reveo CRM (#33, spec #26 «O'tish migratsiyasi").
 *
 * Before this runs no Ariza has ever reached Reveo CRM: every CRM id in
 * `ariza` is either a fake one (the old in-memory CRM: `contact-N`,
 * `bitim-N`, `task-N`) or an old amoCRM number from the old bot import.
 *
 * - `ariza.crm_vazifasiz`: a late Ariza re-sent by this switch-over. Its lead
 *   comment starts with «Kechikkan Ariza, <sana>» and it gets no tasks.
 * - `ariza.crm_retry_from`: start of the 24-hour retry window (null = the
 *   Ariza's `created_at`). Re-queued Arizalar are older than a day, so their
 *   window starts when they are re-queued, not when they were created.
 *
 * The data part (`otishMalumotlari`) is exported so tests can run it on rows
 * they seed with their own "now".
 */
export const m0026_reveo_otish: Migration = {
  name: '0026_reveo_otish',
  sql: `
    ALTER TABLE ariza ADD COLUMN crm_vazifasiz boolean NOT NULL DEFAULT false;
    ALTER TABLE ariza ADD COLUMN crm_retry_from timestamptz;
    ${otishMalumotlari('now()')}
  `,
};

/**
 * Data part of the switch-over. `now` is an SQL expression (`now()` in the
 * migration). Order matters: the first steps read the old ids, the last one
 * clears them.
 *
 * 1. Booking changes (`yozilish_crm`) of Arizalar whose ids go are deleted:
 *    they were meant for the old CRM's Bitim.
 * 2. Re-send, as «vazifasiz»: Arizalar of the last 30 days, not from the old
 *    bot import (`legacy_ariza_id`, or `payload.legacy` when the legacy row is
 *    gone), that only the fake CRM got (`sent` without a `dl_` Bitim) or that
 *    were given up on (`failed`). The «qayta urinilmoqda» group message is
 *    not sent for them (`group_notified`): a failure after 24 hours still
 *    sends «qo'lda kiriting».
 * 3. Pending Arizalar go on with the normal delivery (tasks included), tried
 *    right away, with a fresh 24-hour window.
 * 4. Ids that are not Reveo CRM ids (`ct_`, `dl_`) are cleared; the task id
 *    and the lead answer go with the Bitim. `crm_status` is left as it is.
 */
export function otishMalumotlari(now: string): string {
  const reveoBitim = (col: string) => `left(${col}, 3) = 'dl_'`;
  const reveoContact = (col: string) => `left(${col}, 3) = 'ct_'`;
  return `
    DELETE FROM yozilish_crm o USING yozilish y, ariza a
     WHERE y.id = o.yozilish_id AND a.id = y.ariza_id
       AND (NOT ${reveoBitim('a.crm_bitim_id')} OR NOT ${reveoContact('a.crm_contact_id')});

    UPDATE ariza
       SET crm_status = 'pending', crm_vazifasiz = true, crm_retry_from = ${now}, crm_next_attempt_at = ${now},
           crm_last_error = NULL, crm_sent_at = NULL, crm_lead_status = NULL, crm_task_due_at = NULL,
           group_notified = true
     WHERE created_at >= ${now} - interval '30 days'
       AND legacy_ariza_id IS NULL
       AND (jsonb_typeof(payload) = 'object' AND payload ? 'legacy') IS NOT TRUE
       AND (crm_status = 'failed'
            OR (crm_status = 'sent' AND (crm_bitim_id IS NULL OR NOT ${reveoBitim('crm_bitim_id')})));

    UPDATE ariza SET crm_retry_from = ${now}, crm_next_attempt_at = ${now}
     WHERE crm_status = 'pending' AND NOT crm_vazifasiz;

    UPDATE ariza
       SET crm_contact_id  = CASE WHEN ${reveoContact('crm_contact_id')} THEN crm_contact_id END,
           crm_bitim_id    = CASE WHEN ${reveoBitim('crm_bitim_id')} THEN crm_bitim_id END,
           crm_task_id     = CASE WHEN ${reveoBitim('crm_bitim_id')} THEN crm_task_id END,
           crm_lead_status = CASE WHEN ${reveoBitim('crm_bitim_id')} THEN crm_lead_status END
     WHERE NOT ${reveoContact('crm_contact_id')}
        OR NOT ${reveoBitim('crm_bitim_id')}
        OR (crm_bitim_id IS NULL AND (crm_task_id IS NOT NULL OR crm_lead_status IS NOT NULL));
  `;
}
