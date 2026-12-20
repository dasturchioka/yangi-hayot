import { afterEach, describe, expect, it } from 'vitest';
import { FAKE_REVEO } from '../src/adapters/reveo/fake-reveo-crm';
import type { ReveoPipeline, ReveoStage, ReveoStageKind } from '../src/adapters/reveo/reveo-crm';
import { tashkentInstant } from '../src/clock';
import { createTestApp, TEST_REVEO_SETTINGS, type TestApp } from './support/test-app';

// Reveo CRM cache sync (#31): the first full load, the 5-minute pull, the hourly meta and the nightly
// reconcile, driven by FakeClock + runJobs() against FakeReveoCrm. Checked on what the cache holds.

let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const S = FAKE_REVEO.stages;

function stage(id: string, name: string, kind: ReveoStageKind, sortOrder: number): ReveoStage {
  return { id, name, kind, sortOrder, color: null, stuckDays: 0, shared: false, replyMinutes: 0 };
}

const SOTUV: ReveoPipeline = {
  id: FAKE_REVEO.pipelineId,
  name: 'Sotuv',
  sortOrder: 0,
  isDefault: true,
  stages: [
    stage(S.yangi, 'Yangi', 'open', 0),
    stage(S.boglanildi, "Bog'lanildi", 'open', 1),
    stage(S.korish, "Ko'rishga yozildi", 'open', 2),
    stage(S.sotildi, 'Sotildi', 'won', 3),
    stage(S.yoqotildi, "Yo'qotildi", 'lost', 4),
  ],
  lostReasons: [...FAKE_REVEO.lostReasons],
};

const IJARA: ReveoPipeline = {
  id: 'plp_ijara',
  name: 'Ijara',
  sortOrder: 1,
  isDefault: false,
  stages: [stage('stg_ijara_yangi', 'Yangi', 'open', 0), stage('stg_ijara_berildi', 'Berildi', 'won', 1)],
  lostReasons: ['Qimmat'],
};

/** Deals in the cache with their contact joined by contact_id, by id. */
async function kesh() {
  const r = await t.db.query<{ id: string; title: string; stage_id: string; stage_kind: string; contact: string | null; phones: string[] | null }>(
    `SELECT d.id, d.title, d.stage_id, d.stage_kind, c.name AS contact, c.phones
       FROM reveo_deal d LEFT JOIN reveo_contact c ON c.id = d.contact_id
      ORDER BY d.id`,
  );
  return r.rows;
}

async function keshIds(): Promise<string[]> {
  return (await kesh()).map((d) => d.id);
}

async function stages() {
  const r = await t.db.query('SELECT pipeline_id, id, name, kind FROM reveo_stage ORDER BY pipeline_id, sort_order');
  return r.rows;
}

/** n deals inside Reveo CRM, each with its own contact. */
function seedDeals(n: number, opts: { pipelineId?: string } = {}): string[] {
  return Array.from({ length: n }, (_, i) => {
    const contact = t.reveo.addContact({ name: `Mijoz ${i}`, phones: [`+99890${String(1000000 + i)}`] });
    return t.reveo.addDeal({ title: `Bitim ${i}`, contactId: contact.id, pipelineId: opts.pipelineId }).id;
  });
}

const NIGHT = tashkentInstant('2026-11-24', '03:00'); // the night after DEFAULT_NOW (Mon 10:00)

describe('birinchi to\'liq yuklash', () => {
  it('Reveo CRM birinchi ulanganda hamma voronkalarning Bitimlari (100 dan ortig\'i ham) va meta o\'zi yuklanadi', async () => {
    t = await createTestApp();
    t.reveo.addPipeline(IJARA);
    const sotuv = seedDeals(130);
    const ijara = seedDeals(2, { pipelineId: IJARA.id });
    const rad = t.reveo.addDeal({ title: 'Rad etilgan' }).id;
    t.reveo.rejectDeal(rad);

    await t.runJobs();

    expect(await keshIds()).toEqual([...sotuv, ...ijara].sort());
    const first = (await kesh()).find((d) => d.id === sotuv[0]);
    expect(first).toMatchObject({ title: 'Bitim 0', stage_id: S.yangi, stage_kind: 'open', contact: 'Mijoz 0' });

    const pipelines = await t.db.query('SELECT id, name, is_default, lost_reasons FROM reveo_pipeline ORDER BY sort_order');
    expect(pipelines.rows).toEqual([
      { id: SOTUV.id, name: 'Sotuv', is_default: true, lost_reasons: [...FAKE_REVEO.lostReasons] },
      { id: IJARA.id, name: 'Ijara', is_default: false, lost_reasons: ['Qimmat'] },
    ]);
    expect(await stages()).toEqual([
      ...IJARA.stages.map((s) => ({ pipeline_id: IJARA.id, id: s.id, name: s.name, kind: s.kind })),
      ...SOTUV.stages.map((s) => ({ pipeline_id: SOTUV.id, id: s.id, name: s.name, kind: s.kind })),
    ]);
    const fields = await t.db.query('SELECT id, name, type, options, entity, required_stage_ids FROM reveo_field ORDER BY sort_order');
    expect(fields.rows.map((f) => f.id)).toEqual(Object.values(FAKE_REVEO.fields));
    expect(fields.rows[0]).toEqual({
      id: FAKE_REVEO.fields.daraja,
      name: 'Daraja',
      type: 'list',
      options: ['issiq', 'iliq', 'sovuq'],
      entity: 'deal',
      required_stage_ids: [],
    });
    const members = await t.db.query('SELECT id, name FROM reveo_member ORDER BY id');
    expect(members.rows).toEqual([
      { id: FAKE_REVEO.members.dilshod, name: 'Dilshod' },
      { id: FAKE_REVEO.members.malika, name: 'Malika' },
    ]);
  });

  it('Reveo CRM ishlamasa yoki 429 qaytarsa, to\'liq yuklash keyingi tick\'da davom etadi', async () => {
    t = await createTestApp();
    const ids = seedDeals(3);

    t.reveo.fail('rate_limit');
    await t.runJobs(); // no error: the job just stops
    expect(await keshIds()).toEqual([]);

    t.reveo.fail('unavailable');
    t.clock.advance({ seconds: 30 });
    await t.runJobs();
    expect(await keshIds()).toEqual([]);

    t.reveo.recover();
    t.clock.advance({ seconds: 30 });
    await t.runJobs();
    expect(await keshIds()).toEqual([...ids].sort());
  });
});

