import type { AdminBitimKartaResponse, AdminBitimVazifaResponse } from '@yh/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_REVEO } from '../src/adapters/reveo/fake-reveo-crm';
import { adminLogin } from './support/admin';
import { signInitData, tmaAuth } from './support/init-data';
import { callsBesidesSync } from './support/reveo';
import { createTestApp, type TestApp } from './support/test-app';

// Admin Bitim card (#36): the deal's contact edited and tasks added in the fake Reveo CRM,
// audited in the card's «tarix»; the Mijoz's own phone stays as the bot has it.

const M = FAKE_REVEO.members;

let t: TestApp;
let menejer: { cookie: string };
beforeEach(async () => {
  t = await createTestApp();
  menejer = await adminLogin(t, 'menejer', { nomi: 'Menejer Nodira' });
});
afterEach(async () => {
  await t.close();
});

async function karta(id: string): Promise<AdminBitimKartaResponse> {
  const res = await t.app.inject({ method: 'GET', url: `/admin/api/bitimlar/${id}`, headers: menejer });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

function kontakt(id: string, payload: unknown, headers: { cookie: string } = menejer) {
  return t.app.inject({ method: 'PATCH', url: `/admin/api/bitimlar/${id}/contact`, headers, payload: payload as object });
}

function vazifa(id: string, payload: unknown, headers: { cookie: string } = menejer) {
  return t.app.inject({ method: 'POST', url: `/admin/api/bitimlar/${id}/tasks`, headers, payload: payload as object });
}

/** Aziz sends an Ariza from the bot; the deal and its contact are cached. */
async function botBitim() {
  const aziz = { id: 700000001, first_name: 'Aziz', username: 'aziz_k', language_code: 'uz' };
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/arizalar',
    headers: tmaAuth(signInitData(aziz, { authDate: t.clock.now() })),
    payload: { name: 'Aziz', phone: '90 777 66 55' },
  });
  expect(res.statusCode).toBe(201);
  await t.runJobs();
  return t.reveo.deals()[0]!;
}

/** A deal made inside Reveo CRM, cached by the pull five minutes later. */
async function qolBitim(seed: Parameters<TestApp['reveo']['addDeal']>[0] = {}) {
  await t.runJobs();
  const deal = t.reveo.addDeal({ title: 'Qo‘lda', assigneeId: M.dilshod, ...seed });
  t.clock.advance({ minutes: 5 });
  await t.runJobs();
  return deal;
}

