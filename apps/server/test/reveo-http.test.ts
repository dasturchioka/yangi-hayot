import { describe, expect, it } from 'vitest';
import {
  CrmAuthError,
  CrmUnavailableError,
  isReveoNotFound,
  ReveoApiError,
  ReveoRequiredFieldsError,
  ReveoStageMismatchError,
} from '../src/adapters/reveo/errors';
import { HttpReveoCrm, type HttpReveoCrmOptions } from '../src/adapters/reveo/http-reveo-crm';

const KEY = 'rcrm_secret_key_0123456789abcdef';
const PHONE = '+998901234567';

interface Req {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: any;
}

/** Records requests and answers them from a handler: a tiny stand-in for Reveo CRM's `/api/v1`. */
function fakeReveo(handler: (req: Req) => { status: number; json?: unknown } | Promise<never>) {
  const requests: Req[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const req: Req = {
      method: init.method ?? 'GET',
      url,
      path: decodeURIComponent(u.pathname + u.search),
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    requests.push(req);
    const { status, json } = await handler(req);
    return new Response(json === undefined ? null : JSON.stringify(json), { status });
  }) as typeof fetch;
  return { requests, fetchImpl };
}

function captureLog() {
  const lines: string[] = [];
  const write = (obj: object, msg: string) => void lines.push(JSON.stringify({ ...obj, msg }));
  return { lines, logger: { info: write, warn: write, error: write } };
}

function reveo(fetchImpl: typeof fetch, over: Partial<HttpReveoCrmOptions> = {}) {
  return new HttpReveoCrm({ baseUrl: 'https://crm.reveo.test/api/v1/', apiKey: KEY, fetch: fetchImpl, ...over });
}

const caught = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e);

