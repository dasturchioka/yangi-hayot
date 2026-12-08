# Reveo CRM API: Yangi Hayot dasturchilari uchun

Bu hujjat admin-panel va bot Reveo CRM'dagi Bitimlarni qanday o'qishi va o'zgartirishini tushuntiradi.
Shartnomaning manbasi: `reveo-crm` repo'sidagi `docs/design.md`, §6j («API keys and `/api/v1`»,
«Two-way `/api/v1`»). Ikkisi bir-biriga zid kelsa, `design.md` to'g'ri.

## Asosiy qoida

Bitimning yagona haqiqiy nusxasi Reveo CRM'da turadi. Bu loyiha uni API orqali o'qiydi va o'zgartiradi,
o'zida faqat **kesh** saqlaydi. Shuning uchun quyidagi qoidalarga amal qiling:

- Har bir o'zgarish (bosqich, field, menejer, kontakt) avval API'ga yoziladi. Keshni API javobi
  bilan yangilang, o'zingiz taxmin qilgan qiymat bilan emas.
- Keshdagi Bitimni hech qachon «asl nusxa» deb hisoblamang. Reveo CRM bilan kesh farq qilsa, Reveo CRM
  to'g'ri.
- Bitimni bu loyihada yaratmang va o'chirmang. Yangi Bitim faqat `POST /leads` orqali ochiladi
  (pastda «Bot Arizalari» bo'limiga qarang).

## Qisqa reja: nima qilish kerak

1. Kalit oling va uni serverning env'iga qo'ying (`REVEO_CRM_API_KEY`).
2. Keshni birinchi marta to'liq yuklang: Sotuv voronkalari, field'lar, xodimlar, Bitimlar, kontaktlar.
3. Webhook qabul qiluvchi endpoint yozing va Reveo CRM'da webhook ulang.
4. Har 5 daqiqada `updatedSince` bo'yicha o'zgarganlarni torting.
5. Kechasi bir marta to'liq solishtiring: Reveo CRM'da yo'q bo'lgan Bitimlarni keshdan olib tashlang.
6. Admin-paneldagi tahrirlarni `PATCH` orqali yozing va `409`, `400` javoblarini foydalanuvchiga ko'rsating.
7. Bot Arizalarini amoCRM o'rniga `POST /leads` ga yuboring (`Crm` adapterining Reveo varianti).

## Manzil va kalit

| Muhit | Manzil |
|---|---|
| Prod | `https://crm.reveo.uz/api/v1` |
| Dev (sinov) | `https://crm.dev.reveo.uz/api/v1` |

- Har bir so'rov sarlavhasi: `Authorization: Bearer rcrm_…` (yoki `X-Api-Key: rcrm_…`).
- **Prod kalit**ni Yangi Hayot egasi (Reveo CRM'dagi OWNER) o'zi yaratadi: Reveo CRM → Integratsiyalar → API.
  Kalit faqat bir marta ko'rsatiladi; uni darhol serverning env'iga yozing.
- **Dev kalit**ni Reveo beradi, u alohida sinov akkauntiga ulangan bo'ladi. Dev'da haqiqiy mijozlar yo'q.
- Kalit butun akkauntni o'qiydi va yozadi. U faqat serverda turadi: Mini App'ga, admin-panelning brauzer
  kodiga va logga hech qachon tushmasin.
- Cheklov: bitta kalitga daqiqasiga 120 so'rov. Undan oshsa `429` qaytadi; biroz kutib qayta urining.
- `401 api_key_invalid` kalit noto'g'ri, bekor qilingan yoki akkaunt o'chirilgan degani. Qayta urinish
  foyda bermaydi; administratorga xabar bering (amoCRM adapteridagi `CrmAuthError` holati).
- `5xx`, timeout yoki tarmoq xatosi bo'lsa, keyinroq qayta urining (`CrmUnavailableError` holati).

Hammasi JSON. Vaqtlar ISO 8601, UTC (`2026-12-05T08:00:00.000Z`).

## Endpoint'lar

| So'rov | Nima qiladi |
|---|---|
| `GET /pipelines` | Sotuv voronkalari, ularning bosqichlari va `lostReasons` (yo'qotish sabablari ro'yxati) |
| `GET /fields` | Bitim va kontakt field'larining ta'rifi |
| `GET /members` | Xodimlar: kimni mas'ul qilish yoki kimga vazifa berish mumkin |
| `GET /deals` | Bitimlar ro'yxati (filtr va sahifalash bilan) |
| `GET /deals/:id` | Bitta Bitim |
| `PATCH /deals/:id` | Bosqich, field, menejer, nom, summani o'zgartirish |
| `POST /deals/lookup` | Telefon raqamlari bo'yicha Bitimlarni topish |
| `POST /deals/:id/tasks` | Bitimga vazifa qo'shish |
| `GET /contacts` | Kontaktlar ro'yxati (qidiruv, `updatedSince`) |
| `PATCH /contacts/:id` | Kontakt ismi va telefonlarini o'zgartirish |
| `POST /leads` | Yangi Ariza (Bitim) ochish |

### Sotuv voronkalari: `GET /pipelines`

```json
[
  {
    "id": "plp_…",
    "name": "Sotuv",
    "sortOrder": 0,
    "isDefault": true,
    "stages": [
      { "id": "stg_…", "name": "Yangi", "kind": "open", "sortOrder": 0, "color": null,
        "stuckDays": 0, "shared": false, "replyMinutes": 0 }
    ],
    "intake": { "…": "…" },
    "lostReasons": ["Qimmat", "Boshqa joydan oldi"]
  }
]
```

Bosqich turi (`kind`): `open` (ish davom etyapti), `won` (sotildi), `lost` (yo'qotildi).

### Field'lar: `GET /fields`

```json
{
  "fields": [
    { "id": "fld_…", "name": "Loyiha", "type": "list", "options": ["Toshkent", "Navoiy"],
      "entity": "deal", "requiredStageIds": ["stg_…"], "groupName": null }
  ]
}
```

- `entity`: `deal` (Bitim field'i) yoki `contact` (kontakt field'i).
- `requiredStageIds`: shu bosqichlarga o'tish uchun bu field to'ldirilgan bo'lishi shart.
- Field'lar **id bo'yicha** ishlatiladi. Bitta nom bir necha field'da takrorlanishi mumkin, shuning uchun nomga
  tayanmang.

### Bitim: `GET /deals/:id`

```json
{
  "id": "dl_…",
  "title": "Ko'rish: Navoiy, 12.12 15:00 — Ali",
  "amount": 450000000,
  "currency": "UZS",
  "inbox": false,
  "source": "api",
  "lostReason": null,
  "pipelineId": "plp_…",
  "stage": { "id": "stg_…", "name": "Ko'rishga yozildi", "kind": "open" },
  "contact": { "id": "ct_…", "name": "Ali", "phones": ["+998901234567"], "emails": [] },
  "assignee": { "id": "mem_…", "name": "Dilshod" },
  "fields": { "fld_…": "Navoiy", "fld_…": 3 },
  "tags": ["bot_form"],
  "createdAt": "2026-12-05T08:00:00.000Z",
  "updatedAt": "2026-12-05T09:10:00.000Z",
  "closedAt": null
}
```

- `fields` field id bo'yicha. Qiymatlar Reveo CRM'dagi ko'rinishda keladi: sana `YYYY-MM-DD`, sana-vaqt ISO,
  pul `{ "amount": …, "currency": … }`, ro'yxat massiv, belgi `true`.
- `inbox: true` Bitim hali «Kiruvchi arizalar»da turibdi, ya'ni hali Sotuv voronkasiga qabul qilinmagan.
- `assignee: null` mas'ul menejer yo'q degani.

### Bitimlar ro'yxati: `GET /deals`

Parametrlar: `pipelineId`, `stageId`, `updatedSince` (ISO), `limit` (standart 50, ko'pi bilan 100), `cursor`.

Javob: `{ "items": [Bitim, …], "nextCursor": "dl_…" | null }`. Ro'yxat oxirgi o'zgarish vaqti bo'yicha
tartiblangan, eng yangisi birinchi. Keyingi sahifani olish uchun `cursor=<nextCursor>` yuboring;
`nextCursor: null` kelsa, ro'yxat tugadi.

Rad etilgan (o'chirilgan) Bitimlar ro'yxatga kirmaydi.

### Kontaktlar: `GET /contacts`

Parametrlar: `q` (ism, telefon yoki email bo'yicha qidiruv), `updatedSince`, `limit`, `cursor`.
`updatedSince` berilsa, ro'yxat o'zgarish vaqti bo'yicha tartiblanadi, eng yangisi birinchi.

Javob: `{ "items": [{ "id", "name", "phones", "emails", "createdAt", "updatedAt" }], "nextCursor" }`.

## Keshni yangilab turish

Faqat webhook'ga ham, faqat pull'ga ham tayanmang. Uchala yo'l birga ishlaydi: webhook tez, pull
webhook o'tkazib yuborganini topadi, kechki solishtirish esa o'chirilganlarni topadi.

### 1. Birinchi to'liq yuklash

1. `GET /pipelines`, `GET /fields`, `GET /members` ni oling va saqlang.
2. Har bir Sotuv voronkasi uchun `GET /deals?pipelineId=…&limit=100` ni `nextCursor: null` bo'lguncha
   aylantiring.
3. Har bir Bitimni `id` bo'yicha **upsert** qiling: bor bo'lsa yangilang, yo'q bo'lsa qo'shing.

### 2. Har 5 daqiqada: o'zgarganlarni tortish

```text
start = hozirgi vaqt
deals    = GET /deals?updatedSince=<oxirgi_start - 1 daqiqa>&limit=100   (nextCursor tugaguncha)
contacts = GET /contacts?updatedSince=<oxirgi_start - 1 daqiqa>&limit=100
hammasini id bo'yicha upsert qiling
oxirgi_start = start
```

- 1 daqiqalik ustma-ust oraliq qoldiring: o'tgan safar sahifalash paytida o'zgarganlar shunda tushib
  qolmaydi. Upsert takroriy yozuvga chidamli, shuning uchun bir yozuvni ikki marta olish zarar qilmaydi.
- Bitimning `updatedAt` vaqti bosqich, nom, summa, menejer, field yoki teg o'zgarganda yangilanadi.
- Kontakt ismi yoki telefoni o'zgarsa, faqat **kontaktning** `updatedAt` vaqti yangilanadi, uning
  Bitimlariniki emas. Shuning uchun kontaktlarni ham alohida torting va keshdagi Bitimlarda kontakt
  ma'lumotini `contact.id` bo'yicha yangilang.
- Field yoki Sotuv voronkasi sozlamalari kam o'zgaradi: `GET /fields` va `GET /pipelines` ni soatiga bir
  marta yangilash yetarli.

### 3. Kechasi: to'liq solishtirish

Barcha Bitimlarni qayta yuklang (1-qadam kabi). Reveo CRM ro'yxatida yo'q, lekin keshda turgan Bitimlarni
keshdan olib tashlang. Rad etilgan, o'chirilgan va birlashtirilgan Bitimlar haqida hech qanday hodisa
kelmaydi; ularni faqat shu yo'l bilan topasiz.

## Webhook

### Ulash

Reveo CRM → Integratsiyalar → Webhook (OWNER yoki MANAGER ulaydi):

- **URL**: loyiha serveridagi ochiq `https://…/webhooks/reveo-crm` manzili. U internetdan ochiq bo'lishi
  kerak; ichki IP va redirect qabul qilinmaydi.
- **Hodisalar**: `deal.created`, `deal.stage_changed`, `deal.won`, `deal.lost`, `deal.fields_changed`,
  `deal.tags_changed`, `task.created`.
- **Qaysi voronkalardan**: kerakli Sotuv voronkalarini belgilang (bo'sh qoldirilsa, hammasidan keladi).
- **Imzo kaliti** (`whsec_…`) bir marta ko'rsatiladi: uni env'ga yozing (`REVEO_CRM_WEBHOOK_SECRET`).
- «Sinash» tugmasi `ping` hodisasini yuboradi.

Dev serverdan webhook tashqariga chiqmasligi mumkin («Sinash» `not_live` deydi). Dev'da sinovni pull
bilan qiling; webhook'ni prod'da tekshiring.

### Nima keladi

Sarlavhalar:

| Sarlavha | Ma'nosi |
|---|---|
| `x-reveo-crm-event` | hodisa nomi |
| `x-reveo-crm-delivery` | yetkazishning noyob id'si (takrorni tanib olish uchun) |
| `x-reveo-crm-timestamp` | unix soniyalar |
| `x-reveo-crm-signature` | `sha256=<hex>` |

Tana (qisqartirilgan):

```json
{
  "id": "…",
  "event": "deal.stage_changed",
  "occurredAt": "2026-12-05T09:10:00.000Z",
  "tenant": { "id": "…", "name": "Yangi Hayot" },
  "deal": { "id": "dl_…", "…": "…" },
  "fromStage": { "…": "…" },
  "actor": { "type": "api", "id": "key_…", "name": "Yangi Hayot admin-panel" }
}
```

`actor` o'zgarishni kim qilganini aytadi:

- `member`: Reveo CRM'dagi xodim.
- `api`: API kaliti. `id` kalitning id'si: o'z kalitingiz bo'lsa, bu o'zingiz qilgan o'zgarishning
  aks-sadosi.
- `system`: robot, AI, import yoki kanal (`id` va `name` bo'sh). `POST /leads` orqali ochilgan Bitimning
  `deal.created` hodisasi ham `system` bo'lib keladi; uni so'rovda yuborgan `externalId` orqali taniysiz.

### Qabul qilish

1. Imzoni tekshiring (pastdagi kod). Noto'g'ri bo'lsa `401` qaytaring.
2. Vaqtni tekshiring: `x-reveo-crm-timestamp` 5 daqiqadan eski bo'lsa, rad eting.
3. `x-reveo-crm-delivery` ni saqlang. Oldin ko'rilgan bo'lsa, ishlamasdan `200` qaytaring.
4. Darhol `200` qaytaring, ishni navbatga qo'ying. Javob 2xx bo'lmasa, Reveo 1, 5, 15 va 60 daqiqadan
   keyin qayta yuboradi, keyin to'xtaydi.
5. Navbatda `GET /deals/:id` ni chaqirib, Bitimni upsert qiling.

5-qadam nega kerak: webhook'da field'lar **nomi** bo'yicha keladi, API'da esa **id** bo'yicha. Keshni
bitta manbadan, `GET /deals/:id` dan to'ldirsangiz, ikki xil ko'rinishni moslashtirishga hojat qolmaydi.

Har o'zgarish uchun webhook kelmaydi. Nom, summa va menejer o'zgarishlari faqat 5 daqiqalik pull'da
ko'rinadi.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

/** rawBody: so'rov tanasi, JSON.parse qilinmasdan oldingi aynan o'sha matn. */
export function reveoSignatureOk(
  secret: string,
  timestamp: string,
  rawBody: string,
  signature: string,
): boolean {
  const ageSec = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(ageSec) || ageSec > 300) return false;
  const expected =
    'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Imzo `JSON.parse` qilinmagan xom tana bo'yicha hisoblanadi. Framework tanani o'zi parse qilsa, xom
tanani alohida saqlang.

## Yozish

### Bitimni o'zgartirish: `PATCH /deals/:id`

Barcha maydonlar ixtiyoriy, lekin kamida bittasi bo'lishi shart.

| Maydon | Ma'nosi |
|---|---|
| `stageId` | yangi bosqich (boshqa Sotuv voronkasining bosqichi ham bo'lishi mumkin) |
| `expectStageId` | «Bitim hozir shu bosqichda bo'lsa o'zgartir» degan himoya |
| `lostReason` | `lost` bosqichiga o'tishda shart, 2–200 belgi |
| `fields` | `{ "<fieldId>": qiymat }`; `null` qiymatni tozalaydi |
| `assigneeId` | mas'ul xodim id'si (`GET /members` dan); `null` bo'lsa mas'ul yo'q |
| `title` | Bitim nomi, bir qator, 200 belgigacha |
| `amount`, `currency` | summa (`null` tozalaydi), valyuta `UZS` yoki `USD` |

Javob: yangilangan Bitim, `GET /deals/:id` bilan bir xil ko'rinishda. Shu javob bilan keshni yangilang.

Qoidalar:

- Bitta so'rov bitta tranzaksiya: biror qism rad etilsa, hech narsa yozilmaydi.
- Bosqich bilan birga field yuborilsa, field'lar bosqichning majburiy field'lari tekshirilishidan oldin
  hisoblanadi. Demak bitta so'rovda majburiy field'ni to'ldirib, o'sha bosqichga o'tish mumkin.
- Mas'ul xodim almashsa, oldingi xodimning ochiq vazifalari ham yangi xodimga o'tadi.
- Reveo CRM tarixida o'zgarish muallifi sifatida «API: <kalit nomi>» yoziladi.
- Admin-paneldan qilingan har bir tahrirda `expectStageId` ga keshdagi bosqichni yuboring. `409
  stage_mismatch` qaytsa, Bitimni boshqa kimdir siljitgan bo'ladi: Bitimni qayta o'qing, foydalanuvchiga
  yangi holatni ko'rsating va undan qayta tasdiq so'rang.

```bash
# Bosqichni o'zgartirish, majburiy field bilan birga
curl -X PATCH https://crm.reveo.uz/api/v1/deals/dl_123 \
  -H "Authorization: Bearer $REVEO_CRM_API_KEY" -H "Content-Type: application/json" \
  -d '{"stageId":"stg_meeting","expectStageId":"stg_new","fields":{"fld_project":"Navoiy"}}'

# Yo'qotildi
curl -X PATCH https://crm.reveo.uz/api/v1/deals/dl_123 \
  -H "Authorization: Bearer $REVEO_CRM_API_KEY" -H "Content-Type: application/json" \
  -d '{"stageId":"stg_lost","expectStageId":"stg_meeting","lostReason":"Qimmat"}'

# Menejerni almashtirish
curl -X PATCH https://crm.reveo.uz/api/v1/deals/dl_123 \
  -H "Authorization: Bearer $REVEO_CRM_API_KEY" -H "Content-Type: application/json" \
  -d '{"assigneeId":"mem_456"}'
```

### Kontaktni o'zgartirish: `PATCH /contacts/:id`

`{ "name"?: string | null, "phones"?: string[] }`. `phones` ko'pi bilan 10 ta raqam va butun ro'yxatni
almashtiradi. Raqamlar xalqaro ko'rinishda yuborilsin (`+998901234567`). Javob:
`{ id, name, phones, emails, createdAt, updatedAt }`.

### Vazifa qo'shish: `POST /deals/:id/tasks`

`{ "text": "...", "dueAt": "<ISO>", "type"?: "call", "assigneeId"?: "mem_…" | null, "ref"?: "..." }`.

- `type` berilmasa `call` bo'ladi. Boshqa qiymat Reveo CRM'dagi vazifa turlaridan biri bo'lishi kerak.
- `assigneeId` berilmasa, vazifa Bitimning mas'uliga tushadi.
- Xuddi shu matn va vaqtli ochiq vazifa allaqachon bo'lsa, yangisi yaratilmaydi: javob `200`,
  `status: "existing"`. Yangi vazifa yaratilsa javob `201`, `status: "created"`.

## Bot Arizalari: amoCRM o'rniga Reveo CRM

Yangi Hayot Bitimlari endi Reveo CRM'da. Bot Arizalari ham u yerga borishi kerak: `apps/server/src/adapters/crm/crm.ts`
dagi `Crm` interfeysi uchun Reveo varianti yoziladi. Xaritasi:

| `Crm` metodi | Reveo CRM API | Izoh |
|---|---|---|
| `findContact({ phone })` | `GET /contacts?q=+998…` | telefon bo'yicha ishlaydi |
| `findContact({ telegramId })` | yo'q | Reveo CRM kontaktida Telegram ID maydoni API'da yo'q |
| `createContact` | `POST /leads` ichida | kontakt alohida yaratilmaydi, Ariza bilan birga ochiladi |
| `findOpenBitim` | `POST /deals/lookup` `{ "phones": ["+998…"] }` | javobdan `stage.kind === "open"` va `closedAt === null` ni oling |
| `createBitim` | `POST /leads` | pastga qarang |
| `renameBitim` | `PATCH /deals/:id` `{ title }` | |
| `setManba` | `POST /leads` da `utm.source`, keyin `PATCH` `fields` | Reveo CRM'da «Manba» field'i ochilsa, uning id'si bilan |
| `addTags`, `removeTags` | yo'q | teglarni yozish API'da yo'q; Daraja va Ariza turini Reveo CRM field'iga yozing |
| `addNote` | faqat `POST /leads` dagi `comment` | ochiq Bitimga alohida izoh yozish API'da yo'q |
| `createTask` | `POST /deals/:id/tasks` | `ref` ga Ariza id'sini yuboring |
| `rescheduleTask`, `closeTask` | yo'q | API'da hozircha yo'q |

«yo'q» deb belgilangan imkoniyatlar kerak bo'lsa, Reveo'ga yozing. Ular alohida qo'shiladi, buning uchun
o'z kodingizda aylanma yo'l qidirmang.

### `POST /leads`

```bash
curl -X POST https://crm.reveo.uz/api/v1/leads \
  -H "Authorization: Bearer $REVEO_CRM_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "Ali",
    "phone": "+998901234567",
    "title": "Ko'\''rish: Navoiy, 12.12 15:00 — Ali",
    "comment": "Kviz: 3 xonali, 60 mln gacha boshlang'\''ich to'\''lov",
    "pipelineId": "plp_…",
    "externalId": "ariza-1842",
    "utm": { "source": "src_instagram_dekabr" },
    "fields": { "fld_daraja": "issiq" }
  }'
```

Javob: `{ "id": "dl_…", "status": "created" | "joined" | "duplicate" }`.

- `externalId` ga Arizaning o'z id'sini yuboring. Xuddi shu `externalId` qayta yuborilsa, ikkinchi Bitim
  ochilmaydi (`duplicate`). Shuning uchun xatodan keyin qayta yuborish xavfsiz.
- Ariza Sotuv voronkasining «Kiruvchi arizalar» qismiga tushadi. Uni qaysi bosqich va qaysi menejerga
  o'tkazishni Reveo CRM robotlari hal qiladi.
- `fields` field id bo'yicha, xuddi `PATCH` dagidek.
- «Bitta Mijozga ko'pi bilan bitta ochiq Bitim» qoidasini Reveo CRM o'zi bajara oladi. Buning uchun egasi
  Reveo CRM'da Sotuv voronkasi sozlamalarini ochadi va «Qayta murojaat» → «Forma, Facebook, API» uchun
  «Ochiq bitimi bo'lmasa — yangi» ni tanlaydi. Shunda ochiq Bitimi bor Mijozning yangi Arizasi o'sha
  Bitimga yoziladi (`joined`), `comment` esa unga izoh bo'lib tushadi.

## Xato kodlari

Xato javobi: `{ "statusCode": 400, "message": "<kod>" }`.

| Kod | HTTP | Ma'nosi |
|---|---|---|
| `api_key_invalid` | 401 | kalit noto'g'ri, bekor qilingan yoki akkaunt faol emas |
| `deal_not_found` | 404 | Bitim yo'q yoki boshqa akkauntniki |
| `contact_not_found` | 404 | kontakt yo'q yoki boshqa akkauntniki |
| `pipeline_not_found` | 404 | `POST /leads` dagi Sotuv voronkasi topilmadi |
| `stage_not_found` | 400 | bosqich topilmadi |
| `stage_mismatch` | 409 | Bitim `expectStageId` da emas, uni kimdir siljitgan |
| `deal_rejected` | 409 | Bitim rad etilgan; API uni qaytarmaydi |
| `nothing_to_change` | 400 | so'rovda o'zgartiradigan narsa yo'q |
| `lost_reason_required` | 400 | `lost` bosqichi uchun `lostReason` kerak |
| `required_fields` | 400 | bosqichning majburiy field'lari bo'sh; ro'yxati `details` da |
| `bad_fields` | 400 | `fields` obyekt emas |
| `unknown_field:<id>` | 400 | bunday field yo'q |
| `<xato>:<field nomi>` | 400 | qiymat turi yoki varianti noto'g'ri |
| `bad_assignee` | 400 | `assigneeId` qator ham, `null` ham emas |
| `assignee_not_in_team` | 400 | bu xodim jamoada yo'q |
| `title_required`, `bad_amount`, `bad_currency` | 400 | nom, summa yoki valyuta noto'g'ri |
| `bad_name`, `bad_phones`, `bad_phone` | 400 | kontakt ismi yoki telefoni noto'g'ri |
| `bad_updated_since` | 400 | `updatedSince` sana emas |
| `lead_empty` | 400 | `POST /leads` da ism, telefon, email va nomning hech biri yo'q |
| `phones_required`, `too_many_phones` | 400 | `deals/lookup` ga 1 tadan 200 tagacha raqam kerak |
| `task_empty`, `task_too_long`, `bad_task_type`, `bad_due_at`, `bad_ref` | 400 | vazifa maydonlari noto'g'ri |
| — | 429 | daqiqasiga 120 so'rovdan oshdi |

## Tayyor, qachonki

- Admin-panel dev'dagi Bitimlarni ko'rsatadi: bosqich, menejer, field'lar va teglar bilan.
- Admin-paneldan bosqich, field, menejer va kontakt o'zgartiriladi va o'zgarish Reveo CRM'da ko'rinadi.
- Reveo CRM'da qilingan o'zgarish admin-panelda 5 daqiqa ichida ko'rinadi (prod'da webhook bilan darhol).
- `409 stage_mismatch` va `400 required_fields` foydalanuvchiga tushunarli xabar bo'lib chiqadi.
- Bot Arizasi Reveo CRM'ning «Kiruvchi arizalar» qismiga tushadi va qayta yuborilganda ikkinchi Bitim
  ochilmaydi.

## Ilova: javob shakllari (`design.md` §6j dan)

Yuqoridagi bo'limlarda ko'rsatilmagan javob shakllari. Manba: `reveo-crm` repo'si, `docs/design.md` §6j
(«`/api/v1` that acts» va «Two-way `/api/v1`», 2026-12-05).

- `GET /members` → `{ "members": [{ "id", "name", "email", "role", "active" }] }`, avval faollari.
- `GET /fields` → `{ "fields": [{ "id", "name", "type", "options", "entity": "deal" | "contact",
  "requiredStageIds", "groupName" }] }`, akkauntdagi tartibda.
- `POST /deals/lookup` `{ "phones": [...] }` → `{ "deals": { "<yuborilgan telefon>": [Deal, …] } }`.
  Kalit telefon aynan yuborilgandek; o'qib bo'lmaydigan raqam tashlab yuboriladi, qolganlari Bitimi
  bo'lmasa ham `[]` bilan keladi. Har kalitga eng yangi 5 tagacha Bitim (`createdAt` bo'yicha), rad
  etilganlarsiz. Bu yerdagi `Deal` qisqa: `{ id, title, pipelineId, stage: { id, name, kind },
  assignee: { id, name } | null, inbox, source, createdAt, updatedAt, closedAt, openTasks }`
  (`fields`, `tags` va `contact` yo'q).
- `POST /deals/:id/tasks` → `201` (yoki takror bo'lsa `200`): `{ id, text, type, dueAt, doneAt, assigneeId,
  deal: { id, title, contactName }, status: "created" | "existing" }`.
- `PATCH /deals/:id` da bo'sh yoki qator bo'lmagan `stageId` → `400 stage_required`.
- `required_fields` xatosi: `{ "statusCode": 400, "message": "required_fields", "details": { "stageId",
  "stageName", "fields": [{ "id", "name", "type", "entity" }] } }`. Kontakt field'lari Bitim kontaktidan
  hisoblanadi.
- `PATCH /contacts/:id` da `name` ham, `phones` ham bo'lmasa → `400 nothing_to_change`; boshqa akkaunt
  kontakti → `404 contact_not_found`. Kontakt tahriri uning Bitimlarining `updatedAt` vaqtini o'zgartirmaydi.
