import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CrmUnavailableError } from '../src/adapters/reveo/errors';
import { FAKE_REVEO } from '../src/adapters/reveo/fake-reveo-crm';
import { importLegacyBot } from '../src/kochirish/bot-import';
import { setSetting } from '../src/settings/settings';
import { botEvent } from './support/bot';
import { blok, seedLoyiha } from './support/katalog';
import { signInitData, tmaAuth, type TelegramTestUser } from './support/init-data';
import { bitimlar, leadlar, vazifalar } from './support/reveo';
import { createTestApp, type TestApp } from './support/test-app';

const aziz = { id: 700000001, first_name: 'Aziz', last_name: 'Karimov', username: 'aziz_k', language_code: 'uz' };
const DIRECT = "Telegram (to'g'ridan-to'g'ri)";
const F = FAKE_REVEO.fields;
/** What the Reveo CRM cache sync (#31) calls on every tick: reads only. */
const READS: string[] = ['getPipelines', 'getFields', 'getMembers', 'listDeals', 'listContacts'];

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function auth(user: TelegramTestUser = aziz, startParam?: string) {
  return tmaAuth(signInitData(user, { authDate: t.clock.now(), startParam }));
}

function postAriza(payload: Record<string, unknown>, user: TelegramTestUser = aziz, startParam?: string) {
  return t.app.inject({ method: 'POST', url: '/api/arizalar', headers: auth(user, startParam), payload });
}

describe('Ariza formasi → Reveo CRM (POST /leads)', () => {
  it('sends one lead with the note as comment, the fields and the Manba; a new Bitim gets a call task', async () => {
    const res = await postAriza({ name: 'Aziz', phone: '90 123 45 67' });

    expect(res.statusCode).toBe(201);
    const id = res.json().id as number;
    expect(leadlar(t.reveo)).toEqual([
      {
        name: 'Aziz',
        phone: '+998901234567',
        title: 'Aziz — Telegram bot',
        comment: expect.any(String),
        pipelineId: FAKE_REVEO.pipelineId,
        externalId: `ariza-${id}`,
        utm: { source: DIRECT },
        fields: {
          [F.daraja]: 'sovuq', // Daraja (#18)
          [F.arizaTuri]: 'Ariza formasi',
          [F.manba]: DIRECT,
          [F.telegram]: '@aziz_k · tg://user?id=700000001',
        },
      },
    ]);
    const [bitim] = bitimlar(t.reveo);
    expect(bitimlar(t.reveo)).toHaveLength(1);
    expect(bitim).toMatchObject({
      pipelineId: FAKE_REVEO.pipelineId,
      inbox: true,
      title: 'Aziz — Telegram bot',
      externalId: `ariza-${id}`,
      utm: { source: DIRECT },
      contact: { name: 'Aziz', phones: ['+998901234567'] },
      fields: { [F.daraja]: 'sovuq', [F.arizaTuri]: 'Ariza formasi', [F.manba]: DIRECT },
    });
    expect(bitim!.notes).toHaveLength(1);
    expect(bitim!.notes[0]).toContain('Telefon: +998901234567');
    expect(bitim!.notes[0]).toContain('Telegram: @aziz_k · ID 700000001');
    expect(bitim!.notes[0]).toContain('Til: UZ');
    expect(bitim!.tasks).toEqual([
      expect.objectContaining({
        text: "Qo'ng'iroq qilish: Ariza formasi — Aziz, +998901234567",
        type: 'call',
        dueAt: '2026-11-23T05:15:00.000Z', // Monday 10:00 Tashkent + 15 min
        assigneeId: null,
        doneAt: null,
        ref: `ariza-${id}`,
      }),
    ]);
    // Reveo robots assign the Bitim; a call task sends no type (Reveo's default is `call`).
    const [, task] = t.reveo.callsOf('createTask')[0]!;
    expect(task).not.toHaveProperty('assigneeId');
    expect(task).not.toHaveProperty('type');
    expect(await t.app.arizalar.crmIds(id)).toEqual({ bitimId: bitim!.id, leadStatus: 'created', status: 'sent' });
  });

  it('writes the Bitim and its contact into the cache and links the contact to the Ariza', async () => {
    const { id } = (await postAriza({ name: 'Aziz', phone: '90 123 45 67' })).json();
    const [bitim] = bitimlar(t.reveo);

    const deal = await t.db.query('SELECT id, stage_id, stage_kind, title, contact_id, fields FROM reveo_deal');
    expect(deal.rows).toEqual([
      {
        id: bitim!.id,
        stage_id: FAKE_REVEO.stages.yangi,
        stage_kind: 'open',
        title: 'Aziz — Telegram bot',
        contact_id: bitim!.contact!.id,
        fields: expect.objectContaining({ [F.daraja]: 'sovuq' }),
      },
    ]);
    const contact = await t.db.query('SELECT id, name, phones FROM reveo_contact');
    expect(contact.rows).toEqual([{ id: bitim!.contact!.id, name: 'Aziz', phones: ['+998901234567'] }]);
    const ariza = await t.db.query('SELECT crm_contact_id FROM ariza WHERE id = $1', [id]);
    expect(ariza.rows[0].crm_contact_id).toMatch(/^ct_/);
    expect(ariza.rows[0].crm_contact_id).toBe(bitim!.contact!.id);
  });

  it('sends only the fields whose id is set', async () => {
    await t.close();
    t = await createTestApp({ reveo: { fields: { daraja: F.daraja } } });

    await postAriza({ name: 'Aziz', phone: '90 123 45 67' });

    expect(leadlar(t.reveo)[0]!.fields).toEqual({ [F.daraja]: 'sovuq' });

    await t.close();
    t = await createTestApp({ reveo: { fields: {} } });
    await postAriza({ name: 'Aziz', phone: '90 123 45 67' });
    expect(leadlar(t.reveo)[0]).not.toHaveProperty('fields');
    expect(bitimlar(t.reveo)).toHaveLength(1);
  });

  it('rejects an unknown Loyiha or Planirovka, a bad phone and an empty name', async () => {
    expect((await postAriza({ name: 'Aziz', phone: '901234567', loyihaId: 999999 })).statusCode).toBe(400);
    expect((await postAriza({ name: 'Aziz', phone: '901234567', planirovkaId: 999999 })).statusCode).toBe(400);
    expect((await postAriza({ name: 'Aziz', phone: '12345' })).statusCode).toBe(400);
    expect((await postAriza({ name: ' ', phone: '901234567' })).statusCode).toBe(400);
    expect(t.reveo.calls).toEqual([]);
  });
});

