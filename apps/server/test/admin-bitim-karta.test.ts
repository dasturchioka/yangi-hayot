import type { AdminBitimKartaResponse, AdminBitimSaqlandiResponse, AdminBitimXato } from '@yh/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_REVEO } from '../src/adapters/reveo/fake-reveo-crm';
import { setSetting } from '../src/settings/settings';
import { adminLogin } from './support/admin';
import { signInitData, tmaAuth } from './support/init-data';
import { callsBesidesSync } from './support/reveo';
import { createTestApp, type TestApp } from './support/test-app';

// Admin Bitim card (#35): GET /admin/api/bitimlar/:id from the cache, PATCH written to the fake
// Reveo CRM first, then cached; every attempt in the card's «tarix» (bitim_audit).

const S = FAKE_REVEO.stages;
const M = FAKE_REVEO.members;
const F = FAKE_REVEO.fields;
const BOT_ADMIN = '800000001';

let t: TestApp;
let menejer: { cookie: string };
beforeEach(async () => {
  t = await createTestApp();
  menejer = await adminLogin(t, 'menejer', { nomi: 'Menejer Nodira' });
});
afterEach(async () => {
  await t.close();
});

async function karta(id: string, headers: { cookie: string } = menejer): Promise<AdminBitimKartaResponse> {
  const res = await t.app.inject({ method: 'GET', url: `/admin/api/bitimlar/${id}`, headers });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

function patch(id: string, payload: unknown, headers: { cookie: string } = menejer) {
  return t.app.inject({ method: 'PATCH', url: `/admin/api/bitimlar/${id}`, headers, payload: payload as object });
}

const fakeDeal = (id: string) => t.reveo.deals().find((d) => d.id === id)!;

/** A deal made inside Reveo CRM, cached by the sync (the first run loads everything, later ones pull every 5 minutes). */
async function qolBitim(seed: Parameters<TestApp['reveo']['addDeal']>[0] = {}) {
  const deal = t.reveo.addDeal({ title: 'Yunusobod 2 xona', assigneeId: M.dilshod, ...seed });
  t.clock.advance({ minutes: 5 });
  await t.runJobs();
  return deal;
}

describe('GET /admin/api/bitimlar/:id', () => {
  it('gives the deal with its contact, fields, tags and source, and the editor meta', async () => {
    const ali = t.reveo.addContact({ name: 'Ali Valiyev', phones: ['+998901112233'], emails: ['ali@example.uz'] });
    t.reveo.addField({ id: 'fld_loyiha', name: 'Loyiha', type: 'list', options: ['Navoiy', 'Toshkent'], requiredStageIds: [S.korish] });
    t.reveo.addField({ id: 'fld_pasport', name: 'Pasport', type: 'text', entity: 'contact', requiredStageIds: [S.sotildi] });
    const deal = await qolBitim({
      contactId: ali.id,
      amount: 450_000_000,
      fields: { [F.daraja]: 'issiq', fld_loyiha: ['Navoiy'] },
      tags: ['vip'],
      source: 'manual',
      inbox: true,
    });

    const r = await karta(deal.id);

    expect(r.bitim).toEqual({
      id: deal.id,
      title: 'Yunusobod 2 xona',
      pipeline: { id: FAKE_REVEO.pipelineId, name: 'Sotuv' },
      stage: { id: S.yangi, name: 'Yangi', kind: 'open' },
      assignee: { id: M.dilshod, name: 'Dilshod' },
      contact: { id: ali.id, name: 'Ali Valiyev', phones: ['+998901112233'], emails: ['ali@example.uz'] },
      amount: 450_000_000,
      currency: 'UZS',
      inbox: true,
      botdan: false,
      source: 'manual',
      lostReason: null,
      fields: { [F.daraja]: 'issiq', fld_loyiha: ['Navoiy'] },
      tags: ['vip'],
      createdAt: deal.createdAt,
      updatedAt: deal.updatedAt,
      closedAt: null,
    });
    expect(r.mijozlar).toEqual([]);
    expect(r.tarix).toEqual([]);
    expect(r.meta.pipelines).toEqual([
      {
        id: FAKE_REVEO.pipelineId,
        name: 'Sotuv',
        stages: [
          { id: S.yangi, name: 'Yangi', kind: 'open' },
          { id: S.boglanildi, name: "Bog'lanildi", kind: 'open' },
          { id: S.korish, name: "Ko'rishga yozildi", kind: 'open' },
          { id: S.sotildi, name: 'Sotildi', kind: 'won' },
          { id: S.yoqotildi, name: "Yo'qotildi", kind: 'lost' },
        ],
        lostReasons: [...FAKE_REVEO.lostReasons],
      },
    ]);
    expect(r.meta.fields).toContainEqual({
      id: 'fld_loyiha',
      name: 'Loyiha',
      type: 'list',
      options: ['Navoiy', 'Toshkent'],
      entity: 'deal',
      requiredStageIds: [S.korish],
      groupName: null,
    });
    expect(r.meta.fields).toContainEqual(expect.objectContaining({ id: 'fld_pasport', entity: 'contact', requiredStageIds: [S.sotildi] }));
    expect(r.meta.members).toEqual([
      { id: M.dilshod, name: 'Dilshod', active: true },
      { id: M.malika, name: 'Malika', active: true },
    ]);
  });

  it('shows the linked Mijoz and their Arizalar, also on a deal opened by hand for their contact', async () => {
    const aziz = { id: 700000001, first_name: 'Aziz', username: 'aziz_k', language_code: 'uz' };
    const ariza = await t.app.inject({
      method: 'POST',
      url: '/api/arizalar',
      headers: tmaAuth(signInitData(aziz, { authDate: t.clock.now() })),
      payload: { name: 'Aziz', phone: '90 777 66 55' },
    });
    expect(ariza.statusCode).toBe(201);
    await t.runJobs();
    const botBitim = t.reveo.deals()[0]!;
    const qolda = await qolBitim({ title: 'Qayta kelgan', contactId: botBitim.contact!.id, stageId: S.boglanildi });
    const boshqa = await qolBitim({ title: 'Begona' });

    const bot = await karta(botBitim.id);
    expect(bot.bitim.botdan).toBe(true);
    expect(bot.mijozlar).toEqual([
      {
        telegramId: '700000001',
        name: 'Aziz',
        username: 'aziz_k',
        phone: '+998907776655',
        arizalar: [
          {
            id: ariza.json().id,
            tur: 'form',
            turNomi: 'Ariza formasi',
            createdAt: expect.any(String),
            loyihaNomi: null,
            crmStatus: 'sent',
            buBitimda: true,
          },
        ],
      },
    ]);

    const hand = await karta(qolda.id);
    expect(hand.bitim.botdan).toBe(false);
    expect(hand.mijozlar.map((m) => [m.name, m.arizalar.map((a) => a.buBitimda)])).toEqual([['Aziz', [false]]]);
    expect((await karta(boshqa.id)).mijozlar).toEqual([]);
  });

  it('answers 404 for a deal the cache does not have', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/admin/api/bitimlar/dl_yoq', headers: menejer });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'deal_not_found' });
  });
});

