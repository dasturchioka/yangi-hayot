import { ARIZA_TURI } from '../../ariza/turlar';
import {
  CrmAuthError,
  CrmUnavailableError,
  ReveoApiError,
  ReveoRequiredFieldsError,
  ReveoStageMismatchError,
  type ReveoRequiredFieldsDetails,
} from './errors';
import type {
  ReveoContact,
  ReveoContactPatch,
  ReveoContactQuery,
  ReveoCrm,
  ReveoCurrency,
  ReveoDeal,
  ReveoDealPatch,
  ReveoDealQuery,
  ReveoDealSummary,
  ReveoField,
  ReveoLead,
  ReveoLeadResult,
  ReveoMember,
  ReveoNewTask,
  ReveoPage,
  ReveoPipeline,
  ReveoStage,
  ReveoStageKind,
  ReveoTask,
  ReveoTaskResult,
} from './reveo-crm';

/**
 * Ids of the account FakeReveoCrm starts with (dev and tests): one default
 * pipeline «Sotuv», the four fields the Ariza flow writes, two members and the
 * task types `call` and `meeting`.
 */
export const FAKE_REVEO = {
  pipelineId: 'plp_sotuv',
  stages: {
    yangi: 'stg_yangi',
    boglanildi: 'stg_boglanildi',
    korish: 'stg_korish',
    sotildi: 'stg_sotildi',
    yoqotildi: 'stg_yoqotildi',
  },
  fields: {
    daraja: 'fld_daraja',
    arizaTuri: 'fld_ariza_turi',
    manba: 'fld_manba',
    telegram: 'fld_telegram',
  },
  members: { dilshod: 'mem_dilshod', malika: 'mem_malika' },
  taskTypes: { call: 'call', meeting: 'meeting' },
  lostReasons: ['Qimmat', 'Boshqa joydan oldi', "Javob bermadi"],
} as const;

export type FakeReveoFailure = 'unavailable' | 'auth' | 'rate_limit';

type Method = keyof ReveoCrm;
export type FakeReveoCall = {
  [M in Method]: { method: M; args: Parameters<ReveoCrm[M]>; ok: boolean };
}[Method];

/** How a lead from a known phone is taken in (Reveo: pipeline «Qayta murojaat» → «Forma, Facebook, API»). */
export type FakeReveoReturning = 'new_if_none_open' | 'always_new';

type DealState = 'active' | 'rejected' | 'deleted';

interface Deal {
  id: string;
  title: string;
  amount: number | null;
  currency: ReveoCurrency | null;
  inbox: boolean;
  source: string;
  lostReason: string | null;
  pipelineId: string;
  stageId: string;
  contactId: string | null;
  assigneeId: string | null;
  fields: Record<string, unknown>;
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  /** Tie-breaker of the change order (a FakeClock may stand still). */
  rev: number;
  state: DealState;
  externalId: string | null;
  utm: ReveoLead['utm'] | null;
  notes: string[];
}

interface Contact {
  id: string;
  name: string | null;
  phones: string[];
  emails: string[];
  /** Contact-entity custom fields (not in the API's contact shape; used for required fields). */
  fields: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  rev: number;
}

interface Task {
  id: string;
  dealId: string;
  text: string;
  type: string;
  dueAt: string;
  doneAt: string | null;
  assigneeId: string | null;
  ref: string | null;
}

export interface FakeReveoDealSeed {
  title?: string;
  pipelineId?: string;
  stageId?: string;
  contactId?: string | null;
  assigneeId?: string | null;
  fields?: Record<string, unknown>;
  tags?: string[];
  amount?: number | null;
  currency?: ReveoCurrency | null;
  inbox?: boolean;
  source?: string;
  lostReason?: string | null;
  externalId?: string | null;
}

/**
 * In-memory Reveo CRM for tests and local dev. Keeps Reveo's rules
 * (docs/reveo-crm-api.md):
 *
 * - PATCH /deals: `expectStageId` → 409 stage_mismatch; `requiredStageIds` →
 *   400 required_fields (fields sent in the same PATCH count first; contact
 *   fields are read from the deal's contact); a lost stage needs `lostReason`
 *   (2–200); one PATCH = one transaction; a stage of another pipeline moves the
 *   deal there; the stage it is in = no-op; rejected deal → 409 deal_rejected.
 * - Lists: newest change first, `updatedSince`, opaque cursor (limit 50, ≤ 100);
 *   rejected and deleted deals are not listed and GET answers 404.
 * - POST /leads: `externalId` seen → duplicate; a known phone with an open deal
 *   (any pipeline, newest change) → joined, the comment becomes a note there
 *   (`returning = 'always_new'` turns this off); else a new deal in the
 *   pipeline's first open stage, `inbox: true`, `source: 'api'`.
 * - POST tasks: the same open task (text + dueAt) → existing.
 *
 * Failure injection: `fail('unavailable' | 'auth' | 'rate_limit')`, `recover()`,
 * `failNext(n, mode)`. Every port call is recorded in `calls` (`ok: false`
 * when it failed by injection). Helpers below the port methods seed the
 * account and simulate changes made inside Reveo CRM.
 */