describe('one Mijoz = at most one open Bitim (Reveo CRM joins by phone)', () => {
  it('a Mijoz with an open Bitim in Reveo CRM: the Ariza joins it, the note lands there, the Daraja field is written', async () => {
    const contact = t.reveo.addContact({ name: 'Aziz aka', phones: ['+998901234567'] });
    const eski = t.reveo.addDeal({ title: 'Eski bitim', contactId: contact.id, stageId: FAKE_REVEO.stages.boglanildi });

    const res = await postAriza({ name: 'Aziz', phone: '90 123 45 67' });

    expect(res.statusCode).toBe(201);
    expect(bitimlar(t.reveo)).toHaveLength(1);
    const [bitim] = bitimlar(t.reveo);
    expect(bitim).toMatchObject({ id: eski.id, title: 'Eski bitim', fields: { [F.daraja]: 'sovuq' } });
    expect(bitim!.notes).toHaveLength(1);
    expect(bitim!.notes[0]).toContain('Ariza: Ariza formasi');
    expect(bitim!.tasks).toEqual([expect.objectContaining({ text: expect.stringContaining('Ariza formasi') })]);
    expect(await t.app.arizalar.crmIds(res.json().id)).toEqual({ bitimId: eski.id, leadStatus: 'joined', status: 'sent' });
    const ariza = await t.db.query('SELECT crm_contact_id FROM ariza WHERE id = $1', [res.json().id]);
    expect(ariza.rows[0].crm_contact_id).toBe(contact.id);
  });

  it('a repeat Ariza joins the open Bitim the first one opened', async () => {
    const { bloklar } = await seedLoyiha(t.db, { bloklar: [blok('A', [{}, { xonalar: 3, maydon: 80 }])] });
    const [p1, p2] = bloklar[0]!.planirovkalar;

    expect((await postAriza({ name: 'Aziz', phone: '+998 90 123-45-67', planirovkaId: p1!.id })).statusCode).toBe(201);
    // Same minute: the same call task (text and time) — Reveo CRM answers `existing`, one call is enough.
    expect((await postAriza({ name: 'Aziz', phone: '901234567', planirovkaId: p2!.id })).statusCode).toBe(201);
    t.clock.advance({ minutes: 20 });
    expect((await postAriza({ name: 'Aziz', phone: '901234567' })).statusCode).toBe(201);

    expect(t.reveo.contacts()).toHaveLength(1);
    expect(bitimlar(t.reveo)).toHaveLength(1);
    expect(bitimlar(t.reveo)[0]!.notes).toHaveLength(3);
    expect(vazifalar(t.reveo).map((x) => x.dueAt)).toEqual(['2026-11-23T05:15:00.000Z', '2026-11-23T05:35:00.000Z']);
  });

  it('a new Bitim when the earlier one was closed', async () => {
    await postAriza({ name: 'Aziz', phone: '90 123 45 67' });
    t.reveo.moveDeal(bitimlar(t.reveo)[0]!.id, FAKE_REVEO.stages.sotildi);
    t.clock.advance({ minutes: 30 });

    await postAriza({ name: 'Aziz', phone: '90 123 45 67' });

    expect(t.reveo.contacts()).toHaveLength(1);
    expect(bitimlar(t.reveo)).toHaveLength(2);
  });

  it('two Arizalar at the same moment still make one Bitim', async () => {
    const { id: loyihaId } = await seedLoyiha(t.db, { nomi: 'Sayhun' });
    const [a, b] = await Promise.all([
      postAriza({ name: 'Aziz', phone: '90 123 45 67' }),
      postAriza({ name: 'Aziz', phone: '90 123 45 67', loyihaId }),
    ]);

    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(bitimlar(t.reveo)).toHaveLength(1);
  });
});

