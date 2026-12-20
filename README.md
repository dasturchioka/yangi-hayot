# Yangi Hayot

Telegram-bot + Mini App + admin-panel. Talablar: `O'zbekcha.pdf` (TZ v3.0) va `docs/tz-ozgarishlar.md`; atamalar — `GLOSSARY.md`; qarorlar — `docs/adr/`.

## Tuzilma

pnpm workspaces monoreposi (Node.js 24, TypeScript):

```
apps/server     API: Fastify + PostgreSQL (pg). Biznes mantiq shu yerda.
  src/app.ts          buildApp(deps) — HTTP ilova; deps: config, db, clock, crm, messenger
  src/main.ts         ishlab chiqarishdagi kirish nuqtasi (env → deps → listen)
  src/routes/         marshrutlar; mini-app.ts — /api/*, initData talab qiladi;
                      bot-internal.ts — /internal/bot/events, BOT_API_SECRET talab qiladi
  src/bot/            bot xatti-harakati: /start, til, salomlashish, /welcome, /restart, zaxira javob
  src/mijoz/          Mijoz va Manba (birinchi/oxirgi)
  src/settings/       sozlamalar (administratorlar, menejerlar guruhi, salomlashish)
  src/auth/           Mini App initData tekshiruvi
  src/db/             migratsiyalar (src/db/migrations/*.ts) va migrator
  src/adapters/       Reveo CRM porti (HTTP adapter + FakeReveoCrm, ADR 0006) va Messenger (Telegram) + fake'lar
  src/clock.ts        inyeksiya qilinadigan soat, Asia/Tashkent
  test/               API testlari (Vitest + Testcontainers PostgreSQL)
apps/bot        Telegram-bot (grammY): yupqa adapter, update → serverga event → action'lar (ADR 0002)
apps/miniapp    Mini App: React + Vite, RU/UZ lug'atlar (src/i18n)
apps/admin      Admin-panel: React + Vite — Loyihalar va Xonadonlar, Excel import, Yozilishlar,
                Rassilka, Matnlar (kontent, dojim, kviz, kalkulyator), Skoring, Voronka, Jurnal, foydalanuvchilar
packages/shared Server va frontendlar uchun umumiy turlar (API DTO, Lang)
packages/ui     UI kit «Yashil barg»: tokenlar (tokens.css), umumiy Select (@yh/ui/select + select.css)
```

## Ishga tushirish

```sh
corepack enable            # pnpm (versiya package.json "packageManager"da)
pnpm install
cp apps/server/.env.example apps/server/.env   # DATABASE_URL, BOT_TOKEN, BOT_API_SECRET, ADMIN_TELEGRAM_IDS
cp apps/bot/.env.example apps/bot/.env         # BOT_TOKEN, SERVER_URL, BOT_API_SECRET (o'sha), MINIAPP_URL
pnpm dev:server            # API :3000 (start'da migratsiyalar qo'llanadi)
pnpm --filter @yh/server seed:demo   # DEMO katalog (narxlar, chizmalar — namuna; import:legacy bilan aralashtirmang)
pnpm dev:bot               # bot, long polling (server ishlab turishi kerak)
pnpm dev:miniapp           # Mini App :5173, /api → :3000
pnpm dev:admin             # admin-panel :5174
```

Telegram'dan tashqarida Mini App'ni sinash uchun `apps/miniapp/.env.local`ga imzolangan `VITE_DEV_INIT_DATA=...` qo'ying.

## Testlar

Docker kerak: server testlari Testcontainers orqali haqiqiy PostgreSQL ko'taradi.

```sh
pnpm test         # barcha testlar
pnpm typecheck
pnpm build
pnpm --filter @yh/server test:watch
```

Asosiy seam — server HTTP API (`app.inject`), haqiqiy baza, Reveo CRM/Messenger fake'lari va soxta soat bilan. Har bir test o'z bazasini oladi (migratsiya qilingan shablondan klon). Bu qoidadan ruxsat etilgan istisnolar — test infratuzilmasining o'z testlari: soat (`test/clock.test.ts`), fake'lar (`test/fakes.test.ts`) va adapter kontrakt testlari (`*.contract.test.ts`). UI uchun avtomatik test yo'q. CI (`.github/workflows/ci.yml`) har push'da typecheck, test va build qiladi.

## Deploy

`deploy/` — bitta serverda Docker Compose (`deploy/docker-compose.yml`, bitta `Dockerfile`dan uch image):

| Servis | Nima |
| --- | --- |
| `postgres` | PostgreSQL 17, ma'lumotlar `pgdata` volume'da |
| `server` | API (`node dist/main.js`); start'da migratsiyalar; kunlik zaxira `deploy/backups/`ga; yuklangan videolar `deploy/media/`da (zaxiraga kirmaydi — alohida saqlang) |
| `bot` | Telegram-bot (long polling); `bot` profili bilan yoqiladi |
| `web` | nginx: Mini App va admin-panel statikasi (`admin.` bilan boshlanuvchi Host → admin), `/api`, `/ai`, `/health`, `/webhooks` → `server` (`/admin/api` — faqat `admin.` host'da; `/internal` proksilanmaydi, bot serverga to'g'ridan-to'g'ri boradi). `127.0.0.1:4380`da tinglaydi; TLS — tashqi nginx'da (video yuklash uchun tashqi nginx'da ham `client_max_body_size 210m`) |

Env fayllar (`deploy/` ichida, git'ga qo'shilmaydi, sirlar faqat serverda):

- `.env` — compose o'zgaruvchilari: `POSTGRES_PASSWORD`;
- `server.env` — `apps/server/.env.example`dagi o'zgaruvchilar (`DATABASE_URL`, `HOST`, `PORT`, `BACKUP_DIR` compose'da beriladi);
- `bot.env` — `apps/bot/.env.example`dagi o'zgaruvchilar (`SERVER_URL` compose'da beriladi).