describe('5 daqiqalik pull', () => {
  it('o\'zgargan Bitimlar va kontaktlar tortiladi; kontakt o\'zgarishi uning barcha Bitimlarida ko\'rinadi', async () => {
    t = await createTestApp();
    const aziz = t.reveo.addContact({ name: 'Aziz', phones: ['+998901112233'] });
    const a = t.reveo.addDeal({ title: 'Aziz · 1', contactId: aziz.id }).id;
    const b = t.reveo.addDeal({ title: 'Aziz · 2', contactId: aziz.id }).id;
    const boshqa = t.reveo.addDeal({ title: 'Boshqa' }).id;
    await t.runJobs();

    // Changed inside Reveo CRM. The contact edit moves only the contact's updatedAt, not its deals'.
    t.reveo.editContact(aziz.id, { name: 'Aziz Karimov', phones: ['+998909998877'] });
    t.reveo.editDeal(boshqa, { title: 'Boshqa (yangi nom)' });
    t.reveo.moveDeal(a, S.sotildi);
    const yangi = t.reveo.addDeal({ title: 'Yangi Bitim' }).id;

    t.clock.advance({ minutes: 4 });
    await t.runJobs(); // not due yet
    expect(await kesh()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: a, stage_id: S.yangi, contact: 'Aziz' })]),
    );
    expect(await keshIds()).not.toContain(yangi);

    t.clock.advance({ minutes: 1 });
    await t.runJobs();
    const rows = await kesh();
    expect(rows.find((d) => d.id === a)).toMatchObject({ stage_id: S.sotildi, stage_kind: 'won', contact: 'Aziz Karimov', phones: ['+998909998877'] });
    expect(rows.find((d) => d.id === b)).toMatchObject({ title: 'Aziz · 2', contact: 'Aziz Karimov', phones: ['+998909998877'] });
    expect(rows.find((d) => d.id === boshqa)).toMatchObject({ title: 'Boshqa (yangi nom)' });
    expect(rows.find((d) => d.id === yangi)).toMatchObject({ title: 'Yangi Bitim' });
  });

  it('faqat kontakt o\'zgarsa ham keyingi pull uni oladi', async () => {
    t = await createTestApp();
    const c = t.reveo.addContact({ name: 'Malika', phones: ['+998901234567'] });
    const d1 = t.reveo.addDeal({ contactId: c.id }).id;
    const d2 = t.reveo.addDeal({ contactId: c.id }).id;
    await t.runJobs();
    t.clock.advance({ minutes: 5 });
    await t.runJobs(); // one pull with nothing new

    t.clock.advance({ minutes: 2 });
    t.reveo.editContact(c.id, { name: 'Malika Yusupova' });
    t.clock.advance({ minutes: 3 });
    await t.runJobs();

    const rows = await kesh();
    expect(rows.filter((d) => d.id === d1 || d.id === d2).map((d) => d.contact)).toEqual(['Malika Yusupova', 'Malika Yusupova']);
  });

  it('429 kelsa pull to\'xtaydi va keyingi tick\'da davom etadi, hech narsa yo\'qolmaydi', async () => {
    t = await createTestApp();
    const [id] = seedDeals(1);
    await t.runJobs();

    t.reveo.editDeal(id!, { title: 'Yangilandi' });
    t.reveo.fail('rate_limit');
    t.clock.advance({ minutes: 5 });
    await t.runJobs();
    expect((await kesh())[0]).toMatchObject({ id, title: 'Bitim 0' });

    t.reveo.recover();
    t.clock.advance({ seconds: 30 });
    await t.runJobs();
    expect((await kesh())[0]).toMatchObject({ id, title: 'Yangilandi' });
  });
});