describe('note and Manba', () => {
  it('writes Loyiha, Blok, Planirovka and both Manbalar; the Manba goes as utm.source and the Manba field', async () => {
    const { bloklar } = await seedLoyiha(t.db, {
      nomi: 'Jozibali Maskan',
      bloklar: [blok('B', [{ xonalar: 2, maydon: 54.5, boshlangichNarx: 455_500_000 }])],
    });
    await t.app.inject({ method: 'GET', url: '/api/me', headers: auth(aziz, 'src_facebook') });

    await postAriza({ name: 'Aziz', phone: '901234567', planirovkaId: bloklar[0]!.planirovkalar[0]!.id }, aziz, 'src_insta');

    const [bitim] = bitimlar(t.reveo);
    expect(bitim!.title).toBe('Aziz — Jozibali Maskan');
    expect(bitim!.utm).toEqual({ source: 'insta' });
    expect(bitim!.fields[F.manba]).toBe('insta');
    const note = bitim!.notes[0]!;
    expect(note).toContain('Loyiha: Jozibali Maskan');
    expect(note).toContain('Blok: B');
    expect(note).toContain("Planirovka: 2 xonali, 54,5 m², 455 500 000 so'mdan");
    expect(note).toContain('Manba: birinchi — facebook; oxirgi — insta');
    expect(note).toContain('Til: UZ');
  });

  it("says «Narx so'rov bo'yicha» for a Planirovka without a price, and takes a Loyiha alone", async () => {
    const { id: loyihaId, bloklar } = await seedLoyiha(t.db, {
      nomi: 'Sayhun',
      bloklar: [blok('A', [{ xonalar: 1, maydon: 32 }])],
    });

    await postAriza({ name: 'Aziz', phone: '901234567', planirovkaId: bloklar[0]!.planirovkalar[0]!.id });
    await postAriza({ name: 'Aziz', phone: '901234567', loyihaId });

    const [withPlan, withLoyiha] = bitimlar(t.reveo)[0]!.notes;
    expect(withPlan).toContain("Planirovka: 1 xonali, 32 m², Narx so'rov bo'yicha");
    expect(withLoyiha).toContain('Loyiha: Sayhun');
    expect(withLoyiha).not.toContain('Planirovka:');
  });

  it('a Mijoz without a username: the Telegram field is the link alone', async () => {
    const bobur = { id: 700000009, first_name: 'Bobur', language_code: 'uz' };
    await postAriza({ name: 'Bobur', phone: '931112233' }, bobur);

    expect(bitimlar(t.reveo)[0]!.fields[F.telegram]).toBe('tg://user?id=700000009');
    expect(bitimlar(t.reveo)[0]!.notes[0]).toContain('Telegram: ID 700000009');
  });
});

