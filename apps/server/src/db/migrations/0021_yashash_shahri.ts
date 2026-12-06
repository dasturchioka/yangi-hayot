import type { Migration } from './index';

/**
 * Mijoz tuzatishlari (2026-11-30): after the language the bot asks «Qayerda turasiz?».
 * `yashash_shahri` is the answer (null = not asked yet). Living in Toshkent or
 * Navoiy also counts as Shaharga qiziqish (sabab `yashash`) for Rassilka audiences.
 */
export const m0021_yashash_shahri: Migration = {
  name: '0021_yashash_shahri',
  sql: `
    ALTER TABLE mijoz ADD COLUMN yashash_shahri text CHECK (yashash_shahri IN ('toshkent', 'navoiy', 'boshqa'));
    ALTER TABLE mijoz_shahar_qiziqish DROP CONSTRAINT mijoz_shahar_qiziqish_sabab_check;
    ALTER TABLE mijoz_shahar_qiziqish ADD CONSTRAINT mijoz_shahar_qiziqish_sabab_check
      CHECK (sabab IN ('loyiha', 'kviz', 'ariza', 'yashash'));
  `,
};