describe('PATCH /admin/api/bitimlar/:id/contact', () => {
  it("changes the contact's name and phones in Reveo CRM (+998 form); the Mijoz's bot phone stays", async () => {
    const deal = await botBitim();
    const contactId = deal.contact!.id;
    const ikkinchi = await qolBitim({ title: 'Ikkinchi Bitim', contactId });

    const res = await kontakt(deal.id, { name: '  Aziz Karimov ', phones: ['90 111 22 33', '', '+998 (71) 200-00-00'] });

    expect(res.statusCode, res.body).toBe(200);
    const fake = t.reveo.contacts().find((c) => c.id === contactId)!;
    expect(fake).toMatchObject({ name: 'Aziz Karimov', phones: ['+998901112233', '+998712000000'] });
    expect(callsBesidesSync(t.reveo).filter((c) => c.method === 'patchContact').map((c) => c.args)).toEqual([
      [contactId, { name: '  Aziz Karimov ', phones: ['+998901112233', '+998712000000'] }],
    ]);
    expect(res.json().bitim.contact).toEqual({
      id: contactId,
      name: 'Aziz Karimov',
      phones: ['+998901112233', '+998712000000'],
      emails: [],
    });

    const card = await karta(deal.id);
    expect(card.mijozlar.map((m) => [m.name, m.phone])).toEqual([['Aziz', '+998907776655']]);
    expect(card.tarix).toEqual([
      {
        at: t.clock.now().toISOString(),
        admin: { id: expect.any(Number), nomi: 'Menejer Nodira' },
        action: 'contact',
        request: { contactId, name: '  Aziz Karimov ', phones: ['+998901112233', '+998712000000'] },
        result: 'ok',
      },
    ]);
    // The other deal of the same contact shows the new contact at once (the list and its card).
    expect((await karta(ikkinchi.id)).bitim.contact?.phones).toEqual(['+998901112233', '+998712000000']);
    const list = await t.app.inject({ method: 'GET', url: '/admin/api/bitimlar?q=karimov', headers: menejer });
    expect(list.json().jami).toBe(2);
  });

  it('only the name, or clearing it with null', async () => {
    const deal = await botBitim();

    expect((await kontakt(deal.id, { name: 'Aziz aka' })).json().bitim.contact).toMatchObject({
      name: 'Aziz aka',
      phones: ['+998907776655'],
    });
    expect((await kontakt(deal.id, { name: null })).json().bitim.contact.name).toBeNull();
  });

  it("passes Reveo CRM's contact errors through: bad_phones, bad_phone, nothing_to_change; audited", async () => {
    const deal = await botBitim();
    const before = t.reveo.contacts();

    const cases: Array<[unknown, string]> = [
      [{ phones: Array.from({ length: 11 }, (_, i) => `+9989012345${String(i).padStart(2, '0')}`) }, 'bad_phones'],
      [{ phones: ['qo‘ng‘iroq qiling'] }, 'bad_phone'],
      [{ phones: ['12'] }, 'bad_phone'],
      [{}, 'nothing_to_change'],
    ];
    for (const [body, code] of cases) {
      const res = await kontakt(deal.id, body);
      expect([res.statusCode, res.json()], JSON.stringify(body)).toEqual([400, { code }]);
    }
    const bad = await kontakt(deal.id, { name: 5 });
    expect([bad.statusCode, bad.json()]).toEqual([400, { code: 'bad_request' }]);

    expect(t.reveo.contacts()).toEqual(before);
    expect((await karta(deal.id)).tarix.map((a) => [a.action, a.result])).toEqual(
      [...cases.map(([, code]) => code), 'bad_request'].reverse().map((code) => ['contact', code]),
    );
  });

  it('a deal without a contact: 400 no_contact; a deal not in the cache: 404', async () => {
    const deal = await qolBitim({ contactId: null });

    expect((await kontakt(deal.id, { name: 'X' })).json()).toEqual({ code: 'no_contact' });
    expect((await kontakt('dl_yoq', { name: 'X' })).statusCode).toBe(404);
    expect(callsBesidesSync(t.reveo).filter((c) => c.method === 'patchContact')).toEqual([]);
  });
});

