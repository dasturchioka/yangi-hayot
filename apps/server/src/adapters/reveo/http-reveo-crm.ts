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
  ReveoTaskResult,
} from './reveo-crm';

/** pino-like logger (fastify's `app.log` fits). */
export interface ReveoLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface HttpReveoCrmOptions {
  /** e.g. https://crm.reveo.uz/api/v1 */
  baseUrl: string;
  /** `rcrm_…`. Stays inside this adapter: never logged, never in error messages. */
  apiKey: string;
  /** Per request; default 10 s. */
  timeoutMs?: number;
  /** Requests per rolling minute for this adapter (Reveo allows 120 per key); default 100. */
  maxPerMinute?: number;
  logger?: ReveoLogger;
  fetch?: typeof fetch;
  /** Epoch ms; for the limiter. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const WINDOW_MS = 60_000;

/**
 * Reveo CRM `/api/v1` over HTTP (docs/reveo-crm-api.md). Only this file knows
 * the URLs. Bearer key, JSON, 10 s timeout, one limiter shared by every call
 * (calls wait for a free slot), errors mapped as in ./errors.
 *
 * Logs one line per request: method, path, status, duration. Never the key,
 * never a body (lookup phones, lead and contact data), and the `q` search of
 * `/contacts` is redacted (it is usually a phone number).
 */
export class HttpReveoCrm implements ReveoCrm {
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #timeoutMs: number;
  readonly #maxPerMinute: number;
  readonly #log?: ReveoLogger;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  /** Start times of the requests in the current window, oldest first. */
  readonly #starts: number[] = [];
  /** Serialises slot acquisition, so waiting calls go first come, first served. */
  #gate: Promise<void> = Promise.resolve();

  constructor(o: HttpReveoCrmOptions) {
    this.#baseUrl = o.baseUrl.replace(/\/+$/, '');
    this.#apiKey = o.apiKey;
    this.#timeoutMs = o.timeoutMs ?? 10_000;
    this.#maxPerMinute = o.maxPerMinute ?? 100;
    this.#log = o.logger;
    this.#fetch = o.fetch ?? fetch;
    this.#now = o.now ?? Date.now;
    this.#sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  getPipelines(): Promise<ReveoPipeline[]> {
    return this.#request<ReveoPipeline[]>('GET', '/pipelines');
  }

  async getFields(): Promise<ReveoField[]> {
    return (await this.#request<{ fields: ReveoField[] }>('GET', '/fields')).fields;
  }

  async getMembers(): Promise<ReveoMember[]> {
    return (await this.#request<{ members: ReveoMember[] }>('GET', '/members')).members;
  }

  listDeals(q: ReveoDealQuery = {}): Promise<ReveoPage<ReveoDeal>> {
    return this.#request('GET', `/deals${query(q)}`);
  }

  getDeal(id: string): Promise<ReveoDeal> {
    return this.#request('GET', `/deals/${encodeURIComponent(id)}`);
  }

  patchDeal(id: string, patch: ReveoDealPatch): Promise<ReveoDeal> {
    return this.#request('PATCH', `/deals/${encodeURIComponent(id)}`, patch);
  }

  async lookupDeals(phones: string[]): Promise<Record<string, ReveoDealSummary[]>> {
    return (await this.#request<{ deals: Record<string, ReveoDealSummary[]> }>('POST', '/deals/lookup', { phones }))
      .deals;
  }

  listContacts(q: ReveoContactQuery = {}): Promise<ReveoPage<ReveoContact>> {
    return this.#request('GET', `/contacts${query(q)}`);
  }

  patchContact(id: string, patch: ReveoContactPatch): Promise<ReveoContact> {
    return this.#request('PATCH', `/contacts/${encodeURIComponent(id)}`, patch);
  }

  createLead(lead: ReveoLead): Promise<ReveoLeadResult> {
    return this.#request('POST', '/leads', lead);
  }

  createTask(dealId: string, task: ReveoNewTask): Promise<ReveoTaskResult> {
    return this.#request('POST', `/deals/${encodeURIComponent(dealId)}/tasks`, task);
  }

  /** One API call through the limiter; maps failures to the port's errors. */
  async #request<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.#slot();
    const logPath = redact(path);
    const started = this.#now();
    let res: Response;
    try {
      res = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.#apiKey}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const name = (error as Error)?.name;
      const reason = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network error';
      this.#log?.warn({ method, path: logPath, error: reason, ms: this.#now() - started }, 'reveo crm request failed');
      throw new CrmUnavailableError(`Reveo CRM ${method} ${logPath}: ${reason}`, { cause: error });
    }

    const ms = this.#now() - started;
    if (res.ok) {
      this.#log?.info({ method, path: logPath, status: res.status, ms }, 'reveo crm request');
      try {
        return (await res.json()) as T;
      } catch (error) {
        throw new CrmUnavailableError(`Reveo CRM ${method} ${logPath}: ${res.status} answer is not JSON`, {
          cause: error,
        });
      }
    }

    const err = await errorBody(res);
    this.#log?.[res.status >= 500 || res.status === 401 ? 'error' : 'warn'](
      { method, path: logPath, status: res.status, code: err.message, ms },
      'reveo crm request refused',
    );
    if (res.status === 401) throw new CrmAuthError(`Reveo CRM ${method} ${logPath}: 401 ${err.message ?? ''}`.trim());
    if (res.status === 429) {
      throw new CrmUnavailableError(`Reveo CRM ${method} ${logPath}: 429 rate limited`, { rateLimited: true });
    }
    if (res.status >= 500) throw new CrmUnavailableError(`Reveo CRM ${method} ${logPath}: ${res.status}`);
    const code = err.message ?? `http_${res.status}`;
    if (res.status === 409 && code === 'stage_mismatch') throw new ReveoStageMismatchError(err.details);
    if (res.status === 400 && code === 'required_fields') {
      throw new ReveoRequiredFieldsError(err.details as ReveoRequiredFieldsDetails);
    }
    throw new ReveoApiError(res.status, code, err.details);
  }

  /** Waits until fewer than `maxPerMinute` requests started in the last minute, then takes a slot. */
  #slot(): Promise<void> {
    const slot = this.#gate.then(async () => {
      for (;;) {
        const now = this.#now();
        while (this.#starts.length > 0 && this.#starts[0]! <= now - WINDOW_MS) this.#starts.shift();
        if (this.#starts.length < this.#maxPerMinute) {
          this.#starts.push(now);
          return;
        }
        await this.#sleep(this.#starts[0]! + WINDOW_MS - now);
      }
    });
    this.#gate = slot.catch(() => {});
    return slot;
  }
}

/** Query string from the defined values (`?a=1&b=2`, or '' when none). */
function query(q: object): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** The path as it may be logged: the `q` search (phones, names) is hidden. */
function redact(path: string): string {
  const i = path.indexOf('?');
  if (i < 0) return path;
  const params = new URLSearchParams(path.slice(i + 1));
  if (params.has('q')) params.set('q', '***');
  return `${path.slice(0, i)}?${decodeURIComponent(params.toString())}`;
}

/** `{statusCode, message, details?}`; anything else → `{}`. */
async function errorBody(res: Response): Promise<{ message?: string; details?: unknown }> {
  try {
    const json = (await res.json()) as { message?: unknown; details?: unknown };
    return {
      message: typeof json?.message === 'string' ? json.message : undefined,
      details: json?.details,
    };
  } catch {
    return {};
  }
}
