import {
  BITIM_MASULSIZ,
  type AdminBitimDto,
  type AdminBitimlarMetaResponse,
  type AdminBitimlarResponse,
  type BitimBosqichTuri,
} from '@yh/shared';
import type pg from 'pg';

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
