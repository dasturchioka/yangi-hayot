import { KIRGANLAR_ORALIQLAR, type DashboardResponse, type Ekran, type KirganlarResponse, type Shahar } from '@yh/shared';
import type pg from 'pg';
import { addDays, tashkentInstant } from '../clock';

/**
 * Dashboard (mijoz tuzatishlari 2026-11-30, 12-band): read side over
 * `ekran_vaqti`, `mini_app_kirish`, `hodisa` and `mijoz`. Months are Tashkent
 * calendar months.
 */

/** The Mijoz opened the Mini App on this Tashkent day (once per day is kept). */
export async function miniAppKirdi(db: pg.Pool, mijozId: string, sana: string): Promise<void> {
  await db.query(
    `INSERT INTO mini_app_kirish (mijoz_id, sana) SELECT telegram_id, $2 FROM mijoz WHERE telegram_id = $1
     ON CONFLICT DO NOTHING`,
    [mijozId, sana],
  );
}

/**
 * One visit of a Mini App screen: `soniya` it was visible. The Loyiha is the
 * one named, else the one of the Planirovka or Xonadon (unknown ids → none).
 */
export async function ekranVaqti(
  db: pg.Pool,
  e: { mijozId: string; ekran: Ekran; soniya: number; loyihaId?: number; planirovkaId?: number; xonadonId?: number },
  at: Date,
): Promise<void> {
  await db.query(
    `INSERT INTO ekran_vaqti (mijoz_id, ekran, loyiha_id, soniya, at)
     SELECT m.telegram_id, $2,
            COALESCE(
              (SELECT id FROM loyiha WHERE id = $3),
              (SELECT b.loyiha_id FROM planirovka p JOIN blok b ON b.id = p.blok_id WHERE p.id = $4),
              (SELECT b.loyiha_id FROM xonadon x JOIN blok b ON b.id = x.blok_id WHERE x.id = $5)
            ),
            $6, $7
       FROM mijoz m WHERE m.telegram_id = $1`,
    [e.mijozId, e.ekran, e.loyihaId ?? null, e.planirovkaId ?? null, e.xonadonId ?? null, e.soniya, at],
  );
}

