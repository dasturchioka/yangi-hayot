import type {
  AdminBitimKontaktPatch,
  AdminBitimPatch,
  AdminBitimSaqlandiResponse,
  AdminBitimVazifaBody,
  AdminBitimVazifaResponse,
  AdminBitimXato,
} from '@yh/shared';
import type pg from 'pg';
import type { Messenger } from '../adapters/messenger/messenger';
import { CrmAuthError, CrmUnavailableError, isReveoNotFound, ReveoApiError } from '../adapters/reveo/errors';
import type { ReveoContactPatch, ReveoCrm, ReveoCurrency, ReveoDealPatch, ReveoNewTask } from '../adapters/reveo/reveo-crm';
import { normalizePhone } from '../ariza/phone';
import type { Clock } from '../clock';
import { alertCrmAuth, crmAuthWorks } from './auth-alert';
import { bitimKarta } from './bitimlar';
import { deleteDeal, upsertContact, upsertDeal } from './kesh';

/**
 * Admin-panel edits of a Reveo CRM deal (#35), of its contact and new tasks
 * (#36). Reveo CRM is written first; the card then shows what Reveo CRM
 * answered (upserted into the cache). Every attempt goes to `bitim_audit`,
 * taken or refused.
 *
 * Errors keep Reveo CRM's code and HTTP status (`{code, details?}`); a 409
 * `stage_mismatch` re-reads the deal and adds it as `currentDeal`. Our own:
 * `bad_request` (400), `deal_not_found` (404, also when the cache does not
 * know the deal), `no_contact` (400, a contact edit of a deal without one),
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

  /** The cached deal's stage and contact; null (audited as `deal_not_found`) when the cache does not have it. */
  async function cached(
    adminId: number,
    dealId: string,
    action: BitimAuditAction,
    body: unknown,
  ): Promise<{ stageId: string; contactId: string | null } | null> {
    const { rows } = await db.query<{ stage_id: string; contact_id: string | null }>(
      'SELECT stage_id, contact_id FROM reveo_deal WHERE id = $1',
      [dealId],
    );
    const r = rows[0];
    if (!r) {
      await audit(adminId, dealId, action, body, 'deal_not_found');
      return null;
    }
    return { stageId: r.stage_id, contactId: r.contact_id };
  }

  const notFound = { status: 404, body: { code: 'deal_not_found' } } as const;

  /**
   * PATCH /deals/:id with `expectStageId` always set: the one the admin
   * confirmed after a 409, else the stage in the cache.
   */
  async function patch(adminId: number, dealId: string, body: AdminBitimPatch): Promise<TahrirNatija<AdminBitimSaqlandiResponse>> {
    const deal = await cached(adminId, dealId, 'deal', body);
    if (!deal) return notFound;
    // `currency` goes as typed: Reveo CRM answers `bad_currency` for anything but UZS / USD.
    const request: ReveoDealPatch = {
      ...body,
      currency: body.currency as ReveoCurrency | undefined,
      expectStageId: body.expectStageId ?? deal.stageId,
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

  /**
   * PATCH /contacts/:id of the deal's contact (#36). Phones in the Uzbek form
   * become `+998…`; others go as typed (Reveo CRM answers `bad_phone`). The
   * Mijoz's own phone (`mijoz.phone`, what the bot uses) is never touched.
   */
  async function kontakt(
    adminId: number,
    dealId: string,
    body: AdminBitimKontaktPatch,
  ): Promise<TahrirNatija<AdminBitimSaqlandiResponse>> {
    const deal = await cached(adminId, dealId, 'contact', body);
    if (!deal) return notFound;
    if (deal.contactId === null) {
      await audit(adminId, dealId, 'contact', body, 'no_contact');
      return { status: 400, body: { code: 'no_contact' } };
    }
    const contactId = deal.contactId;
    const request: ReveoContactPatch = {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.phones !== undefined
        ? { phones: body.phones.map((p) => p.trim()).filter((p) => p !== '').map((p) => normalizePhone(p) ?? p) }
        : {}),
    };
    return yoz(adminId, dealId, 'contact', { contactId, ...request }, async () => {
      await upsertContact(db, await reveo.patchContact(contactId, request), clock.now());
      return { status: 200, body: { bitim: (await bitimKarta(db, dealId))! } };
    });
  }

  /** POST /deals/:id/tasks (#36): 201 a new task, 200 the same open task already there. */
  async function vazifa(
    adminId: number,
    dealId: string,
    body: AdminBitimVazifaBody,
  ): Promise<TahrirNatija<AdminBitimVazifaResponse>> {
    if (!(await cached(adminId, dealId, 'task', body))) return notFound;
    const request: ReveoNewTask = {
      text: body.text,
      dueAt: body.dueAt,
      ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId } : {}),
    };
    return yoz(adminId, dealId, 'task', request, async () => {
      const { status, deal: _deal, ...task } = await reveo.createTask(dealId, request);
      return { status: status === 'created' ? 201 : 200, body: { status, task } };
    });
  }

  return { patch, kontakt, vazifa, rad };
}

export type BitimTahrir = ReturnType<typeof createBitimTahrir>;
