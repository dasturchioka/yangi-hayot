// ── Admin-panel «Bitimlar» (#34, spec #26): Reveo CRM deals read from the server's cache ──

/** Kind of a Reveo CRM stage: still in work, won or lost. */
export type BitimBosqichTuri = 'open' | 'won' | 'lost';

/** A row of GET /admin/api/bitimlar. Names are null while the meta cache does not know the id yet. */
export interface AdminBitimDto {
  /** Reveo CRM deal id (`dl_…`). */
  id: string;
  title: string;
  pipeline: { id: string; name: string | null };
  stage: { id: string; name: string | null; kind: BitimBosqichTuri };
  assignee: { id: string; name: string | null } | null;
  contact: { id: string; name: string | null; phones: string[] } | null;
  amount: number | null;
  /** `UZS` / `USD` / … as Reveo CRM has it. */
  currency: string | null;
  /** Still in «Kiruvchi arizalar» (not yet taken into work). */
  inbox: boolean;
  /** Came from the bot: some Ariza is delivered into this Bitim. */
  botdan: boolean;
  /** Last change inside Reveo CRM (ISO). */
  updatedAt: string;
}

/**
 * GET /admin/api/bitimlar — newest change first.
 * Query: `pipelineId`, `stageId`, `assigneeId` (`none` = no assignee), `botdan=1`, `kiruvchi=1`,
 * `q` (title, contact name; digits also match contact phones), `limit` (≤ 100, default 50),
 * `cursor` (the previous page's `nextCursor`).
 */
