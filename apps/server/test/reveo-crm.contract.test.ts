import { randomInt } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isReveoNotFound, ReveoStageMismatchError } from '../src/adapters/reveo/errors';
import { FAKE_REVEO, FakeReveoCrm } from '../src/adapters/reveo/fake-reveo-crm';
import { HttpReveoCrm } from '../src/adapters/reveo/http-reveo-crm';
import type { ReveoCrm } from '../src/adapters/reveo/reveo-crm';

/**
 * One set of ReveoCrm behaviour checks, run against FakeReveoCrm always and
 * against the REAL dev Reveo CRM when a dev key is given, so the fake does not
 * drift from Reveo. The dev half is skipped unless these are set:
 *
 *   REVEO_CRM_DEV_API_KEY=rcrm_…           (dev account key from Reveo)
 *   REVEO_CRM_DEV_PIPELINE_ID=plp_…        (a test pipeline of the dev account)
 *   REVEO_CRM_DEV_BASE_URL=…               (optional; default https://crm.dev.reveo.uz/api/v1)
 *
 * On dev every run creates a few leads (unique phone and externalId) with a
 * task each; the dev account has no real clients.
 */
interface Subject {
  crm: ReveoCrm;
  pipelineId: string;
}

function contract(name: string, enabled: boolean, subject: () => Subject) {
  describe.skipIf(!enabled)(`Reveo CRM port contract: ${name}`, { timeout: 60_000 }, () => {
    const unique = () => `${Date.now()}${randomInt(1000, 9999)}`.slice(-7);
    const phoneOf = (u: string) => `+99899${u}`;

    async function newLead(s: Subject, over: { title?: string } = {}) {
      const u = unique();
      const phone = phoneOf(u);
      const externalId = `contract-${Date.now()}-${u}`;
      const res = await s.crm.createLead({
        name: `Contract ${u}`,
        phone,
        title: over.title ?? `Contract test ${u}`,
        comment: 'Port contract test',
        pipelineId: s.pipelineId,
        externalId,
        utm: { source: 'contract_test' },
      });
      return { ...res, phone, externalId, u };
    }

    it('describes the account: pipelines, fields, members', async () => {
      const { crm, pipelineId } = subject();
      const pipelines = await crm.getPipelines();
      const pipeline = pipelines.find((p) => p.id === pipelineId);
      expect(pipeline).toBeDefined();
      for (const p of pipelines) {
        expect(p.id).toMatch(/^plp_/);
        expect(Array.isArray(p.lostReasons)).toBe(true);
        for (const s of p.stages) {
          expect(s.id).toMatch(/^stg_/);
          expect(['open', 'won', 'lost']).toContain(s.kind);
        }
      }

      const fields = await crm.getFields();
      expect(Array.isArray(fields)).toBe(true);
      for (const f of fields) {
        expect(f.id).toMatch(/^fld_/);
        expect(['deal', 'contact']).toContain(f.entity);
        expect(Array.isArray(f.requiredStageIds)).toBe(true);
      }

      const members = await crm.getMembers();
      expect(members.length).toBeGreaterThan(0);
      for (const m of members) {
        expect(m.id).toMatch(/^mem_/);
        expect(typeof m.active).toBe('boolean');
      }
      // Active members first.
      const firstInactive = members.findIndex((m) => !m.active);
      if (firstInactive >= 0) expect(members.slice(firstInactive).every((m) => !m.active)).toBe(true);
    });

    it('creates a lead in the inbox once: the same externalId again is a duplicate', async () => {
      const s = subject();
      const lead = await newLead(s);
      expect(lead.status).toBe('created');
      expect(lead.id).toMatch(/^dl_/);

      const again = await s.crm.createLead({ name: 'Contract', phone: lead.phone, externalId: lead.externalId, pipelineId: s.pipelineId });
      expect(again).toEqual({ id: lead.id, status: 'duplicate' });

      const deal = await s.crm.getDeal(lead.id);
      expect(deal).toMatchObject({ id: lead.id, pipelineId: s.pipelineId, inbox: true, source: 'api', closedAt: null });
      expect(deal.stage.kind).toBe('open');
      expect(deal.contact?.id).toMatch(/^ct_/);
      expect(deal.contact?.phones).toContain(lead.phone);
      expect(typeof deal.fields).toBe('object');
      expect(Array.isArray(deal.tags)).toBe(true);
      expect(Number.isNaN(Date.parse(deal.createdAt))).toBe(false);
    });

    it('answers 404 for a deal that does not exist', async () => {
      const { crm } = subject();
      const error = await crm.getDeal('dl_contract_does_not_exist').catch((e: unknown) => e);
      expect(isReveoNotFound(error)).toBe(true);
    });

    it('lists deals newest change first, by updatedSince, page by page', async () => {
      const s = subject();
      const since = new Date(Date.now() - 60_000).toISOString();
      const a = await newLead(s);
      const b = await newLead(s);

      const seen: string[] = [];
      const times: number[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < 50; pages++) {
        const page = await s.crm.listDeals({ pipelineId: s.pipelineId, updatedSince: since, limit: 1, cursor });
        expect(page.items.length).toBeLessThanOrEqual(1);
        for (const d of page.items) {
          expect(Date.parse(d.updatedAt)).toBeGreaterThanOrEqual(Date.parse(since));
          seen.push(d.id);
          times.push(Date.parse(d.updatedAt));
        }
        if (page.nextCursor === null) break;
        cursor = page.nextCursor;
      }
      expect(seen).toContain(a.id);
      expect(seen).toContain(b.id);
      expect(new Set(seen).size).toBe(seen.length);
      expect(times).toEqual([...times].sort((x, y) => y - x));
    });

    it('patches the title; a wrong expectStageId is refused and changes nothing', async () => {
      const s = subject();
      const lead = await newLead(s);
      const before = await s.crm.getDeal(lead.id);

      const renamed = await s.crm.patchDeal(lead.id, { title: `Renamed ${lead.u}`, expectStageId: before.stage.id });
      expect(renamed.title).toBe(`Renamed ${lead.u}`);
      expect(renamed.stage.id).toBe(before.stage.id);

      const pipeline = (await s.crm.getPipelines()).find((p) => p.id === s.pipelineId)!;
      const other = pipeline.stages.find((st) => st.id !== before.stage.id)!;
      const error = await s.crm
        .patchDeal(lead.id, { title: `Never ${lead.u}`, expectStageId: other.id })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ReveoStageMismatchError);
      expect((await s.crm.getDeal(lead.id)).title).toBe(`Renamed ${lead.u}`);
    });

    it('creates a task once: the same open task again is existing', async () => {
      const s = subject();
      const lead = await newLead(s);
      const dueAt = new Date(Date.now() + 3_600_000).toISOString();

      const first = await s.crm.createTask(lead.id, { text: "Qo'ng'iroq qilish", dueAt, ref: `contract-${lead.u}` });
      expect(first).toMatchObject({ status: 'created', text: "Qo'ng'iroq qilish", type: 'call', doneAt: null });
      expect(first.deal.id).toBe(lead.id);
      expect(Date.parse(first.dueAt)).toBe(Date.parse(dueAt));

      const again = await s.crm.createTask(lead.id, { text: "Qo'ng'iroq qilish", dueAt, ref: `contract-${lead.u}` });
      expect(again).toMatchObject({ id: first.id, status: 'existing' });
    });

    it('looks deals up by phone, keyed by the phone as sent', async () => {
      const s = subject();
      const lead = await newLead(s);
      const unknown = phoneOf(unique());

      const found = await s.crm.lookupDeals([lead.phone, unknown]);
      expect(found[lead.phone]?.map((d) => d.id)).toContain(lead.id);
      expect(found[unknown]).toEqual([]);
      const summary = found[lead.phone]!.find((d) => d.id === lead.id)!;
      expect(summary).toMatchObject({ pipelineId: s.pipelineId, inbox: true });
      expect(typeof summary.openTasks).toBe('number');
    });

    it("patches a contact's name and phones and finds it by phone", async () => {
      const s = subject();
      const lead = await newLead(s);
      const contactId = (await s.crm.getDeal(lead.id)).contact!.id;
      const second = phoneOf(unique());

      const contact = await s.crm.patchContact(contactId, { name: `Contract renamed ${lead.u}`, phones: [lead.phone, second] });
      expect(contact).toMatchObject({ id: contactId, name: `Contract renamed ${lead.u}`, phones: [lead.phone, second] });
      expect(Array.isArray(contact.emails)).toBe(true);

      const page = await s.crm.listContacts({ q: second });
      expect(page.items.map((c) => c.id)).toContain(contactId);
      expect((await s.crm.getDeal(lead.id)).contact?.name).toBe(`Contract renamed ${lead.u}`);
    });
  });
}

contract('FakeReveoCrm', true, () => ({ crm: new FakeReveoCrm(), pipelineId: FAKE_REVEO.pipelineId }));

const env = process.env;
const devEnabled = Boolean(env.REVEO_CRM_DEV_API_KEY && env.REVEO_CRM_DEV_PIPELINE_ID);
let dev: HttpReveoCrm | undefined;
contract('dev Reveo CRM', devEnabled, () => {
  dev ??= new HttpReveoCrm({
    baseUrl: env.REVEO_CRM_DEV_BASE_URL || 'https://crm.dev.reveo.uz/api/v1',
    apiKey: env.REVEO_CRM_DEV_API_KEY!,
  });
  return { crm: dev, pipelineId: env.REVEO_CRM_DEV_PIPELINE_ID! };
});
