/**
 * Reveo CRM port (docs/reveo-crm-api.md). One method per `/api/v1` endpoint,
 * the data exactly as Reveo CRM sends it: ids `dl_…`, `ct_…`, `stg_…`, `fld_…`,
 * `mem_…`, `plp_…`; times as ISO strings (UTC); deal fields keyed by field id.
 *
 * Two implementations: HttpReveoCrm (the real API) and FakeReveoCrm (in memory,
 * tests and local dev). Errors: see ./errors.
 */
export interface ReveoCrm {
  /** `GET /pipelines`: Sotuv voronkalari with their stages and lost reasons. */
  getPipelines(): Promise<ReveoPipeline[]>;
  /** `GET /fields`: deal and contact field definitions, in the account's order. */
  getFields(): Promise<ReveoField[]>;
  /** `GET /members`: the team, active first. */
  getMembers(): Promise<ReveoMember[]>;

  /** `GET /deals`: newest change first; rejected deals are not listed. */
  listDeals(q?: ReveoDealQuery): Promise<ReveoPage<ReveoDeal>>;
  /** `GET /deals/:id`. Unknown or another account's deal → 404 `deal_not_found`. */
  getDeal(id: string): Promise<ReveoDeal>;
  /** `PATCH /deals/:id`: one request = one transaction; answers the updated deal. */
  patchDeal(id: string, patch: ReveoDealPatch): Promise<ReveoDeal>;
  /** `POST /deals/lookup`: up to 5 newest deals per phone, keyed by the phone exactly as sent. */
  lookupDeals(phones: string[]): Promise<Record<string, ReveoDealSummary[]>>;

  /** `GET /contacts`: search by name, phone or email; `updatedSince` → newest change first. */
  listContacts(q?: ReveoContactQuery): Promise<ReveoPage<ReveoContact>>;
  /** `PATCH /contacts/:id`: `phones` replaces the whole list (at most 10). */
  patchContact(id: string, patch: ReveoContactPatch): Promise<ReveoContact>;

  /** `POST /leads`: a new Ariza (deal) in «Kiruvchi arizalar»; `externalId` makes it idempotent. */
  createLead(lead: ReveoLead): Promise<ReveoLeadResult>;
  /** `POST /deals/:id/tasks`: the same open task (text + dueAt) is answered as `existing`. */
  createTask(dealId: string, task: ReveoNewTask): Promise<ReveoTaskResult>;
}

export type ReveoStageKind = 'open' | 'won' | 'lost';
export type ReveoCurrency = 'UZS' | 'USD';

export interface ReveoStage {
  id: string;
  name: string;
  kind: ReveoStageKind;
  sortOrder: number;
  color: string | null;
  stuckDays: number;
  shared: boolean;
  replyMinutes: number;
}

export interface ReveoPipeline {
  id: string;
  name: string;
  sortOrder: number;
  isDefault: boolean;
  stages: ReveoStage[];
  /** Intake settings; not used by this project. */
  intake?: unknown;
  /** What a move to a `lost` stage may give as `lostReason`. */
  lostReasons: string[];
}

export interface ReveoField {
  id: string;
  name: string;
  /** `text`, `number`, `list`, `date`, … */
  type: string;
  options: string[] | null;
  entity: 'deal' | 'contact';
  /** Moving into these stages needs this field filled. */
  requiredStageIds: string[];
  groupName: string | null;
}

export interface ReveoMember {
  id: string;
  name: string;
  email: string | null;
  role: string;
  active: boolean;
}

export interface ReveoStageRef {
  id: string;
  name: string;
  kind: ReveoStageKind;
}

export interface ReveoMemberRef {
  id: string;
  name: string;
}

export interface ReveoDealContact {
  id: string;
  name: string | null;
  phones: string[];
  emails: string[];
}

export interface ReveoDeal {
  id: string;
  title: string;
  amount: number | null;
  currency: ReveoCurrency | null;
  /** True while the deal waits in «Kiruvchi arizalar» (not yet taken into the pipeline). */
  inbox: boolean;
  source: string;
  lostReason: string | null;
  pipelineId: string;
  stage: ReveoStageRef;
  contact: ReveoDealContact | null;
  assignee: ReveoMemberRef | null;
  /** By field id; values as Reveo keeps them (date `YYYY-MM-DD`, list as given, money `{amount, currency}`). */
  fields: Record<string, unknown>;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

/** The short deal of `POST /deals/lookup` (no fields, tags or contact). */
export interface ReveoDealSummary {
  id: string;
  title: string;
  pipelineId: string;
  stage: ReveoStageRef;
  assignee: ReveoMemberRef | null;
  inbox: boolean;
  source: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  /** Tasks of the deal not done yet. */
  openTasks: number;
}

export interface ReveoContact {
  id: string;
  name: string | null;
  phones: string[];
  emails: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ReveoPage<T> {
  items: T[];
  /** Pass back as `cursor` for the next page; null = the list is over. */
  nextCursor: string | null;
}

export interface ReveoDealQuery {
  pipelineId?: string;
  stageId?: string;
  /** ISO time: only deals changed at or after it. */
  updatedSince?: string;
  /** Default 50, at most 100. */
  limit?: number;
  cursor?: string;
}

export interface ReveoContactQuery {
  /** Name, phone or email. */
  q?: string;
  updatedSince?: string;
  limit?: number;
  cursor?: string;
}

/** Every key optional, at least one needed (else 400 `nothing_to_change`). */
export interface ReveoDealPatch {
  stageId?: string;
  /** Change only if the deal is in this stage now (else 409 `stage_mismatch`). */
  expectStageId?: string;
  /** Needed for a `lost` stage, 2–200 characters. */
  lostReason?: string;
  /** By field id; `null` clears. */
  fields?: Record<string, unknown>;
  /** A member id, or null for nobody. */
  assigneeId?: string | null;
  /** One line, up to 200 characters. */
  title?: string;
  /** null clears. */
  amount?: number | null;
  currency?: ReveoCurrency;
}

export interface ReveoContactPatch {
  name?: string | null;
  /** Replaces the whole list; at most 10, international form (`+998901234567`). */
  phones?: string[];
}

export interface ReveoLead {
  name?: string;
  phone?: string;
  email?: string;
  title?: string;
  /** Lands on the deal as a note (also on the open deal a `joined` lead lands on). */
  comment?: string;
  /** Default pipeline when omitted. */
  pipelineId?: string;
  /** Our own id: the same one again → `duplicate`, no second deal. */
  externalId?: string;
  utm?: { source?: string; medium?: string; campaign?: string; content?: string; term?: string };
  /** By field id, as in `PATCH /deals/:id`. */
  fields?: Record<string, unknown>;
}

export interface ReveoLeadResult {
  id: string;
  status: 'created' | 'joined' | 'duplicate';
}

export interface ReveoNewTask {
  text: string;
  /** ISO time. */
  dueAt: string;
  /** One of the account's task types; `call` when omitted. */
  type?: string;
  /** Omitted → the deal's assignee; null → nobody. */
  assigneeId?: string | null;
  /** Our reference (≤ 100 chars); checked, not stored by Reveo. */
  ref?: string;
}

export interface ReveoTask {
  id: string;
  text: string;
  type: string;
  dueAt: string;
  doneAt: string | null;
  assigneeId: string | null;
  deal: { id: string; title: string; contactName: string | null };
}

export type ReveoTaskResult = ReveoTask & { status: 'created' | 'existing' };
