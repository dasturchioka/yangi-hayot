# Kod auditi va holat hisoboti (TZ 0.2)

Sana: 2026-12-20. Bu hisobot tizim qurilgandan keyingi holatni tasvirlaydi.

## Tizim

- `apps/server` — Node.js API va PostgreSQL: katalog, Mijozlar, Arizalar, yozilishlar, rassilka, dojim, hisobot, Reveo CRM.
- `apps/bot` — grammY bot, long polling. `apps/miniapp` va `apps/admin` — React + Vite.
- Bitta serverda Docker Compose (`deploy/`), deploy — CI testlari o'tgandan keyin.

## TZ 2-b. dagi muammolar

| № | Muammo | Yechim |
|---|---|---|
| K1 | Bot javob bermaydi | Yangi bot va server; `deploy/monitor.sh` |
| K2 | Narx yo'q, Navoiyda xonadon yo'q | Katalog admin-paneldan boshqariladi |
| K3, K7 | Ma'lumotlar HTML va faylda | PostgreSQL, kunlik zaxira (14 kun) |
| K4 | «Powered by Netlify» | O'z serveri va domeni |
| K6 | Kviz va formada manba yo'q | Har bir Arizaga Manba yoziladi |

## Tekshiruv natijasi (2026-12-20)

- Server testlari: 442 o'tdi, 8 o'tkazib yuborildi (haqiqiy Reveo CRM kaliti kerak). Bot va umumiy paket testlari o'tdi. Typecheck va build toza.
- Lokal sinov (DEMO ma'lumot, sinov CRM): Mini App ekranlari xatosiz ochildi; ariza, ko'rishga yozilish, sevimlilar ishladi; admin-panelning 11 bo'limi xatosiz ochildi.
- Production: Mini App, admin-panel va `/health` 200 qaytaradi.

## Cheklovlar va xavflar

- Interfeys uchun avtomatik test yo'q.
- Monitoring shu serverda ishlaydi: server butunlay o'chsa, xabar kelmaydi. Tashqi uptime tekshiruvi kerak.
- Kunlik zaxira va yuklangan media shu serverda turadi; boshqa joyga nusxa olinmaydi.
- AI-menejer (8-b) alohida shartnoma; hozir faqat katalog API (`/ai/katalog`) tayyor.
