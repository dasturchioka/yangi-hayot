import type { Lang, YashashShahri } from '@yh/shared';
import type pg from 'pg';
import type { TelegramUser } from '../auth/init-data';
import { DIRECT_MANBA } from './manba';

export interface Mijoz {
  telegramId: string;
  name: string;
  lang: Lang;
}

/** Everything stored about a Mijoz (server-side view). */
export interface MijozRecord extends Mijoz {
  username: string | null;
  /** False until the Mijoz picks RU/UZ in the bot; `lang` is then only a guess. */
  langChosen: boolean;
  /** Manba of the first visit; never overwritten. */
  firstManba: string;
  /** Manba of the latest tagged visit (the first one while there is none). */
  lastManba: string;
  /**
   * `ulashish.id` of the share link behind last Manba «mijoz ulashdi» (who
   * shared which Planirovka); null otherwise.
   */
  lastUlashishId: number | null;
  /** Unfinished bot step (e.g. editing /welcome), cleared by /restart. */
  botStep: string | null;
  botStepData: unknown;
  /** The last Rassilka got 403 from Telegram; left out of Rassilkalar until they write to the bot again. */
  botBlocked: boolean;
  /** Answer to «Qayerda turasiz?»; null until answered. */
  yashashShahri: YashashShahri | null;
}

/** Language for a Mijoz seen for the first time: Uzbek Telegram → UZ, otherwise RU. */
export function langFromTelegram(languageCode: string | undefined): Lang {
  return languageCode?.toLowerCase().startsWith('uz') ? 'uz' : 'ru';
}

const COLUMNS = `telegram_id, name, lang, username, lang_chosen, first_source, last_source, last_ulashish_id, bot_step, bot_step_data, bot_blocked, yashash_shahri`;

interface Row {
  telegram_id: string;
  name: string;
  lang: Lang;
  username: string | null;
  lang_chosen: boolean;
  first_source: string;
  last_source: string;
  last_ulashish_id: number | null;
  bot_step: string | null;
  bot_step_data: unknown;
  bot_blocked: boolean;
  yashash_shahri: YashashShahri | null;
}

function toRecord(row: Row): MijozRecord {
  return {
    telegramId: String(row.telegram_id),
    name: row.name,
    lang: row.lang,
    username: row.username,
    langChosen: row.lang_chosen,
    firstManba: row.first_source,
    lastManba: row.last_source,
    lastUlashishId: row.last_ulashish_id,
    botStep: row.bot_step,
    botStepData: row.bot_step_data,
    botBlocked: row.bot_blocked,
    yashashShahri: row.yashash_shahri,
  };
}

/**
 * Returns the Mijoz for this Telegram user, creating it on first sight. Used
 * by both the bot and the Mini App, so both see the same Mijoz and Manba.
 *
 * A known Mijoz keeps the stored name and language (the language may have
 * been chosen in the bot). `manba` is the Manba of this visit (null when
 * untagged): it becomes the first Manba of a new Mijoz and the last Manba of
 * a known one; an untagged visit never overwrites a stored Manba.
 *
 * `ulashishId`: the «Ulashish» link of this visit (with manba «mijoz
 * ulashdi»). Every tagged visit rewrites `last_ulashish_id`, so it is set
 * exactly while the last Manba is «mijoz ulashdi».
 *
 * `taklifQilganId`: who invited the Mijoz by a personal link (#19). Stored
 * only when this visit creates the Mijoz; a known Mijoz is never «invited».
 */
export async function ensureMijoz(
  db: pg.Pool,
  user: TelegramUser,
  now: Date,
  opts: { manba?: string | null; ulashishId?: number | null; taklifQilganId?: string | null } = {},
): Promise<MijozRecord> {
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
  const { rows } = await db.query<Row>(
    `INSERT INTO mijoz (telegram_id, name, username, lang, first_source, last_source, last_ulashish_id, taklif_qilgan_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, coalesce($5, $6), coalesce($5, $6), $8, $9, $7, $7)
     ON CONFLICT (telegram_id) DO UPDATE SET
       updated_at  = EXCLUDED.updated_at,
       username    = coalesce(EXCLUDED.username, mijoz.username),
       last_source = coalesce($5, mijoz.last_source),
       last_ulashish_id = CASE WHEN $5::text IS NULL THEN mijoz.last_ulashish_id ELSE $8 END
     RETURNING ${COLUMNS}`,
    [
      user.id,
      name,
      user.username ?? null,
      langFromTelegram(user.language_code),
      opts.manba ?? null,
      DIRECT_MANBA,
      now,
      opts.ulashishId ?? null,
      opts.taklifQilganId ?? null,
    ],
  );
  return toRecord(rows[0]!);
}

/** Stores the language the Mijoz chose in the bot. */
export async function chooseLang(db: pg.Pool, telegramId: string, lang: Lang, now: Date): Promise<void> {
  await db.query(`UPDATE mijoz SET lang = $2, lang_chosen = true, updated_at = $3 WHERE telegram_id = $1`, [
    telegramId,
    lang,
    now,
  ]);
}

/** Stores the answer to «Qayerda turasiz?». */
export async function setYashashShahri(db: pg.Pool, telegramId: string, shahar: YashashShahri, now: Date): Promise<void> {
  await db.query(`UPDATE mijoz SET yashash_shahri = $2, updated_at = $3 WHERE telegram_id = $1`, [telegramId, shahar, now]);
}

/** Sets (or, with null, clears) the unfinished bot step. */
export async function setBotStep(
  db: pg.Pool,
  telegramId: string,
  step: string | null,
  data: unknown,
  now: Date,
): Promise<void> {
  await db.query(`UPDATE mijoz SET bot_step = $2, bot_step_data = $3, updated_at = $4 WHERE telegram_id = $1`, [
    telegramId,
    step,
    step === null || data === undefined ? null : JSON.stringify(data),
    now,
  ]);
}

/** The Mijoz wrote to the bot again after blocking it: include them in Rassilkalar again. */
export async function markBotUnblocked(db: pg.Pool, telegramId: string): Promise<void> {
  await db.query('UPDATE mijoz SET bot_blocked = false WHERE telegram_id = $1', [telegramId]);
}
