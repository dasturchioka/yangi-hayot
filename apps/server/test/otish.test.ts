import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { otishMalumotlari } from '../src/db/migrations/0026_reveo_otish';
import { importLegacyBot } from '../src/kochirish/bot-import';
import { setSetting } from '../src/settings/settings';
import { seedLoyiha } from './support/katalog';
import { bitimlar, callsBesidesSync, leadlar, vazifalar } from './support/reveo';
import { createTestApp, type TestApp } from './support/test-app';

/**
 * Switch-over to Reveo CRM (#33): the data part of migration 0026 runs on
 * Arizalar seeded the way the old server left them (fake CRM ids, amoCRM
 * numbers from the old bot import), with the test clock as its "now".
 */

const GROUP = '-1001234567890';
const ADMIN = '800000001';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  await setSetting(t.db, 'managersGroupId', GROUP, t.clock.now());
  await setSetting(t.db, 'admins', [ADMIN], t.clock.now());
});
afterEach(async () => {
  await t.close();
});

/** Runs the switch-over (migration 0026's data part) at the test clock's now. */
async function otish() {
  await t.db.query(otishMalumotlari(`'${t.clock.now().toISOString()}'::timestamptz`));
}

function ago(days: number, minutes = 0): Date {
  return new Date(t.clock.now().getTime() - days * 86_400_000 - minutes * 60_000);
}

let seq = 0;

