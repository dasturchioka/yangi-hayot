import type { Migration } from './index';

/**
 * Mijoz tuzatishlari (2026-11-30), to'lov shartlari — stored settings follow the new defaults:
 *
 * - kalkulyator: muddatli to'lov (bo'lib to'lash) off, every bank offers only 20 yil;
 * - sotibOlish: «Ipoteka uchun qo'shimcha» hujjatlar join the main list (a document already
 *   there, e.g. the pasport, is not repeated) and the field goes away; the FAQ «Muddatli
 *   to'lov bormi?» is removed; the stage text no longer offers muddatli to'lov.
 *
 * Only rows saved from the admin-panel exist; untouched keys read the code defaults.
 */
export const m0020_tolov_tuzatishlar: Migration = {
  name: '0020_tolov_tuzatishlar',
  sql: `
    UPDATE settings SET value = jsonb_set(
      jsonb_set(value, '{muddatli,yoqilgan}', 'false'),
      '{banklar}',
      COALESCE(
        (SELECT jsonb_agg(jsonb_set(b, '{muddatlarYil}', '[20]') ORDER BY i)
           FROM jsonb_array_elements(value->'banklar') WITH ORDINALITY AS t(b, i)),
        '[]'
      )
    )
    WHERE key = 'kalkulyator';

    UPDATE settings SET value = (value - 'ipotekaHujjatlari') || jsonb_build_object(
      'hujjatlar', COALESCE((
        SELECT jsonb_agg(h ORDER BY n)
          FROM (
            SELECT DISTINCT ON (lower(trim(h->>'uz'))) h, n
              FROM (
                SELECT h, i AS n FROM jsonb_array_elements(value->'hujjatlar') WITH ORDINALITY AS a(h, i)
                UNION ALL
                SELECT h, 1000 + i FROM jsonb_array_elements(COALESCE(value->'ipotekaHujjatlari', '[]')) WITH ORDINALITY AS b(h, i)
              ) hammasi
             ORDER BY lower(trim(h->>'uz')), n
          ) yagona
      ), '[]'),
      'faq', COALESCE((
        SELECT jsonb_agg(f ORDER BY i)
          FROM jsonb_array_elements(value->'faq') WITH ORDINALITY AS c(f, i)
         WHERE f->'savol'->>'uz' NOT ILIKE '%muddatli to''lov%' AND f->'savol'->>'ru' NOT ILIKE '%рассрочк%'
      ), '[]'),
      'bosqichlar', COALESCE((
        SELECT jsonb_agg(
                 jsonb_set(jsonb_set(s, '{matn,uz}', to_jsonb(COALESCE(replace(s->'matn'->>'uz', ', muddatli to''lov yoki', ' yoki'), ''))),
                           '{matn,ru}', to_jsonb(COALESCE(replace(s->'matn'->>'ru', ', рассрочка или', ' или'), '')))
                 ORDER BY i)
          FROM jsonb_array_elements(value->'bosqichlar') WITH ORDINALITY AS d(s, i)
      ), '[]')
    )
    WHERE key = 'sotibOlish';
  `,
};