describe('task deadline: 15 minutes of working time', () => {
  it('moves past the end of the working day to the next morning', async () => {
    t.clock.set(new Date('2026-11-23T13:55:00Z')); // Mon 18:55 Tashkent
    await postAriza({ name: 'Aziz', phone: '901234567' });
    expect(vazifalar(t.reveo)[0]!.dueAt).toBe('2026-11-24T04:10:00.000Z'); // Tue 9:10
  });

  it('skips Sunday', async () => {
    t.clock.set(new Date('2026-11-28T15:00:00Z')); // Sat 20:00
    await postAriza({ name: 'Aziz', phone: '901234567' });
    expect(vazifalar(t.reveo)[0]!.dueAt).toBe('2026-11-30T04:15:00.000Z'); // Mon 9:15
  });

  it('takes the minutes and the working hours from settings', async () => {
    await setSetting(
      t.db,
      'crmTaskDue',
      { minutes: 30, workingHours: { start: '08:00', end: '20:00', days: [1, 2, 3, 4, 5, 6, 7] } },
      t.clock.now(),
    );
    await postAriza({ name: 'Aziz', phone: '901234567' });
    expect(vazifalar(t.reveo)[0]!.dueAt).toBe('2026-11-23T05:30:00.000Z');
  });
});

const GROUP = '-1001234567890';
const ADMIN = '800000001';

async function myArizalar(user: TelegramTestUser = aziz) {
  const res = await t.app.inject({ method: 'GET', url: '/api/arizalar', headers: auth(user) });
  expect(res.statusCode).toBe(200);
  return res.json();
}

/** Moves the clock in 5-minute steps, running jobs after each step. */
async function retryFor(minutes: number) {
  for (let m = 0; m < minutes; m += 5) {
    t.clock.advance({ minutes: 5 });
    await t.runJobs();
  }
}

