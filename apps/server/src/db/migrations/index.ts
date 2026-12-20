import { m0001_mijoz } from './0001_mijoz';
import { m0002_bot_mijoz_manba } from './0002_bot_mijoz_manba';
import { m0003_katalog } from './0003_katalog';
import { m0004_rassilka } from './0004_rassilka';
import { m0005_t8_kochirish } from './0005_t8_kochirish';
import { m0006_t16_sevimli } from './0006_t16_sevimli';
import { m0007_t5_admin } from './0007_t5_admin';
import { m0008_t9_ariza } from './0008_t9_ariza';
import { m0009_t19_taklif } from './0009_t19_taklif';
import { m0010_t12_kalkulyator } from './0010_t12_kalkulyator';
import { m0011_t11_yozilish } from './0011_t11_yozilish';
import { m0012_t15_hodisa_hisobot } from './0012_t15_hodisa_hisobot';
import { m0013_t18_skoring } from './0013_t18_skoring';
import { m0014_t17_dojim } from './0014_t17_dojim';
import { m0016_t22_xonadon } from './0016_t22_xonadon';
import { m0017_t23_xonadon_korildi } from './0017_t23_xonadon_korildi';
import { m0018_t25_xonadon_darajasi } from './0018_t25_xonadon_darajasi';
import { m0019_rasm } from './0019_rasm';
import { m0020_tolov_tuzatishlar } from './0020_tolov_tuzatishlar';
import { m0021_yashash_shahri } from './0021_yashash_shahri';
import { m0022_dashboard } from './0022_dashboard';
import { m0023_reveo_bot } from './0023_reveo_bot';
import { m0024_reveo_sync } from './0024_reveo_sync';
import { m0025_reveo_webhook } from './0025_reveo_webhook';
import { m0026_reveo_otish } from './0026_reveo_otish';
import { m0027_amocrm_yoq } from './0027_amocrm_yoq';
import { m0028_bitim_audit } from './0028_bitim_audit';

export interface Migration {
  /** Unique, sortable: `NNNN_short_name`. */
  name: string;
  sql: string;
}

/** All migrations in apply order. Append new ones at the end. */
export const migrations: Migration[] = [
  m0001_mijoz,
  m0002_bot_mijoz_manba,
  m0003_katalog,
  m0004_rassilka,
  m0005_t8_kochirish,
  m0006_t16_sevimli,
  m0007_t5_admin,
  m0008_t9_ariza,
  m0009_t19_taklif,
  m0010_t12_kalkulyator,
  m0011_t11_yozilish,
  m0012_t15_hodisa_hisobot,
  m0013_t18_skoring,
  m0014_t17_dojim,
  m0016_t22_xonadon,
  m0017_t23_xonadon_korildi,
  m0018_t25_xonadon_darajasi,
  m0019_rasm,
  m0020_tolov_tuzatishlar,
  m0021_yashash_shahri,
  m0022_dashboard,
  m0023_reveo_bot,
  m0024_reveo_sync,
  m0025_reveo_webhook,
  m0026_reveo_otish,
  m0027_amocrm_yoq,
  m0028_bitim_audit,
];