/** An Ariza as the old server left it (its own Mijoz, so Reveo CRM never joins two of them). */
async function eski(opts: {
  createdAt: Date;
  status?: 'sent' | 'pending' | 'failed';
  ids?: { contact?: string; bitim?: string; task?: string };
  tur?: 'form' | 'visit';
  loyihaId?: number;
  issiq?: boolean;
}): Promise<number> {
  seq += 1;
  const telegramId = 700000100 + seq;
  await t.db.query(
    `INSERT INTO mijoz (telegram_id, name, lang, created_at, updated_at, first_source, last_source, daraja, issiq_vazifa_kerak)
     VALUES ($1, $2, 'uz', $3, $3, 'Telegram', 'Telegram', $4, $5)`,
    [telegramId, `Mijoz ${seq}`, opts.createdAt, opts.issiq ? 'issiq' : null, opts.issiq ?? false],
  );
  const status = opts.status ?? 'sent';
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO ariza (mijoz_id, tur, name, phone, lang, first_manba, manba, loyiha_id, created_at,
                        crm_status, crm_contact_id, crm_bitim_id, crm_task_id, crm_lead_status, crm_sent_at,
                        crm_next_attempt_at, group_notified)
     VALUES ($1, $2, $3, $4, 'uz', 'Telegram', 'Telegram', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id`,
    [
      telegramId,
      opts.tur ?? 'form',
      `Mijoz ${seq}`,
      `+9989012${String(seq).padStart(5, '0')}`,
      opts.loyihaId ?? null,
      opts.createdAt,
      status,
      opts.ids?.contact ?? null,
      opts.ids?.bitim ?? null,
      opts.ids?.task ?? null,
      opts.ids?.bitim ? 'created' : null,
      status === 'sent' ? opts.createdAt : null,
      status === 'pending' ? new Date(t.clock.now().getTime() + 86_400_000) : null,
      status === 'failed',
    ],
  );
  return rows[0]!.id;
}

const fake = (n: number) => ({ contact: `contact-${n}`, bitim: `bitim-${n}`, task: `task-${n}` });

async function crmOf(id: number) {
  const { rows } = await t.db.query(
    'SELECT crm_status, crm_contact_id, crm_bitim_id, crm_task_id FROM ariza WHERE id = $1',
    [id],
  );
  return rows[0];
}

/** Old bot Arizalar (#8) folded into `ariza`, with the amoCRM ids the old fold copied. */
async function eskiImport(): Promise<{ ichida: number; tashqarida: number }> {
  const lead = (id: string, userId: number, createdAt: string, amo: number) => ({
    id,
    user_id: userId,
    name: 'Eski Mijoz',
    phone: `+99890555${String(userId).slice(-4)}`,
    type: 'form',
    source: 'src_tg_ads',
    amo_lead_id: amo,
    amo_contact_id: amo + 1,
    created_at: createdAt,
  });
  const leads = [lead('L-1', 700000901, '2026-11-20T09:30:00+05:00', 7770001), lead('L-2', 700000902, '2026-10-01T09:30:00+05:00', 7770011)];
  await importLegacyBot(t.db, { leadsJsonl: leads.map((l) => JSON.stringify(l)).join('\n') }, t.clock.now());
  await t.runJobs(); // folds them into `ariza`
  await t.db.query(
    `UPDATE ariza a SET crm_bitim_id = l.amocrm_bitim_id::text, crm_contact_id = l.amocrm_kontakt_id::text
       FROM legacy_ariza l WHERE l.id = a.legacy_ariza_id`,
  );
  const { rows } = await t.db.query<{ id: number; created_at: Date }>(
    'SELECT id, created_at FROM ariza WHERE legacy_ariza_id IS NOT NULL ORDER BY created_at DESC',
  );
  return { ichida: rows[0]!.id, tashqarida: rows[1]!.id };
}

describe("O'tish: eski CRM id'larini tozalash", () => {
  it("clears every id that is not a Reveo CRM id, keeps crm_status, keeps the legacy tables' amoCRM ids", async () => {
    const { ichida, tashqarida } = await eskiImport();
    const soxta = await eski({ createdAt: ago(40), ids: fake(1) });
    const amo = await eski({ createdAt: ago(45), ids: { contact: '5550007', bitim: '7770007' } });
    const reveo = await eski({ createdAt: ago(40), ids: { contact: 'ct_1', bitim: 'dl_1', task: 'tsk_1' } });
    const legacyBefore = await t.db.query('SELECT * FROM legacy_ariza ORDER BY id');

    await otish();

    for (const id of [ichida, tashqarida, soxta, amo]) {
      expect(await crmOf(id)).toEqual({ crm_status: 'sent', crm_contact_id: null, crm_bitim_id: null, crm_task_id: null });
    }
    expect(await crmOf(reveo)).toEqual({ crm_status: 'sent', crm_contact_id: 'ct_1', crm_bitim_id: 'dl_1', crm_task_id: 'tsk_1' });
    expect((await t.db.query('SELECT * FROM legacy_ariza ORDER BY id')).rows).toEqual(legacyBefore.rows);
    expect(legacyBefore.rows.map((r) => r.amocrm_bitim_id)).toEqual(['7770001', '7770011']);

    // Nothing here is re-sent: older than 30 days, old bot import, or already in Reveo CRM.
    await t.runJobs();
    expect(callsBesidesSync(t.reveo)).toEqual([]);
  });
});

describe("O'tish: oxirgi 30 kun ichidagi Arizalarni qayta yuborish", () => {
  it('re-sends the last 30 days as «Kechikkan Ariza, <sana>» without tasks; not the older ones, not the old import', async () => {
    const { ichida: importIchida } = await eskiImport();
    // An imported Ariza whose legacy row is gone is still known by its payload.
    const importYolgiz = (await eskiImport2()).id;
    const chegaraIchida = await eski({ createdAt: ago(30, -1), ids: fake(1) }); // 2026-10-24 05:01 UTC
    const chegaraTashqarida = await eski({ createdAt: ago(30, 1), ids: fake(2) });
    // 2026-11-19 20:30 UTC = 20.11.2026 01:30 in Tashkent; an issiq Mijoz still gets no task.
    const issiq = await eski({ createdAt: new Date('2026-11-19T20:30:00Z'), ids: fake(3), issiq: true });

    await otish();
    await t.runJobs();

    expect(leadlar(t.reveo).map((l) => l.externalId)).toEqual([`ariza-${chegaraIchida}`, `ariza-${issiq}`]);
    const [birinchi, ikkinchi] = leadlar(t.reveo);
    expect(birinchi!.comment).toMatch(new RegExp(`^Kechikkan Ariza, 24\\.10\\.2026\\nAriza: .* · #${chegaraIchida}\\n`));
    expect(ikkinchi!.comment).toMatch(new RegExp(`^Kechikkan Ariza, 20\\.11\\.2026\\nAriza: .* · #${issiq}\\n`));
    expect(bitimlar(t.reveo).map((b) => b.notes[0]!.split('\n')[0])).toEqual([
      'Kechikkan Ariza, 24.10.2026',
      'Kechikkan Ariza, 20.11.2026',
    ]);
    expect(vazifalar(t.reveo)).toEqual([]);
    for (const id of [chegaraIchida, issiq]) {
      expect(await t.app.arizalar.crmIds(id)).toEqual({ bitimId: expect.stringMatching(/^dl_/), leadStatus: 'created', status: 'sent' });
    }
    for (const id of [chegaraTashqarida, importIchida, importYolgiz]) {
      expect(await t.app.arizalar.crmIds(id)).toEqual({ bitimId: null, leadStatus: null, status: 'sent' });
    }
    expect(t.messenger.sent).toEqual([]);

    t.clock.advance({ hours: 1 });
    await t.runJobs();
    expect(t.reveo.callsOf('createLead')).toHaveLength(2);
    expect(t.reveo.callsOf('createTask')).toEqual([]);
  });

  it('a Bitim that already has the lead (same externalId) is not opened twice', async () => {
    const id = await eski({ createdAt: ago(3), ids: fake(1) });
    const bor = t.reveo.addDeal({ title: 'Allaqachon bor', externalId: `ariza-${id}` });

    await otish();
    await t.runJobs();

    expect(bitimlar(t.reveo).map((b) => b.id)).toEqual([bor.id]);
    expect(vazifalar(t.reveo)).toEqual([]);
    expect(await t.app.arizalar.crmIds(id)).toEqual({ bitimId: bor.id, leadStatus: 'duplicate', status: 'sent' });
  });

  it('failed ones of the last 30 days go late too; pending ones go the usual way, with their task', async () => {
    const failedIchida = await eski({ createdAt: ago(2), status: 'failed' });
    const failedTashqarida = await eski({ createdAt: ago(31), status: 'failed' });
    // Half-delivered to the old CRM, still waiting for its next attempt.
    const pending = await eski({ createdAt: ago(0, 30), status: 'pending', ids: { contact: 'contact-9', bitim: 'bitim-9' } });

    await otish();
    await t.runJobs();

    expect(leadlar(t.reveo).map((l) => l.externalId)).toEqual([`ariza-${failedIchida}`, `ariza-${pending}`]);
    const [late, usual] = bitimlar(t.reveo);
    expect(late!.notes[0]).toMatch(/^Kechikkan Ariza, \d\d\.\d\d\.\d{4}\n/);
    expect(late!.tasks).toEqual([]);
    expect(usual!.notes[0]).toMatch(/^Ariza: /);
    expect(usual!.tasks).toEqual([expect.objectContaining({ ref: `ariza-${pending}` })]);
    expect((await t.app.arizalar.crmIds(failedTashqarida))!.status).toBe('failed');
    expect(t.messenger.sent).toEqual([]);
  });

  it('while Reveo CRM is down: no «qayta urinilmoqda» message, 24 hours of retries from the switch-over, then «qo\'lda kiriting»', async () => {
    const id = await eski({ createdAt: ago(10), ids: fake(1) });
    t.reveo.fail('unavailable');

    await otish();
    await t.runJobs();
    expect(t.messenger.sent).toEqual([]);

    t.clock.advance({ hours: 23 });
    await t.runJobs();
    expect(t.messenger.sent).toEqual([]);
    expect((await t.app.arizalar.crmIds(id))!.status).toBe('pending');

    t.clock.advance({ hours: 1 });
    await t.runJobs();
    const [xabar] = t.messenger.deliveredTo(GROUP);
    expect(xabar!.text).toContain(`❌ Ariza #${id} 24 soat davomida Reveo CRM'ga yuborilmadi — qo'lda kiriting.`);
    expect(xabar!.text).toContain('Kechikkan Ariza, 13.11.2026');
    expect(t.messenger.deliveredTo(ADMIN).at(-1)!.text).toContain(`❌ Ariza #${id}`);
    expect((await t.app.arizalar.crmIds(id))!.status).toBe('failed');
  });

  it("drops the booking changes meant for the old CRM's Bitim", async () => {
    const { id: loyihaId } = await seedLoyiha(t.db, { nomi: 'Sayhun' });
    const ariza = await eski({ createdAt: ago(2), ids: fake(1), tur: 'visit', loyihaId });
    const yozilish = await bekorQilinganYozilish(ariza, loyihaId);

    await otish();
    await t.runJobs();

    expect(leadlar(t.reveo).map((l) => l.externalId)).toEqual([`ariza-${ariza}`]);
    expect(vazifalar(t.reveo)).toEqual([]);

    // An older booking keeps no Bitim: a change made after the switch-over is not waited on forever.
    const eskiAriza = await eski({ createdAt: ago(40), ids: fake(2), tur: 'visit', loyihaId });
    await otish();
    await bekorQilinganYozilish(eskiAriza, loyihaId);
    t.clock.advance({ minutes: 5 });
    await t.runJobs();
    const outbox = await t.db.query('SELECT yozilish_id, status FROM yozilish_crm ORDER BY id');
    expect(outbox.rows).toEqual([{ yozilish_id: expect.any(Number), status: 'failed' }]);
    expect(outbox.rows[0].yozilish_id).not.toBe(yozilish);
    expect(t.reveo.callsOf('createTask')).toEqual([]);
  });
});

