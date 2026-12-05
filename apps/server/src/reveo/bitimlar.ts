import {
  BITIM_MASULSIZ,
  type AdminBitimAuditDto,
  type AdminBitimDto,
  type AdminBitimFieldDto,
  type AdminBitimKartaDto,
  type AdminBitimMijozDto,
  type AdminBitimMuharrirMeta,
  type AdminBitimlarMetaResponse,
  type AdminBitimlarResponse,
  type ArizaTuri,
  type BitimBosqichTuri,
} from '@yh/shared';
import type pg from 'pg';
import { ARIZA_TURI } from '../ariza/turlar';

/**
 * Admin-panel «Bitimlar» list (#34): reads only the Reveo CRM cache
 * (`reveo_deal` + `reveo_contact` + meta), never Reveo CRM itself.
 * Newest change first; keyset pages by (updated_at, id).
 */

export interface BitimlarFilter {
  pipelineId?: string;
  stageId?: string;
  /** A member id, or BITIM_MASULSIZ for deals without an assignee. */
  assigneeId?: string;
  /** Only deals some Ariza was delivered into. */
  botdan?: boolean;
  /** Only deals still in «Kiruvchi arizalar». */
  kiruvchi?: boolean;
  q?: string;
  limit?: number;
  cursor?: string;
}

export const BITIMLAR_PAGE = 50;
export const BITIMLAR_MAX_PAGE = 100;

/** Apostrophe look-alikes typed in Uzbek Latin (o‘, oʻ, o’, o`): all searched as `'`. */
const APOSTROPHES = '‘’ʻʼ`';

interface Row {
  id: string;
  title: string;
  pipeline_id: string;
  pipeline_name: string | null;
  stage_id: string;
  stage_name: string | null;
  stage_kind: BitimBosqichTuri;
  assignee_id: string | null;
  assignee_name: string | null;
  contact_id: string | null;
  contact_name: string | null;
  contact_phones: string[] | null;
  amount: string | null;
  currency: string | null;
  inbox: boolean;
  botdan: boolean;
  updated_at: Date;
  /** updated_at as exact text (microseconds) for the cursor. */
  updated_key: string;
}

/** Thrown for a cursor this server did not make. */
export class BadCursorError extends Error {}

export async function listBitimlar(db: pg.Pool, f: BitimlarFilter = {}): Promise<AdminBitimlarResponse> {
  const where: string[] = [];
  const args: unknown[] = [];
  const arg = (v: unknown) => {
    args.push(v);
    return `$${args.length}`;
  };

  if (f.pipelineId !== undefined) where.push(`d.pipeline_id = ${arg(f.pipelineId)}`);
  if (f.stageId !== undefined) where.push(`d.stage_id = ${arg(f.stageId)}`);
  if (f.assigneeId === BITIM_MASULSIZ) where.push('d.assignee_id IS NULL');
  else if (f.assigneeId !== undefined) where.push(`d.assignee_id = ${arg(f.assigneeId)}`);
  if (f.botdan) where.push('EXISTS (SELECT 1 FROM ariza a WHERE a.crm_bitim_id = d.id)');
  if (f.kiruvchi) where.push('d.inbox');
  const search = searchSql(f.q ?? '', arg);
  if (search) where.push(search);

  const filtered = where.length ? where.join(' AND ') : 'true';
  const jami = Number(
    (
      await db.query<{ n: string }>(
        `SELECT count(*) AS n FROM reveo_deal d LEFT JOIN reveo_contact c ON c.id = d.contact_id WHERE ${filtered}`,
        args,
      )
    ).rows[0]!.n,
  );

  const page = Math.min(Math.max(f.limit ?? BITIMLAR_PAGE, 1), BITIMLAR_MAX_PAGE);
  const pageWhere = [...where];
  if (f.cursor !== undefined) {
    const [updated, id] = decodeCursor(f.cursor);
    pageWhere.push(`(d.updated_at, d.id) < (${arg(updated)}::timestamptz, ${arg(id)})`);
  }
  const { rows } = await db.query<Row>(
    `SELECT d.id, d.title, d.pipeline_id, p.name AS pipeline_name, d.stage_id, s.name AS stage_name, d.stage_kind,
            d.assignee_id, m.name AS assignee_name, d.contact_id, c.name AS contact_name, c.phones AS contact_phones,
            d.amount, d.currency, d.inbox, EXISTS (SELECT 1 FROM ariza a WHERE a.crm_bitim_id = d.id) AS botdan,
            d.updated_at, to_char(d.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_key
       FROM reveo_deal d
       LEFT JOIN reveo_contact c ON c.id = d.contact_id
       LEFT JOIN reveo_pipeline p ON p.id = d.pipeline_id
       LEFT JOIN reveo_stage s ON s.pipeline_id = d.pipeline_id AND s.id = d.stage_id
       LEFT JOIN reveo_member m ON m.id = d.assignee_id
      WHERE ${pageWhere.length ? pageWhere.join(' AND ') : 'true'}
      ORDER BY d.updated_at DESC, d.id DESC
      LIMIT ${arg(page + 1)}`,
    args,
  );

  const more = rows.length > page;
  const shown = rows.slice(0, page);
  const last = shown[shown.length - 1];
  return {
    bitimlar: shown.map(toDto),
    jami,
    nextCursor: more && last ? encodeCursor(last.updated_key, last.id) : null,
  };
}