describe('HttpReveoCrm', () => {
  it('sends the Bearer key and JSON, builds query strings and unwraps the answers', async () => {
    const { requests, fetchImpl } = fakeReveo((req) => {
      if (req.path.startsWith('/api/v1/deals/lookup')) return { status: 200, json: { deals: { [PHONE]: [] } } };
      if (req.path.startsWith('/api/v1/fields')) return { status: 200, json: { fields: [{ id: 'fld_1' }] } };
      if (req.path.startsWith('/api/v1/members')) return { status: 200, json: { members: [{ id: 'mem_1' }] } };
      return { status: 200, json: { items: [], nextCursor: null } };
    });
    const crm = reveo(fetchImpl);

    expect(await crm.listDeals({ pipelineId: 'plp_1', updatedSince: '2026-12-05T08:00:00.000Z', limit: 100, cursor: 'c1' })).toEqual({
      items: [],
      nextCursor: null,
    });
    await crm.listDeals();
    expect(await crm.getFields()).toEqual([{ id: 'fld_1' }]);
    expect(await crm.getMembers()).toEqual([{ id: 'mem_1' }]);
    expect(await crm.lookupDeals([PHONE])).toEqual({ [PHONE]: [] });
    await crm.patchDeal('dl_1', { stageId: 'stg_2', expectStageId: 'stg_1', fields: { fld_1: 'Navoiy' } });

    expect(requests[0]).toMatchObject({
      method: 'GET',
      url: 'https://crm.reveo.test/api/v1/deals?pipelineId=plp_1&updatedSince=2026-12-05T08%3A00%3A00.000Z&limit=100&cursor=c1',
      body: undefined,
    });
    expect(requests[0]!.headers).toMatchObject({ authorization: `Bearer ${KEY}`, accept: 'application/json' });
    expect(requests[0]!.headers['content-type']).toBeUndefined();
    expect(requests[1]!.url).toBe('https://crm.reveo.test/api/v1/deals');
    expect(requests[4]).toMatchObject({ method: 'POST', path: '/api/v1/deals/lookup', body: { phones: [PHONE] } });
    expect(requests[5]).toMatchObject({
      method: 'PATCH',
      path: '/api/v1/deals/dl_1',
      body: { stageId: 'stg_2', expectStageId: 'stg_1', fields: { fld_1: 'Navoiy' } },
    });
    expect(requests[5]!.headers['content-type']).toBe('application/json');
  });

  it('401 → CrmAuthError', async () => {
    const { fetchImpl } = fakeReveo(() => ({ status: 401, json: { statusCode: 401, message: 'api_key_invalid' } }));
    expect(await caught(reveo(fetchImpl).getPipelines())).toBeInstanceOf(CrmAuthError);
  });

  it('429 → CrmUnavailableError marked rateLimited; 5xx → CrmUnavailableError', async () => {
    const limited = fakeReveo(() => ({ status: 429, json: { statusCode: 429, message: 'ThrottlerException' } }));
    const e429 = await caught(reveo(limited.fetchImpl).getDeal('dl_1'));
    expect(e429).toBeInstanceOf(CrmUnavailableError);
    expect((e429 as CrmUnavailableError).rateLimited).toBe(true);

    for (const status of [500, 502, 503]) {
      const down = fakeReveo(() => ({ status }));
      const e = await caught(reveo(down.fetchImpl).getDeal('dl_1'));
      expect(e).toBeInstanceOf(CrmUnavailableError);
      expect((e as CrmUnavailableError).rateLimited).toBe(false);
    }
  });

  it('timeout and network error → CrmUnavailableError', async () => {
    const hanging = (async (_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch;
    const timeout = await caught(reveo(hanging, { timeoutMs: 20 }).getPipelines());
    expect(timeout).toBeInstanceOf(CrmUnavailableError);
    expect((timeout as Error).message).toContain('timeout');

    const broken = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const network = await caught(reveo(broken).getPipelines());
    expect(network).toBeInstanceOf(CrmUnavailableError);
    expect((network as Error).message).toContain('network error');
  });

  it('other 4xx keep Reveo’s code and details; stage_mismatch and required_fields have their own classes', async () => {
    const details = {
      stageId: 'stg_meeting',
      stageName: 'Uchrashuv',
      fields: [{ id: 'fld_project', name: 'Loyiha', type: 'list', entity: 'deal' }],
    };
    const answers: Record<string, { status: number; json?: unknown }> = {
      '/api/v1/deals/dl_mismatch': { status: 409, json: { statusCode: 409, message: 'stage_mismatch' } },
      '/api/v1/deals/dl_required': { status: 400, json: { statusCode: 400, message: 'required_fields', details } },
      '/api/v1/deals/dl_lost': { status: 400, json: { statusCode: 400, message: 'lost_reason_required' } },
      '/api/v1/deals/dl_rejected': { status: 409, json: { statusCode: 409, message: 'deal_rejected' } },
      '/api/v1/deals/dl_missing': { status: 404, json: { statusCode: 404, message: 'deal_not_found' } },
      '/api/v1/deals/dl_odd': { status: 418 },
    };
    const { fetchImpl } = fakeReveo((req) => answers[req.path]!);
    const crm = reveo(fetchImpl);

    const mismatch = await caught(crm.patchDeal('dl_mismatch', { stageId: 'stg_2', expectStageId: 'stg_1' }));
    expect(mismatch).toBeInstanceOf(ReveoStageMismatchError);
    expect(mismatch).toMatchObject({ status: 409, code: 'stage_mismatch' });

    const required = await caught(crm.patchDeal('dl_required', { stageId: 'stg_meeting' }));
    expect(required).toBeInstanceOf(ReveoRequiredFieldsError);
    expect((required as ReveoRequiredFieldsError).details).toEqual(details);

    expect(await caught(crm.patchDeal('dl_lost', { stageId: 'stg_lost' }))).toMatchObject({
      status: 400,
      code: 'lost_reason_required',
    });
    const rejected = await caught(crm.patchDeal('dl_rejected', { title: 'x' }));
    expect(rejected).toBeInstanceOf(ReveoApiError);
    expect(rejected).not.toBeInstanceOf(ReveoStageMismatchError);
    expect(rejected).toMatchObject({ status: 409, code: 'deal_rejected' });

    const missing = await caught(crm.getDeal('dl_missing'));
    expect(isReveoNotFound(missing)).toBe(true);
    expect(missing).toMatchObject({ code: 'deal_not_found' });
    expect(await caught(crm.getDeal('dl_odd'))).toMatchObject({ status: 418, code: 'http_418' });
  });

  it('takes at most 100 requests per rolling minute: the 101st waits for a free slot', async () => {
    let now = 1_000_000;
    const sleeps: number[] = [];
    const sentAt: number[] = [];
    const { fetchImpl } = fakeReveo(() => {
      sentAt.push(now);
      return { status: 200, json: [] };
    });
    const crm = reveo(fetchImpl, {
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });

    for (let i = 0; i < 100; i++) {
      await crm.getPipelines();
      now += 100; // 100 requests over 10 s
    }
    expect(sleeps).toEqual([]);
    await crm.getPipelines();
    expect(sleeps).toEqual([60_000 - 100 * 100]);
    expect(sentAt[100]).toBe(1_000_000 + 60_000);
  });

  it('never logs the key, phone numbers or bodies', async () => {
    const { fetchImpl } = fakeReveo((req) => {
      if (req.path.startsWith('/api/v1/contacts?')) return { status: 200, json: { items: [], nextCursor: null } };
      if (req.path.startsWith('/api/v1/leads')) return { status: 400, json: { statusCode: 400, message: 'bad_phone' } };
      if (req.path.startsWith('/api/v1/contacts/')) return { status: 500 };
      return { status: 401, json: { statusCode: 401, message: 'api_key_invalid' } };
    });
    const { lines, logger } = captureLog();
    const crm = reveo(fetchImpl, { logger });

    await crm.listContacts({ q: PHONE, limit: 10 });
    await caught(crm.lookupDeals([PHONE]));
    await caught(crm.createLead({ name: 'Ali', phone: PHONE, comment: `Tel ${PHONE}` }));
    await caught(crm.patchContact('ct_1', { phones: [PHONE] }));
    const broken = reveo((async () => {
      throw new TypeError(`fetch failed ${PHONE}`);
    }) as typeof fetch, { logger });
    const networkError = (await caught(broken.listContacts({ q: PHONE }))) as Error;
    expect(networkError.message).not.toContain(PHONE);

    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain('"path":"/contacts?q=***&limit=10"');
    expect(lines[0]).toContain('"status":200');
    expect(lines[1]).toContain('"status":401');
    expect(lines[2]).toContain('"code":"bad_phone"');
    const all = lines.join('\n');
    expect(all).not.toContain(KEY);
    expect(all).not.toContain('Bearer');
    expect(all).not.toMatch(/998\d{9}|901234567/);
    expect(all).not.toContain('Ali');
  });
});
