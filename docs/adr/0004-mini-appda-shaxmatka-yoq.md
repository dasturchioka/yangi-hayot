# Mini App'da shaxmatka yo'q (ADR 0003 qisman o'zgaradi)

Mijoz tuzatishlari (2026-11-30, 4-band): «Shaxmatka olib tashlansin». Mini App'da Loyiha → Blok → Planirovkalar ro'yxati qoladi; «qavat × xonadon» jadvali va unga olib boradigan tugmalar yo'q. Eski `#/loyiha/<id>/shaxmatka` havolalari o'sha Blok Planirovkalarini ochadi.

ADR 0003 ning qolgani o'zgarmaydi: Xonadon — haqiqat manbai, holat Xonadon darajasida, admin-paneldagi «Xonadonlar» shaxmatkasi va Excel import o'sha. Sevimli / ulashilgan Xonadon kartochkasi Mini App'da ochiladi (havola Planirovkaga olib boradi).

## Consequences

- Server shaxmatka API'si (`/api/katalog/bloklar/:id/shaxmatka`) Mini App'da ishlatilmaydi; admin-panel va AI uchun qoladi.
- Loyiha kartochkalarida «N ta bo'sh» ko'rsatilmaydi (3-band); bo'sh soni Loyiha va Planirovka ichida qoladi.