/**
 * Title or contact name contains the text (case and apostrophe forms ignored).
 * A query of phone characters only (digits, spaces, `+ ( ) -`) with ≥ 3 digits
 * also matches a contact phone containing those digits: «90 123 45 67» finds
 * +998901234567.
 */
function searchSql(raw: string, arg: (v: unknown) => string): string | null {
  const q = raw.trim();
  if (q === '') return null;
  const norm = (col: string) => `translate(lower(${col}), '${APOSTROPHES}', '${"''".repeat(APOSTROPHES.length)}')`;
  const pattern = arg(`%${escapeLike(q.toLowerCase().replace(/[‘’ʻʼ`]/g, "'"))}%`);
  const parts = [`${norm('d.title')} LIKE ${pattern}`, `${norm('c.name')} LIKE ${pattern}`];
  const digits = q.replace(/\D/g, '');
  if (/^[\d\s+()-]+$/.test(q) && digits.length >= 3) {
    parts.push(
      `EXISTS (SELECT 1 FROM unnest(c.phones) ph WHERE regexp_replace(ph, '\\D', '', 'g') LIKE ${arg(`%${digits}%`)})`,
    );
  }
  return `(${parts.join(' OR ')})`;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function encodeCursor(updated: string, id: string): string {
  return Buffer.from(JSON.stringify([updated, id])).toString('base64url');
}

function decodeCursor(cursor: string): [string, string] {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      typeof v[0] === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v[0]) &&
      typeof v[1] === 'string'
    ) {
      return [v[0], v[1]];
    }
  } catch {
    // fall through
  }
  throw new BadCursorError();
}

function toDto(r: Row): AdminBitimDto {
  return {
    id: r.id,
    title: r.title,
    pipeline: { id: r.pipeline_id, name: r.pipeline_name },
    stage: { id: r.stage_id, name: r.stage_name, kind: r.stage_kind },
    assignee: r.assignee_id === null ? null : { id: r.assignee_id, name: r.assignee_name },
    contact: r.contact_id === null ? null : { id: r.contact_id, name: r.contact_name, phones: r.contact_phones ?? [] },
    amount: r.amount === null ? null : Number(r.amount),
    currency: r.currency,
    inbox: r.inbox,
    botdan: r.botdan,
    updatedAt: r.updated_at.toISOString(),
  };
}

/** The list's filter options from the meta cache, and whether a real Reveo CRM is connected. */
export async function bitimlarMeta(db: pg.Pool, connected: boolean): Promise<AdminBitimlarMetaResponse> {
  const [pipelines, stages, members, sync] = await Promise.all([
    db.query<{ id: string; name: string }>('SELECT id, name FROM reveo_pipeline ORDER BY sort_order, id'),
    db.query<{ pipeline_id: string; id: string; name: string; kind: BitimBosqichTuri }>(
      'SELECT pipeline_id, id, name, kind FROM reveo_stage ORDER BY sort_order, id',
    ),
    db.query<{ id: string; name: string; active: boolean }>(
      'SELECT id, name, active FROM reveo_member ORDER BY active DESC, name, id',
    ),
    db.query<{ missing_field_ids: string[] }>('SELECT missing_field_ids FROM reveo_sync'),
  ]);
  return {
    connected,
    pipelines: pipelines.rows.map((p) => ({
      id: p.id,
      name: p.name,
      stages: stages.rows.filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
    })),
    members: members.rows,
    missingFieldIds: sync.rows[0]?.missing_field_ids ?? [],
  };
}

// ── Bitim kartochkasi (#35) ──────────────────────────────────────────────

interface KartaRow extends Row {
  contact_emails: string[] | null;
  source: string | null;
  lost_reason: string | null;
  fields: Record<string, unknown>;
  tags: string[];
  created_at: Date;
  closed_at: Date | null;
}

/** The cached deal with its contact and the names of its pipeline, stage and assignee; null if not cached. */
export async function bitimKarta(db: pg.Pool, id: string): Promise<AdminBitimKartaDto | null> {
  const { rows } = await db.query<KartaRow>(
    `SELECT d.id, d.title, d.pipeline_id, p.name AS pipeline_name, d.stage_id, s.name AS stage_name, d.stage_kind,
            d.assignee_id, m.name AS assignee_name, d.contact_id, c.name AS contact_name, c.phones AS contact_phones,
            c.emails AS contact_emails, d.amount, d.currency, d.inbox, d.source, d.lost_reason, d.fields, d.tags,
            EXISTS (SELECT 1 FROM ariza a WHERE a.crm_bitim_id = d.id) AS botdan,
            d.created_at, d.updated_at, d.closed_at, '' AS updated_key
       FROM reveo_deal d
       LEFT JOIN reveo_contact c ON c.id = d.contact_id
       LEFT JOIN reveo_pipeline p ON p.id = d.pipeline_id
       LEFT JOIN reveo_stage s ON s.pipeline_id = d.pipeline_id AND s.id = d.stage_id
       LEFT JOIN reveo_member m ON m.id = d.assignee_id
      WHERE d.id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  const row = toDto(r);
  return {
    ...row,
    contact: row.contact && { ...row.contact, emails: r.contact_emails ?? [] },
    source: r.source,
    lostReason: r.lost_reason,
    fields: r.fields ?? {},
    tags: r.tags ?? [],
    createdAt: r.created_at.toISOString(),
    closedAt: r.closed_at?.toISOString() ?? null,
  };
}

