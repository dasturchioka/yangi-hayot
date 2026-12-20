import { describe, expect, it } from 'vitest';
import {
  CrmAuthError,
  CrmUnavailableError,
  ReveoApiError,
  ReveoRequiredFieldsError,
  ReveoStageMismatchError,
} from '../src/adapters/reveo/errors';
import { FAKE_REVEO, FakeReveoCrm } from '../src/adapters/reveo/fake-reveo-crm';
import { FakeClock } from '../src/clock';

/** Rules of Reveo CRM the fake keeps beyond the shared contract (reveo-crm.contract.test.ts). */
const S = FAKE_REVEO.stages;
const F = FAKE_REVEO.fields;
const M = FAKE_REVEO.members;
const NOW = new Date('2026-12-05T08:00:00.000Z');

function setup() {
  const clock = new FakeClock(NOW);
  const reveo = new FakeReveoCrm({ clock });
  return { clock, reveo };
}

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof ReveoApiError ? e.code : String(e)),
  );

describe('FakeReveoCrm: PATCH /deals/:id', () => {
  it('counts the fields of the same PATCH before the stage’s required fields; contact fields come from the contact', async () => {
    const { reveo } = setup();
    reveo.addField({ id: 'fld_loyiha', name: 'Loyiha', type: 'list', options: ['Navoiy', 'Toshkent'], requiredStageIds: [S.korish] });
    reveo.addField({ id: 'fld_pasport', name: 'Pasport', type: 'text', entity: 'contact', requiredStageIds: [S.korish] });
    const contact = reveo.addContact({ name: 'Ali', phones: ['+998901234567'] });
    const deal = reveo.addDeal({ contactId: contact.id, stageId: S.yangi });

    const error = await reveo.patchDeal(deal.id, { stageId: S.korish }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReveoRequiredFieldsError);
    expect((error as ReveoRequiredFieldsError).details).toEqual({
      stageId: S.korish,
      stageName: "Ko'rishga yozildi",
      fields: [
        { id: 'fld_loyiha', name: 'Loyiha', type: 'list', entity: 'deal' },
        { id: 'fld_pasport', name: 'Pasport', type: 'text', entity: 'contact' },
      ],
    });

    const moved = await reveo.patchDeal(deal.id, {
      stageId: S.korish,
      fields: { fld_loyiha: 'Navoiy', fld_pasport: 'AA1234567' },
    });
    expect(moved.stage).toEqual({ id: S.korish, name: "Ko'rishga yozildi", kind: 'open' });
    expect(moved.fields).toEqual({ fld_loyiha: 'Navoiy' });
  });

  it('is one transaction: a refused move leaves title, fields and assignee as they were', async () => {
    const { reveo } = setup();
    const deal = reveo.addDeal({ title: 'Eski', stageId: S.yangi });

    expect(
      await codeOf(
        reveo.patchDeal(deal.id, {
          title: 'Yangi nom',
          fields: { [F.daraja]: 'issiq' },
          assigneeId: M.dilshod,
          stageId: S.yoqotildi,
        }),
      ),
    ).toBe('lost_reason_required');
    expect(await reveo.getDeal(deal.id)).toEqual(deal);

    expect(await codeOf(reveo.patchDeal(deal.id, { stageId: S.yoqotildi, lostReason: 'x' }))).toBe(
      'lost_reason_required',
    );
    const lost = await reveo.patchDeal(deal.id, { stageId: S.yoqotildi, lostReason: 'Qimmat' });
    expect(lost).toMatchObject({ lostReason: 'Qimmat', stage: { kind: 'lost' } });
    expect(lost.closedAt).toBe(NOW.toISOString());
  });

  it('expectStageId guards a fields-only PATCH too', async () => {
    const { reveo } = setup();
    const deal = reveo.addDeal({ stageId: S.boglanildi });
    const error = await reveo
      .patchDeal(deal.id, { expectStageId: S.yangi, fields: { [F.daraja]: 'iliq' } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReveoStageMismatchError);
    expect((await reveo.getDeal(deal.id)).fields).toEqual({});
  });

  it('moves the deal to another pipeline with its stage; the stage it is in is a no-op', async () => {
    const { clock, reveo } = setup();
    reveo.addPipeline({
      id: 'plp_ijara',
      name: 'Ijara',
      sortOrder: 1,
      isDefault: false,
      lostReasons: [],
      stages: [{ id: 'stg_ijara_yangi', name: 'Yangi', kind: 'open', sortOrder: 0, color: null, stuckDays: 0, shared: false, replyMinutes: 0 }],
    });
    const deal = reveo.addDeal({ stageId: S.yangi, inbox: true });
    clock.advance({ minutes: 1 });

    const same = await reveo.patchDeal(deal.id, { stageId: S.yangi });
    expect(same.updatedAt).toBe(deal.updatedAt);

    const moved = await reveo.patchDeal(deal.id, { stageId: 'stg_ijara_yangi' });
    expect(moved).toMatchObject({ pipelineId: 'plp_ijara', inbox: false, stage: { id: 'stg_ijara_yangi' } });
    expect(moved.updatedAt).toBe(clock.now().toISOString());
  });

  it('refuses what Reveo refuses', async () => {
    const { reveo } = setup();
    const deal = reveo.addDeal();
    expect(await codeOf(reveo.patchDeal(deal.id, {}))).toBe('nothing_to_change');
    expect(await codeOf(reveo.patchDeal(deal.id, { expectStageId: S.yangi }))).toBe('nothing_to_change');
    expect(await codeOf(reveo.patchDeal(deal.id, { stageId: '' }))).toBe('stage_required');
    expect(await codeOf(reveo.patchDeal(deal.id, { stageId: 'stg_yoq' }))).toBe('stage_not_found');
    expect(await codeOf(reveo.patchDeal(deal.id, { fields: { fld_yoq: 1 } }))).toBe('unknown_field:fld_yoq');
    expect(await codeOf(reveo.patchDeal(deal.id, { fields: { [F.daraja]: 'qaynoq' } }))).toBe('bad_option:Daraja');
    expect(await codeOf(reveo.patchDeal(deal.id, { assigneeId: 'mem_begona' }))).toBe('assignee_not_in_team');
    expect(await codeOf(reveo.patchDeal(deal.id, { title: '   ' }))).toBe('title_required');
    expect(await codeOf(reveo.patchDeal(deal.id, { amount: -1 }))).toBe('bad_amount');
    expect(await codeOf(reveo.patchDeal('dl_yoq', { title: 'x' }))).toBe('deal_not_found');
  });

  it('cleans the title to one line of 200; amount takes the currency; the assignee’s open tasks follow the deal', async () => {
    const { reveo } = setup();
    const deal = reveo.addDeal({ assigneeId: M.dilshod });
    await reveo.createTask(deal.id, { text: 'Qo‘ng‘iroq', dueAt: NOW.toISOString() });

    const patched = await reveo.patchDeal(deal.id, {
      title: `Ko'rish:\n  Navoiy ${'x'.repeat(300)}`,
      amount: 450_000_000,
      assigneeId: M.malika,
    });
    expect(patched.title).toHaveLength(200);
    expect(patched.title.startsWith("Ko'rish: Navoiy x")).toBe(true);
    expect(patched).toMatchObject({ amount: 450_000_000, currency: 'UZS', assignee: { id: M.malika, name: 'Malika' } });
    expect(reveo.tasksOf(deal.id)[0]?.assigneeId).toBe(M.malika);

    const cleared = await reveo.patchDeal(deal.id, { fields: { [F.manba]: 'instagram' } });
    expect(cleared.fields).toEqual({ [F.manba]: 'instagram' });
    expect((await reveo.patchDeal(deal.id, { fields: { [F.manba]: null } })).fields).toEqual({});
  });
});

describe('FakeReveoCrm: deals rejected or deleted inside Reveo', () => {
  it('are not listed, GET answers 404, PATCH of a rejected one 409 deal_rejected', async () => {
    const { reveo } = setup();
    const a = reveo.addDeal({ title: 'A' });
    const b = reveo.addDeal({ title: 'B' });
    reveo.rejectDeal(a.id);
    reveo.deleteDeal(b.id);

    expect((await reveo.listDeals()).items).toEqual([]);
    expect(await codeOf(reveo.getDeal(a.id))).toBe('deal_not_found');
    expect(await codeOf(reveo.getDeal(b.id))).toBe('deal_not_found');
    expect(await codeOf(reveo.patchDeal(a.id, { title: 'x' }))).toBe('deal_rejected');
    expect(await codeOf(reveo.patchDeal(b.id, { title: 'x' }))).toBe('deal_not_found');
    expect(reveo.inspectDeal(a.id)?.state).toBe('rejected');
  });
});

describe('FakeReveoCrm: lists', () => {
  it('pages newest change first and filters by updatedSince; a contact edit moves only the contact', async () => {
    const { clock, reveo } = setup();
    const contact = reveo.addContact({ name: 'Ali', phones: ['901234567'] });
    const first = reveo.addDeal({ title: '1', contactId: contact.id });
    clock.advance({ minutes: 1 });
    const second = reveo.addDeal({ title: '2' });
    clock.advance({ minutes: 1 });
    const third = reveo.addDeal({ title: '3' });
    clock.advance({ minutes: 1 });
    reveo.moveDeal(first.id, S.boglanildi); // newest change now

    const p1 = await reveo.listDeals({ limit: 2 });
    expect(p1.items.map((d) => d.id)).toEqual([first.id, third.id]);
    const p2 = await reveo.listDeals({ limit: 2, cursor: p1.nextCursor! });
    expect(p2).toEqual({ items: [await reveo.getDeal(second.id)], nextCursor: null });

    const since = clock.now().toISOString();
    clock.advance({ minutes: 1 });
    reveo.editContact(contact.id, { name: 'Ali Valiyev' });
    expect((await reveo.listDeals({ updatedSince: since })).items.map((d) => d.id)).toEqual([first.id]);
    const contacts = await reveo.listContacts({ updatedSince: clock.now().toISOString() });
    expect(contacts.items).toEqual([expect.objectContaining({ id: contact.id, name: 'Ali Valiyev', phones: ['+998901234567'] })]);
    expect((await reveo.getDeal(first.id)).updatedAt).toBe(new Date(NOW.getTime() + 3 * 60_000).toISOString());

    expect(await codeOf(reveo.listDeals({ updatedSince: 'kecha' }))).toBe('bad_updated_since');
  });
});

describe('FakeReveoCrm: POST /leads', () => {
  it('opens a new deal in the default pipeline’s first open stage, in the inbox, with a contact', async () => {
    const { reveo } = setup();
    const res = await reveo.createLead({
      name: 'Ali',
      phone: '+998 90 123 45 67',
      title: "Ko'rish: Navoiy",
      comment: 'Kviz: 3 xonali',
      externalId: 'ariza-1',
      utm: { source: 'src_instagram' },
      fields: { [F.daraja]: 'issiq', [F.arizaTuri]: "Ko'rishga yozilish" },
    });
    expect(res.status).toBe('created');
    const deal = await reveo.getDeal(res.id);
    expect(deal).toMatchObject({
      title: "Ko'rish: Navoiy",
      pipelineId: FAKE_REVEO.pipelineId,
      stage: { id: S.yangi, kind: 'open' },
      inbox: true,
      source: 'api',
      assignee: null,
      contact: { name: 'Ali', phones: ['+998901234567'] },
      fields: { [F.daraja]: 'issiq', [F.arizaTuri]: "Ko'rishga yozilish" },
    });
    expect(reveo.inspectDeal(res.id)).toMatchObject({ externalId: 'ariza-1', utm: { source: 'src_instagram' }, notes: ['Kviz: 3 xonali'] });
  });

  it('joins a known phone’s open deal (any pipeline, newest change) and keeps the comment as a note there', async () => {
    const { clock, reveo } = setup();
    const contact = reveo.addContact({ name: 'Ali', phones: ['+998901234567'] });
    const older = reveo.addDeal({ contactId: contact.id });
    clock.advance({ minutes: 1 });
    const newer = reveo.addDeal({ contactId: contact.id });
    clock.advance({ minutes: 1 });
    reveo.addDeal({ contactId: contact.id, stageId: S.sotildi }); // closed: never joined

    const res = await reveo.createLead({ name: 'Ali', phone: '901234567', comment: 'Yana Ariza', externalId: 'ariza-2' });
    expect(res).toEqual({ id: newer.id, status: 'joined' });
    expect(reveo.notesOf(newer.id)).toEqual(['Yana Ariza']);
    expect(reveo.notesOf(older.id)).toEqual([]);
    expect(await reveo.createLead({ phone: '901234567', externalId: 'ariza-2' })).toEqual({ id: newer.id, status: 'duplicate' });

    reveo.returning = 'always_new';
    const fresh = await reveo.createLead({ phone: '901234567', externalId: 'ariza-3' });
    expect(fresh.status).toBe('created');
    expect((await reveo.getDeal(fresh.id)).contact?.id).toBe(contact.id);
  });

  it('refuses an empty lead and an unknown pipeline', async () => {
    const { reveo } = setup();
    expect(await codeOf(reveo.createLead({ comment: 'faqat izoh' }))).toBe('lead_empty');
    expect(await codeOf(reveo.createLead({ name: 'Ali', pipelineId: 'plp_yoq' }))).toBe('pipeline_not_found');
    expect(await codeOf(reveo.createLead({ name: 'Ali', fields: { fld_yoq: 1 } }))).toBe('unknown_field:fld_yoq');
    expect(reveo.deals()).toEqual([]);
  });
});

describe('FakeReveoCrm: tasks and contacts', () => {
  it('gives a task to the deal’s assignee by default and validates it', async () => {
    const { reveo } = setup();
    const deal = reveo.addDeal({ assigneeId: M.dilshod, title: 'Bitim' });
    const due = '2026-12-06T10:00:00.000Z';

    const task = await reveo.createTask(deal.id, { text: '  Uchrashuv  ', dueAt: due, type: 'meeting', ref: 'ariza-5' });
    expect(task).toMatchObject({ text: 'Uchrashuv', type: 'meeting', assigneeId: M.dilshod, status: 'created', deal: { id: deal.id, title: 'Bitim', contactName: null } });
    expect((await reveo.createTask(deal.id, { text: 'Boshqa', dueAt: due, assigneeId: null })).assigneeId).toBeNull();
    expect(reveo.tasksOf(deal.id)[0]?.ref).toBe('ariza-5');

    reveo.completeTask(task.id);
    expect((await reveo.createTask(deal.id, { text: 'Uchrashuv', dueAt: due, type: 'meeting' })).status).toBe('created');

    expect(await codeOf(reveo.createTask(deal.id, { text: ' ', dueAt: due }))).toBe('task_empty');
    expect(await codeOf(reveo.createTask(deal.id, { text: 'x'.repeat(501), dueAt: due }))).toBe('task_too_long');
    expect(await codeOf(reveo.createTask(deal.id, { text: 'x', dueAt: 'ertaga' }))).toBe('bad_due_at');
    expect(await codeOf(reveo.createTask(deal.id, { text: 'x', dueAt: due, type: 'sms' }))).toBe('bad_task_type');
    expect(await codeOf(reveo.createTask(deal.id, { text: 'x', dueAt: due, assigneeId: 'mem_yoq' }))).toBe('assignee_not_in_team');
  });

  it('normalises contact phones and refuses more than 10', async () => {
    const { reveo } = setup();
    const c = reveo.addContact({ name: 'Ali' });
    expect((await reveo.patchContact(c.id, { phones: ['90 123-45-67', '+998901234567'] })).phones).toEqual(['+998901234567']);
    expect(await codeOf(reveo.patchContact(c.id, { phones: Array.from({ length: 11 }, (_, i) => `9012345${i}0`) }))).toBe('bad_phones');
    expect(await codeOf(reveo.patchContact(c.id, { phones: ['abc'] }))).toBe('bad_phone');
    expect(await codeOf(reveo.patchContact(c.id, {}))).toBe('nothing_to_change');
    expect(await codeOf(reveo.patchContact('ct_yoq', { name: 'x' }))).toBe('contact_not_found');
  });
});

describe('FakeReveoCrm: failure injection', () => {
  it('fails as told and records the attempts', async () => {
    const { reveo } = setup();
    reveo.fail('unavailable');
    await expect(reveo.getPipelines()).rejects.toBeInstanceOf(CrmUnavailableError);
    reveo.fail('auth');
    await expect(reveo.getFields()).rejects.toBeInstanceOf(CrmAuthError);
    reveo.recover();

    reveo.failNext(1, 'rate_limit');
    const error = await reveo.getMembers().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CrmUnavailableError);
    expect((error as CrmUnavailableError).rateLimited).toBe(true);
    expect(await reveo.getMembers()).toHaveLength(2);

    expect(reveo.calls.map((c) => [c.method, c.ok])).toEqual([
      ['getPipelines', false],
      ['getFields', false],
      ['getMembers', false],
      ['getMembers', true],
    ]);
    expect(reveo.callsOf('getMembers')).toEqual([[]]);
  });
});
