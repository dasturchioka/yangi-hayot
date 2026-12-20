import type { AdminBitimDto, AdminBitimlarResponse } from '@yh/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_REVEO } from '../src/adapters/reveo/fake-reveo-crm';
import type { ReveoStage, ReveoStageKind } from '../src/adapters/reveo/reveo-crm';
import { adminLogin } from './support/admin';
import { signInitData, tmaAuth } from './support/init-data';
import { createTestApp, type TestApp } from './support/test-app';

// Admin «Bitimlar» list (#34): Reveo CRM deals from the cache, filled by the sync jobs (runJobs)
// from what FakeReveoCrm holds. Both roles; checked on the HTTP answers.

const S = FAKE_REVEO.stages;
const M = FAKE_REVEO.members;

let t: TestApp;
let menejer: { cookie: string };
beforeEach(async () => {
  t = await createTestApp();
  menejer = await adminLogin(t, 'menejer');
});
afterEach(async () => {
  await t.close();
});

async function list(query = '', headers: { cookie: string } = menejer): Promise<AdminBitimlarResponse> {
  const res = await t.app.inject({ method: 'GET', url: `/admin/api/bitimlar${query}`, headers });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

const titles = (r: AdminBitimlarResponse) => r.bitimlar.map((b) => b.title);

function stage(id: string, name: string, kind: ReveoStageKind, sortOrder: number): ReveoStage {
  return { id, name, kind, sortOrder, color: null, stuckDays: 0, shared: false, replyMinutes: 0 };
}

/**
 * Deals made inside Reveo CRM, one minute apart (so «newest change first» is
 * the reverse of this order), plus a second pipeline «Ijara».
 */
async function seed() {
  t.reveo.addPipeline({
    id: 'plp_ijara',
    name: 'Ijara',
    sortOrder: 1,
    isDefault: false,
    stages: [stage('stg_ijara_yangi', 'Yangi', 'open', 0), stage('stg_ijara_berildi', 'Berildi', 'won', 1)],
    lostReasons: [],
  });
  const gulnora = t.reveo.addContact({ name: "G'ulomova Gulnora", phones: ['+998901234567'] });
  const bobur = t.reveo.addContact({ name: 'Bobur Rahimov', phones: ['+998935550011', '+998712000000'] });
  const step = () => t.clock.advance({ minutes: 1 });

  t.reveo.addDeal({ title: 'Yunusobod 2 xona', contactId: gulnora.id, assigneeId: M.dilshod, amount: 450_000_000, inbox: true });
  step();
  t.reveo.addDeal({ title: "Chilonzor o'rta qavat", contactId: bobur.id, assigneeId: M.malika, stageId: S.korish });
  step();
  t.reveo.addDeal({ title: 'Ijara 1 xona', pipelineId: 'plp_ijara', amount: 300, currency: 'USD' });
  step();
  t.reveo.addDeal({ title: 'Sotilgan kvartira', stageId: S.sotildi, assigneeId: M.dilshod });
  step();
  await t.runJobs();
  return { gulnora, bobur };
}

describe('GET /admin/api/bitimlar', () => {
  it('lists the cached deals newest change first, with pipeline, stage, assignee and contact names', async () => {
    const { gulnora } = await seed();

    const r = await list();

    expect(titles(r)).toEqual(['Sotilgan kvartira', 'Ijara 1 xona', "Chilonzor o'rta qavat", 'Yunusobod 2 xona']);
    expect(r.jami).toBe(4);
    expect(r.nextCursor).toBeNull();
    expect(r.bitimlar[3]).toEqual({
      id: expect.stringMatching(/^dl_/),
      title: 'Yunusobod 2 xona',
      pipeline: { id: FAKE_REVEO.pipelineId, name: 'Sotuv' },
      stage: { id: S.yangi, name: 'Yangi', kind: 'open' },
      assignee: { id: M.dilshod, name: 'Dilshod' },
      contact: { id: gulnora.id, name: "G'ulomova Gulnora", phones: ['+998901234567'] },
      amount: 450_000_000,
      currency: 'UZS',
      inbox: true,
      botdan: false,
      updatedAt: t.reveo.deals().find((d) => d.title === 'Yunusobod 2 xona')!.updatedAt,
    } satisfies AdminBitimDto);
    expect(r.bitimlar[1]).toMatchObject({
      pipeline: { id: 'plp_ijara', name: 'Ijara' },
      stage: { id: 'stg_ijara_yangi', name: 'Yangi', kind: 'open' },
      assignee: null,
      contact: null,
      amount: 300,
      currency: 'USD',
    });
  });

  it('filters by pipeline, stage, assignee (and no assignee), and «Kiruvchi»', async () => {
    await seed();

    expect(titles(await list('?pipelineId=plp_ijara'))).toEqual(['Ijara 1 xona']);
    expect(titles(await list(`?pipelineId=${FAKE_REVEO.pipelineId}&stageId=${S.korish}`))).toEqual(["Chilonzor o'rta qavat"]);
    expect(titles(await list(`?assigneeId=${M.dilshod}`))).toEqual(['Sotilgan kvartira', 'Yunusobod 2 xona']);
    expect(titles(await list('?assigneeId=none'))).toEqual(['Ijara 1 xona']);
    const kiruvchi = await list('?kiruvchi=1');
    expect(titles(kiruvchi)).toEqual(['Yunusobod 2 xona']);
    expect(kiruvchi.jami).toBe(1);
    expect(titles(await list(`?assigneeId=${M.dilshod}&kiruvchi=1&pipelineId=${FAKE_REVEO.pipelineId}`))).toEqual(['Yunusobod 2 xona']);
  });

  it('«faqat botdan» keeps the deals an Ariza was delivered into', async () => {
    await seed();
    const aziz = { id: 700000001, first_name: 'Aziz', username: 'aziz_k', language_code: 'uz' };
    const ariza = await t.app.inject({
      method: 'POST',
      url: '/api/arizalar',
      headers: tmaAuth(signInitData(aziz, { authDate: t.clock.now() })),
      payload: { name: 'Aziz', phone: '90 777 66 55' },
    });
    expect(ariza.statusCode).toBe(201);
    await t.runJobs();

    const botdan = await list('?botdan=1');
    expect(botdan.bitimlar).toEqual([
      expect.objectContaining({ title: 'Aziz — Telegram bot', botdan: true, inbox: true, contact: expect.objectContaining({ phones: ['+998907776655'] }) }),
    ]);
    expect(botdan.jami).toBe(1);
    const all = await list();
    expect(all.jami).toBe(5);
    expect(all.bitimlar.filter((b) => b.botdan).map((b) => b.title)).toEqual(['Aziz — Telegram bot']);
  });

  it('searches the title and the contact name (case and apostrophe forms ignored) and the contact phones by digits', async () => {
    await seed();

    expect(titles(await list(`?q=${encodeURIComponent('yunusobod')}`))).toEqual(['Yunusobod 2 xona']);
    expect(titles(await list(`?q=${encodeURIComponent('chilonzor o‘rta')}`))).toEqual(["Chilonzor o'rta qavat"]);
    expect(titles(await list(`?q=${encodeURIComponent('gʻulomova')}`))).toEqual(['Yunusobod 2 xona']);
    expect(titles(await list(`?q=${encodeURIComponent('  rahimov ')}`))).toEqual(["Chilonzor o'rta qavat"]);
    expect(titles(await list(`?q=${encodeURIComponent('90 123 45 67')}`))).toEqual(['Yunusobod 2 xona']);
    expect(titles(await list(`?q=${encodeURIComponent('+998 (71) 200')}`))).toEqual(["Chilonzor o'rta qavat"]);
    // «2» is in a title; too few digits for a phone search.
    expect(titles(await list('?q=2'))).toEqual(['Yunusobod 2 xona']);
    // LIKE wildcards are plain text.
    expect((await list(`?q=${encodeURIComponent('%')}`)).jami).toBe(0);
    const both = await list(`?q=xona&pipelineId=${FAKE_REVEO.pipelineId}`);
    expect(titles(both)).toEqual(['Yunusobod 2 xona']);
    expect(both.jami).toBe(1);
  });

  it('pages with nextCursor: every deal once, the total on every page', async () => {
    await seed();
    // Same updatedAt for two deals: the id breaks the tie.
    t.reveo.addDeal({ title: 'Bir vaqtda A' });
    t.reveo.addDeal({ title: 'Bir vaqtda B' });
    t.clock.advance({ minutes: 10 });
    await t.runJobs();

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: AdminBitimlarResponse = await list(`?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      expect(page.jami).toBe(6);
      expect(page.bitimlar.length).toBeLessThanOrEqual(2);
      seen.push(...titles(page));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);

    expect(pages).toBe(3);
    expect(seen).toEqual(titles(await list('?limit=100')));
    expect(new Set(seen).size).toBe(6);
  });

  it('answers 400 for a bad cursor or bad query', async () => {
    for (const q of ['?cursor=nonsense', '?limit=0', '?limit=101', '?botdan=yes']) {
      const res = await t.app.inject({ method: 'GET', url: `/admin/api/bitimlar${q}`, headers: menejer });
      expect(res.statusCode, q).toBe(400);
    }
  });

  it('is open to both roles and closed without a session', async () => {
    await seed();
    const administrator = await adminLogin(t, 'administrator');

    expect((await list('', administrator)).jami).toBe(4);
    expect((await list('', menejer)).jami).toBe(4);
    for (const url of ['/admin/api/bitimlar', '/admin/api/bitimlar/meta']) {
      expect((await t.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
  });
});

describe('GET /admin/api/bitimlar/meta', () => {
  it('gives the pipelines with their stages, the members and «not connected» on the fake CRM', async () => {
    await seed();

    const res = await t.app.inject({ method: 'GET', url: '/admin/api/bitimlar/meta', headers: menejer });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      connected: false,
      pipelines: [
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
        },
        {
          id: 'plp_ijara',
          name: 'Ijara',
          stages: [
            { id: 'stg_ijara_yangi', name: 'Yangi', kind: 'open' },
            { id: 'stg_ijara_berildi', name: 'Berildi', kind: 'won' },
          ],
        },
      ],
      members: [
        { id: M.dilshod, name: 'Dilshod', active: true },
        { id: M.malika, name: 'Malika', active: true },
      ],
      missingFieldIds: [],
    });
    expect(JSON.stringify(res.json())).not.toMatch(/key|secret/i);
  });

  it('says «connected» when a Reveo CRM key is configured', async () => {
    await t.close();
    t = await createTestApp({ reveo: { connected: true } });
    menejer = await adminLogin(t, 'menejer');

    const res = await t.app.inject({ method: 'GET', url: '/admin/api/bitimlar/meta', headers: menejer });

    expect(res.json().connected).toBe(true);
  });
});