/** One more old-bot Ariza whose `legacy_ariza` row was deleted afterwards (only its payload tells). */
async function eskiImport2(): Promise<{ id: number }> {
  const lead = {
    id: 'L-9',
    user_id: 700000909,
    name: 'Eski Mijoz',
    phone: '+998905550909',
    type: 'form',
    source: 'src_tg_ads',
    amo_lead_id: 7770091,
    amo_contact_id: 5550091,
    created_at: '2026-11-21T09:30:00+05:00',
  };
  await importLegacyBot(t.db, { leadsJsonl: JSON.stringify(lead) }, t.clock.now());
  await t.runJobs();
  const { rows } = await t.db.query<{ id: number }>(
    `UPDATE ariza a SET crm_bitim_id = '7770091', crm_contact_id = '5550091'
       FROM legacy_ariza l WHERE l.id = a.legacy_ariza_id AND l.telegram_id = 700000909 RETURNING a.id`,
  );
  await t.db.query(`DELETE FROM legacy_ariza WHERE telegram_id = 700000909`);
  return { id: rows[0]!.id };
}

async function bekorQilinganYozilish(arizaId: number, loyihaId: number): Promise<number> {
  const now = t.clock.now();
  const vaqt = new Date(now.getTime() + 2 * 86_400_000);
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO yozilish (ariza_id, mijoz_id, loyiha_id, vaqt, holat, bekor_at, created_at, updated_at)
     SELECT id, mijoz_id, $2, $3, 'bekor', $4, $4, $4 FROM ariza WHERE id = $1 RETURNING id`,
    [arizaId, loyihaId, vaqt, now],
  );
  const id = rows[0]!.id;
  await t.db.query(
    `INSERT INTO yozilish_crm (yozilish_id, amal, oldingi_vaqt, vaqt, created_at, next_attempt_at)
     VALUES ($1, 'bekor', $2, $2, $3, $3)`,
    [id, vaqt, now],
  );
  return id;
}
