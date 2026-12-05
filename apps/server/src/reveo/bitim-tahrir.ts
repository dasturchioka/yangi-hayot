import type { AdminBitimPatch, AdminBitimSaqlandiResponse, AdminBitimXato } from '@yh/shared';
import type pg from 'pg';
import type { Messenger } from '../adapters/messenger/messenger';
import { CrmAuthError, CrmUnavailableError, isReveoNotFound, ReveoApiError } from '../adapters/reveo/errors';
import type { ReveoCrm, ReveoCurrency, ReveoDealPatch } from '../adapters/reveo/reveo-crm';
import type { Clock } from '../clock';
import { alertCrmAuth, crmAuthWorks } from './auth-alert';
import { bitimKarta } from './bitimlar';
import { deleteDeal, upsertDeal } from './kesh';

/**
 * Admin-panel edits of a Reveo CRM deal (#35). Reveo CRM is written first; the
 * card then shows what Reveo CRM answered (upserted into the cache). Every
 * attempt goes to `bitim_audit`, taken or refused.
 *
 * Errors keep Reveo CRM's code and HTTP status (`{code, details?}`); a 409
 * `stage_mismatch` re-reads the deal and adds it as `currentDeal`. Our own:
 * `deal_not_found` (404, also when the cache does not know the deal),
 * `reveo_auth` (502: the key is rejected; the admins are alerted once),
 * `reveo_unavailable` / `reveo_rate_limited` (503).
 */

export interface BitimTahrirDeps {
  db: pg.Pool;
  clock: Clock;
  reveo: ReveoCrm;
  messenger: Messenger;
}

export type TahrirNatija<T> = { status: number; body: T } | { status: number; body: AdminBitimXato };

export type BitimAuditAction = 'deal' | 'contact' | 'task';

export function createBitimTahrir(deps: BitimTahrirDeps) {
  const { db, clock, reveo } = deps;

  async function audit(adminId: number, dealId: string, action: BitimAuditAction, request: unknown, result: string) {
    await db.query(
      `INSERT INTO bitim_audit (admin_id, deal_id, action, request, result, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
      [adminId, dealId, action, JSON.stringify(request ?? null), result, clock.now()],
    );
  }

  /** A refused request (body validation): audited, never sent. */
  async function rad(adminId: number, dealId: string, action: BitimAuditAction, body: unknown): Promise<TahrirNatija<never>> {
    await audit(adminId, dealId, action, body, 'bad_request');
    return { status: 400, body: { code: 'bad_request' } };
  }

  /** The admin answer to a failed Reveo CRM call; a deal Reveo CRM no longer gives is dropped from the cache. */
  async function xato(error: unknown, dealId: string): Promise<{ status: number; body: AdminBitimXato }> {
    if (error instanceof CrmAuthError) {
      await alertCrmAuth(deps, clock.now(), "Admin-paneldan Bitimlarni o'zgartirib bo'lmayapti.");
      return { status: 502, body: { code: 'reveo_auth' } };
    }
    if (error instanceof CrmUnavailableError) {
      return { status: 503, body: { code: error.rateLimited ? 'reveo_rate_limited' : 'reveo_unavailable' } };
    }
    if (error instanceof ReveoApiError) {
      if (error.code === 'deal_not_found' || error.code === 'deal_rejected') await deleteDeal(db, dealId);
      return {
        status: error.status,
        body: { code: error.code, ...(error.details !== undefined ? { details: error.details } : {}) },
      };
    }
    throw error;
  }

  /** Runs one Reveo CRM write: audit with its outcome, alert/flag bookkeeping, errors mapped. */
  async function yoz<T>(
    adminId: number,
    dealId: string,
    action: BitimAuditAction,
    request: unknown,
    write: () => Promise<{ status: number; body: T }>,
    onError?: (x: { status: number; body: AdminBitimXato }) => Promise<{ status: number; body: AdminBitimXato }>,
  ): Promise<TahrirNatija<T>> {
    let natija: TahrirNatija<T>;
    try {
      natija = await write();
      await crmAuthWorks(db, clock.now());
    } catch (error) {
      let x: { status: number; body: AdminBitimXato };
      try {
        x = await xato(error, dealId);
      } catch (unexpected) {
        await audit(adminId, dealId, action, request, 'internal_error');
        throw unexpected;
      }
      natija = onError ? await onError(x) : x;
    }
    const code = (natija.body as Partial<AdminBitimXato>).code;
    await audit(adminId, dealId, action, request, natija.status < 300 ? 'ok' : (code ?? `http_${natija.status}`));
    return natija;
  }

  async function cachedStage(dealId: string): Promise<string | null> {
    const { rows } = await db.query<{ stage_id: string }>('SELECT stage_id FROM reveo_deal WHERE id = $1', [dealId]);
    return rows[0]?.stage_id ?? null;
  }

  /**
   * PATCH /deals/:id with `expectStageId` always set: the one the admin
   * confirmed after a 409, else the stage in the cache.
   */
  async function patch(adminId: number, dealId: string, body: AdminBitimPatch): Promise<TahrirNatija<AdminBitimSaqlandiResponse>> {
    const stage = await cachedStage(dealId);
    if (stage === null) {
      await audit(adminId, dealId, 'deal', body, 'deal_not_found');
      return { status: 404, body: { code: 'deal_not_found' } };
    }
    // `currency` goes as typed: Reveo CRM answers `bad_currency` for anything but UZS / USD.
    const request: ReveoDealPatch = {
      ...body,
      currency: body.currency as ReveoCurrency | undefined,
      expectStageId: body.expectStageId ?? stage,
    };
    if (request.currency === undefined) delete request.currency;
    return yoz(
      adminId,
      dealId,
      'deal',
      request,
      async () => {
        await upsertDeal(db, await reveo.patchDeal(dealId, request), clock.now());
        return { status: 200, body: { bitim: (await bitimKarta(db, dealId))! } };
      },
      async (x) => (x.body.code === 'stage_mismatch' ? withCurrentDeal(x, dealId) : x),
    );
  }

  /** Someone moved the deal: re-read it, cache it and give it back so the admin can decide. */
  async function withCurrentDeal(
    x: { status: number; body: AdminBitimXato },
    dealId: string,
  ): Promise<{ status: number; body: AdminBitimXato }> {
    try {
      await upsertDeal(db, await reveo.getDeal(dealId), clock.now());
    } catch (error) {
      if (isReveoNotFound(error)) {
        await deleteDeal(db, dealId);
        return { status: 404, body: { code: 'deal_not_found' } };
      }
      return x; // Reveo CRM hiccuped on the re-read: the 409 stands, without the new state
    }
    const currentDeal = await bitimKarta(db, dealId);
    return currentDeal ? { ...x, body: { ...x.body, currentDeal } } : x;
  }

  return { patch, rad, audit, yoz, cachedStage };
}

export type BitimTahrir = ReturnType<typeof createBitimTahrir>;