describe('PATCH /admin/api/bitimlar/:id', () => {
  it('writes to Reveo CRM with the cached stage as expectStageId, caches the answer and audits it', async () => {
    const deal = await qolBitim();
    t.clock.advance({ minutes: 5 });

    const res = await patch(deal.id, {
      stageId: S.korish,
      fields: { [F.daraja]: 'iliq', [F.manba]: 'instagram' },
      assigneeId: M.malika,
      title: 'Yunusobod 3 xona',
      amount: 1200,
      currency: 'USD',
    });

    expect(res.statusCode, res.body).toBe(200);
    const after = fakeDeal(deal.id);
    expect(after).toMatchObject({
      title: 'Yunusobod 3 xona',
      stage: { id: S.korish },
      assignee: { id: M.malika },
      amount: 1200,
      currency: 'USD',
      fields: { [F.daraja]: 'iliq', [F.manba]: 'instagram' },
    });
    expect(callsBesidesSync(t.reveo).filter((c) => c.method === 'patchDeal').map((c) => c.args)).toEqual([
      [
        deal.id,
        {
          stageId: S.korish,
          fields: { [F.daraja]: 'iliq', [F.manba]: 'instagram' },
          assigneeId: M.malika,
          title: 'Yunusobod 3 xona',
          amount: 1200,
          currency: 'USD',
          expectStageId: S.yangi,
        },
      ],
    ]);
    const { bitim } = res.json<AdminBitimSaqlandiResponse>();
    expect(bitim).toMatchObject({
      title: 'Yunusobod 3 xona',
      stage: { id: S.korish, name: "Ko'rishga yozildi", kind: 'open' },
      assignee: { id: M.malika, name: 'Malika' },
      amount: 1200,
      currency: 'USD',
      updatedAt: after.updatedAt,
    });

    // The cache has Reveo's answer: the list and the card show it before any sync.
    const list = await t.app.inject({ method: 'GET', url: `/admin/api/bitimlar?stageId=${S.korish}`, headers: menejer });
    expect(list.json().bitimlar.map((b: { id: string }) => b.id)).toEqual([deal.id]);
    const card = await karta(deal.id);
    expect(card.bitim).toEqual(bitim);
    expect(card.tarix).toEqual([
      {
        at: t.clock.now().toISOString(),
        admin: { id: expect.any(Number), nomi: 'Menejer Nodira' },
        action: 'deal',
        request: expect.objectContaining({ stageId: S.korish, expectStageId: S.yangi, title: 'Yunusobod 3 xona' }),
        result: 'ok',
      },
    ]);
  });

  it('clears values with null: a field, the amount and the assignee', async () => {
    const deal = await qolBitim({ amount: 100, fields: { [F.manba]: 'sayt', [F.daraja]: 'issiq' } });

    const res = await patch(deal.id, { fields: { [F.manba]: null }, amount: null, assigneeId: null });

    expect(res.statusCode, res.body).toBe(200);
    expect(fakeDeal(deal.id)).toMatchObject({ amount: null, assignee: null, fields: { [F.daraja]: 'issiq' } });
    expect(res.json().bitim).toMatchObject({ amount: null, assignee: null, fields: { [F.daraja]: 'issiq' } });
  });

  it('409: someone moved the deal; answers the deal as it is now and saves when resent with that stage', async () => {
    const deal = await qolBitim();
    t.clock.advance({ minutes: 2 });
    t.reveo.moveDeal(deal.id, S.boglanildi); // inside Reveo CRM, not yet synced

    const conflict = await patch(deal.id, { title: 'Yangi nom' });

    expect(conflict.statusCode).toBe(409);
    const body = conflict.json<AdminBitimXato>();
    expect(body.code).toBe('stage_mismatch');
    expect(body.currentDeal).toMatchObject({
      id: deal.id,
      title: 'Yunusobod 2 xona',
      stage: { id: S.boglanildi, name: "Bog'lanildi", kind: 'open' },
    });
    expect(fakeDeal(deal.id).title).toBe('Yunusobod 2 xona');
    expect((await karta(deal.id)).bitim.stage.id).toBe(S.boglanildi);

    const again = await patch(deal.id, { title: 'Yangi nom', expectStageId: body.currentDeal!.stage.id });

    expect(again.statusCode, again.body).toBe(200);
    expect(fakeDeal(deal.id)).toMatchObject({ title: 'Yangi nom', stage: { id: S.boglanildi } });
    expect((await karta(deal.id)).tarix.map((a) => a.result)).toEqual(['ok', 'stage_mismatch']);
  });

  it('a stale confirmed stage is still a 409 (the server sends what the admin confirmed)', async () => {
    const deal = await qolBitim();

    const res = await patch(deal.id, { title: 'X', expectStageId: S.korish });

    expect(res.statusCode).toBe(409);
    expect(res.json().currentDeal.stage.id).toBe(S.yangi);
  });

  it('400 required_fields with details; filling them in the same PATCH moves the deal', async () => {
    t.reveo.addField({ id: 'fld_loyiha', name: 'Loyiha', type: 'list', options: ['Navoiy', 'Toshkent'], requiredStageIds: [S.korish] });
    t.reveo.addField({ id: 'fld_pasport', name: 'Pasport', type: 'text', entity: 'contact', requiredStageIds: [S.sotildi] });
    const ali = t.reveo.addContact({ name: 'Ali', phones: ['+998901112233'] });
    const deal = await qolBitim({ contactId: ali.id });

    const missing = await patch(deal.id, { stageId: S.korish });

    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toEqual({
      code: 'required_fields',
      details: {
        stageId: S.korish,
        stageName: "Ko'rishga yozildi",
        fields: [{ id: 'fld_loyiha', name: 'Loyiha', type: 'list', entity: 'deal' }],
      },
    });
    expect(fakeDeal(deal.id).stage.id).toBe(S.yangi);

    const filled = await patch(deal.id, { stageId: S.korish, fields: { fld_loyiha: 'Navoiy' } });
    expect(filled.statusCode, filled.body).toBe(200);
    expect(fakeDeal(deal.id)).toMatchObject({ stage: { id: S.korish }, fields: { fld_loyiha: 'Navoiy' } });

    // A contact field cannot be filled from here: Reveo names it with entity «contact».
    const contact = await patch(deal.id, { stageId: S.sotildi });
    expect(contact.statusCode).toBe(400);
    expect(contact.json().details.fields).toEqual([{ id: 'fld_pasport', name: 'Pasport', type: 'text', entity: 'contact' }]);
    expect((await karta(deal.id)).tarix.map((a) => a.result)).toEqual(['required_fields', 'ok', 'required_fields']);
  });

  it('a lost stage needs a reason (lost_reason_required); with one the deal is lost', async () => {
    const deal = await qolBitim();

    const noReason = await patch(deal.id, { stageId: S.yoqotildi });
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json()).toEqual({ code: 'lost_reason_required' });
    expect((await patch(deal.id, { stageId: S.yoqotildi, lostReason: 'x' })).json()).toEqual({ code: 'lost_reason_required' });

    const lost = await patch(deal.id, { stageId: S.yoqotildi, lostReason: 'Narxi qimmat tuyuldi' });
    expect(lost.statusCode, lost.body).toBe(200);
    expect(lost.json().bitim).toMatchObject({ stage: { id: S.yoqotildi, kind: 'lost' }, lostReason: 'Narxi qimmat tuyuldi' });
    expect(fakeDeal(deal.id).lostReason).toBe('Narxi qimmat tuyuldi');
  });

  it("passes Reveo CRM's other 400 codes through and changes nothing", async () => {
    const deal = await qolBitim();
    const before = fakeDeal(deal.id);

    const cases: Array<[unknown, string]> = [
      [{ assigneeId: 'mem_yoq' }, 'assignee_not_in_team'],
      [{ fields: { fld_yoq: 1 } }, 'unknown_field:fld_yoq'],
      [{ fields: { [F.daraja]: 'olov' } }, 'bad_option:Daraja'],
      [{ title: '   ' }, 'title_required'],
      [{ amount: -5 }, 'bad_amount'],
      [{ currency: 'EUR' }, 'bad_currency'],
      [{ stageId: 'stg_yoq' }, 'stage_not_found'],
      [{}, 'nothing_to_change'],
    ];
    for (const [body, code] of cases) {
      const res = await patch(deal.id, body);
      expect([res.statusCode, res.json()], JSON.stringify(body)).toEqual([400, { code }]);
    }
    expect(fakeDeal(deal.id)).toEqual(before);
    expect((await karta(deal.id)).tarix.map((a) => a.result)).toEqual(cases.map(([, code]) => code).reverse());
  });

  it('refuses a malformed body without calling Reveo CRM (bad_request), audited', async () => {
    const deal = await qolBitim();
    const sent = () => callsBesidesSync(t.reveo).length;
    const calls = sent();

    for (const body of [{ amount: 'ko‘p' }, { fields: ['x'] }, { nimadir: 1 }, { assigneeId: 5 }]) {
      const res = await patch(deal.id, body);
      expect([res.statusCode, res.json()], JSON.stringify(body)).toEqual([400, { code: 'bad_request' }]);
    }
    expect(sent()).toBe(calls);
    const tarix = (await karta(deal.id)).tarix;
    expect(tarix).toHaveLength(4);
    expect(tarix[0]).toMatchObject({ action: 'deal', request: { assigneeId: 5 }, result: 'bad_request' });
  });

  it('a deal gone from Reveo CRM: 404 deal_not_found and it leaves the cache', async () => {
    const deal = await qolBitim();
    const rejected = await qolBitim({ title: 'Rad etilgan' });
    t.reveo.deleteDeal(deal.id);
    t.reveo.rejectDeal(rejected.id);

    const gone = await patch(deal.id, { title: 'X' });
    expect(gone.statusCode).toBe(404);
    expect(gone.json()).toEqual({ code: 'deal_not_found' });
    const rad = await patch(rejected.id, { title: 'X' });
    expect(rad.statusCode).toBe(409);
    expect(rad.json()).toEqual({ code: 'deal_rejected' });

    for (const id of [deal.id, rejected.id]) {
      expect((await t.app.inject({ method: 'GET', url: `/admin/api/bitimlar/${id}`, headers: menejer })).statusCode).toBe(404);
    }
    expect((await patch('dl_hech_qachon', { title: 'X' })).statusCode).toBe(404);
  });

  it('Reveo CRM down → 503 reveo_unavailable / reveo_rate_limited; the cache keeps the old deal', async () => {
    const deal = await qolBitim();

    t.reveo.failNext(1, 'unavailable');
    const down = await patch(deal.id, { title: 'X' });
    expect([down.statusCode, down.json()]).toEqual([503, { code: 'reveo_unavailable' }]);
    t.reveo.failNext(1, 'rate_limit');
    const limited = await patch(deal.id, { title: 'X' });
    expect([limited.statusCode, limited.json()]).toEqual([503, { code: 'reveo_rate_limited' }]);

    expect((await karta(deal.id)).bitim.title).toBe('Yunusobod 2 xona');
  });

  it('a rejected key → 502 reveo_auth and the bot admins are told once until the key works again', async () => {
    await setSetting(t.db, 'admins', [BOT_ADMIN], t.clock.now());
    const deal = await qolBitim();

    t.reveo.fail('auth');
    for (let i = 0; i < 2; i++) {
      const res = await patch(deal.id, { title: 'X' });
      expect([res.statusCode, res.json()]).toEqual([502, { code: 'reveo_auth' }]);
    }
    expect(t.messenger.deliveredTo(BOT_ADMIN)).toHaveLength(1);
    expect(t.messenger.deliveredTo(BOT_ADMIN)[0]!.text).toContain('🔐 Reveo CRM kaliti ishlamayapti');

    t.reveo.recover();
    expect((await patch(deal.id, { title: 'Y' })).statusCode).toBe(200);
    t.reveo.fail('auth');
    expect((await patch(deal.id, { title: 'Z' })).statusCode).toBe(502);
    expect(t.messenger.deliveredTo(BOT_ADMIN)).toHaveLength(2);
    expect((await karta(deal.id)).tarix.map((a) => a.result)).toEqual(['reveo_auth', 'ok', 'reveo_auth', 'reveo_auth']);
  });

  it('is open to both roles and closed without a session', async () => {
    const deal = await qolBitim();
    const administrator = await adminLogin(t, 'administrator', { nomi: 'Bosh admin' });

    expect((await karta(deal.id, administrator)).bitim.id).toBe(deal.id);
    expect((await patch(deal.id, { title: 'Admin tahriri' }, administrator)).statusCode).toBe(200);
    expect((await patch(deal.id, { title: 'Menejer tahriri' }, menejer)).statusCode).toBe(200);
    expect((await karta(deal.id)).tarix.map((a) => a.admin?.nomi)).toEqual(['Menejer Nodira', 'Bosh admin']);

    expect((await t.app.inject({ method: 'GET', url: `/admin/api/bitimlar/${deal.id}` })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'PATCH', url: `/admin/api/bitimlar/${deal.id}`, payload: { title: 'X' } })).statusCode).toBe(401);
    expect(fakeDeal(deal.id).title).toBe('Menejer tahriri');
  });
});
