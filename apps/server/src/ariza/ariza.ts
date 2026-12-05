import type { ArizaDto, ArizaTuri, Shahar, XonadonHolati } from '@yh/shared';
import type pg from 'pg';
import type { Messenger } from '../adapters/messenger/messenger';
import { CrmAuthError } from '../adapters/reveo/errors';
import type { ReveoCrm, ReveoDeal, ReveoLead, ReveoLeadResult } from '../adapters/reveo/reveo-crm';
import { toTashkent, type Clock } from '../clock';
import type { ReveoSettings } from '../config';
import { arizaHodisasi } from '../hodisa/hodisa';
import { SHARED_MANBA } from '../mijoz/manba';
import { recordShaharQiziqish } from '../mijoz/shahar-qiziqish';
import { getSetting, setSetting } from '../settings/settings';
import { upsertDeal } from '../reveo/kesh';
import { issiqMuddat, issiqVazifaniOl, issiqVazifaniQaytar, mijozDarajasi } from '../skoring/skoring';
import { taklifQilganLines } from '../taklif/taklif';
import { knownPhone } from './legacy';
import { arizaNote, type ArizaKontekst } from './note';
import { ARIZA_TURI, TASK_TEXT } from './turlar';
import { addWorkingMinutes } from './working-hours';

/**
 * One Ariza to create. Every entry point (form, quiz, booking, calculator,
 * AI, «Menejer kerak») builds one of these and calls `Arizalar.create`.
 */
export interface NewAriza {
  tur: ArizaTuri;
  /** The Mijoz must already exist (`ensureMijoz`). */
  telegramId: string;
  name: string;
  /** Already normalized `+998XXXXXXXXX` (see `normalizePhone`), if the Mijoz gave one. */
  phone?: string | null;
  loyihaId?: number | null;
  /** Its Loyiha and Blok are taken from it; `loyihaId` may be omitted. */
  planirovkaId?: number | null;
  /** The Xonadon the Ariza is about (#25): its Planirovka, Blok and Loyiha are implied; a given planirovkaId / loyihaId must match. */
  xonadonId?: number | null;
  /** Manba of this Ariza when it is not the Mijoz's last Manba (e.g. «mijoz ulashdi»). */
  manba?: string;
  /** Type-specific lines for the CRM note (quiz answers, calculation, booking date, AI summary…). */
  izoh?: string[];
  /** Task deadline. Default: `crmTaskDue` working minutes from now. Booking passes the visit time. */
  taskDueAt?: Date;
  /** Raw data kept with the Ariza (for reports); not sent to the CRM. */
  payload?: unknown;
  /** Title of the lead, i.e. of the Bitim if one is created (booking: «Ko'rish: …»). Default: «<ism> — <loyiha>». */
  bitimNomi?: string;
}

export interface CreatedAriza {
  id: number;
  /** True when this was a repeat of an Ariza sent moments ago: nothing new was created. */
  duplicate: boolean;
}

/** Unknown or not visible Loyiha / Planirovka / Xonadon, or ones that do not belong together. */
export class ArizaKontekstError extends Error {
  override name = 'ArizaKontekstError';
}

/** Too many Arizalar from one Mijoz (spam protection). */
export class ArizaRateLimitError extends Error {
  override name = 'ArizaRateLimitError';
}

/** Retry policy when the CRM is down (8-bo'lim, 4-qoida). */
export const CRM_RETRY_EVERY_MS = 5 * 60_000;
export const CRM_RETRY_FOR_MS = 24 * 3_600_000;

/** Spam protection: at most this many Arizalar per Mijoz per hour… */
export const ARIZA_LIMIT_PER_HOUR = 5;
/** …and the same Ariza repeated within this window is the same Ariza (double tap, resend). */
export const ARIZA_REPEAT_WINDOW_MS = 10 * 60_000;

