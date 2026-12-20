import type pg from 'pg';
import type { ReveoContact, ReveoDeal, ReveoDealContact } from '../adapters/reveo/reveo-crm';

/**
 * Cache of Reveo CRM deals and contacts (`reveo_deal`, `reveo_contact`).
 * Reveo CRM is the truth: whatever it answered last is written as is, never
 * what we sent. Used by the Ariza delivery, skoring, sync, the webhook and
 * the admin-panel.
 */

/** Writes the deal and, when it has one, its contact (deal answers carry the contact without its times). */
export async function upsertDeal(db: pg.Pool | pg.PoolClient, deal: ReveoDeal, now: Date): Promise<void> {
  if (deal.contact) await upsertContact(db, deal.contact, now);
  await db.query(
    `INSERT INTO reveo_deal (id, pipeline_id, stage_id, stage_kind, title, amount, currency, inbox, source, lost_reason,
                             contact_id, assignee_id, fields, tags, created_at, updated_at, closed_at, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     ON CONFLICT (id) DO UPDATE SET
       pipeline_id = EXCLUDED.pipeline_id, stage_id = EXCLUDED.stage_id, stage_kind = EXCLUDED.stage_kind,
       title = EXCLUDED.title, amount = EXCLUDED.amount, currency = EXCLUDED.currency, inbox = EXCLUDED.inbox,
       source = EXCLUDED.source, lost_reason = EXCLUDED.lost_reason, contact_id = EXCLUDED.contact_id,
       assignee_id = EXCLUDED.assignee_id, fields = EXCLUDED.fields, tags = EXCLUDED.tags,
       created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, closed_at = EXCLUDED.closed_at,
       synced_at = EXCLUDED.synced_at`,
    [
      deal.id,
      deal.pipelineId,
      deal.stage.id,
      deal.stage.kind,
      deal.title,
      deal.amount,
      deal.currency,
      deal.inbox,
      deal.source,
      deal.lostReason,
      deal.contact?.id ?? null,
      deal.assignee?.id ?? null,
      JSON.stringify(deal.fields ?? {}),
      deal.tags ?? [],
      deal.createdAt,
      deal.updatedAt,
      deal.closedAt,
      now,
    ],
  );
}

/**
 * Writes a contact. A full contact (`GET /contacts`, `PATCH /contacts/:id`)
 * brings its times; one embedded in a deal does not, and keeps the stored ones.
 */
export async function upsertContact(
  db: pg.Pool | pg.PoolClient,
  contact: ReveoContact | ReveoDealContact,
  now: Date,
): Promise<void> {
  const times = 'updatedAt' in contact ? contact : null;
  await db.query(
    `INSERT INTO reveo_contact (id, name, phones, emails, created_at, updated_at, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name, phones = EXCLUDED.phones, emails = EXCLUDED.emails,
       created_at = COALESCE(EXCLUDED.created_at, reveo_contact.created_at),
       updated_at = COALESCE(EXCLUDED.updated_at, reveo_contact.updated_at),
       synced_at = EXCLUDED.synced_at`,
    [
      contact.id,
      contact.name,
      contact.phones ?? [],
      contact.emails ?? [],
      times?.createdAt ?? null,
      times?.updatedAt ?? null,
      now,
    ],
  );
}

/** Forgets a deal Reveo CRM no longer has (404) or no longer lists. */
export async function deleteDeal(db: pg.Pool | pg.PoolClient, id: string): Promise<void> {
  await db.query('DELETE FROM reveo_deal WHERE id = $1', [id]);
}