/**
 * Mijozlar linked to the deal: one of their Arizalar went into it, or into its
 * contact (a deal opened by hand in Reveo CRM for a known contact). No phone
 * matching. Each with all their Arizalar, newest first.
 */
export async function bitimMijozlari(db: pg.Pool, dealId: string, contactId: string | null): Promise<AdminBitimMijozDto[]> {
  const { rows } = await db.query<{
    telegram_id: string;
    name: string;
    username: string | null;
    phone: string | null;
    ariza_id: number;
    tur: ArizaTuri;
    created_at: Date;
    loyiha_nomi: string | null;
    crm_status: 'pending' | 'sent' | 'failed';
    crm_bitim_id: string | null;
  }>(
    `SELECT m.telegram_id::text AS telegram_id, m.name, m.username, m.phone,
            a.id AS ariza_id, a.tur, a.created_at, a.kontekst->'loyiha'->>'nomi' AS loyiha_nomi, a.crm_status, a.crm_bitim_id
       FROM mijoz m JOIN ariza a ON a.mijoz_id = m.telegram_id
      WHERE m.telegram_id IN (SELECT mijoz_id FROM ariza
                               WHERE crm_bitim_id = $1 OR ($2::text IS NOT NULL AND crm_contact_id = $2))
      ORDER BY m.telegram_id, a.created_at DESC, a.id DESC`,
    [dealId, contactId],
  );
  const byMijoz = new Map<string, AdminBitimMijozDto>();
  for (const r of rows) {
    let m = byMijoz.get(r.telegram_id);
    if (!m) {
      m = { telegramId: r.telegram_id, name: r.name, username: r.username, phone: r.phone, arizalar: [] };
      byMijoz.set(r.telegram_id, m);
    }
    m.arizalar.push({
      id: r.ariza_id,
      tur: r.tur,
      turNomi: ARIZA_TURI[r.tur]?.nomi ?? r.tur,
      createdAt: r.created_at.toISOString(),
      loyihaNomi: r.loyiha_nomi,
      crmStatus: r.crm_status,
      buBitimda: r.crm_bitim_id === dealId,
    });
  }
  // The Mijoz with the newest Ariza first.
  return [...byMijoz.values()].sort((a, b) => b.arizalar[0]!.createdAt.localeCompare(a.arizalar[0]!.createdAt));
}