describe('Reveo CRM is down', () => {
  beforeEach(async () => {
    await setSetting(t.db, 'managersGroupId', GROUP, t.clock.now());
    await setSetting(t.db, 'admins', [ADMIN], t.clock.now());
  });

  it('accepts the Ariza, tells the managers group, and delivers it once Reveo CRM is back', async () => {
    t.reveo.fail('unavailable');

    const res = await postAriza({ name: 'Aziz', phone: '901234567' });

    expect(res.statusCode).toBe(201);
    expect((await myArizalar()).arizalar).toEqual([expect.objectContaining({ id: res.json().id, tur: 'form' })]);
    const toGroup = t.messenger.deliveredTo(GROUP);
    expect(toGroup).toHaveLength(1);
    expect(toGroup[0]!.text).toContain("Reveo CRM'ga yuborilmadi");
    expect(toGroup[0]!.text).toContain('+998901234567');

    await retryFor(15); // still down: no new group messages
    expect(t.messenger.deliveredTo(GROUP)).toHaveLength(1);

    t.reveo.recover();
    await retryFor(5);
    expect(bitimlar(t.reveo)).toHaveLength(1);
    expect(bitimlar(t.reveo)[0]!.notes).toHaveLength(1);
    expect(vazifalar(t.reveo)).toHaveLength(1);

    await retryFor(30); // delivered Arizalar are not sent again
    expect(t.reveo.callsOf('createLead')).toHaveLength(1);
    expect(t.reveo.callsOf('createTask')).toHaveLength(1);
  });

  it('retries every 5 minutes for 24 hours, then gives up and alerts «qo\'lda kiriting»', async () => {
    t.reveo.fail('unavailable');
    await postAriza({ name: 'Aziz', phone: '901234567' });
    const attempts = () => t.reveo.calls.filter((c) => c.method === 'createLead').length;
    expect(attempts()).toBe(1);

    await retryFor(10);
    expect(attempts()).toBe(3);

    await retryFor(24 * 60 - 10);
    // first attempt + one every 5 minutes up to and including the 24th hour
    expect(attempts()).toBe(1 + (24 * 60) / 5);
    const last = t.messenger.deliveredTo(GROUP).at(-1)!;
    expect(last.text).toContain("24 soat davomida Reveo CRM'ga yuborilmadi — qo'lda kiriting");
    expect(t.messenger.deliveredTo(ADMIN).at(-1)!.text).toContain("24 soat davomida Reveo CRM'ga yuborilmadi");

    t.reveo.recover();
    await retryFor(60);
    expect(attempts()).toBe(1 + (24 * 60) / 5);
    expect(bitimlar(t.reveo)).toEqual([]);
  }, 180_000); // ~300 job ticks (every job): seconds alone, much slower under the full parallel run

  it('a refused request (4xx) is retried like any other failure', async () => {
    await t.close();
    t = await createTestApp({ reveo: { pipelineId: 'plp_yoq' } });
    await setSetting(t.db, 'managersGroupId', GROUP, t.clock.now());

    const res = await postAriza({ name: 'Aziz', phone: '901234567' });

    expect(res.statusCode).toBe(201);
    expect(t.messenger.deliveredTo(GROUP)[0]!.text).toContain("Reveo CRM'ga yuborilmadi");
    await retryFor(10);
    expect(t.reveo.calls.filter((c) => c.method === 'createLead')).toHaveLength(3);
    expect(bitimlar(t.reveo)).toEqual([]);
  });

  it('a lead that reached Reveo CRM but whose answer was lost: the resend is a duplicate, no second Bitim or task', async () => {
    const createLead = t.reveo.createLead.bind(t.reveo);
    t.reveo.createLead = async (lead) => {
      await createLead(lead);
      throw new CrmUnavailableError('Reveo CRM timeout (test)');
    };
    const { id } = (await postAriza({ name: 'Aziz', phone: '901234567' })).json();
    t.reveo.createLead = createLead;
    expect(bitimlar(t.reveo)).toHaveLength(1);
    expect(vazifalar(t.reveo)).toEqual([]);

    await retryFor(5);

    expect(bitimlar(t.reveo)).toHaveLength(1);
    expect(vazifalar(t.reveo)).toHaveLength(1);
    expect(await t.app.arizalar.crmIds(id)).toEqual({
      bitimId: bitimlar(t.reveo)[0]!.id,
      leadStatus: 'duplicate',
      status: 'sent',
    });
  });

  it('does not repeat steps that were already done (Bitim read failed after the lead)', async () => {
    const getDeal = t.reveo.getDeal.bind(t.reveo);
    t.reveo.getDeal = async () => {
      t.reveo.getDeal = getDeal;
      throw new CrmUnavailableError('Reveo CRM down (test)');
    };
    const { id } = (await postAriza({ name: 'Aziz', phone: '901234567' })).json();

    await retryFor(5);

    expect(t.reveo.callsOf('createLead')).toHaveLength(1);
    expect(bitimlar(t.reveo)).toHaveLength(1);
    expect(vazifalar(t.reveo)).toHaveLength(1);
    expect(await t.app.arizalar.crmIds(id)).toEqual(expect.objectContaining({ leadStatus: 'created', status: 'sent' }));
  });

  it('a task retried later keeps the deadline of the first try, so Reveo CRM does not get a second task', async () => {
    const createTask = t.reveo.createTask.bind(t.reveo);
    t.reveo.createTask = async (dealId, task) => {
      await createTask(dealId, task); // reached Reveo CRM, the answer was lost
      t.reveo.createTask = createTask;
      throw new CrmUnavailableError('Reveo CRM timeout (test)');
    };
    await postAriza({ name: 'Aziz', phone: '901234567' });

    await retryFor(5);

    expect(t.reveo.callsOf('createTask').map(([, task]) => task.dueAt)).toEqual([
      '2026-11-23T05:15:00.000Z',
      '2026-11-23T05:15:00.000Z',
    ]);
    expect(vazifalar(t.reveo)).toEqual([expect.objectContaining({ dueAt: '2026-11-23T05:15:00.000Z' })]);
  });

  it('survives a server restart', async () => {
    t.reveo.fail('unavailable');
    await postAriza({ name: 'Aziz', phone: '901234567' });

    await t.restart();
    t.reveo.recover();
    await retryFor(5);

    expect(vazifalar(t.reveo)).toHaveLength(1);
  });

  it('alerts admins at once on a key error, only once until delivery works again', async () => {
    t.reveo.fail('auth');

    await postAriza({ name: 'Aziz', phone: '901234567' });
    expect(t.messenger.deliveredTo(ADMIN)).toHaveLength(1);
    expect(t.messenger.deliveredTo(ADMIN)[0]!.text).toContain('🔐 Reveo CRM kaliti ishlamayapti: REVEO_CRM_API_KEY');

    await retryFor(30);
    expect(t.messenger.deliveredTo(ADMIN)).toHaveLength(1);

    t.reveo.recover();
    await retryFor(5);
    expect(vazifalar(t.reveo)).toHaveLength(1);

    t.reveo.fail('auth');
    await postAriza({ name: 'Aziz', phone: '901234568' });
    expect(t.messenger.deliveredTo(ADMIN)).toHaveLength(2);
  });
});

