# amoCRM o'rniga Reveo CRM: Reveo CRM — haqiqat manbai, bizda faqat kesh

Yangi Hayot amoCRM'dan voz kechdi (2026-12-05). Bitimlar endi Reveo CRM'da yuritiladi. amoCRM prod'da hech qachon ulanmagan edi: prod'dagi Arizalar xotiradagi soxta CRM'ga «yuborilgan» va sotuv bo'limiga yetib bormagan. Spec — #26, shartnoma — `docs/reveo-crm-api.md`.

- Bitimning yagona haqiqiy nusxasi Reveo CRM'da. Bu loyiha faqat kesh saqlaydi (voronkalar, bosqichlar, field'lar, xodimlar, Bitimlar, kontaktlar).
- Har bir yozuv avval Reveo CRM API'ga yuboriladi. Kesh biz yuborgan qiymat bilan emas, API javobi bilan yangilanadi.
- Kesh webhook (prod'da), har 5 daqiqalik pull, soatlik meta yangilanishi va kechki to'liq solishtirish bilan yangilanadi. O'chirilgan, rad etilgan va birlashtirilgan Bitimlar keshdan kechki solishtirishda chiqadi.
- Bitim faqat `POST /leads` orqali ochiladi. Bu loyiha Reveo CRM'da Bitim o'chirmaydi.
- Reveo CRM API muzlatilgan, o'zgarmaydi. API'da yo'q imkoniyat yo mavjud endpoint'lar bilan quriladi, yo undan voz kechiladi. Aylanma yo'l ham, Reveo'ga yangi endpoint so'rovlari ro'yxati ham yo'q.
- amoCRM butunlay olib tashlanadi: adapter, uning env'i, OAuth token jadvali, testlari va amoCRM tilga olingan matnlar. Ikki rejimli davr yo'q.

## Arizani yetkazish

- Har bir Ariza bitta `POST /leads` bilan Sotuv voronkasining «Kiruvchi arizalar» qismiga tushadi (`pipelineId` = `REVEO_CRM_PIPELINE_ID`).
- `externalId` = `ariza-<id>`. Qayta yuborilgan Ariza ikkinchi Bitim ochmaydi (`duplicate`), shuning uchun qayta urinish xavfsiz.
- «Bitta Mijozga bitta ochiq Bitim» qoidasini Reveo CRM o'zi bajaradi. Egasi Sotuv voronkasida «Qayta murojaat → Forma, Facebook, API» = «Ochiq bitimi bo'lmasa — yangi» ni tanlaydi. Ochiq Bitimi bor Mijozning yangi Arizasi o'sha Bitimga tushadi (`joined`), `comment` esa izoh bo'ladi.
- Daraja, Ariza turi, Manba va Telegram Reveo CRM field'lariga yoziladi, Manba `utm.source` ga ham. Keyin Bitimga `POST /deals/:id/tasks` bilan vazifa qo'yiladi (`ref` = `ariza-<id>`).
- Mas'ul yuborilmaydi: Bitimni Reveo CRM robotlari tayinlaydi, vazifa Bitim mas'uliga tushadi.
- Telefonsiz Ariza ham yuboriladi. Telefonsiz Mijozga ikkinchi Bitim ochilib qolishi mumkin — qabul qilingan.

## Voz kechilgan imkoniyatlar

API ularni bermaydi va bermaydi ham:

- **Teg yozish.** Daraja va Ariza turi teg o'rniga field'ga yoziladi.
- **Ochiq Bitimga izoh.** Izoh faqat `POST /leads` dagi `comment` orqali tushadi. «Keldi / kelmadi» kabi keyingi voqealar Bitimga izoh bo'lib yozilmaydi.
- **Vazifani ko'chirish va yopish.** Ko'rish ko'chirilsa yoki bekor qilinsa, yangi vazifa qo'yiladi. Eski vazifani Menejer Reveo CRM'da o'zi yopadi. Mavjud vazifalar admin-panelda ko'rsatilmaydi.
- **Kontaktni Telegram ID bo'yicha qidirish.** Telegram ID va @username izohda va «Telegram» field'ida turadi.
- **`PATCH` muallifi.** Reveo CRM tarixida admin-paneldagi har bir tahrir «API: <kalit nomi>» bo'lib ko'rinadi. Kim qilgani faqat bizning audit jurnalimizda (`bitim_audit`).

## Considered Options

- **amoCRM'ni Reveo CRM bilan parallel saqlash.** Rad etildi: amoCRM prod'da ulanmagan, egasi undan voz kechgan. Ikki CRM sotuv bo'limini ikkiga bo'ladi, ikki adapter va ikki rejim kodni murakkablashtiradi.
- **Ikki tomonlama sinxronlash, ikki xo'jayin** (Bitimni bizda ham tahrirlab, keyin Reveo CRM bilan birlashtirish). Rad etildi: ziddiyatlarni hal qilish kerak bo'ladi, Reveo CRM esa asl nusxa bo'lib qolmaydi. Buning o'rniga yozuv avval API'ga ketadi, `expectStageId` va `409 stage_mismatch` esa birovning ishini ustidan yozishdan saqlaydi.
- **Mijozni Reveo CRM kontaktlariga telefon bo'yicha moslash.** Rad etildi: bitta raqam bir necha kontaktda bo'lishi mumkin, noto'g'ri bog'lanish boshqa odamning Bitimini ko'rsatadi. Mijoz Bitimga `ariza.crm_bitim_id` orqali, kontaktga shu Bitim kontakti orqali bog'lanadi. Reveo CRM'da qo'lda ochilgan Bitim Mijozga faqat uning kontakti o'sha Mijoz Arizalaridan ma'lum bo'lsa bog'lanadi.
- **Ariza oqimida kontakt va ochiq Bitimni o'zimiz qidirish** (`GET /contacts`, `POST /deals/lookup`, keyin izoh). Rad etildi: ochiq Bitimga izoh yozib bo'lmaydi, `joined` esa xuddi shu ishni Reveo CRM ichida bitta so'rovda qiladi.
- **Yetishmagan imkoniyatlarni Reveo'dan so'rash.** Rad etildi: API muzlatilgan.

## Consequences

- Reveo CRM ishlamasa, admin-panel keshni ko'rsatadi, lekin tahrir saqlanmaydi. Ariza esa avvalgidek 24 soat davomida qayta yuboriladi.
- Kalit bo'lmasa server xotiradagi soxta Reveo CRM (`FakeReveoCrm`) bilan ishlaydi, admin-panelda «Reveo ulanmagan» banneri chiqadi.
- Reveo CRM'ga so'rovlar daqiqasiga 120 ta bilan cheklangan (bitta kalitga). Sinxronlash, webhook navbati, Ariza yetkazish va admin tahrirlari bitta cheklagichdan foydalanadi.
- Bazadagi soxta CRM id'lari tozalanadi. Oxirgi 30 kunda faqat soxta CRM'ga ketgan Arizalar Reveo CRM'ga vazifasiz, «Kechikkan Ariza, <sana>» belgisi bilan qayta yuboriladi. Eski bot importidagi amoCRM id'lari (`legacy_*` jadvallari) tarix uchun qoladi, lekin ishlatilmaydi.
- Loyihadagi «CRM mas'ul» sozlamasi olib tashlanadi.
- Ko'rish ko'chirilganda Bitim nomi faqat Bitimni shu Ariza ochgan bo'lsa (`created`) o'zgaradi: `joined` Bitimning nomi boshqa Arizaga tegishli.
- Reveo CRM ma'lumotidan sotuv KPI (bosqichlar bo'yicha son, `won`, «Bron» bosqichi) bu qarorga kirmaydi. Kesh uni keyingi alohida spec'da qilish imkonini beradi. Bot voronkasi avvalgidek faqat bot hodisalaridan hisoblanadi.
- Eski amoCRM Bitimlari Reveo CRM'ga ko'chirilmaydi. Kerak bo'lsa, bu Reveo yoki egasining importi.