/** The card editors' options: every pipeline with its stages and lost reasons, all fields, the members. */
export async function muharrirMeta(db: pg.Pool): Promise<AdminBitimMuharrirMeta> {
  const [pipelines, stages, fields, members] = await Promise.all([
    db.query<{ id: string; name: string; lost_reasons: string[] }>(
      'SELECT id, name, lost_reasons FROM reveo_pipeline ORDER BY sort_order, id',
    ),
    db.query<{ pipeline_id: string; id: string; name: string; kind: BitimBosqichTuri }>(
      'SELECT pipeline_id, id, name, kind FROM reveo_stage ORDER BY sort_order, id',
    ),
    db.query<{
      id: string;
      name: string;
      type: string;
      options: string[] | null;
      entity: 'deal' | 'contact';
      required_stage_ids: string[];
      group_name: string | null;
    }>('SELECT id, name, type, options, entity, required_stage_ids, group_name FROM reveo_field ORDER BY sort_order, id'),
    db.query<{ id: string; name: string; active: boolean }>(
      'SELECT id, name, active FROM reveo_member ORDER BY active DESC, name, id',
    ),
  ]);
  return {
    pipelines: pipelines.rows.map((p) => ({
      id: p.id,
      name: p.name,
      stages: stages.rows.filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
      lostReasons: Array.isArray(p.lost_reasons) ? p.lost_reasons : [],
    })),
    fields: fields.rows.map(
      (f): AdminBitimFieldDto => ({
        id: f.id,
        name: f.name,
        type: f.type,
        options: f.options,
        entity: f.entity,
        requiredStageIds: f.required_stage_ids,
        groupName: f.group_name,
      }),
    ),
    members: members.rows,
  };
}

/** The deal's last admin-panel edit attempts, newest first. */
export async function bitimTarixi(db: pg.Pool, dealId: string, limit = 20): Promise<AdminBitimAuditDto[]> {
  const { rows } = await db.query<{
    created_at: Date;
    admin_id: number | null;
    nomi: string | null;
    action: AdminBitimAuditDto['action'];
    request: unknown;
    result: string;
  }>(
    `SELECT b.created_at, b.admin_id, u.nomi, b.action, b.request, b.result
       FROM bitim_audit b LEFT JOIN admin_user u ON u.id = b.admin_id
      WHERE b.deal_id = $1
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT $2`,
    [dealId, limit],
  );
  return rows.map((r) => ({
    at: r.created_at.toISOString(),
    admin: r.admin_id === null ? null : { id: r.admin_id, nomi: r.nomi ?? '' },
    action: r.action,
    request: r.request,
    result: r.result,
  }));
}
