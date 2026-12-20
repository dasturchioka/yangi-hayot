# Shaxmatka butunlay yo'q (admin-panel ham)

ADR 0004 ni to'ldiradi. Mijoz (2026-12-02): shaxmatka admin-paneldan ham olib tashlansin. «Xonadonlar» sahifasidagi chap ustun (Blok shaxmatkasi kichraytirilgan holda: qavat qatorlari, holat rangidagi kataklar) olib tashlandi. Qavat endi toolbar'dagi «Qavat» tanlovida tanlanadi. Standart tanlov «hammasi», ya'ni butun Blok, jadval qavat va raqam bo'yicha tartiblanadi. Qidiruv va status filtri avvalgidek butun Blokdan qidiradi.

ADR 0003 ning qolgani o'zgarmaydi: Xonadon haqiqat manbai, holat Xonadon darajasida, Excel import o'sha.

## Consequences

- Hech bir ekranda «qavat × xonadon» jadvali yo'q. Server shaxmatka API'si (`/api/katalog/bloklar/:id/shaxmatka`) faqat AI uchun qoladi.
