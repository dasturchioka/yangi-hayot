import type { Migration } from './index';

/**
 * amoCRM removed (#30, spec #26): its OAuth token table and the Loyiha's
 * amoCRM mas'ul user id go. Reveo CRM assigns deals itself.
 */
export const m0027_amocrm_yoq: Migration = {
  name: '0027_amocrm_yoq',
  sql: `
    DROP TABLE crm_oauth;
    ALTER TABLE loyiha DROP COLUMN crm_responsible_id;
  `,
};