describe('spam protection', () => {
  it('treats the same Ariza sent twice in a row as one', async () => {
    const first = await postAriza({ name: 'Aziz', phone: '901234567' });
    const again = await postAriza({ name: 'Aziz', phone: '901234567' });

    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(first.json().id);
    expect(vazifalar(t.reveo)).toHaveLength(1);
    expect((await myArizalar()).arizalar).toHaveLength(1);
  });

  it('limits a Mijoz to 5 Arizalar an hour', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await postAriza({ name: 'Aziz', phone: `90123456${i}` })).statusCode).toBe(201);
    }
    expect((await postAriza({ name: 'Aziz', phone: '901234569' })).statusCode).toBe(429);
    expect(t.reveo.callsOf('createLead')).toHaveLength(5);

    t.clock.advance({ hours: 1 });
    expect((await postAriza({ name: 'Aziz', phone: '901234569' })).statusCode).toBe(201);
  });
});

describe('Mijoz Arizalari', () => {
  it('lists own Arizalar and the contact to prefill the form', async () => {
    expect(await myArizalar()).toEqual({ kontakt: { name: 'Aziz Karimov', phone: null }, arizalar: [] });

    await postAriza({ name: 'Aziz', phone: '901234567' });

    const mine = await myArizalar();
    expect(mine.kontakt).toEqual({ name: 'Aziz Karimov', phone: '+998901234567' });
    expect(mine.arizalar).toHaveLength(1);
    const other = { ...aziz, id: 700000002 };
    expect((await myArizalar(other)).arizalar).toEqual([]);
  });

  it('keeps Arizalar after /restart in the bot', async () => {
    await postAriza({ name: 'Aziz', phone: '901234567' });

    await botEvent(t, aziz, { type: 'command', name: 'restart' });

    expect((await myArizalar()).arizalar).toHaveLength(1);
    expect((await myArizalar()).kontakt.phone).toBe('+998901234567');
  });
});

describe('Ariza module (other entry points)', () => {
  it('a booking Ariza: its title, a meeting-type task at the visit time and extra note lines', async () => {
    await botEvent(t, aziz, { type: 'start' });
    const visitAt = new Date('2026-11-25T06:00:00Z');

    const { id } = await t.app.arizalar.create({
      tur: 'visit',
      telegramId: '700000001',
      name: 'Aziz',
      phone: '+998901234567',
      izoh: ['Sana: 25.11.2026, 11:00'],
      taskDueAt: visitAt,
      bitimNomi: "Ko'rish: Sayhun, 25.11.2026 11:00 — Aziz",
    });

    const [bitim] = bitimlar(t.reveo);
    expect(bitim!.title).toBe("Ko'rish: Sayhun, 25.11.2026 11:00 — Aziz");
    expect(bitim!.fields).toMatchObject({ [F.arizaTuri]: "Ko'rishga yozilish", [F.daraja]: 'iliq' }); // yozilish → iliq (#18)
    expect(bitim!.notes[0]).toContain("Ko'rishga yozilish");
    expect(bitim!.notes[0]).toContain('Sana: 25.11.2026, 11:00');
    expect(bitim!.tasks).toEqual([
      expect.objectContaining({
        text: "Uchrashuv: Ko'rishga yozilish — Aziz, +998901234567",
        type: FAKE_REVEO.taskTypes.meeting,
        dueAt: visitAt.toISOString(),
        ref: `ariza-${id}`,
      }),
    ]);
    expect(await t.app.arizalar.crmIds(id)).toEqual({ bitimId: bitim!.id, leadStatus: 'created', status: 'sent' });
  });

  it('a booking without the meeting task type set goes with Reveo\'s default type', async () => {
    await t.close();
    t = await createTestApp({ reveo: { taskTypeMeeting: undefined } });
    await botEvent(t, aziz, { type: 'start' });

    await t.app.arizalar.create({
      tur: 'visit',
      telegramId: '700000001',
      name: 'Aziz',
      phone: '+998901234567',
      taskDueAt: new Date('2026-11-25T06:00:00Z'),
    });

    expect(t.reveo.callsOf('createTask')[0]![1]).not.toHaveProperty('type');
    expect(vazifalar(t.reveo)).toEqual([expect.objectContaining({ type: 'call' })]);
  });

  it('«Menejer kerak» without a phone: the lead goes without one, «Bog\'lanish» task', async () => {
    await botEvent(t, aziz, { type: 'start' });

    await t.app.arizalar.create({ tur: 'human', telegramId: '700000001', name: 'Aziz Karimov' });

    expect(leadlar(t.reveo)).toEqual([expect.not.objectContaining({ phone: expect.anything() })]);
    expect(leadlar(t.reveo)[0]).toMatchObject({ name: 'Aziz Karimov', fields: { [F.arizaTuri]: 'Menejer kerak' } });
    expect(bitimlar(t.reveo)).toEqual([expect.objectContaining({ contact: expect.objectContaining({ phones: [] }) })]);
    expect(vazifalar(t.reveo)).toEqual([
      expect.objectContaining({ text: "Bog'lanish: Menejer kerak — Aziz Karimov", type: 'call' }),
    ]);
  });
});

