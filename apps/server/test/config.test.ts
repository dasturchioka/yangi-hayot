import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

const BASE = {
  DATABASE_URL: 'postgres://localhost/yh',
  BOT_TOKEN: '123:abc',
  BOT_API_SECRET: 'x'.repeat(32),
};

describe('loadConfig: Reveo CRM', () => {
  it('without a key: prod URL by default, every optional setting unset (empty = unset)', () => {
    const c = loadConfig({ ...BASE, REVEO_CRM_API_KEY: '', REVEO_CRM_FIELD_DARAJA: '' });
    expect(c.reveo).toEqual({
      baseUrl: 'https://crm.reveo.uz/api/v1',
      connected: false,
      apiKey: undefined,
      webhookSecret: undefined,
      pipelineId: undefined,
      fields: { daraja: undefined, arizaTuri: undefined, manba: undefined, telegram: undefined },
      taskTypeMeeting: undefined,
    });
  });

  it('reads every REVEO_CRM_* setting', () => {
    const c = loadConfig({
      ...BASE,
      REVEO_CRM_BASE_URL: 'https://crm.dev.reveo.uz/api/v1',
      REVEO_CRM_API_KEY: 'rcrm_key',
      REVEO_CRM_WEBHOOK_SECRET: 'whsec_x',
      REVEO_CRM_PIPELINE_ID: 'plp_1',
      REVEO_CRM_FIELD_DARAJA: 'fld_d',
      REVEO_CRM_FIELD_ARIZA_TURI: 'fld_a',
      REVEO_CRM_FIELD_MANBA: 'fld_m',
      REVEO_CRM_FIELD_TELEGRAM: 'fld_t',
      REVEO_CRM_TASK_TYPE_MEETING: 'meeting',
    });
    expect(c.reveo).toEqual({
      baseUrl: 'https://crm.dev.reveo.uz/api/v1',
      connected: true,
      apiKey: 'rcrm_key',
      webhookSecret: 'whsec_x',
      pipelineId: 'plp_1',
      fields: { daraja: 'fld_d', arizaTuri: 'fld_a', manba: 'fld_m', telegram: 'fld_t' },
      taskTypeMeeting: 'meeting',
    });
  });

  it('a key without REVEO_CRM_PIPELINE_ID stops the server from starting', () => {
    expect(() => loadConfig({ ...BASE, REVEO_CRM_API_KEY: 'rcrm_key' })).toThrow(/REVEO_CRM_PIPELINE_ID/);
    expect(() => loadConfig({ ...BASE, REVEO_CRM_API_KEY: 'rcrm_key', REVEO_CRM_PIPELINE_ID: '' })).toThrow(
      /REVEO_CRM_PIPELINE_ID/,
    );
  });

  it('refuses a base URL that is not a URL', () => {
    expect(() => loadConfig({ ...BASE, REVEO_CRM_BASE_URL: 'crm.reveo.uz' })).toThrow();
  });
});
