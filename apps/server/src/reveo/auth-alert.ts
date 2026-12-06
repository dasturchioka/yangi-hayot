import type pg from 'pg';
import type { Messenger } from '../adapters/messenger/messenger';
import { getSetting, setSetting } from '../settings/settings';

/**
 * «Reveo CRM kaliti ishlamayapti» (401 from Reveo CRM): the bot admins are told
 * once, whoever hit it first (Ariza delivery, admin-panel edit); the next
 * successful call clears the flag, so a later breakage is told again.
 */

/** Sends a text to every bot admin (settings `admins`). */
export async function toAdmins(deps: { db: pg.Pool; messenger: Messenger }, text: string): Promise<void> {
  for (const chatId of await getSetting(deps.db, 'admins')) await deps.messenger.send({ chatId, text });
}

/** Alerts the admins about a rejected key, unless they were alerted since the key last worked. `then`: what this means where it happened. */
export async function alertCrmAuth(deps: { db: pg.Pool; messenger: Messenger }, now: Date, then: string): Promise<void> {
  if (await getSetting(deps.db, 'crmAuthAlertedAt')) return;
  await setSetting(deps.db, 'crmAuthAlertedAt', now.toISOString(), now);
  await toAdmins(deps, `🔐 Reveo CRM kaliti ishlamayapti: REVEO_CRM_API_KEY ni tekshiring.\n${then}`);
}

/** Reveo CRM accepted the key again: the next 401 is alerted anew. */
export async function crmAuthWorks(db: pg.Pool, now: Date): Promise<void> {
  if (await getSetting(db, 'crmAuthAlertedAt')) await setSetting(db, 'crmAuthAlertedAt', null, now);
}