export class FakeReveoCrm implements ReveoCrm {
  readonly calls: FakeReveoCall[] = [];
  /** See FakeReveoReturning; Yangi Hayot's account is set to `new_if_none_open`. */
  returning: FakeReveoReturning = 'new_if_none_open';

  readonly #clock: { now(): Date };
  #pipelines: ReveoPipeline[] = [];
  #fields: ReveoField[] = [];
  #members: ReveoMember[] = [];
  #taskTypes: string[] = [];
  readonly #deals = new Map<string, Deal>();
  readonly #contacts = new Map<string, Contact>();
  readonly #tasks: Task[] = [];
  /** externalId → deal id (created or joined). */
  readonly #externalIds = new Map<string, string>();
  #failure: FakeReveoFailure | null = null;
  readonly #failNext: FakeReveoFailure[] = [];
  #seq = 0;
  #rev = 0;

  /** `clock`: the app's Clock (FakeClock in tests) drives createdAt / updatedAt. `empty`: no default account. */
  constructor(opts: { clock?: { now(): Date }; empty?: boolean } = {}) {
    this.#clock = opts.clock ?? { now: () => new Date() };
    if (!opts.empty) this.#seedDefaultAccount();
  }

  // ── Port ────────────────────────────────────────────────────────────────

  async getPipelines(): Promise<ReveoPipeline[]> {
    this.#enter('getPipelines', []);
    return structuredClone(this.#pipelines);
  }

  async getFields(): Promise<ReveoField[]> {
    this.#enter('getFields', []);
    return structuredClone(this.#fields);
  }

  async getMembers(): Promise<ReveoMember[]> {
    this.#enter('getMembers', []);
    return structuredClone([...this.#members.filter((m) => m.active), ...this.#members.filter((m) => !m.active)]);
  }

  async listDeals(q: ReveoDealQuery = {}): Promise<ReveoPage<ReveoDeal>> {
    this.#enter('listDeals', [q]);
    const since = parseSince(q.updatedSince);
    const deals = [...this.#deals.values()].filter(
      (d) =>
        d.state === 'active' &&
        (q.pipelineId === undefined || d.pipelineId === q.pipelineId) &&
        (q.stageId === undefined || d.stageId === q.stageId) &&
        (since === null || d.updatedAt.getTime() >= since),
    );
    return page(deals, q, (d) => this.#view(d));
  }

  async getDeal(id: string): Promise<ReveoDeal> {
    this.#enter('getDeal', [id]);
    const d = this.#deals.get(id);
    if (!d || d.state !== 'active') throw new ReveoApiError(404, 'deal_not_found');
    return this.#view(d);
  }

  async patchDeal(id: string, patch: ReveoDealPatch): Promise<ReveoDeal> {
    this.#enter('patchDeal', [id, patch]);
    const d = this.#deals.get(id);
    if (!d || d.state === 'deleted') throw new ReveoApiError(404, 'deal_not_found');
    if (d.state === 'rejected') throw new ReveoApiError(409, 'deal_rejected');
    const p = patch as Record<string, unknown>;

    if ('stageId' in p && p.stageId !== undefined && (typeof p.stageId !== 'string' || p.stageId === '')) {
      throw new ReveoApiError(400, 'stage_required');
    }
    const keys = ['stageId', 'title', 'amount', 'currency', 'fields', 'assigneeId'];
    if (!keys.some((k) => p[k] !== undefined)) throw new ReveoApiError(400, 'nothing_to_change');
    if (p.expectStageId !== undefined && p.expectStageId !== d.stageId) {
      throw new ReveoStageMismatchError();
    }

    // Everything is worked out on copies and written at the end: any refusal leaves the deal as it was.
    const next: Deal = { ...d, fields: structuredClone(d.fields), tags: [...d.tags] };
    const contact = d.contactId ? this.#contacts.get(d.contactId) : undefined;
    const contactFields = structuredClone(contact?.fields ?? {});

    if (p.title !== undefined) next.title = cleanTitle(p.title);
    if (p.amount !== undefined) {
      next.amount = parseAmount(p.amount);
      if (p.currency === undefined) next.currency = d.currency ?? 'UZS';
    }
    if (p.currency !== undefined) next.currency = parseCurrency(p.currency);
    if (p.fields !== undefined) this.#applyFields(p.fields, next.fields, contactFields);
    if (p.assigneeId !== undefined) next.assigneeId = this.#assignee(p.assigneeId, 'bad_assignee');

    if (p.stageId !== undefined && p.stageId !== d.stageId) {
      const target = this.#stageOf(p.stageId as string);
      if (!target) throw new ReveoApiError(400, 'stage_not_found');
      const { stage, pipeline } = target;
      let lostReason: string | null = null;
      if (stage.kind === 'lost') {
        const reason = typeof p.lostReason === 'string' ? p.lostReason.trim() : '';
        if (reason.length < 2 || reason.length > 200) throw new ReveoApiError(400, 'lost_reason_required');
        lostReason = reason;
      }
      const missing = this.#fields.filter(
        (f) =>
          f.requiredStageIds.includes(stage.id) &&
          isEmpty(f.entity === 'contact' ? contactFields[f.id] : next.fields[f.id]),
      );
      if (missing.length > 0) {
        const details: ReveoRequiredFieldsDetails = {
          stageId: stage.id,
          stageName: stage.name,
          fields: missing.map((f) => ({ id: f.id, name: f.name, type: f.type, entity: f.entity })),
        };
        throw new ReveoRequiredFieldsError(details);
      }
      next.stageId = stage.id;
      next.pipelineId = pipeline.id;
      next.inbox = false;
      next.lostReason = lostReason;
      next.closedAt = stage.kind === 'open' ? null : this.#clock.now();
    }

    const changed = JSON.stringify(dealState(next)) !== JSON.stringify(dealState(d));
    if (changed) this.#touch(next);
    if (next.assigneeId !== d.assigneeId) {
      for (const t of this.#tasks) {
        if (t.dealId === d.id && t.doneAt === null && t.assigneeId === d.assigneeId) t.assigneeId = next.assigneeId;
      }
    }
    this.#deals.set(id, next);
    if (contact) contact.fields = contactFields;
    return this.#view(next);
  }

  async lookupDeals(phones: string[]): Promise<Record<string, ReveoDealSummary[]>> {
    this.#enter('lookupDeals', [phones]);
    if (!Array.isArray(phones) || phones.length === 0) throw new ReveoApiError(400, 'phones_required');
    if (phones.length > 200) throw new ReveoApiError(400, 'too_many_phones');
    const out: Record<string, ReveoDealSummary[]> = {};
    for (const raw of phones) {
      if (typeof raw !== 'string') continue;
      const phone = toE164(raw);
      if (!phone) continue;
      const contactIds = new Set([...this.#contacts.values()].filter((c) => c.phones.includes(phone)).map((c) => c.id));
      out[raw] = [...this.#deals.values()]
        .filter((d) => d.state === 'active' && d.contactId !== null && contactIds.has(d.contactId))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.rev - a.rev)
        .slice(0, 5)
        .map((d) => this.#summary(d));
    }
    return out;
  }

  async listContacts(q: ReveoContactQuery = {}): Promise<ReveoPage<ReveoContact>> {
    this.#enter('listContacts', [q]);
    const since = parseSince(q.updatedSince);
    const text = q.q?.trim().toLowerCase() ?? '';
    const digits = text.replace(/\D/g, '');
    const contacts = [...this.#contacts.values()].filter(
      (c) =>
        (since === null || c.updatedAt.getTime() >= since) &&
        (text === '' ||
          (c.name ?? '').toLowerCase().includes(text) ||
          c.emails.some((e) => e.toLowerCase().includes(text)) ||
          (digits.length >= 3 && c.phones.some((p) => p.replace(/\D/g, '').includes(digits)))),
    );
    return page(contacts, q, (c) => contactView(c));
  }

  async patchContact(id: string, patch: ReveoContactPatch): Promise<ReveoContact> {
    this.#enter('patchContact', [id, patch]);
    const c = this.#contacts.get(id);
    if (!c) throw new ReveoApiError(404, 'contact_not_found');
    const p = patch as Record<string, unknown>;
    if (p.name === undefined && p.phones === undefined) throw new ReveoApiError(400, 'nothing_to_change');
    let name = c.name;
    if (p.name !== undefined) {
      if (p.name !== null && typeof p.name !== 'string') throw new ReveoApiError(400, 'bad_name');
      name = typeof p.name === 'string' && p.name.trim() !== '' ? p.name.trim() : null;
    }
    let phones = c.phones;
    if (p.phones !== undefined) {
      if (!Array.isArray(p.phones) || p.phones.length > 10) throw new ReveoApiError(400, 'bad_phones');
      phones = [];
      for (const raw of p.phones) {
        const e164 = typeof raw === 'string' ? toE164(raw) : null;
        if (!e164) throw new ReveoApiError(400, 'bad_phone');
        if (!phones.includes(e164)) phones.push(e164);
      }
    }
    if (name !== c.name || JSON.stringify(phones) !== JSON.stringify(c.phones)) {
      c.name = name;
      c.phones = phones;
      this.#touch(c);
    }
    return contactView(c);
  }

  async createLead(lead: ReveoLead): Promise<ReveoLeadResult> {
    this.#enter('createLead', [lead]);
    const externalId = typeof lead.externalId === 'string' && lead.externalId !== '' ? lead.externalId : null;
    const seen = externalId ? this.#externalIds.get(externalId) : undefined;
    if (seen) return { id: seen, status: 'duplicate' };

    const name = nonBlank(lead.name);
    const email = nonBlank(lead.email);
    const title = nonBlank(lead.title);
    const rawPhone = nonBlank(lead.phone);
    if (!name && !email && !title && !rawPhone) throw new ReveoApiError(400, 'lead_empty');
    const pipeline = lead.pipelineId
      ? this.#pipelines.find((x) => x.id === lead.pipelineId)
      : (this.#pipelines.find((x) => x.isDefault) ?? this.#pipelines[0]);
    if (!pipeline) throw new ReveoApiError(404, 'pipeline_not_found');
    const stage = sortedStages(pipeline).find((s) => s.kind === 'open');
    if (!stage) throw new ReveoApiError(400, 'stage_not_found');
    const phone = rawPhone ? toE164(rawPhone) : null;

    let contact =
      (phone && [...this.#contacts.values()].find((c) => c.phones.includes(phone))) ||
      (email && [...this.#contacts.values()].find((c) => c.emails.includes(email))) ||
      undefined;
    const dealFields: Record<string, unknown> = {};
    const contactFields = structuredClone(contact?.fields ?? {});
    if (lead.fields !== undefined) this.#applyFields(lead.fields, dealFields, contactFields);

    if (contact && this.returning === 'new_if_none_open') {
      const open = this.#openDealsOf(contact.id)[0];
      if (open) {
        const comment = nonBlank(lead.comment);
        if (comment) open.notes.push(comment);
        if (externalId) this.#externalIds.set(externalId, open.id);
        return { id: open.id, status: 'joined' };
      }
    }

    if (!contact) {
      contact = this.#newContact({ name, phones: phone ? [phone] : [], emails: email ? [email] : [] });
    }
    contact.fields = contactFields;
    const deal = this.#newDeal({
      title: title ?? name ?? phone ?? email ?? 'Ariza',
      pipelineId: pipeline.id,
      stageId: stage.id,
      contactId: contact.id,
      fields: dealFields,
      inbox: true,
      source: 'api',
      externalId,
    });
    deal.utm = lead.utm ? structuredClone(lead.utm) : null;
    const comment = nonBlank(lead.comment);
    if (comment) deal.notes.push(comment);
    if (externalId) this.#externalIds.set(externalId, deal.id);
    return { id: deal.id, status: 'created' };
  }

  async createTask(dealId: string, task: ReveoNewTask): Promise<ReveoTaskResult> {
    this.#enter('createTask', [dealId, task]);
    const d = this.#deals.get(dealId);
    if (!d || d.state !== 'active') throw new ReveoApiError(404, 'deal_not_found');
    const t = task as unknown as Record<string, unknown>;
    const text = typeof t.text === 'string' ? t.text.trim() : '';
    if (text === '') throw new ReveoApiError(400, 'task_empty');
    if (text.length > 500) throw new ReveoApiError(400, 'task_too_long');
    const type = t.type === undefined ? 'call' : t.type;
    if (typeof type !== 'string' || !this.#taskTypes.includes(type)) throw new ReveoApiError(400, 'bad_task_type');
    const due = typeof t.dueAt === 'string' ? Date.parse(t.dueAt) : Number.NaN;
    if (Number.isNaN(due)) throw new ReveoApiError(400, 'bad_due_at');
    const dueAt = new Date(due).toISOString();
    const assigneeId = t.assigneeId === undefined ? d.assigneeId : this.#assignee(t.assigneeId, 'assignee_not_in_team');
    if (t.ref !== undefined && (typeof t.ref !== 'string' || t.ref.length > 100)) {
      throw new ReveoApiError(400, 'bad_ref');
    }

    const existing = this.#tasks.find(
      (x) => x.dealId === d.id && x.doneAt === null && x.text === text && x.dueAt === dueAt,
    );
    if (existing) return { ...this.#taskView(existing), status: 'existing' };
    const created: Task = {
      id: this.#id('tsk'),
      dealId: d.id,
      text,
      type,
      dueAt,
      doneAt: null,
      assigneeId,
      ref: typeof t.ref === 'string' ? t.ref : null,
    };
    this.#tasks.push(created);
    return { ...this.#taskView(created), status: 'created' };
  }

  // ── Failure injection and call log ──────────────────────────────────────

  /** Every following call fails until `recover()`. */
  fail(mode: FakeReveoFailure): void {
    this.#failure = mode;
  }

  recover(): void {
    this.#failure = null;
    this.#failNext.length = 0;
  }

  /** The next `n` calls fail, then the fake answers normally again. */
  failNext(n: number, mode: FakeReveoFailure): void {
    for (let i = 0; i < n; i++) this.#failNext.push(mode);
  }

  /** Arguments of the successful (not injected-failure) calls of one method, in order. */
  callsOf<M extends Method>(method: M): Array<Parameters<ReveoCrm[M]>> {
    return this.calls.filter((c) => c.method === method && c.ok).map((c) => c.args as Parameters<ReveoCrm[M]>);
  }

  // ── Seeding and changes made inside Reveo CRM (tests) ───────────────────

  addPipeline(pipeline: ReveoPipeline): void {
    this.#pipelines = this.#pipelines.filter((p) => p.id !== pipeline.id);
    if (pipeline.isDefault) for (const p of this.#pipelines) p.isDefault = false;
    this.#pipelines.push(structuredClone(pipeline));
  }

  addField(field: Partial<ReveoField> & Pick<ReveoField, 'id' | 'name' | 'type'>): void {
    this.#fields = this.#fields.filter((f) => f.id !== field.id);
    this.#fields.push({ options: null, entity: 'deal', requiredStageIds: [], groupName: null, ...structuredClone(field) });
  }

  addMember(member: Partial<ReveoMember> & Pick<ReveoMember, 'id' | 'name'>): void {
    this.#members = this.#members.filter((m) => m.id !== member.id);
    this.#members.push({ email: null, role: 'MANAGER', active: true, ...member });
  }

  setTaskTypes(types: string[]): void {
    this.#taskTypes = [...types];
  }

  /** A contact as if created inside Reveo CRM (phones normalised). */
  addContact(c: { name?: string | null; phones?: string[]; emails?: string[]; fields?: Record<string, unknown> } = {}): ReveoContact {
    const phones = (c.phones ?? []).map((p) => toE164(p) ?? p);
    const contact = this.#newContact({ name: c.name ?? null, phones, emails: c.emails ?? [] });
    contact.fields = structuredClone(c.fields ?? {});
    return contactView(contact);
  }

  /** A deal as if created inside Reveo CRM; no rules checked. Default: first open stage of the default pipeline. */
  addDeal(seed: FakeReveoDealSeed = {}): ReveoDeal {
    const pipeline =
      (seed.pipelineId && this.#pipelines.find((p) => p.id === seed.pipelineId)) ||
      (seed.stageId && this.#stageOf(seed.stageId)?.pipeline) ||
      this.#pipelines.find((p) => p.isDefault) ||
      this.#pipelines[0];
    if (!pipeline) throw new Error('FakeReveoCrm: no pipeline');
    const stageId = seed.stageId ?? sortedStages(pipeline).find((s) => s.kind === 'open')?.id;
    if (!stageId || !this.#stageOf(stageId)) throw new Error(`FakeReveoCrm: unknown stage ${seed.stageId}`);
    const kind = this.#stageOf(stageId)!.stage.kind;
    const deal = this.#newDeal({
      title: seed.title ?? 'Bitim',
      pipelineId: pipeline.id,
      stageId,
      contactId: seed.contactId ?? null,
      fields: structuredClone(seed.fields ?? {}),
      inbox: seed.inbox ?? false,
      source: seed.source ?? 'manual',
      externalId: seed.externalId ?? null,
    });
    deal.assigneeId = seed.assigneeId ?? null;
    deal.tags = [...(seed.tags ?? [])];
    deal.amount = seed.amount ?? null;
    deal.currency = seed.currency ?? (deal.amount === null ? null : 'UZS');
    deal.lostReason = seed.lostReason ?? null;
    deal.closedAt = kind === 'open' ? null : this.#clock.now();
    if (deal.externalId) this.#externalIds.set(deal.externalId, deal.id);
    return this.#view(deal);
  }

  /** A person moves the deal inside Reveo CRM (no rules checked); `updatedAt` moves. */
  moveDeal(id: string, stageId: string, opts: { lostReason?: string } = {}): ReveoDeal {
    const d = this.#mustDeal(id);
    const target = this.#stageOf(stageId);
    if (!target) throw new Error(`FakeReveoCrm: unknown stage ${stageId}`);
    d.stageId = stageId;
    d.pipelineId = target.pipeline.id;
    d.inbox = false;
    d.lostReason = target.stage.kind === 'lost' ? (opts.lostReason ?? null) : null;
    d.closedAt = target.stage.kind === 'open' ? null : this.#clock.now();
    this.#touch(d);
    return this.#view(d);
  }

  /** A person edits the deal inside Reveo CRM (fields merge; null clears); `updatedAt` moves. */
  editDeal(
    id: string,
    changes: {
      title?: string;
      amount?: number | null;
      currency?: ReveoCurrency | null;
      assigneeId?: string | null;
      fields?: Record<string, unknown>;
      tags?: string[];
    },
  ): ReveoDeal {
    const d = this.#mustDeal(id);
    if (changes.title !== undefined) d.title = changes.title;
    if (changes.amount !== undefined) d.amount = changes.amount;
    if (changes.currency !== undefined) d.currency = changes.currency;
    if (changes.assigneeId !== undefined) d.assigneeId = changes.assigneeId;
    if (changes.tags !== undefined) d.tags = [...changes.tags];
    for (const [k, v] of Object.entries(changes.fields ?? {})) {
      if (v === null) delete d.fields[k];
      else d.fields[k] = structuredClone(v);
    }
    this.#touch(d);
    return this.#view(d);
  }

  /** A person edits the contact inside Reveo CRM: only the contact's `updatedAt` moves, not its deals'. */
  editContact(id: string, changes: { name?: string | null; phones?: string[]; emails?: string[] }): ReveoContact {
    const c = this.#contacts.get(id);
    if (!c) throw new Error(`FakeReveoCrm: no contact ${id}`);
    if (changes.name !== undefined) c.name = changes.name;
    if (changes.phones !== undefined) c.phones = changes.phones.map((p) => toE164(p) ?? p);
    if (changes.emails !== undefined) c.emails = [...changes.emails];
    this.#touch(c);
    return contactView(c);
  }

  /** The deal is rejected inside Reveo CRM: no event, gone from lists, GET → 404, PATCH → 409 deal_rejected. */
  rejectDeal(id: string): void {
    this.#mustDeal(id).state = 'rejected';
  }

  /** The deal is deleted (or merged away) inside Reveo CRM: no event, 404 everywhere. */
  deleteDeal(id: string): void {
    this.#mustDeal(id).state = 'deleted';
  }

  /** A task is marked done inside Reveo CRM. */
  completeTask(taskId: string): void {
    const t = this.#tasks.find((x) => x.id === taskId);
    if (!t) throw new Error(`FakeReveoCrm: no task ${taskId}`);
    t.doneAt = this.#clock.now().toISOString();
  }

  /** Active deals, newest change first (as `GET /deals` would list them, unpaged). */
  deals(): ReveoDeal[] {
    return byChange([...this.#deals.values()].filter((d) => d.state === 'active')).map((d) => this.#view(d));
  }

  contacts(): ReveoContact[] {
    return byChange([...this.#contacts.values()]).map(contactView);
  }

  /** Everything the fake knows about a deal, whatever its state (undefined if it never existed). */
  inspectDeal(id: string):
    | {
        deal: ReveoDeal;
        state: DealState;
        externalId: string | null;
        utm: ReveoLead['utm'] | null;
        notes: string[];
        tasks: Array<ReveoTask & { ref: string | null }>;
      }
    | undefined {
    const d = this.#deals.get(id);
    if (!d) return undefined;
    return {
      deal: this.#view(d),
      state: d.state,
      externalId: d.externalId,
      utm: structuredClone(d.utm),
      notes: [...d.notes],
      tasks: this.tasksOf(id),
    };
  }

  /** Notes on a deal: lead comments (also those of joined leads), oldest first. */
  notesOf(dealId: string): string[] {
    return [...(this.#deals.get(dealId)?.notes ?? [])];
  }

  /** Tasks of a deal (open and done), oldest first, with the `ref` they were sent with. */
  tasksOf(dealId: string): Array<ReveoTask & { ref: string | null }> {
    return this.#tasks.filter((t) => t.dealId === dealId).map((t) => ({ ...this.#taskView(t), ref: t.ref }));
  }

  // ── Internals ───────────────────────────────────────────────────────────

  #enter<M extends Method>(method: M, args: Parameters<ReveoCrm[M]>): void {
    const mode = this.#failNext.shift() ?? this.#failure;
    this.calls.push({ method, args: structuredClone(args), ok: mode === null } as FakeReveoCall);
    if (mode === 'unavailable') throw new CrmUnavailableError(`Reveo CRM unavailable (fake): ${method}`);
    if (mode === 'rate_limit') {
      throw new CrmUnavailableError(`Reveo CRM 429 rate limited (fake): ${method}`, { rateLimited: true });
    }
    if (mode === 'auth') throw new CrmAuthError(`Reveo CRM 401 api_key_invalid (fake): ${method}`);
  }

  #id(prefix: string): string {
    this.#seq += 1;
    return `${prefix}_f${String(this.#seq).padStart(5, '0')}`;
  }

  #touch(x: { updatedAt: Date; rev: number }): void {
    x.updatedAt = this.#clock.now();
    x.rev = ++this.#rev;
  }

  #mustDeal(id: string): Deal {
    const d = this.#deals.get(id);
    if (!d) throw new Error(`FakeReveoCrm: no deal ${id}`);
    return d;
  }

  #stageOf(stageId: string): { stage: ReveoStage; pipeline: ReveoPipeline } | undefined {
    for (const pipeline of this.#pipelines) {
      const stage = pipeline.stages.find((s) => s.id === stageId);
      if (stage) return { stage, pipeline };
    }
    return undefined;
  }

  #openDealsOf(contactId: string): Deal[] {
    return byChange(
      [...this.#deals.values()].filter(
        (d) =>
          d.state === 'active' &&
          d.contactId === contactId &&
          d.closedAt === null &&
          this.#stageOf(d.stageId)?.stage.kind === 'open',
      ),
    );
  }

  /** null or an active member id; anything else → `badCode` / assignee_not_in_team. */
  #assignee(value: unknown, badCode: 'bad_assignee' | 'assignee_not_in_team'): string | null {
    if (value === null) return null;
    if (typeof value !== 'string') throw new ReveoApiError(400, badCode);
    if (!this.#members.some((m) => m.id === value && m.active)) throw new ReveoApiError(400, 'assignee_not_in_team');
    return value;
  }

  /** Coerces `{fieldId: value}` into the deal's and contact's field maps (null clears). */
  #applyFields(raw: unknown, dealFields: Record<string, unknown>, contactFields: Record<string, unknown>): void {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new ReveoApiError(400, 'bad_fields');
    for (const [id, value] of Object.entries(raw)) {
      const field = this.#fields.find((f) => f.id === id);
      if (!field) throw new ReveoApiError(400, `unknown_field:${id}`);
      const target = field.entity === 'contact' ? contactFields : dealFields;
      if (value === null) delete target[id];
      else target[id] = coerce(field, value);
    }
  }

  #newContact(c: { name: string | null; phones: string[]; emails: string[] }): Contact {
    const now = this.#clock.now();
    const contact: Contact = { id: this.#id('ct'), ...c, fields: {}, createdAt: now, updatedAt: now, rev: ++this.#rev };
    this.#contacts.set(contact.id, contact);
    return contact;
  }

  #newDeal(d: {
    title: string;
    pipelineId: string;
    stageId: string;
    contactId: string | null;
    fields: Record<string, unknown>;
    inbox: boolean;
    source: string;
    externalId: string | null;
  }): Deal {
    const now = this.#clock.now();
    const deal: Deal = {
      id: this.#id('dl'),
      amount: null,
      currency: null,
      lostReason: null,
      assigneeId: null,
      tags: [],
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      rev: ++this.#rev,
      state: 'active',
      utm: null,
      notes: [],
      ...d,
    };
    this.#deals.set(deal.id, deal);
    return deal;
  }

  #view(d: Deal): ReveoDeal {
    const stage = this.#stageOf(d.stageId)?.stage;
    const contact = d.contactId ? this.#contacts.get(d.contactId) : undefined;
    const assignee = d.assigneeId ? this.#members.find((m) => m.id === d.assigneeId) : undefined;
    return {
      id: d.id,
      title: d.title,
      amount: d.amount,
      currency: d.currency,
      inbox: d.inbox,
      source: d.source,
      lostReason: d.lostReason,
      pipelineId: d.pipelineId,
      stage: { id: d.stageId, name: stage?.name ?? '', kind: stage?.kind ?? 'open' },
      contact: contact
        ? { id: contact.id, name: contact.name, phones: [...contact.phones], emails: [...contact.emails] }
        : null,
      assignee: assignee ? { id: assignee.id, name: assignee.name } : null,
      fields: structuredClone(d.fields),
      tags: [...d.tags],
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
      closedAt: d.closedAt?.toISOString() ?? null,
    };
  }

  #summary(d: Deal): ReveoDealSummary {
    const v = this.#view(d);
    return {
      id: v.id,
      title: v.title,
      pipelineId: v.pipelineId,
      stage: v.stage,
      assignee: v.assignee,
      inbox: v.inbox,
      source: v.source,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
      closedAt: v.closedAt,
      openTasks: this.#tasks.filter((t) => t.dealId === d.id && t.doneAt === null).length,
    };
  }

  #taskView(t: Task): ReveoTask {
    const d = this.#deals.get(t.dealId)!;
    const contact = d.contactId ? this.#contacts.get(d.contactId) : undefined;
    return {
      id: t.id,
      text: t.text,
      type: t.type,
      dueAt: t.dueAt,
      doneAt: t.doneAt,
      assigneeId: t.assigneeId,
      deal: { id: d.id, title: d.title, contactName: contact?.name ?? null },
    };
  }

  #seedDefaultAccount(): void {
    const s = FAKE_REVEO.stages;
    const stage = (id: string, name: string, kind: ReveoStageKind, sortOrder: number): ReveoStage => ({
      id,
      name,
      kind,
      sortOrder,
      color: null,
      stuckDays: 0,
      shared: false,
      replyMinutes: 0,
    });
    this.addPipeline({
      id: FAKE_REVEO.pipelineId,
      name: 'Sotuv',
      sortOrder: 0,
      isDefault: true,
      stages: [
        stage(s.yangi, 'Yangi', 'open', 0),
        stage(s.boglanildi, "Bog'lanildi", 'open', 1),
        stage(s.korish, "Ko'rishga yozildi", 'open', 2),
        stage(s.sotildi, 'Sotildi', 'won', 3),
        stage(s.yoqotildi, "Yo'qotildi", 'lost', 4),
      ],
      lostReasons: [...FAKE_REVEO.lostReasons],
    });
    const f = FAKE_REVEO.fields;
    this.addField({ id: f.daraja, name: 'Daraja', type: 'list', options: ['issiq', 'iliq', 'sovuq'] });
    this.addField({
      id: f.arizaTuri,
      name: 'Ariza turi',
      type: 'list',
      options: Object.values(ARIZA_TURI).map((t) => t.nomi),
    });
    this.addField({ id: f.manba, name: 'Manba', type: 'text' });
    this.addField({ id: f.telegram, name: 'Telegram', type: 'text' });
    this.addMember({ id: FAKE_REVEO.members.dilshod, name: 'Dilshod', email: 'dilshod@example.uz', role: 'MANAGER' });
    this.addMember({ id: FAKE_REVEO.members.malika, name: 'Malika', email: 'malika@example.uz', role: 'MANAGER' });
    this.setTaskTypes([FAKE_REVEO.taskTypes.call, FAKE_REVEO.taskTypes.meeting]);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────

/** What a PATCH may change; compared before and after to tell a real change from a no-op. */
function dealState(d: Deal): unknown {
  return [d.title, d.amount, d.currency, d.fields, d.assigneeId, d.stageId, d.pipelineId, d.inbox, d.lostReason];
}

function byChange<T extends { updatedAt: Date; rev: number }>(xs: T[]): T[] {
  return xs.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.rev - a.rev);
}

/** Newest change first, keyset cursor over (updatedAt, rev). */
function page<T extends { updatedAt: Date; rev: number }, V>(
  xs: T[],
  q: { limit?: number; cursor?: string },
  view: (x: T) => V,
): ReveoPage<V> {
  const limit = Math.min(100, Math.max(1, Math.floor(q.limit ?? 50)));
  let list = byChange(xs);
  if (q.cursor !== undefined) {
    const [t, rev] = decodeCursor(q.cursor);
    list = list.filter((x) => x.updatedAt.getTime() < t || (x.updatedAt.getTime() === t && x.rev < rev));
  }
  const items = list.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(view),
    nextCursor: list.length > limit && last ? encodeCursor(last.updatedAt.getTime(), last.rev) : null,
  };
}

function encodeCursor(t: number, rev: number): string {
  return Buffer.from(`${t}.${rev}`).toString('base64url');
}

function decodeCursor(cursor: string): [number, number] {
  const [t, rev] = Buffer.from(cursor, 'base64url').toString().split('.').map(Number);
  if (!Number.isFinite(t) || !Number.isFinite(rev)) throw new Error(`FakeReveoCrm: unknown cursor ${cursor}`);
  return [t!, rev!];
}

function parseSince(since: string | undefined): number | null {
  if (since === undefined) return null;
  const t = Date.parse(since);
  if (Number.isNaN(t)) throw new ReveoApiError(400, 'bad_updated_since');
  return t;
}

function contactView(c: Contact): ReveoContact {
  return {
    id: c.id,
    name: c.name,
    phones: [...c.phones],
    emails: [...c.emails],
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

function sortedStages(p: ReveoPipeline): ReveoStage[] {
  return [...p.stages].sort((a, b) => a.sortOrder - b.sortOrder);
}

function nonBlank(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

/** One line, at most 200 characters, not blank (400 title_required). */
function cleanTitle(v: unknown): string {
  const title = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  if (title === '') throw new ReveoApiError(400, 'title_required');
  return title;
}

/** A number or a numeric string, ≥ 0, two decimals, under 10¹⁵; null clears (400 bad_amount). */
function parseAmount(v: unknown): number | null {
  if (v === null) return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.replace(/\s/g, '')) : NaN;
  if (!Number.isFinite(n) || n < 0 || n >= 1e15) throw new ReveoApiError(400, 'bad_amount');
  return Math.round(n * 100) / 100;
}

function parseCurrency(v: unknown): ReveoCurrency {
  const c = typeof v === 'string' ? v.toUpperCase() : '';
  if (c !== 'UZS' && c !== 'USD') throw new ReveoApiError(400, 'bad_currency');
  return c;
}

/**
 * A field value through the field's type. Reveo answers `<error>:<field name>`
 * for a wrong value; the exact error words are not in the contract, the fake
 * uses `bad_value` and `bad_option`.
 */
function coerce(field: ReveoField, value: unknown): unknown {
  const bad = (what: string) => new ReveoApiError(400, `${what}:${field.name}`);
  switch (field.type) {
    case 'text':
      if (typeof value !== 'string') throw bad('bad_value');
      return value;
    case 'number': {
      const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
      if (!Number.isFinite(n)) throw bad('bad_value');
      return n;
    }
    case 'list': {
      const options = field.options ?? [];
      const values = Array.isArray(value) ? value : [value];
      if (values.some((x) => typeof x !== 'string' || !options.includes(x))) throw bad('bad_option');
      return structuredClone(value);
    }
    default:
      return structuredClone(value);
  }
}

/**
 * A phone as Reveo stores it (E.164), or null when it cannot be read (under 9
 * digits, junk). 9 digits are an Uzbek number without +998.
 */
export function toE164(input: string): string | null {
  if (!/^[\d\s()+.-]+$/.test(input)) return null;
  const digits = input.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 15) return null;
  return digits.length === 9 ? `+998${digits}` : `+${digits}`;
}