describe('«Ulashish» → Ariza (#16)', () => {
  it('an Ariza from a shared link goes to Reveo CRM with Manba «mijoz ulashdi» and who shared it', async () => {
    const { bloklar } = await seedLoyiha(t.db, { bloklar: [blok('A', [{ xonalar: 2, maydon: 54 }])] });
    const planirovkaId = bloklar[0]!.planirovkalar[0]!.id;
    const dilnoza = { id: 700000002, first_name: 'Dilnoza', language_code: 'uz' };

    const share = await t.app.inject({ method: 'POST', url: '/api/ulashish', headers: auth(), payload: { planirovkaId } });
    const startParam = new URL(share.json().url).searchParams.get('startapp')!;
    await t.app.inject({ method: 'GET', url: '/api/me', headers: auth(dilnoza, startParam) });
    const res = await postAriza({ name: 'Dilnoza', phone: '931112233', planirovkaId }, dilnoza, startParam);

    expect(res.statusCode).toBe(201);
    const [bitim] = bitimlar(t.reveo);
    expect(bitim!.utm).toEqual({ source: 'mijoz ulashdi' });
    expect(bitim!.fields[F.manba]).toBe('mijoz ulashdi');
    expect(bitim!.notes[0]).toContain('oxirgi — mijoz ulashdi');
    expect(bitim!.notes[0]).toContain(`Ulashgan: Aziz Karimov · @aziz_k · ID 700000001 (Planirovka #${planirovkaId})`);
  });
});

describe('old bot data (#8)', () => {
  const leads = [
    {
      id: 'L-1',
      user_id: 700000001,
      name: 'Aziz Karimov',
      phone: '+998901234567',
      type: 'form',
      source: 'src_tg_ads',
      amo_lead_id: 7770001,
      amo_contact_id: 5550001,
      created_at: '2026-10-01T09:30:00+05:00',
    },
  ];
  const importOld = () =>
    importLegacyBot(t.db, { leadsJsonl: leads.map((l) => JSON.stringify(l)).join('\n') }, t.clock.now());

  it('old Arizalar show up among the Mijoz Arizalar and are never sent to Reveo CRM', async () => {
    await importOld();
    await t.runJobs();
    await t.runJobs(); // idempotent

    const mine = await myArizalar();
    expect(mine.arizalar).toEqual([expect.objectContaining({ tur: 'form', createdAt: '2026-10-01T04:30:00.000Z' })]);
    expect(mine.kontakt.phone).toBe('+998901234567');
    // Only the cache sync reads Reveo CRM; nothing is written there.
    expect(t.reveo.calls.filter((c) => !READS.includes(c.method))).toEqual([]);
  });

  it('a new Ariza without a phone goes with the phone the old bot knew', async () => {
    await importOld();

    await t.app.arizalar.create({ tur: 'human', telegramId: '700000001', name: 'Aziz' });

    expect(leadlar(t.reveo)).toEqual([expect.objectContaining({ phone: '+998901234567' })]);
    expect(bitimlar(t.reveo)[0]!.notes[0]).toContain('Telefon: +998901234567');
  });
});
