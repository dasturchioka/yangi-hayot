import type { Kontent, KontentBolimi, KontentResponse, Lang } from '@yh/shared';
import type pg from 'pg';
import { getSetting, setSetting } from '../settings/settings';

/** All three sections as the Administrator edits them (both languages). */
export async function readKontent(db: pg.Pool): Promise<Kontent> {
  const [sotibOlish, bizHaqimizda, kontaktlar] = await Promise.all([
    getSetting(db, 'sotibOlish'),
    getSetting(db, 'bizHaqimizda'),
    getSetting(db, 'kontaktlar'),
  ]);
  return { sotibOlish, bizHaqimizda, kontaktlar };
}

export async function saveKontentBolimi<K extends KontentBolimi>(
  db: pg.Pool,
  bolim: K,
  value: Kontent[K],
  now: Date,
): Promise<void> {
  await setSetting(db, bolim, value as Parameters<typeof setSetting<K>>[2], now);
}

/** What the Mini App shows, in one language. */
export async function kontentFor(db: pg.Pool, lang: Lang): Promise<KontentResponse> {
  const k = await readKontent(db);
  const s = k.sotibOlish;
  const b = k.bizHaqimizda;
  const c = k.kontaktlar;
  return {
    sotibOlish: {
      sarlavha: s.sarlavha[lang],
      bosqichlar: s.bosqichlar.map((x) => ({ nomi: x.nomi[lang], matn: x.matn[lang] })),
      hujjatlar: s.hujjatlar.map((x) => x[lang]),
      ipotekaHujjatlari: s.ipotekaHujjatlari.map((x) => x[lang]),
      faq: s.faq.map((x) => ({ savol: x.savol[lang], javob: x.javob[lang] })),
    },
    bizHaqimizda: {
      sarlavha: b.sarlavha[lang],
      matn: b.matn[lang],
      foto: b.foto,
      raqamlar: b.raqamlar.map((x) => ({ qiymat: x.qiymat, nomi: x.nomi[lang] })),
    },
    kontaktlar: {
      telefon: c.telefon,
      manzil: c.manzil[lang],
      ishVaqti: c.ishVaqti[lang],
      telegram: c.telegram,
      xarita: c.xarita,
    },
  };
}
