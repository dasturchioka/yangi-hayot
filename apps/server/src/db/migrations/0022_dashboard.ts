import type { Migration } from './index';

/**
 * Dashboard (mijoz tuzatishlari 2026-11-30, 12-band): which Loyiha draws more
 * interest, where in the Mini App time is spent, how many people came this
 * month and last.
 *
 * - `ekran_vaqti`: one row per Mini App screen visit with the seconds it was
 *   actually visible (the Mini App reports it on leaving the screen or hiding
 *   the app). `loyiha_id` — the Loyiha the screen is about, if any.
 * - `mini_app_kirish`: the Mijoz opened the Mini App on this Tashkent day.
 */
export const m0022_dashboard: Migration = {
  name: '0022_dashboard',
  sql: `
    CREATE TABLE ekran_vaqti (
      id         bigserial PRIMARY KEY,
      mijoz_id   bigint NOT NULL REFERENCES mijoz(telegram_id),
      ekran      text NOT NULL,
      loyiha_id  integer REFERENCES loyiha(id) ON DELETE SET NULL,
      soniya     integer NOT NULL CHECK (soniya BETWEEN 1 AND 1800),
      at         timestamptz NOT NULL
    );
    CREATE INDEX ekran_vaqti_at ON ekran_vaqti (at);

    CREATE TABLE mini_app_kirish (
      mijoz_id  bigint NOT NULL REFERENCES mijoz(telegram_id),
      sana      date NOT NULL,
      PRIMARY KEY (sana, mijoz_id)
    );
  `,
};