```sh
cd deploy
docker compose --profile bot up -d --build      # hammasi, bot bilan
docker compose up -d --build                    # botsiz (masalan, eski bot hali ishlayotganda)
docker compose exec server node dist/katalog/seed-cli.js                 # boshlang'ich Katalog
docker compose exec -it server node dist/admin/create-admin-cli.js <login> administrator "<Ism>"   # birinchi admin (parol so'raladi)
docker compose exec server node dist/db/migrate-cli.js                   # migratsiyalar (start'da ham qo'llanadi)
```

### Monitoring

`deploy/monitor.sh` API, konteynerlar va bot navbatini tekshiradi, buzilsa Telegram'ga yozadi. Serverda bir marta:

```sh
echo 'ALERT_CHAT_ID=<chat id>' > /opt/yangi-hayot/deploy/monitor.env
( crontab -l; echo '* * * * * /opt/yangi-hayot/deploy/monitor.sh >> /var/log/yangihayot-monitor.log 2>&1' ) | crontab -
```

Server butunlay o'chsa skript ham ishlamaydi: `/health` uchun tashqi uptime tekshiruvini ham qo'shing.

### Reveo CRM'ni ulash (egasi uchun)

Bitimlar Reveo CRM'da (ADR 0006, shartnoma — `docs/reveo-crm-api.md`). Kalit bo'lmasa server xotiradagi soxta Reveo CRM bilan ishlaydi: Arizalar sotuv bo'limiga yetmaydi, admin-panelda «Reveo ulanmagan» banneri chiqadi. Quyidagi qiymatlar `deploy/server.env`ga yoziladi, keyin `server` qayta ishga tushiriladi. Id'larni kalit bilan `GET /pipelines` va `GET /fields` dan ham olish mumkin.

1. **Kalit.** Reveo CRM → Integratsiyalar → API bo'limida prod kalit (`rcrm_…`) yarating. U bir marta ko'rsatiladi: darhol `REVEO_CRM_API_KEY`ga yozing.
2. **To'rtta Bitim field'i.** Reveo CRM'da oching va id'larini (`fld_…`) yozing:

   | Field | Turi | Variantlar | Env |
   | --- | --- | --- | --- |
   | Daraja | ro'yxat | issiq / iliq / sovuq | `REVEO_CRM_FIELD_DARAJA` |
   | Ariza turi | ro'yxat | forma / kviz / ko'rish / kalkulyator / AI / menejer kerak | `REVEO_CRM_FIELD_ARIZA_TURI` |
   | Manba | matn | — | `REVEO_CRM_FIELD_MANBA` |
   | Telegram | matn | — | `REVEO_CRM_FIELD_TELEGRAM` |

   Id'si berilmagan field yuborilmaydi.
3. **Bot Sotuv voronkasi.** Uning sozlamalarida «Qayta murojaat → Forma, Facebook, API» uchun «Ochiq bitimi bo'lmasa — yangi» ni tanlang: shunda ochiq Bitimi bor Mijozning yangi Arizasi o'sha Bitimga tushadi. Voronka id'sini `REVEO_CRM_PIPELINE_ID`ga yozing. Kalit bor-u, bu id bo'lmasa server ishga tushmaydi.
4. **Webhook** — `yangi-hayot-bot.uz` ishga tushgandan keyin. Unga qadar 5 daqiqalik pull'ning o'zi yetarli. Reveo CRM → Integratsiyalar → Webhook:
   - URL: `https://yangi-hayot-bot.uz/webhooks/reveo-crm`;
   - hodisalar — barcha 7 tasi: `deal.created`, `deal.stage_changed`, `deal.won`, `deal.lost`, `deal.fields_changed`, `deal.tags_changed`, `task.created`;
   - voronkalar — hammasi (bo'sh qoldiring);
   - imzo kaliti (`whsec_…`) bir marta ko'rsatiladi: `REVEO_CRM_WEBHOOK_SECRET`ga yozing. Sir yo'q bo'lsa endpoint `503` qaytaradi.
5. **Ixtiyoriy: «uchrashuv» vazifa turi.** Reveo CRM'da bunday tur bo'lsa, id'sini `REVEO_CRM_TASK_TYPE_MEETING`ga yozing: ko'rish vazifalari shu turda qo'yiladi. Bo'lmasa — `call`.

### CD (avtomatik deploy)

`spec/1-yangi-mini-app`ga push → CI (typecheck, test, build) yashil bo'lsa → `deploy` job serverga (`yangihayot.dasturchioka.uz`, `/opt/yangi-hayot`) SSH bilan kiradi. Deploy kaliti faqat `/usr/local/bin/yangihayot-deploy` (= `deploy/ssh-deploy.sh`) ni ishga tushira oladi: u branch'ni `git fetch` + `checkout` qiladi, so'ng `deploy/deploy.sh` — baza dump'i (`deploy/backups/deploy-*.dump`, 14 kun), image'lar build, `up -d`, `/health` kutish.

- GitHub secret'lari: `DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`.
- Qo'lda: serverda `SSH_ORIGINAL_COMMAND=spec/1-yangi-mini-app yangihayot-deploy`.
- `deploy/ssh-deploy.sh` o'zgarsa, serverga qayta nusxalang: `scp deploy/ssh-deploy.sh root@<host>:/usr/local/bin/yangihayot-deploy`.
- Boshqa branch'ni deploy qilish uchun `.github/workflows/ci.yml`dagi branch nomini (ikki joyda) almashtiring.