describe('soatlik meta', () => {
  it('bosqich nomi, yangi bosqich, xodim va field bir soat ichida yangilanadi', async () => {
    t = await createTestApp();
    await t.runJobs();

    t.reveo.addPipeline({
      ...SOTUV,
      stages: [
        stage(S.yangi, 'Yangi lid', 'open', 0),
        ...SOTUV.stages.slice(1, 3),
        stage('stg_shartnoma', 'Shartnoma', 'open', 3),
        ...SOTUV.stages.slice(3).map((s) => ({ ...s, sortOrder: s.sortOrder + 1 })),
      ],
    });
    t.reveo.addMember({ id: 'mem_jasur', name: 'Jasur' });
    t.reveo.addField({ id: 'fld_byudjet', name: 'Byudjet', type: 'number', requiredStageIds: ['stg_shartnoma'] });

    t.clock.advance({ minutes: 59 });
    await t.runJobs();
    expect((await stages()).find((s) => s.id === S.yangi)?.name).toBe('Yangi');

    t.clock.advance({ minutes: 1 });
    await t.runJobs();
    expect((await stages()).map((s) => s.name)).toEqual([
      'Yangi lid',
      "Bog'lanildi",
      "Ko'rishga yozildi",
      'Shartnoma',
      'Sotildi',
      "Yo'qotildi",
    ]);
    const members = await t.db.query('SELECT id FROM reveo_member ORDER BY id');
    expect(members.rows.map((m) => m.id)).toContain('mem_jasur');
    const field = await t.db.query("SELECT required_stage_ids FROM reveo_field WHERE id = 'fld_byudjet'");
    expect(field.rows).toEqual([{ required_stage_ids: ['stg_shartnoma'] }]);
  });

  it('env\'dagi field id Reveo CRM\'da bo\'lmasa ogohlantiradi, paydo bo\'lgach ogohlantirish yo\'qoladi', async () => {
    t = await createTestApp({ reveo: { fields: { ...TEST_REVEO_SETTINGS.fields, manba: 'fld_eski_manba' } } });
    const missing = async () =>
      (await t.db.query<{ missing_field_ids: string[] }>('SELECT missing_field_ids FROM reveo_sync')).rows[0]!.missing_field_ids;

    await t.runJobs();
    expect(await missing()).toEqual(['fld_eski_manba']);

    t.reveo.addField({ id: 'fld_eski_manba', name: 'Manba', type: 'text' });
    t.clock.advance({ hours: 1 });
    await t.runJobs();
    expect(await missing()).toEqual([]);
  });
});

describe('kechki to\'liq solishtirish', () => {
  it('Reveo CRM\'da rad etilgan va o\'chirilgan Bitimlar kechasi 03:00 da keshdan chiqadi', async () => {
    t = await createTestApp();
    const [rad, ochir, qoladi] = seedDeals(3);
    await t.runJobs();
    t.reveo.rejectDeal(rad!);
    t.reveo.deleteDeal(ochir!);

    t.clock.advance({ minutes: 5 });
    await t.runJobs(); // the pull cannot see a deal that is gone
    expect(await keshIds()).toEqual([rad, ochir, qoladi].sort());

    t.clock.set(new Date(NIGHT.getTime() - 60_000)); // 02:59
    await t.runJobs();
    expect(await keshIds()).toHaveLength(3);

    t.clock.set(NIGHT);
    await t.runJobs();
    expect(await keshIds()).toEqual([qoladi]);
  });

  it('sahifalash yarmida xato bo\'lsa hech narsa o\'chirilmaydi, keyingi tick\'da qayta solishtiriladi', async () => {
    t = await createTestApp();
    const ids = seedDeals(150);
    await t.runJobs();
    const rad = ids[0]!;
    t.reveo.rejectDeal(rad);

    // Reveo CRM goes down on the second page of the nightly reconcile.
    const listDeals = t.reveo.listDeals.bind(t.reveo);
    let broken = false;
    t.reveo.listDeals = async (q) => {
      if (q?.cursor && q.pipelineId && !broken) {
        broken = true;
        t.reveo.failNext(1, 'unavailable');
      }
      return listDeals(q);
    };

    t.clock.set(NIGHT);
    await t.runJobs();
    expect(broken).toBe(true);
    expect(await keshIds()).toHaveLength(150);
    expect(await keshIds()).toContain(rad);

    t.clock.advance({ seconds: 30 });
    await t.runJobs();
    expect(await keshIds()).toHaveLength(149);
    expect(await keshIds()).not.toContain(rad);

    // Done for tonight: a deal rejected now waits for the next night.
    const keyingi = ids[1]!;
    t.reveo.rejectDeal(keyingi);
    t.clock.advance({ hours: 1 });
    await t.runJobs();
    expect(await keshIds()).toContain(keyingi);
  });
});