describe('POST /admin/api/bitimlar/:id/tasks', () => {
  const dueAt = '2026-11-24T05:00:00.000Z';

  it('creates the task (201 created); the same one again is 200 existing, not a second task', async () => {
    const deal = await qolBitim();

    const created = await vazifa(deal.id, { text: "Qo'ng'iroq qilish: narxni aytish", dueAt, assigneeId: M.malika });

    expect(created.statusCode, created.body).toBe(201);
    const body = created.json<AdminBitimVazifaResponse>();
    expect(body).toEqual({
      status: 'created',
      task: {
        id: expect.any(String),
        text: "Qo'ng'iroq qilish: narxni aytish",
        type: 'call',
        dueAt,
        doneAt: null,
        assigneeId: M.malika,
      },
    });
    expect(t.reveo.tasksOf(deal.id)).toEqual([expect.objectContaining({ id: body.task.id, assigneeId: M.malika, dueAt })]);

    const again = await vazifa(deal.id, { text: "Qo'ng'iroq qilish: narxni aytish", dueAt, assigneeId: M.malika });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ ...body, status: 'existing' });
    expect(t.reveo.tasksOf(deal.id)).toHaveLength(1);

    expect((await karta(deal.id)).tarix).toEqual([
      expect.objectContaining({ action: 'task', result: 'ok' }),
      {
        at: t.clock.now().toISOString(),
        admin: { id: expect.any(Number), nomi: 'Menejer Nodira' },
        action: 'task',
        request: { text: "Qo'ng'iroq qilish: narxni aytish", dueAt, assigneeId: M.malika },
        result: 'ok',
      },
    ]);
  });

  it("goes to the deal's assignee when none is given, to nobody with null", async () => {
    const deal = await qolBitim();

    expect((await vazifa(deal.id, { text: 'Birinchi', dueAt })).json().task.assigneeId).toBe(M.dilshod);
    expect((await vazifa(deal.id, { text: 'Ikkinchi', dueAt, assigneeId: null })).json().task.assigneeId).toBeNull();
    expect(t.reveo.tasksOf(deal.id).map((x) => [x.text, x.assigneeId])).toEqual([
      ['Birinchi', M.dilshod],
      ['Ikkinchi', null],
    ]);
  });

  it("passes Reveo CRM's task errors through (task_*, bad_due_at, assignee_not_in_team); audited", async () => {
    const deal = await qolBitim();

    const cases: Array<[unknown, string]> = [
      [{ text: '   ', dueAt }, 'task_empty'],
      [{ text: 'x'.repeat(501), dueAt }, 'task_too_long'],
      [{ text: 'Uchrashuv', dueAt: 'ertaga' }, 'bad_due_at'],
      [{ text: 'Uchrashuv', dueAt, assigneeId: 'mem_yoq' }, 'assignee_not_in_team'],
    ];
    for (const [body, code] of cases) {
      const res = await vazifa(deal.id, body);
      expect([res.statusCode, res.json()], JSON.stringify(body)).toEqual([400, { code }]);
    }
    const noDue = await vazifa(deal.id, { text: 'Uchrashuv' });
    expect([noDue.statusCode, noDue.json()]).toEqual([400, { code: 'bad_request' }]);

    expect(t.reveo.tasksOf(deal.id)).toEqual([]);
    expect((await karta(deal.id)).tarix.map((a) => a.result)).toEqual(
      [...cases.map(([, code]) => code), 'bad_request'].reverse(),
    );
  });

  it('Reveo CRM down → 503; a deal gone from Reveo CRM → 404 and it leaves the cache', async () => {
    const deal = await qolBitim();

    t.reveo.failNext(1, 'unavailable');
    const down = await vazifa(deal.id, { text: 'X', dueAt });
    expect([down.statusCode, down.json()]).toEqual([503, { code: 'reveo_unavailable' }]);
    expect(t.reveo.tasksOf(deal.id)).toEqual([]);

    t.reveo.deleteDeal(deal.id);
    const gone = await vazifa(deal.id, { text: 'X', dueAt });
    expect([gone.statusCode, gone.json()]).toEqual([404, { code: 'deal_not_found' }]);
    expect((await t.app.inject({ method: 'GET', url: `/admin/api/bitimlar/${deal.id}`, headers: menejer })).statusCode).toBe(404);
  });

  it('both roles; closed without a session', async () => {
    const deal = await botBitim();
    const administrator = await adminLogin(t, 'administrator');

    expect((await vazifa(deal.id, { text: 'Admin', dueAt }, administrator)).statusCode).toBe(201);
    expect((await kontakt(deal.id, { name: 'Admin tahriri' }, administrator)).statusCode).toBe(200);
    expect((await vazifa(deal.id, { text: 'Menejer', dueAt }, menejer)).statusCode).toBe(201);

    expect((await t.app.inject({ method: 'POST', url: `/admin/api/bitimlar/${deal.id}/tasks`, payload: { text: 'X', dueAt } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'PATCH', url: `/admin/api/bitimlar/${deal.id}/contact`, payload: { name: 'X' } })).statusCode).toBe(401);
  });
});
