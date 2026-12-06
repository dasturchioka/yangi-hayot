import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { m0020_tolov_tuzatishlar } from '../src/db/migrations/0020_tolov_tuzatishlar';
import { createTestApp, type TestApp } from './support/test-app';

/** Settings saved before 2026-11-30 are brought to «faqat ipoteka, 20 yil, bitta hujjatlar ro'yxati». */
describe("Migratsiya 0020: to'lov tuzatishlari", () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  const m = (uz: string, ru = uz) => ({ uz, ru });
  const save = (key: string, value: unknown) =>
    t.db.query(`INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now())`, [key, JSON.stringify(value)]);
  const read = async (key: string) => (await t.db.query('SELECT value FROM settings WHERE key = $1', [key])).rows[0].value;

  it('switches muddatli off and leaves every bank only 20 yil', async () => {
    await save('kalkulyator', {
      muddatli: { yoqilgan: true, minBoshlangichFoiz: 30, maxMuddatOy: 24, ustamaFoiz: 0 },
      banklar: [
        { id: 'xalq', nomi: 'Xalq banki', stavka: 18, minBoshlangichFoiz: 25, muddatlarYil: [5, 10, 15, 20] },
        { id: 'ipak', nomi: "Ipak yo'li", stavka: 20, minBoshlangichFoiz: 30, muddatlarYil: [10] },
      ],
    });

    await t.db.query(m0020_tolov_tuzatishlar.sql);

    const k = await read('kalkulyator');
    expect(k.muddatli.yoqilgan).toBe(false);
    expect(k.banklar.map((b: { id: string; muddatlarYil: number[] }) => [b.id, b.muddatlarYil])).toEqual([
      ['xalq', [20]],
      ['ipak', [20]],
    ]);
  });

  it('joins the ipoteka hujjatlari into one list without a second pasport, drops the muddatli FAQ', async () => {
    await save('sotibOlish', {
      sarlavha: m('Qanday sotib olish'),
      bosqichlar: [{ nomi: m("To'lov"), matn: { uz: "To'liq to'lov, muddatli to'lov yoki bank ipotekasi.", ru: 'Полная оплата, рассрочка или ипотека.' } }],
      hujjatlar: [m('Pasport yoki ID-karta'), m('JShShIR (PINFL)')],
      ipotekaHujjatlari: [m('Pasport yoki ID-karta'), m("Ish joyidan ma'lumotnoma"), m('Nikoh guvohnomasi')],
      faq: [{ savol: m("Muddatli to'lov bormi?", 'Есть ли рассрочка?'), javob: m('Ha') }, { savol: m('Valyuta?'), javob: m("So'm") }],
    });

    await t.db.query(m0020_tolov_tuzatishlar.sql);

    const s = await read('sotibOlish');
    expect(s.ipotekaHujjatlari).toBeUndefined();
    expect(s.hujjatlar.map((h: { uz: string }) => h.uz)).toEqual([
      'Pasport yoki ID-karta',
      'JShShIR (PINFL)',
      "Ish joyidan ma'lumotnoma",
      'Nikoh guvohnomasi',
    ]);
    expect(s.faq.map((f: { savol: { uz: string } }) => f.savol.uz)).toEqual(['Valyuta?']);
    expect(s.bosqichlar[0].matn).toEqual({ uz: "To'liq to'lov yoki bank ipotekasi.", ru: 'Полная оплата или ипотека.' });
  });
});