export interface ArizaDeps {
  db: pg.Pool;
  clock: Clock;
  reveo: ReveoCrm;
  config: { reveo: ReveoSettings };
  messenger: Messenger;
  log?: { warn(obj: object, msg: string): void; error(obj: object, msg: string): void };
  /**
   * Mijoz skoringi (Daraja; #18): recomputes the Mijoz's Daraja after the Ariza is
   * stored; the delivery then writes it into the Bitim's Daraja field (issiq → 5-minute call).
   */
  skoring?: { arizaOldidan(telegramId: string): Promise<void> };
}

export interface Arizalar {
  /**
   * Stores the Ariza, then delivers it to the CRM. A CRM failure is not an
   * error for the caller: the Ariza is queued for retries and the managers
   * group is told. Throws ArizaKontekstError / ArizaRateLimitError.
   */
  create(input: NewAriza): Promise<CreatedAriza>;
  /** The Mijoz's own Arizalar, newest first. */
  ofMijoz(telegramId: string): Promise<ArizaDto[]>;
  /** Reveo CRM state of an Ariza (a moved / cancelled booking needs its Bitim). */
  crmIds(id: number): Promise<{
    /** The Bitim (`dl_…`) the lead went to; null until `POST /leads` answered. */
    bitimId: string | null;
    /** `created`: this Ariza opened the Bitim (only then a moved booking renames it). */
    leadStatus: ReveoLeadResult['status'] | null;
    status: 'pending' | 'sent' | 'failed';
  } | null>;
  /**
   * A moved booking: the task deadline and the lead title used by a delivery
   * that has not happened yet. A delivered booking gets a new task from the caller.
   */
  setTaskDue(id: number, dueAt: Date, bitimNomi?: string): Promise<void>;
  /** Job: retries every Ariza whose next attempt is due. */
  retryDue(): Promise<void>;
}

interface Row {
  id: number;
  mijoz_id: string;
  tur: ArizaTuri;
  name: string;
  phone: string | null;
  lang: string;
  first_manba: string;
  manba: string;
  kontekst: ArizaKontekst | null;
  izoh: string[];
  task_due_at: Date | null;
  crm_bitim_nomi: string | null;
  created_at: Date;
  crm_contact_id: string | null;
  crm_bitim_id: string | null;
  crm_lead_status: ReveoLeadResult['status'] | null;
  crm_task_id: string | null;
  crm_task_due_at: Date | null;
  /** Re-sent late by the switch-over to Reveo CRM (#33): «Kechikkan Ariza» comment, no tasks. */
  crm_vazifasiz: boolean;
  /** Start of the 24-hour retry window; null = `created_at`. */
  crm_retry_from: Date | null;
  group_notified: boolean;
  username: string | null;
}

