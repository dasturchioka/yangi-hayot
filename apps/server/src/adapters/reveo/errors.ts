/**
 * Errors of the CRM ports (Reveo CRM; amoCRM until it is removed).
 *
 *   401                              → CrmAuthError (retrying will not help; the admin is alerted)
 *   5xx, 429, timeout, network error → CrmUnavailableError (the caller retries later)
 *   any other 4xx                    → ReveoApiError with Reveo's `message` code and `details`
 *     409 stage_mismatch             → ReveoStageMismatchError
 *     400 required_fields            → ReveoRequiredFieldsError
 */

/** CRM is down, times out, rate-limits us or returns 5xx. The caller queues a retry. */
export class CrmUnavailableError extends Error {
  override name = 'CrmUnavailableError';
  /** True for 429: the per-key request limit was hit (sync jobs back off and resume). */
  readonly rateLimited: boolean;

  constructor(message?: string, options?: { rateLimited?: boolean; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.rateLimited = options?.rateLimited ?? false;
  }
}

/** Key or token rejected (401). Retrying will not help; the admin is alerted. */
export class CrmAuthError extends Error {
  override name = 'CrmAuthError';
}

/** Reveo CRM refused the request (4xx other than 401 / 429): `code` is its `message`. */
export class ReveoApiError extends Error {
  override name = 'ReveoApiError';
  readonly status: number;
  /** Reveo's error code, e.g. `deal_not_found`, `lost_reason_required`, `unknown_field:fld_…`. */
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, details?: unknown) {
    super(`Reveo CRM ${status} ${code}`);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** 409 `stage_mismatch`: the deal is not in `expectStageId` any more (someone moved it). */
export class ReveoStageMismatchError extends ReveoApiError {
  override name = 'ReveoStageMismatchError';

  constructor(details?: unknown) {
    super(409, 'stage_mismatch', details);
  }
}

export interface ReveoRequiredFieldsDetails {
  stageId: string;
  stageName: string;
  fields: Array<{ id: string; name: string; type: string; entity: 'deal' | 'contact' }>;
}

/** 400 `required_fields`: the target stage's required fields are empty; which ones is in `details`. */
export class ReveoRequiredFieldsError extends ReveoApiError {
  override name = 'ReveoRequiredFieldsError';
  declare readonly details: ReveoRequiredFieldsDetails;

  constructor(details: ReveoRequiredFieldsDetails) {
    super(400, 'required_fields', details);
  }
}

/** 404 of any kind: `deal_not_found`, `contact_not_found`, `pipeline_not_found`. */
export function isReveoNotFound(e: unknown): e is ReveoApiError {
  return e instanceof ReveoApiError && e.status === 404;
}