export interface AdminBitimlarResponse {
  bitimlar: AdminBitimDto[];
  /** All Bitimlar matching the filters (every page). */
  jami: number;
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

/** `assigneeId` value of the «Mas'ulsiz» filter. */
export const BITIM_MASULSIZ = 'none';

/** GET /admin/api/bitimlar/meta: the filters' options and the Reveo CRM connection state. */
export interface AdminBitimlarMetaResponse {
  /** A Reveo CRM key is configured; false = the server runs on a fake CRM («Reveo ulanmagan»). */
  connected: boolean;
  /** Sotuv voronkalari in Reveo CRM's order, with their stages. */
  pipelines: { id: string; name: string; stages: { id: string; name: string; kind: BitimBosqichTuri }[] }[];
  /** Xodimlar (Reveo CRM members), active first. */
  members: { id: string; name: string; active: boolean }[];
  /** REVEO_CRM_FIELD_* ids the last meta sync did not find in Reveo CRM. */
  missingFieldIds: string[];
}

// ── Bitim kartochkasi (#35): GET / PATCH /admin/api/bitimlar/:id ──

/** The card's Bitim: the list row plus everything Reveo CRM gives about the deal. */
export interface AdminBitimKartaDto extends Omit<AdminBitimDto, 'contact'> {
  contact: { id: string; name: string | null; phones: string[]; emails: string[] } | null;
  /** Where Reveo CRM says the deal came from (`api`, `manual`, …). */
  source: string | null;
  /** Set while the deal is in a `lost` stage. */
  lostReason: string | null;
  /**
   * Deal fields by field id, as Reveo CRM keeps them: text, number, date `YYYY-MM-DD`,
   * datetime ISO, money `{amount, currency}`, list a string or an array, checkbox `true`.
   */
  fields: Record<string, unknown>;
  tags: string[];
  createdAt: string;
  closedAt: string | null;
}

/** A Mijoz linked to the Bitim (an Ariza of theirs went into it or into its contact), with all their Arizalar. */
export interface AdminBitimMijozDto {
  telegramId: string;
  name: string;
  username: string | null;
  /** The phone the Mijoz gave the bot (contact edits never change it). */
  phone: string | null;
  /** Newest first. */
  arizalar: {
    id: number;
    tur: string;
    /** «Ariza formasi», «Ko'rishga yozilish», … */
    turNomi: string;
    createdAt: string;
    loyihaNomi: string | null;
    /** Delivery to Reveo CRM: `sent`, `pending` (will be retried), `failed`. */
    crmStatus: 'pending' | 'sent' | 'failed';
    /** This Ariza went into this very Bitim. */
    buBitimda: boolean;
  }[];
}

export interface AdminBitimFieldDto {
  id: string;
  name: string;
  /** `text`, `number`, `list`, `date`, `datetime`, `money`, `checkbox`, … */
  type: string;
  options: string[] | null;
  /** `contact` fields belong to the contact: not in the deal's `fields`, not editable through the API. */
  entity: 'deal' | 'contact';
  /** Moving into these stages needs the field filled. */
  requiredStageIds: string[];
  groupName: string | null;
}

/** What the card's editors offer, from the meta cache. */
export interface AdminBitimMuharrirMeta {
  pipelines: {
    id: string;
    name: string;
    stages: { id: string; name: string; kind: BitimBosqichTuri }[];
    /** Choices for a move into a `lost` stage (a free text of 2–200 characters is fine too). */
    lostReasons: string[];
  }[];
  /** Deal and contact fields in Reveo CRM's order. */
  fields: AdminBitimFieldDto[];
  /** Active first. */
  members: { id: string; name: string; active: boolean }[];
}

/** One admin-panel edit attempt (`bitim_audit`). */
export interface AdminBitimAuditDto {
  at: string;
  admin: { id: number; nomi: string } | null;
  /** `deal` (the Bitim), `contact` (its contact), `task` (a new task). */
  action: 'deal' | 'contact' | 'task';
  /** What was sent to Reveo CRM (the admin's body if it never got there). */
  request: unknown;
  /** `ok` or the error code. */
  result: string;
}

/** GET /admin/api/bitimlar/:id (404 `{code: 'deal_not_found'}` when the cache does not have it). */
export interface AdminBitimKartaResponse {
  bitim: AdminBitimKartaDto;
  mijozlar: AdminBitimMijozDto[];
  meta: AdminBitimMuharrirMeta;
  /** The last 20 admin-panel edit attempts of this Bitim, newest first. */
  tarix: AdminBitimAuditDto[];
}

/**
 * PATCH /admin/api/bitimlar/:id: any of the keys (Reveo CRM `PATCH /deals/:id`).
 * The server always adds `expectStageId`: the one given here (the stage the admin
 * confirmed after a 409), else the stage in the cache.
 */
export interface AdminBitimPatch {
  stageId?: string;
  expectStageId?: string;
  /** Needed for a `lost` stage, 2–200 characters. */
  lostReason?: string;
  /** By field id; null clears. */
  fields?: Record<string, unknown>;
  /** null = no assignee. */
  assigneeId?: string | null;
  title?: string;
  /** null clears. */
  amount?: number | null;
  /** `UZS` or `USD`. */
  currency?: string;
}

/** Answer of a successful edit: the Bitim as Reveo CRM answered it (already in the cache). */
export interface AdminBitimSaqlandiResponse {
  bitim: AdminBitimKartaDto;
}

/** `details` of `required_fields`: the target stage and its empty required fields. */
export interface AdminBitimRequiredFieldsDetails {
  stageId: string;
  stageName: string;
  fields: { id: string; name: string; type: string; entity: 'deal' | 'contact' }[];
}

/**
 * Error body of the Bitim edit endpoints, with Reveo CRM's HTTP status. `code`: Reveo
 * CRM's code (`stage_mismatch` 409, `required_fields` 400, `lost_reason_required` 400,
 * `unknown_field:<id>`, `<error>:<field name>`, …) or ours: `bad_request` (400),
 * `deal_not_found` (404, also when the cache does not have it), `reveo_auth` (502:
 * Reveo CRM rejected the key), `reveo_unavailable` / `reveo_rate_limited` (503).
 */
export interface AdminBitimXato {
  code: string;
  /** `required_fields`: AdminBitimRequiredFieldsDetails. */
  details?: unknown;
  /** `stage_mismatch`: the deal as it is now (re-read from Reveo CRM and cached). */
  currentDeal?: AdminBitimKartaDto;
}

// ── Kontakt va vazifa (#36) ──

/**
 * PATCH /admin/api/bitimlar/:id/contact: the deal's contact in Reveo CRM. `phones`
 * replaces the whole list (at most 10; `90 123 45 67` → `+998901234567`; blanks
 * dropped). The Mijoz's phone in the bot does not change. Answer:
 * AdminBitimSaqlandiResponse (`400 {code: 'no_contact'}` for a deal without one).
 */
export interface AdminBitimKontaktPatch {
  /** null or blank clears. */
  name?: string | null;
  phones?: string[];
}

/** POST /admin/api/bitimlar/:id/tasks: a task in Reveo CRM (type `call`). */
export interface AdminBitimVazifaBody {
  text: string;
  /** ISO time. */
  dueAt: string;
  /** Omitted → the deal's assignee; null → nobody. */
  assigneeId?: string | null;
}

/** 201 `created`, or 200 `existing`: the same open task (text + dueAt) was already there. */
export interface AdminBitimVazifaResponse {
  status: 'created' | 'existing';
  task: { id: string; text: string; type: string; dueAt: string; doneAt: string | null; assigneeId: string | null };
}