/** «2026-11» → the month before, «2026-10». */
export function oldingiOy(oy: string): string {
  const [y, m] = oy.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

function keyingiOy(oy: string): string {
  const [y, m] = oy.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** [first day, first day of the next month) as dates and as instants. */
function oyChegarasi(oy: string) {
  const dan = `${oy}-01`;
  const gacha = `${keyingiOy(oy)}-01`;
  return { dan, gacha, danAt: tashkentInstant(dan, '00:00'), gachaAt: tashkentInstant(gacha, '00:00') };
}

async function foydalanuvchilar(db: pg.Pool, oy: string): Promise<number> {
  const c = oyChegarasi(oy);
  const { rows } = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM (
       SELECT mijoz_id FROM mini_app_kirish WHERE sana >= $1::date AND sana < $2::date
       UNION
       SELECT mijoz_id FROM hodisa WHERE tur = 'bot_kirdi' AND at >= $3 AND at < $4
     ) x`,
    [c.dan, c.gacha, c.danAt, c.gachaAt],
  );
  return Number(rows[0]!.n);
}

async function yangi(db: pg.Pool, oy: string): Promise<number> {
  const c = oyChegarasi(oy);
  const { rows } = await db.query<{ n: string }>(
    'SELECT count(*) AS n FROM mijoz WHERE created_at >= $1 AND created_at < $2',
    [c.danAt, c.gachaAt],
  );
  return Number(rows[0]!.n);
}

/**
 * «Kirgan Mijozlar»: who came (opened the Mini App or pressed /start) in the
 * 30 Tashkent days ending `bugun` (or the end of month `oy`), per day and for
 * the 1/5/10/30-day windows. A Mijoz counts once per window, however often they came.
 */
export async function kirganlar(db: pg.Pool, bugun: string, oy?: string): Promise<KirganlarResponse> {
  // The current month ends today; a past month, on its last day; a future month is clamped to today.
  const oyOxiri = oy ? addDays(`${keyingiOy(oy)}-01`, -1) : bugun;
  const tugash = oyOxiri < bugun ? oyOxiri : bugun;
  return kirganlarTugash(db, tugash);
}

async function kirganlarTugash(db: pg.Pool, bugun: string): Promise<KirganlarResponse> {
  const KUN = Math.max(...KIRGANLAR_ORALIQLAR);
  const boshi = addDays(bugun, -(KUN - 1));
  const { rows } = await db.query<{ mijoz_id: string; sana: string }>(
    `SELECT mijoz_id::text, sana::text FROM mini_app_kirish WHERE sana >= $1::date AND sana <= $2::date
     UNION
     SELECT mijoz_id::text, (at AT TIME ZONE 'Asia/Tashkent')::date::text FROM hodisa
      WHERE tur = 'bot_kirdi' AND at >= $3 AND at < $4`,
    [boshi, bugun, tashkentInstant(boshi, '00:00'), tashkentInstant(addDays(bugun, 1), '00:00')],
  );
  const kunMijozlar = new Map<string, Set<string>>();
  for (const r of rows) {
    const set = kunMijozlar.get(r.sana) ?? new Set<string>();
    set.add(r.mijoz_id);
    kunMijozlar.set(r.sana, set);
  }
  const korilgan = new Set<string>();
  const kunlar: KirganlarResponse['kunlar'] = [];
  for (let i = 0; i < KUN; i++) {
    const sana = addDays(boshi, i);
    const bugunKirgan = kunMijozlar.get(sana) ?? new Set<string>();
    for (const id of bugunKirgan) korilgan.add(id);
    kunlar.push({ sana, kunlik: bugunKirgan.size, jamlangan: korilgan.size });
  }
  const oraliqlar = KIRGANLAR_ORALIQLAR.map((kun) => {
    const window = new Set<string>();
    for (let i = 0; i < kun; i++) for (const id of kunMijozlar.get(addDays(bugun, -i)) ?? []) window.add(id);
    return { kun, soni: window.size };
  });
  return { tugash: bugun, oraliqlar, kunlar };
}

export async function dashboard(db: pg.Pool, oy: string): Promise<DashboardResponse> {
  const oldingi = oldingiOy(oy);
  const c = oyChegarasi(oy);
  const [fJoriy, fOldingi, yJoriy, yOldingi, loyihalar, ekranlar] = await Promise.all([
    foydalanuvchilar(db, oy),
    foydalanuvchilar(db, oldingi),
    yangi(db, oy),
    yangi(db, oldingi),
    db.query<{
      id: number;
      nomi: string;
      shahar: Shahar;
      mijozlar: string;
      korishlar: string;
      arizalar: string;
      yozilishlar: string;
      soniya: string;
    }>(
      `WITH e AS (
         SELECT loyiha_id, mijoz_id, soniya FROM ekran_vaqti
          WHERE at >= $1 AND at < $2 AND loyiha_id IS NOT NULL
            AND ekran IN ('loyiha', 'planirovkalar', 'planirovka', 'xonadon')
       ), h AS (
         SELECT loyiha_id, mijoz_id, tur FROM hodisa
          WHERE at >= $1 AND at < $2 AND loyiha_id IS NOT NULL
            AND tur IN ('planirovka_korildi', 'ariza', 'yozilish')
       )
       SELECT l.id, l.nomi, l.shahar,
              (SELECT count(*) FROM (SELECT mijoz_id FROM e WHERE e.loyiha_id = l.id
                                     UNION SELECT mijoz_id FROM h WHERE h.loyiha_id = l.id) u) AS mijozlar,
              (SELECT count(*) FROM e WHERE e.loyiha_id = l.id) AS korishlar,
              (SELECT count(*) FROM h WHERE h.loyiha_id = l.id AND h.tur = 'ariza') AS arizalar,
              (SELECT count(*) FROM h WHERE h.loyiha_id = l.id AND h.tur = 'yozilish') AS yozilishlar,
              (SELECT COALESCE(sum(soniya), 0) FROM e WHERE e.loyiha_id = l.id) AS soniya
         FROM loyiha l
        ORDER BY mijozlar DESC, korishlar DESC, l.tartib, l.id`,
      [c.danAt, c.gachaAt],
    ),
    db.query<{ ekran: Ekran; korishlar: string; mijozlar: string; soniya: string }>(
      `SELECT ekran, count(*) AS korishlar, count(DISTINCT mijoz_id) AS mijozlar, sum(soniya) AS soniya
         FROM ekran_vaqti WHERE at >= $1 AND at < $2
        GROUP BY ekran ORDER BY sum(soniya) DESC, ekran`,
      [c.danAt, c.gachaAt],
    ),
  ]);
  return {
    oy,
    oldingiOy: oldingi,
    foydalanuvchilar: { joriy: fJoriy, oldingi: fOldingi },
    yangi: { joriy: yJoriy, oldingi: yOldingi },
    loyihalar: loyihalar.rows.map((r) => ({
      id: r.id,
      nomi: r.nomi,
      shahar: r.shahar,
      mijozlar: Number(r.mijozlar),
      korishlar: Number(r.korishlar),
      arizalar: Number(r.arizalar),
      yozilishlar: Number(r.yozilishlar),
      soniya: Number(r.soniya),
    })),
    ekranlar: ekranlar.rows.map((r) => ({
      ekran: r.ekran,
      korishlar: Number(r.korishlar),
      mijozlar: Number(r.mijozlar),
      soniya: Number(r.soniya),
    })),
  };
}
