import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReveoApiError } from '../src/adapters/reveo/errors';
import { FAKE_REVEO } from '../src/adapters/reveo/fake-reveo-crm';
import { createTestApp, TEST_REVEO_SETTINGS, type TestApp } from './support/test-app';

const S = FAKE_REVEO.stages;

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  // The first full load (reveo-reconcile) is done and the pull is not due for 5 minutes:
  // from here on only a webhook brings a deal added to Reveo CRM into the cache.
  await t.runJobs();
});
afterEach(async () => {
  await t.close();
});

let seq = 0;

/** A webhook as Reveo CRM sends it: `raw` is signed exactly as sent. */
function webhook(
  body: unknown,
  opts: { delivery?: string; at?: Date; secret?: string; raw?: string; signature?: string; event?: string } = {},
) {
  const raw = opts.raw ?? JSON.stringify(body);
  const timestamp = String(Math.floor((opts.at ?? t.clock.now()).getTime() / 1000));
  const signature =
    opts.signature ??
    'sha256=' +
      createHmac('sha256', opts.secret ?? TEST_REVEO_SETTINGS.webhookSecret!)
        .update(`${timestamp}.${raw}`)
        .digest('hex');
  return t.app.inject({
    method: 'POST',
    url: '/webhooks/reveo-crm',
    headers: {
      'content-type': 'application/json',
      'x-reveo-crm-event': opts.event ?? 'deal.stage_changed',
      'x-reveo-crm-delivery': opts.delivery ?? `dlv_${++seq}`,
      'x-reveo-crm-timestamp': timestamp,
      'x-reveo-crm-signature': signature,
    },
    payload: raw,
  });
}

/** `deal.stage_changed` as Reveo sends it: fields by name, nothing the cache may use. */
function stageChanged(dealId: string) {
  return {
    id: `evt_${++seq}`,
    event: 'deal.stage_changed',
    occurredAt: t.clock.now().toISOString(),
    tenant: { id: 'ten_1', name: 'Yangi Hayot' },
    deal: { id: dealId, title: 'Webhookdagi nom', stage: { id: 'stg_webhookdagi', name: 'Webhookdagi' } },
    fromStage: { id: S.yangi, name: 'Yangi' },
    actor: { type: 'member', id: 'mem_dilshod', name: 'Dilshod' },
  };
}

async function kesh() {
  const { rows } = await t.db.query('SELECT id, stage_id, title FROM reveo_deal ORDER BY id');
  return rows;
}

/** Waits for the background run the webhook kicked. */
const kicked = () => t.app.reveoRefresh.idle();