export function createArizalar(deps: ArizaDeps): Arizalar {
  const { db, clock, reveo, messenger } = deps;
  const settings = deps.config.reveo;
  const lock = keyedMutex();

  async function create(input: NewAriza): Promise<CreatedAriza> {
    return lock(input.telegramId, async () => {
      const now = clock.now();
      const mijoz = await db.query<{ lang: string; first_source: string; last_source: string }>(
        'SELECT lang, first_source, last_source FROM mijoz WHERE telegram_id = $1',
        [input.telegramId],
      );
      const m = mijoz.rows[0];
      if (!m) throw new Error(`Ariza for unknown Mijoz ${input.telegramId}`);
      const kontekst = await loadKontekst(db, input.loyihaId ?? null, input.planirovkaId ?? null, input.xonadonId ?? null);
      const manba = input.manba ?? m.last_source;
      const izoh = [
        ...(manba === SHARED_MANBA ? await sharerLines(db, input.telegramId) : []),
        // #19: the inviter stays on every Ariza of an invited Mijoz, whatever the later Manba.
        ...(await taklifQilganLines(db, input.telegramId)),
        ...(input.izoh ?? []),
      ];
      const phone = input.phone ?? (await knownPhone(db, input.telegramId));

      const repeat = await db.query<{ id: number }>(
        `SELECT id FROM ariza
          WHERE mijoz_id = $1 AND tur = $2 AND created_at > $3
            AND loyiha_id IS NOT DISTINCT FROM $4 AND planirovka_id IS NOT DISTINCT FROM $5
            AND phone IS NOT DISTINCT FROM $6 AND izoh = $7 AND xonadon_id IS NOT DISTINCT FROM $8
          ORDER BY id DESC LIMIT 1`,
        [
          input.telegramId,
          input.tur,
          new Date(now.getTime() - ARIZA_REPEAT_WINDOW_MS),
          kontekst?.loyiha.id ?? null,
          kontekst?.planirovka?.id ?? null,
          phone,
          izoh,
          kontekst?.xonadon?.id ?? null,
        ],
      );
      if (repeat.rows[0]) return { id: repeat.rows[0].id, duplicate: true };

      const recent = await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM ariza WHERE mijoz_id = $1 AND created_at > $2',
        [input.telegramId, new Date(now.getTime() - 3_600_000)],
      );
      if (recent.rows[0]!.n >= ARIZA_LIMIT_PER_HOUR) throw new ArizaRateLimitError('too many Arizalar');

      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO ariza (mijoz_id, tur, name, phone, lang, first_manba, manba, loyiha_id, planirovka_id,
                            kontekst, izoh, task_due_at, payload, created_at, crm_next_attempt_at, crm_bitim_nomi,
                            xonadon_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING id`,
        [
          input.telegramId,
          input.tur,
          input.name,
          phone,
          m.lang,
          m.first_source,
          manba,
          kontekst?.loyiha.id ?? null,
          kontekst?.planirovka?.id ?? null,
          kontekst ? JSON.stringify(kontekst) : null,
          izoh,
          input.taskDueAt ?? null,
          input.payload === undefined ? null : JSON.stringify(input.payload),
          now,
          // A lease: if the process dies before the attempt below, the retry job picks it up.
          new Date(now.getTime() + CRM_RETRY_EVERY_MS),
          input.bitimNomi ?? null,
          kontekst?.xonadon?.id ?? null,
        ],
      );
      if (phone) await db.query('UPDATE mijoz SET phone = $2 WHERE telegram_id = $1', [input.telegramId, phone]);
      const id = rows[0]!.id;
      await arizaHodisasi(db, id); // analytics (#15)
      if (kontekst) await arizaShaharQiziqish(db, input.telegramId, kontekst.loyiha.id, now); // Rassilka audience (#14)
      await deps.skoring?.arizaOldidan(input.telegramId);
      await deliver(id);
      return { id, duplicate: false };
    });
  }

  /**
   * One delivery attempt. Steps already done (stored IDs) are not repeated, and
   * each step is safe to repeat: the lead's `externalId` answers `duplicate`,
   * a task with the same text and time answers `existing`.
   */
  async function deliver(id: number): Promise<void> {
    const row = await loadRow(id);
    if (!row) return;
    try {
      // Daraja (#18) is the Mijoz's current one, not the one at creation: a retry never brings back an old one.
      const daraja = await mijozDarajasi(db, row.mijoz_id);

      let bitimId = row.crm_bitim_id;
      if (!bitimId) {
        const lead = await reveo.createLead(leadOf(row, daraja));
        bitimId = lead.id;
        await db.query('UPDATE ariza SET crm_bitim_id = $2, crm_lead_status = $3 WHERE id = $1', [id, lead.id, lead.status]);
      }

      const deal = await reveo.getDeal(bitimId);
      await upsertDeal(db, deal, clock.now());
      if (deal.contact && deal.contact.id !== row.crm_contact_id) {
        await db.query('UPDATE ariza SET crm_contact_id = $2 WHERE id = $1', [id, deal.contact.id]);
      }
      await darajaniYoz(deal, daraja);

      const turi = ARIZA_TURI[row.tur];
      const kim = [row.name, row.phone].filter(Boolean).join(', ');
      // A late Ariza (#33) only brings its comment: its call is long overdue.
      if (!row.crm_task_id && !row.crm_vazifasiz) {
        let dueAt = row.task_due_at ?? row.crm_task_due_at;
        if (!dueAt) {
          // An issiq Mijoz is called within 5 minutes (setting), and that call is the issiq task.
          const issiqCall = daraja === 'issiq' && turi.task === 'call';
          if (issiqCall) await issiqVazifaniOl(db, row.mijoz_id);
          dueAt = issiqCall ? await issiqMuddat(db, clock.now()) : await defaultDueAt();
          // Stored before the call: a retry sends the same time, so Reveo CRM answers `existing`.
          await db.query('UPDATE ariza SET crm_task_due_at = $2 WHERE id = $1', [id, dueAt]);
        }
        const task = await reveo.createTask(bitimId, {
          text: `${TASK_TEXT[turi.task]}: ${turi.nomi} — ${kim}`,
          dueAt: dueAt.toISOString(),
          ...(turi.task === 'meeting' && settings.taskTypeMeeting ? { type: settings.taskTypeMeeting } : {}),
          ref: `ariza-${id}`,
        });
        await db.query('UPDATE ariza SET crm_task_id = $2 WHERE id = $1', [id, task.id]);
      }
      if (!row.crm_vazifasiz && daraja === 'issiq' && (await issiqVazifaniOl(db, row.mijoz_id))) {
        // Became issiq with a booking / «Menejer kerak»: their own task is not a 5-minute call.
        try {
          await reveo.createTask(bitimId, {
            text: `${TASK_TEXT.call}: Issiq Mijoz — ${kim}`,
            dueAt: (await issiqMuddat(db, clock.now())).toISOString(),
            ref: `ariza-${id}`,
          });
        } catch (error) {
          await issiqVazifaniQaytar(db, row.mijoz_id);
          throw error;
        }
      }

      await db.query(
        `UPDATE ariza SET crm_status = 'sent', crm_sent_at = $2, crm_next_attempt_at = NULL,
                          crm_attempts = crm_attempts + 1, crm_last_error = NULL
          WHERE id = $1`,
        [id, clock.now()],
      );
      if (await getSetting(db, 'crmAuthAlertedAt')) await setSetting(db, 'crmAuthAlertedAt', null, clock.now());
    } catch (error) {
      await onFailure(row, error);
    }
  }

  /**
   * `POST /leads` of the Ariza. Fields only by the ids that are set
   * (REVEO_CRM_FIELD_*); a phone-less Ariza goes without a phone.
   */
  function leadOf(row: Row, daraja: string | null): ReveoLead {
    const ids = settings.fields;
    const fields: Record<string, unknown> = {};
    if (ids.daraja && daraja) fields[ids.daraja] = daraja;
    if (ids.arizaTuri) fields[ids.arizaTuri] = ARIZA_TURI[row.tur].nomi;
    if (ids.manba) fields[ids.manba] = row.manba;
    if (ids.telegram) fields[ids.telegram] = telegramMatni(row);
    return {
      name: row.name,
      ...(row.phone ? { phone: row.phone } : {}),
      title: row.crm_bitim_nomi ?? bitimName(row),
      comment: izohOf(row),
      ...(settings.pipelineId ? { pipelineId: settings.pipelineId } : {}),
      externalId: `ariza-${row.id}`,
      utm: { source: row.manba },
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
    };
  }

  /**
   * A lead that joined an open Bitim does not change its fields: the Mijoz's
   * current Daraja is written into that Bitim here (also when it changed between retries).
   */
  async function darajaniYoz(deal: ReveoDeal, daraja: string | null): Promise<void> {
    const fieldId = settings.fields.daraja;
    if (!fieldId || !daraja || deal.stage.kind !== 'open' || deal.fields[fieldId] === daraja) return;
    await upsertDeal(db, await reveo.patchDeal(deal.id, { fields: { [fieldId]: daraja } }), clock.now());
  }

  async function onFailure(row: Row, error: unknown): Promise<void> {
    const now = clock.now();
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    deps.log?.warn({ arizaId: row.id, err: message }, 'Ariza not delivered to CRM');
    const giveUp = now.getTime() - (row.crm_retry_from ?? row.created_at).getTime() >= CRM_RETRY_FOR_MS;
    await db.query(
      `UPDATE ariza SET crm_attempts = crm_attempts + 1, crm_last_error = $2,
                        crm_status = $3, crm_next_attempt_at = $4
        WHERE id = $1`,
      [row.id, message, giveUp ? 'failed' : 'pending', giveUp ? null : new Date(now.getTime() + CRM_RETRY_EVERY_MS)],
    );

    if (error instanceof CrmAuthError && !(await getSetting(db, 'crmAuthAlertedAt'))) {
      await setSetting(db, 'crmAuthAlertedAt', now.toISOString(), now);
      await toAdmins(
        '🔐 Reveo CRM kaliti ishlamayapti: REVEO_CRM_API_KEY ni tekshiring.\n' +
          'Arizalar bazada saqlanmoqda va 24 soat davomida qayta yuboriladi.',
      );
    }
    if (!row.group_notified) {
      await toGroup(`⚠️ Reveo CRM'ga yuborilmadi, qayta urinilmoqda (Ariza #${row.id})\n\n${izohOf(row)}`);
      await db.query('UPDATE ariza SET group_notified = true WHERE id = $1', [row.id]);
    }
    if (giveUp) {
      const text = `❌ Ariza #${row.id} 24 soat davomida Reveo CRM'ga yuborilmadi — qo'lda kiriting.\n\n${izohOf(row)}`;
      await toGroup(text);
      await toAdmins(text);
    }
  }

  async function retryDue(): Promise<void> {
    const now = clock.now();
    const { rows } = await db.query<{ id: number; mijoz_id: string }>(
      `UPDATE ariza SET crm_next_attempt_at = $2
        WHERE id IN (SELECT id FROM ariza
                      WHERE crm_status = 'pending' AND crm_next_attempt_at <= $1
                      ORDER BY id FOR UPDATE SKIP LOCKED)
        RETURNING id, mijoz_id`,
      [now, new Date(now.getTime() + CRM_RETRY_EVERY_MS)],
    );
    for (const r of rows.sort((a, b) => a.id - b.id)) {
      await lock(String(r.mijoz_id), () => deliver(r.id));
    }
  }

  async function defaultDueAt(): Promise<Date> {
    const due = await getSetting(db, 'crmTaskDue');
    return addWorkingMinutes(clock.now(), due.minutes, due.workingHours);
  }

  async function toGroup(text: string): Promise<void> {
    const groupId = await getSetting(db, 'managersGroupId');
    if (groupId) await messenger.send({ chatId: groupId, text });
  }

  async function toAdmins(text: string): Promise<void> {
    for (const chatId of await getSetting(db, 'admins')) await messenger.send({ chatId, text });
  }

  async function loadRow(id: number): Promise<Row | null> {
    const { rows } = await db.query<Row>(
      `SELECT a.*, a.mijoz_id::text AS mijoz_id, m.username
         FROM ariza a JOIN mijoz m ON m.telegram_id = a.mijoz_id
        WHERE a.id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  async function ofMijoz(telegramId: string): Promise<ArizaDto[]> {
    const { rows } = await db.query<{
      id: number;
      tur: ArizaTuri;
      created_at: Date;
      loyiha_id: number | null;
      planirovka_id: number | null;
      xonadon_id: number | null;
      loyiha_nomi: string | null;
    }>(
      `SELECT id, tur, created_at, loyiha_id, planirovka_id, xonadon_id, kontekst->'loyiha'->>'nomi' AS loyiha_nomi FROM ariza
        WHERE mijoz_id = $1 ORDER BY created_at DESC, id DESC`,
      [telegramId],
    );
    return rows.map((r) => ({
      id: r.id,
      tur: r.tur,
      createdAt: r.created_at.toISOString(),
      loyihaId: r.loyiha_id,
      planirovkaId: r.planirovka_id,
      xonadonId: r.xonadon_id,
      loyihaNomi: r.loyiha_nomi,
    }));
  }

  async function crmIds(id: number) {
    const { rows } = await db.query<{
      crm_bitim_id: string | null;
      crm_lead_status: ReveoLeadResult['status'] | null;
      crm_status: 'pending' | 'sent' | 'failed';
    }>('SELECT crm_bitim_id, crm_lead_status, crm_status FROM ariza WHERE id = $1', [id]);
    const r = rows[0];
    return r ? { bitimId: r.crm_bitim_id, leadStatus: r.crm_lead_status, status: r.crm_status } : null;
  }

  async function setTaskDue(id: number, dueAt: Date, bitimNomi?: string): Promise<void> {
    await db.query('UPDATE ariza SET task_due_at = $2, crm_bitim_nomi = COALESCE($3, crm_bitim_nomi) WHERE id = $1', [
      id,
      dueAt,
      bitimNomi ?? null,
    ]);
  }

  return { create, ofMijoz, crmIds, setTaskDue, retryDue };
}

/** «mijoz ulashdi»: who shared the link that brought this Mijoz (#16), for the note. */
async function sharerLines(db: pg.Pool, telegramId: string): Promise<string[]> {
  const { rows } = await db.query<{
    name: string;
    username: string | null;
    sharer: string;
    planirovka_id: number;
    xonadon: string | null;
  }>(
    `SELECT s.name, s.username, s.telegram_id::text AS sharer, u.planirovka_id,
            CASE WHEN x.id IS NOT NULL THEN b.nomi || '-' || x.raqam END AS xonadon
       FROM mijoz m JOIN ulashish u ON u.id = m.last_ulashish_id JOIN mijoz s ON s.telegram_id = u.mijoz_id
       LEFT JOIN xonadon x ON x.id = u.xonadon_id LEFT JOIN blok b ON b.id = x.blok_id
      WHERE m.telegram_id = $1`,
    [telegramId],
  );
  const r = rows[0];
  if (!r) return [];
  const who = [r.name, r.username ? `@${r.username}` : null, `ID ${r.sharer}`].filter(Boolean).join(' · ');
  return [`Ulashgan: ${who} (${r.xonadon ? `Xonadon ${r.xonadon}` : `Planirovka #${r.planirovka_id}`})`];
}

/** The note of the Ariza; a late one (#33) starts with «Kechikkan Ariza, <dd.mm.yyyy>» (created, Tashkent date). */
function izohOf(row: Row): string {
  if (!row.crm_vazifasiz) return arizaNote(row);
  const [y, m, d] = toTashkent(row.created_at).date.split('-');
  return `Kechikkan Ariza, ${d}.${m}.${y}\n${arizaNote(row)}`;
}

function bitimName(row: Row): string {
  return [row.name, row.kontekst?.loyiha.nomi ?? 'Telegram bot'].join(' — ');
}

/** The «Telegram» field: `@username · tg://user?id=<id>` (the link alone without a username). */
function telegramMatni(row: Row): string {
  return [row.username ? `@${row.username}` : null, `tg://user?id=${row.mijoz_id}`].filter(Boolean).join(' · ');
}

/** An Ariza on a Loyiha (or its Planirovka / Xonadon) counts as interest in the Loyiha's city. */
async function arizaShaharQiziqish(db: pg.Pool, telegramId: string, loyihaId: number, now: Date): Promise<void> {
  const { rows } = await db.query<{ shahar: Shahar }>('SELECT shahar FROM loyiha WHERE id = $1', [loyihaId]);
  if (rows[0]) await recordShaharQiziqish(db, telegramId, rows[0].shahar, 'ariza', now);
}

/** Context of the Ariza from the catalog, frozen at creation. Only Sotuvdagi Loyihalar. */
async function loadKontekst(
  db: pg.Pool,
  loyihaId: number | null,
  givenPlanirovkaId: number | null,
  xonadonId: number | null,
): Promise<ArizaKontekst | null> {
  let planirovkaId = givenPlanirovkaId;
  let xonadon: ArizaKontekst['xonadon'] = null;
  if (xonadonId !== null) {
    const { rows } = await db.query<{
      id: number;
      planirovka_id: number;
      qavat: number;
      raqam: number;
      narx: string | null;
      holat: XonadonHolati;
    }>(`SELECT id, planirovka_id, qavat, raqam, narx, holat FROM xonadon WHERE id = $1`, [xonadonId]);
    const x = rows[0];
    if (!x || (planirovkaId !== null && planirovkaId !== x.planirovka_id)) throw new ArizaKontekstError('unknown Xonadon');
    planirovkaId = x.planirovka_id;
    xonadon = { id: x.id, qavat: x.qavat, raqam: x.raqam, narx: x.narx === null ? null : Number(x.narx), holat: x.holat };
  }
  if (planirovkaId !== null) {
    const { rows } = await db.query<{
      loyiha_id: number;
      loyiha_nomi: string;
      responsible: string | null;
      blok_nomi: string;
      id: number;
      xonalar: number;
      maydon: string;
      nomi: { ru: string; uz: string } | null;
      narx: string | null;
      qolda_narx: string | null;
    }>(
      `SELECT l.id AS loyiha_id, l.nomi AS loyiha_nomi, l.crm_responsible_id AS responsible, b.nomi AS blok_nomi,
              p.id, p.xonalar, p.maydon, p.nomi, p.boshlangich_narx AS narx, p.qolda_narx
         FROM planirovka_view p JOIN blok b ON b.id = p.blok_id JOIN loyiha l ON l.id = b.loyiha_id
        WHERE p.id = $1`,
      [planirovkaId],
    );
    const r = rows[0];
    if (!r || (loyihaId !== null && loyihaId !== r.loyiha_id)) throw new ArizaKontekstError('unknown Planirovka');
    return {
      loyiha: { id: r.loyiha_id, nomi: r.loyiha_nomi, responsibleId: r.responsible },
      blok: r.blok_nomi,
      planirovka: {
        id: r.id,
        xonalar: r.xonalar,
        maydon: Number(r.maydon),
        nomi: r.nomi?.uz ?? null,
        narx: r.narx === null ? null : Number(r.narx),
      },
      // A Xonadon without its own narx costs its Planirovka's qo'lda narx (ADR 0003), as in the katalog.
      xonadon: xonadon && {
        ...xonadon,
        narx: xonadon.narx ?? (r.qolda_narx === null ? null : Number(r.qolda_narx)),
      },
    };
  }
  if (loyihaId !== null) {
    const { rows } = await db.query<{ id: number; nomi: string; responsible: string | null }>(
      `SELECT id, nomi, crm_responsible_id AS responsible FROM loyiha WHERE id = $1`,
      [loyihaId],
    );
    const r = rows[0];
    if (!r) throw new ArizaKontekstError('unknown Loyiha');
    return { loyiha: { id: r.id, nomi: r.nomi, responsibleId: r.responsible }, blok: null, planirovka: null, xonadon: null };
  }
  return null;
}

/** Serializes work per key (one Mijoz): two Arizalar at once must not open two Bitimlar. */
function keyedMutex() {
  const tails = new Map<string, Promise<unknown>>();
  return async function <T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = tails.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    tails.set(key, tail);
    try {
      return await run;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}
