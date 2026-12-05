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
