import type { YozilishSlotlarResponse } from '@yh/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CrmUnavailableError } from '../src/adapters/reveo/errors';
import { FAKE_REVEO } from '../src/adapters/reveo/fake-reveo-crm';
import { setSetting } from '../src/settings/settings';
import { blok, seedLoyiha } from './support/katalog';
import { signInitData, tmaAuth, type TelegramTestUser } from './support/init-data';
import { bitimlar, vazifalar } from './support/reveo';
import { createTestApp, type TestApp } from './support/test-app';

const aziz = { id: 700000001, first_name: 'Aziz', username: 'aziz_k', language_code: 'uz' };

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp(); // Monday 2026-11-23 10:00 Tashkent
});
afterEach(async () => {
  await t.close();
});

function auth(user: TelegramTestUser = aziz) {
  return tmaAuth(signInitData(user, { authDate: t.clock.now() }));
}

async function slotlar(): Promise<YozilishSlotlarResponse> {
  const res = await t.app.inject({ method: 'GET', url: '/api/yozilish/slotlar', headers: auth() });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('slots', () => {
  it('offers the nearest 14 days with hourly slots 9:00–17:00, hiding the passed ones of today', async () => {
    const { kunlar } = await slotlar();

    expect(kunlar).toHaveLength(14);
    expect(kunlar[0]).toEqual({
      sana: '2026-11-23',
      haftaKuni: 1,
      vaqtlar: ['11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'],
    });
    expect(kunlar[1]!.vaqtlar).toEqual(['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00']);
    expect(kunlar[13]!.sana).toBe('2026-12-06');
  });

  it('hides closed weekdays and holidays set by the Administrator', async () => {
    await setSetting(t.db, 'yozilish', {
      haftaKunlari: [1, 2, 3, 4, 5, 6],
      vaqtlar: ['15:00', '10:00'],
      bayramlar: ['2026-11-25'],
      kunlarSoni: 7,
    }, t.clock.now());

    const { kunlar } = await slotlar();

    expect(kunlar.map((k) => [k.sana, k.vaqtlar.join(' ')])).toEqual([
      ['2026-11-23', '15:00'],
      ['2026-11-24', '10:00 15:00'],
      ['2026-11-25', ''], // holiday
      ['2026-11-26', '10:00 15:00'],
      ['2026-11-27', '10:00 15:00'],
      ['2026-11-28', '10:00 15:00'],
      ['2026-11-29', ''], // Sunday off
    ]);
  });

  it('moves with the clock: late in the evening today has no slots left', async () => {
    t.clock.set(new Date('2026-11-23T12:30:00Z')); // 17:30 Tashkent
    const { kunlar } = await slotlar();
    expect(kunlar[0]).toEqual({ sana: '2026-11-23', haftaKuni: 1, vaqtlar: [] });

    t.clock.set(new Date('2026-11-23T19:30:00Z')); // 00:30 next day in Tashkent
    expect((await slotlar()).kunlar[0]!.sana).toBe('2026-11-24');
  });
});

const GROUP = '-1001234567890';

async function loyiha(overrides: Parameters<typeof seedLoyiha>[1] = {}) {
  const l = await seedLoyiha(t.db, {
    nomi: 'Jozibali Maskan',
    bloklar: [blok('B', [{ xonalar: 2, maydon: 54.5, boshlangichNarx: 455_500_000 }])],
    ...overrides,
  });
  return { id: l.id, planirovkaId: l.bloklar[0]!.planirovkalar[0]!.id };
}

function yozil(payload: Record<string, unknown>, user: TelegramTestUser = aziz) {
  return t.app.inject({ method: 'POST', url: '/api/yozilishlar?lang=uz', headers: auth(user), payload });
}

describe('booking', () => {
  beforeEach(async () => {
    await setSetting(t.db, 'managersGroupId', GROUP, t.clock.now());
  });

  it("sends a «Ko'rish» lead with a meeting-type «Uchrashuv» task at the visit time", async () => {
    const l = await loyiha();

    const res = await yozil({
      loyihaId: l.id,
      planirovkaId: l.planirovkaId,
      sana: '2026-11-25',
      vaqt: '12:00',
      name: 'Aziz',
      phone: '90 123 45 67',
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().yozilish).toMatchObject({
      loyihaNomi: 'Jozibali Maskan',
      planirovka: { id: l.planirovkaId, xonalar: 2, maydon: 54.5, blokNomi: 'B' },
      sana: '2026-11-25',
      vaqt: '12:00',
      haftaKuni: 3,
      at: '2026-11-25T07:00:00.000Z',
      holat: 'faol',
      davomat: null,
      manzil: "Mirzo Ulug'bek tumani",
      ozgartirsaBoladi: true,
    });
    expect(bitimlar(t.reveo)).toHaveLength(1);
    const [bitim] = bitimlar(t.reveo);
    expect(bitim!.title).toBe("Ko'rish: Jozibali Maskan, 25.11.2026 12:00 — Aziz");
    expect(bitim!.fields[FAKE_REVEO.fields.arizaTuri]).toBe("Ko'rishga yozilish");
    expect(bitim!.notes[0]).toContain("Ko'rish vaqti: 25.11.2026 (chorshanba) 12:00");
    expect(bitim!.tasks).toEqual([
      expect.objectContaining({
        type: FAKE_REVEO.taskTypes.meeting,
        dueAt: '2026-11-25T07:00:00.000Z',
        assigneeId: null,
        doneAt: null,
      }),
    ]);
    expect(bitim!.tasks[0]!.text).toMatch(/^Uchrashuv: /);
  });

  it('a Mijoz with an open Bitim: the booking joins it, the Bitim keeps its title', async () => {
    const l = await loyiha();
    const contact = t.reveo.addContact({ name: 'Aziz', phones: ['+998901234567'] });
    const eski = t.reveo.addDeal({ title: 'Eski bitim', contactId: contact.id });

    const res = await yozil({ loyihaId: l.id, sana: '2026-11-24', vaqt: '09:00', name: 'Aziz', phone: '901234567' });

    expect(res.statusCode).toBe(201);
    expect(bitimlar(t.reveo)).toHaveLength(1);
    expect(bitimlar(t.reveo)[0]).toMatchObject({ id: eski.id, title: 'Eski bitim' });
    expect(vazifalar(t.reveo)).toEqual([
      expect.objectContaining({ type: FAKE_REVEO.taskTypes.meeting, dueAt: '2026-11-24T04:00:00.000Z' }),
    ]);
  });

  it('tells the managers group', async () => {
    const l = await loyiha();
    await yozil({ loyihaId: l.id, sana: '2026-11-25', vaqt: '12:00', name: 'Aziz', phone: '90 123 45 67' });

    const [msg] = t.messenger.deliveredTo(GROUP);
    expect(msg!.text).toContain("Ko'rishga yozilish");
    expect(msg!.text).toContain('Jozibali Maskan');
    expect(msg!.text).toContain('25.11.2026 (chorshanba) 12:00');
    expect(msg!.text).toContain('+998901234567');
    expect(msg!.text).toContain('@aziz_k');
  });

  it('refuses slots that are not offered; any number of Mijozlar may take the same slot', async () => {
    const l = await loyiha();
    await setSetting(
      t.db,
      'yozilish',
      { haftaKunlari: [1, 2, 3, 4, 5, 6, 7], vaqtlar: ['09:00', '10:00', '11:00'], bayramlar: ['2026-11-26'], kunlarSoni: 14 },
      t.clock.now(),
    );
    const at = (sana: string, vaqt: string, user: TelegramTestUser = aziz, phone = '901234567') =>
      yozil({ loyihaId: l.id, sana, vaqt, name: user.first_name, phone }, user);

    expect((await at('2026-11-23', '10:00')).statusCode).toBe(409); // starts now
    expect((await at('2026-11-26', '10:00')).statusCode).toBe(409); // holiday
    expect((await at('2026-11-24', '12:00')).statusCode).toBe(409); // not a slot
    expect((await at('2026-12-07', '10:00')).statusCode).toBe(409); // beyond 14 days
    expect((await at('2026-11-24', '10:00')).statusCode).toBe(201);
    const malika = { id: 700000002, first_name: 'Malika', language_code: 'ru' };
    expect((await at('2026-11-24', '10:00', malika, '935554433')).statusCode).toBe(201);
  });

  it('rejects an unknown Loyiha and a bad phone', async () => {
    const body = { sana: '2026-11-24', vaqt: '10:00', name: 'Aziz', phone: '901234567' };
    expect((await yozil({ ...body, loyihaId: 99999 })).statusCode).toBe(400);
    const l = await loyiha();
    expect((await yozil({ ...body, loyihaId: l.id, phone: '12' })).json()).toEqual({ error: 'phone' });
    expect(t.reveo.calls).toHaveLength(0);
  });

  it('a double tap books once', async () => {
    const l = await loyiha();
    const body = { loyihaId: l.id, sana: '2026-11-24', vaqt: '10:00', name: 'Aziz', phone: '901234567' };
    const first = await yozil(body);
    const second = await yozil(body);
    expect(second.statusCode).toBe(200);
    expect(second.json().yozilish.id).toBe(first.json().yozilish.id);
    expect(vazifalar(t.reveo)).toHaveLength(1);
  });
});

async function booked(sana = '2026-11-25', vaqt = '12:00') {
  const l = await loyiha();
  const res = await yozil({ loyihaId: l.id, sana, vaqt, name: 'Aziz', phone: '90 123 45 67' });
  expect(res.statusCode).toBe(201);
  return res.json().yozilish.id as number;
}

function kochir(id: number, sana: string, vaqt: string, user: TelegramTestUser = aziz) {
  return t.app.inject({ method: 'POST', url: `/api/yozilishlar/${id}/kochirish`, headers: auth(user), payload: { sana, vaqt } });
}

function bekor(id: number, user: TelegramTestUser = aziz) {
  return t.app.inject({ method: 'POST', url: `/api/yozilishlar/${id}/bekor`, headers: auth(user) });
}

const KOCHIRILDI = "Ko'rish ko'chirildi: 25.11.2026 (chorshanba) 12:00 → 26.11.2026 (payshanba) 15:00";
const BEKOR = "Mijoz ko'rishni bekor qildi — qo'ng'iroq qiling";

describe('moving and cancelling', () => {
  beforeEach(async () => {
    await setSetting(t.db, 'managersGroupId', GROUP, t.clock.now());
  });

  it('moving renames the Bitim this booking opened and adds a meeting task at the new time; managers are told', async () => {
    const id = await booked();

    const res = await kochir(id, '2026-11-26', '15:00');

    expect(res.statusCode).toBe(200);
    expect(res.json().yozilish).toMatchObject({ sana: '2026-11-26', vaqt: '15:00', holat: 'faol' });
    const [bitim] = bitimlar(t.reveo);
    expect(bitim!.title).toBe("Ko'rish: Jozibali Maskan, 26.11.2026 15:00 — Aziz");
    // The old task stays (Reveo CRM cannot move or close one): the Menejer closes it.
    expect(bitim!.tasks).toEqual([
      expect.objectContaining({ text: expect.stringMatching(/^Uchrashuv: /), dueAt: '2026-11-25T07:00:00.000Z', doneAt: null }),
      expect.objectContaining({
        text: KOCHIRILDI,
        type: FAKE_REVEO.taskTypes.meeting,
        dueAt: '2026-11-26T10:00:00.000Z',
        ref: `yozilish-${id}`,
      }),
    ]);
    expect(bitim!.notes).toHaveLength(1); // no notes besides the lead's comment
    expect(await t.db.query('SELECT title FROM reveo_deal').then((r) => r.rows)).toEqual([
      { title: "Ko'rish: Jozibali Maskan, 26.11.2026 15:00 — Aziz" },
    ]);
    const msg = t.messenger.deliveredTo(GROUP).at(-1)!;
    expect(msg.text).toContain("Ko'rish ko'chirildi");
    expect(msg.text).toContain('26.11.2026 (payshanba) 15:00');
  });

  it("moving keeps the title of a Bitim the booking joined", async () => {
    const l = await loyiha();
    const contact = t.reveo.addContact({ name: 'Aziz', phones: ['+998901234567'] });
    t.reveo.addDeal({ title: 'Eski bitim', contactId: contact.id });
    const id = (await yozil({ loyihaId: l.id, sana: '2026-11-24', vaqt: '09:00', name: 'Aziz', phone: '901234567' })).json()
      .yozilish.id;

    await kochir(id, '2026-11-24', '11:00');

    expect(bitimlar(t.reveo)[0]!.title).toBe('Eski bitim');
    expect(t.reveo.callsOf('patchDeal').filter(([, patch]) => patch.title !== undefined)).toEqual([]);
    expect(vazifalar(t.reveo).at(-1)).toMatchObject({ dueAt: '2026-11-24T06:00:00.000Z' });
  });

  it('cancelling adds a call task by the usual deadline; the Bitim stays open', async () => {
    const id = await booked();

    const res = await bekor(id);

    expect(res.statusCode).toBe(200);
    expect(res.json().yozilish).toMatchObject({ holat: 'bekor', ozgartirsaBoladi: false });
    const [bitim] = bitimlar(t.reveo);
    expect(bitim!.stage.kind).toBe('open');
    expect(bitim!.tasks.at(-1)).toEqual(
      expect.objectContaining({ text: BEKOR, type: 'call', dueAt: '2026-11-23T05:15:00.000Z', ref: `yozilish-${id}` }),
    );
    expect(t.reveo.callsOf('createTask').at(-1)![1]).not.toHaveProperty('type');
    expect(t.messenger.deliveredTo(GROUP).at(-1)!.text).toContain("Ko'rish bekor qilindi");
    expect((await kochir(id, '2026-11-26', '15:00')).statusCode).toBe(409);
    expect((await bekor(id)).statusCode).toBe(409);
  });

  it('only the own, upcoming booking can be changed', async () => {
    const id = await booked('2026-11-23', '12:00');
    const malika = { id: 700000002, first_name: 'Malika', language_code: 'ru' };
    expect((await bekor(id, malika)).statusCode).toBe(404);
    expect((await kochir(id, '2026-11-26', '15:00')).statusCode).toBe(200);
    expect((await kochir(id, '2026-11-26', '18:00')).json()).toEqual({ error: 'slot' });

    t.clock.set(new Date('2026-11-26T10:30:00Z')); // after the visit
    expect((await bekor(id)).json()).toEqual({ error: 'otgan' });
  });

  it('a move made before the booking reached Reveo CRM goes with the booking itself; a cancellation follows it', async () => {
    t.reveo.fail('unavailable');
    const id = await booked();
    expect((await kochir(id, '2026-11-26', '15:00')).statusCode).toBe(200);
    expect((await bekor(id)).statusCode).toBe(200);
    expect(bitimlar(t.reveo)).toHaveLength(0);

    t.reveo.recover();
    t.clock.advance({ minutes: 5 });
    await t.runJobs();

    expect(bitimlar(t.reveo)).toHaveLength(1);
    const [bitim] = bitimlar(t.reveo);
    expect(bitim!.title).toBe("Ko'rish: Jozibali Maskan, 26.11.2026 15:00 — Aziz");
    expect(bitim!.tasks.map((x) => [x.text.split(':')[0], x.dueAt])).toEqual([
      ['Uchrashuv', '2026-11-26T10:00:00.000Z'],
      [BEKOR, '2026-11-23T05:20:00.000Z'],
    ]);

    t.clock.advance({ minutes: 5 });
    await t.runJobs();
    expect(vazifalar(t.reveo)).toHaveLength(2); // nothing sent twice
  });

  it('a move whose update failed is retried until it gets through, without a second task', async () => {
    const id = await booked();
    t.reveo.fail('unavailable');
    await kochir(id, '2026-11-26', '15:00');
    t.reveo.recover();
    // the title goes through, the task's answer is lost
    const createTask = t.reveo.createTask.bind(t.reveo);
    t.reveo.createTask = async (dealId, task) => {
      await createTask(dealId, task);
      t.reveo.createTask = createTask;
      throw new CrmUnavailableError('Reveo CRM timeout (test)');
    };
    t.clock.advance({ minutes: 5 });
    await t.runJobs();
    t.clock.advance({ minutes: 5 });
    await t.runJobs();

    expect(vazifalar(t.reveo).filter((x) => x.text === KOCHIRILDI)).toHaveLength(1);
    expect(bitimlar(t.reveo)[0]!.title).toBe("Ko'rish: Jozibali Maskan, 26.11.2026 15:00 — Aziz");
  });

  it('a cancellation whose update failed is retried with the same deadline: one call task', async () => {
    const id = await booked();
    t.reveo.failNext(1, 'unavailable');
    await bekor(id); // the first try fails at 10:00 → its deadline is 10:15
    t.clock.advance({ minutes: 5 });
    await t.runJobs();
    t.clock.advance({ minutes: 5 });
    await t.runJobs();

    expect(vazifalar(t.reveo).filter((x) => x.text === BEKOR)).toEqual([
      expect.objectContaining({ dueAt: '2026-11-23T05:15:00.000Z' }),
    ]);
  });

  it('gives up after 24 hours and tells the managers group to enter it by hand', async () => {
    const id = await booked();
    t.reveo.fail('unavailable');
    await bekor(id);
    for (let m = 0; m < 24 * 60; m += 60) {
      t.clock.advance({ minutes: 60 });
      await t.runJobs();
    }

    expect(t.messenger.deliveredTo(GROUP).map((m) => m.text)).toContainEqual(
      expect.stringContaining(`❌ Reveo CRM'da 24 soat davomida yangilanmadi — qo'lda kiriting: yozilish #${id}, bekor qilish`),
    );
  });
});

describe("«Mening yozilishlarim»", () => {
  it('lists upcoming bookings first, soonest first, then the past and cancelled ones', async () => {
    const a = await booked('2026-11-27', '10:00');
    const b = await booked('2026-11-24', '10:00');
    const c = await booked('2026-11-25', '10:00');
    await bekor(c);

    const res = await t.app.inject({ method: 'GET', url: '/api/yozilishlar?lang=ru', headers: auth() });

    expect(res.json().yozilishlar.map((y: { id: number }) => y.id)).toEqual([b, a, c]);
    expect(res.json().yozilishlar[0].manzil).toBe('Мирзо-Улугбекский район');
  });

  it("uses the Loyiha's ko'rsatuv manzili when set", async () => {
    const id = await booked();
    await t.db.query(`UPDATE loyiha SET korsatuv_manzili = '{"uz":"Sotuv ofisi, Buyuk Ipak yo''li 1","ru":"Офис продаж"}'`);
    const res = await t.app.inject({ method: 'GET', url: `/api/yozilishlar/${id}?lang=uz`, headers: auth() });
    expect(res.json().yozilish.manzil).toBe("Sotuv ofisi, Buyuk Ipak yo'li 1");
  });
});