describe('POST /webhooks/reveo-crm', () => {
  it('answers 200 and refreshes the deal from GET /deals/:id in the background, not from the body', async () => {
    const deal = t.reveo.addDeal({ title: 'Aziz — Telegram bot', stageId: S.korish });

    const res = await webhook(stageChanged(deal.id));

    expect(res.statusCode).toBe(200);
    await kicked();
    expect(await kesh()).toEqual([{ id: deal.id, stage_id: S.korish, title: 'Aziz — Telegram bot' }]);
  });

  it('checks the signature over the raw body as sent', async () => {
    const deal = t.reveo.addDeal();
    const raw = JSON.stringify(stageChanged(deal.id), null, 2); // not what JSON.stringify of the parsed body gives

    expect((await webhook(null, { raw })).statusCode).toBe(200);
    await kicked();
    expect(await kesh()).toHaveLength(1);
  });

  it('handles ping and our own echoes the same; a body without a deal queues nothing', async () => {
    const deal = t.reveo.addDeal();

    const ping = await webhook({ id: 'evt_p', event: 'ping', tenant: { id: 'ten_1' } }, { event: 'ping' });
    const echo = await webhook({
      ...stageChanged(deal.id),
      actor: { type: 'api', id: 'key_yh', name: 'Yangi Hayot admin-panel' },
    });

    expect([ping.statusCode, echo.statusCode]).toEqual([200, 200]);
    await kicked();
    await t.runJobs();
    expect(t.reveo.callsOf('getDeal')).toEqual([[deal.id]]);
    expect(await kesh()).toHaveLength(1);
  });

  it('refuses a wrong signature, a wrong secret or missing headers with 401 and does nothing', async () => {
    const deal = t.reveo.addDeal();
    const body = stageChanged(deal.id);

    const results = [
      await webhook(body, { signature: 'sha256=' + '0'.repeat(64) }),
      await webhook(body, { signature: 'sha256=abc' }),
      await webhook(body, { secret: 'whsec_boshqa' }),
      await t.app.inject({ method: 'POST', url: '/webhooks/reveo-crm', payload: body }), // unsigned
    ];

    expect(results.map((r) => r.statusCode)).toEqual([401, 401, 401, 401]);
    await t.runJobs();
    expect(t.reveo.callsOf('getDeal')).toEqual([]);
    expect(await kesh()).toEqual([]);
  });

  it('refuses a timestamp more than 5 minutes off with 401', async () => {
    const deal = t.reveo.addDeal();
    const now = t.clock.now().getTime();

    const old = await webhook(stageChanged(deal.id), { at: new Date(now - 6 * 60_000) });
    const future = await webhook(stageChanged(deal.id), { at: new Date(now + 6 * 60_000) });

    expect([old.statusCode, future.statusCode]).toEqual([401, 401]);
    await t.runJobs();
    expect(await kesh()).toEqual([]);

    expect((await webhook(stageChanged(deal.id), { at: new Date(now - 4 * 60_000) })).statusCode).toBe(200);
    await kicked();
    expect(await kesh()).toHaveLength(1);
  });

  it('answers a redelivery 200 without work; delivery ids are forgotten after 7 days', async () => {
    const deal = t.reveo.addDeal({ stageId: S.yangi });
    expect((await webhook(stageChanged(deal.id), { delivery: 'dlv_bir' })).statusCode).toBe(200);
    await kicked();

    t.reveo.moveDeal(deal.id, S.boglanildi);
    expect((await webhook(stageChanged(deal.id), { delivery: 'dlv_bir' })).statusCode).toBe(200);
    await kicked();
    await t.runJobs();
    expect(await kesh()).toEqual([expect.objectContaining({ stage_id: S.yangi })]);

    t.clock.advance({ days: 8 });
    await t.runJobs(); // forgets the delivery id (the nightly reconcile brings «boglanildi» meanwhile)
    t.reveo.moveDeal(deal.id, S.korish);
    expect((await webhook(stageChanged(deal.id), { delivery: 'dlv_bir' })).statusCode).toBe(200);
    await kicked();
    expect(await kesh()).toEqual([expect.objectContaining({ stage_id: S.korish })]);
  });

  it('answers 503 when no secret is configured', async () => {
    await t.close();
    t = await createTestApp({ reveo: { webhookSecret: undefined } });
    const deal = t.reveo.addDeal();

    expect((await webhook(stageChanged(deal.id))).statusCode).toBe(503);
  });

  it('removes the deal from the cache when GET /deals/:id answers 404', async () => {
    const gone = t.reveo.addDeal({ title: 'O‘chiriladi' });
    const rejected = t.reveo.addDeal({ title: 'Rad etiladi' });
    await webhook(stageChanged(gone.id));
    await webhook(stageChanged(rejected.id));
    await kicked();
    expect(await kesh()).toHaveLength(2);

    t.reveo.deleteDeal(gone.id);
    t.reveo.rejectDeal(rejected.id);
    await webhook(stageChanged(gone.id));
    await webhook(stageChanged(rejected.id));
    await kicked();

    expect(await kesh()).toEqual([]);
  });
});

describe('reveo-refresh job (the fallback of the background run)', () => {
  it('Reveo CRM down or rate-limited: stops, the deal waits for a later tick', async () => {
    const deal = t.reveo.addDeal();
    t.reveo.fail('unavailable');
    expect((await webhook(stageChanged(deal.id))).statusCode).toBe(200);
    await kicked();
    await t.runJobs();
    expect(await kesh()).toEqual([]);

    t.reveo.recover();
    t.reveo.failNext(1, 'rate_limit');
    await t.runJobs();
    expect(await kesh()).toEqual([]);

    await t.runJobs();
    expect(await kesh()).toEqual([expect.objectContaining({ id: deal.id })]);
  });

  it('another error postpones that deal (1, 2, 4 … minutes) and goes on with the rest', async () => {
    const bad = t.reveo.addDeal({ title: 'Xato' });
    const good = t.reveo.addDeal({ title: 'Yaxshi' });
    const getDeal = t.reveo.getDeal.bind(t.reveo);
    vi.spyOn(t.reveo, 'getDeal').mockImplementation(async (id) => {
      if (id === bad.id) throw new ReveoApiError(400, 'bad_request');
      return getDeal(id);
    });
    await webhook(stageChanged(bad.id));
    await webhook(stageChanged(good.id));
    await kicked();
    expect((await kesh()).map((d) => d.title)).toEqual(['Yaxshi']);

    vi.mocked(t.reveo.getDeal).mockImplementation(getDeal);
    t.clock.advance({ seconds: 59 });
    await t.runJobs();
    expect((await kesh()).map((d) => d.title)).toEqual(['Yaxshi']);

    t.clock.advance({ seconds: 1 });
    await t.runJobs();
    expect((await kesh()).map((d) => d.title).sort()).toEqual(['Xato', 'Yaxshi']);
  });
});
