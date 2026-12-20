import {
  LANGS,
  YASHASH_SHAHARLARI,
  type BotAction,
  type BotEvent,
  type BotIncomingMessage,
  type BotUser,
  type Lang,
  type YashashShahri,
} from '@yh/shared';
import type pg from 'pg';
import { toTashkent, type Clock } from '../clock';
import { kunlikHisobot, kunlikMatn } from '../hisobot/hisobot';
import { botKirdi } from '../hodisa/hodisa';
import { DOJIM_STOP_CALLBACK, toxtatDojim } from '../dojim/dojim';
import { manbaFromStartParam } from '../mijoz/manba';
import { chooseLang, ensureMijoz, markBotUnblocked, setBotStep, setYashashShahri, type MijozRecord } from '../mijoz/mijoz';
import { recordShaharQiziqish } from '../mijoz/shahar-qiziqish';
import { getSetting, isAdmin, setSetting, type WelcomeContent } from '../settings/settings';
import { beginRassilka, continueRassilka, isRassilkaStep, onRassilkaCallback } from './rassilka';
import { texts } from './texts';

export interface BotDeps {
  db: pg.Pool;
  clock: Clock;
}

interface Ctx {
  deps: BotDeps;
  mijoz: MijozRecord;
  now: Date;
}

/**
 * Decides how the bot reacts to one event from a Mijoz in the private chat.
 * Records the Mijoz (and the Manba of `/start src_…`) on every event.
 */
export async function handleBotEvent(deps: BotDeps, user: BotUser, event: BotEvent): Promise<BotAction[]> {
  const now = deps.clock.now();
  const manba = event.type === 'start' ? manbaFromStartParam(event.payload) : null;
  const mijoz = await ensureMijoz(deps.db, user, now, { manba });
  // Any update from the Mijoz means the bot can reach them again.
  if (mijoz.botBlocked) await markBotUnblocked(deps.db, mijoz.telegramId);
  const ctx: Ctx = { deps, mijoz, now };

  switch (event.type) {
    case 'start':
      await botKirdi(deps.db, mijoz.telegramId, now);
      // Onboarding is always language → «Qayerda turasiz?» → welcome: until the city is answered the
      // language is asked again, even if it was set elsewhere (Mini App profile, bot import).
      if (!mijoz.langChosen || !mijoz.yashashShahri) return [askLang(mijoz)];
      return welcome(ctx, mijoz.lang);
    case 'callback':
      return onCallback(ctx, event.data, event.messageId);
    case 'command':
      return onCommand(ctx, event.name);
    case 'message':
      return onMessage(ctx, event.message);
  }
}

async function onCommand(ctx: Ctx, name: string): Promise<BotAction[]> {
  switch (name) {
    case 'restart':
      return restart(ctx);
    case 'welcome':
      if (await isAdmin(ctx.deps.db, ctx.mijoz.telegramId)) return beginWelcomeEdit(ctx);
      return [];
    case 'broadcast':
      if (await isAdmin(ctx.deps.db, ctx.mijoz.telegramId)) return beginRassilka(rassilkaCtx(ctx));
      return [];
    case 'report':
      if (await isAdmin(ctx.deps.db, ctx.mijoz.telegramId)) {
        const sana = toTashkent(ctx.now).date;
        return [{ type: 'send', chatId: ctx.mijoz.telegramId, text: kunlikMatn(await kunlikHisobot(ctx.deps.db, sana)) }];
      }
      return [];
    // Unknown commands (and admin ones from a Mijoz): no reply.
    default:
      return [];
  }
}

async function onMessage(ctx: Ctx, message: BotIncomingMessage): Promise<BotAction[]> {
  if (message.kind === 'text') {
    const label = message.text ?? '';
    // Old persistent keyboards still carry «Qayta ishga tushirish»; restart installs the new one.
    if (RESTART_LABELS.includes(label)) return restart(ctx);
    if (MENU_LABELS.includes(label)) return [openApp(ctx, 'menuOpen', 'btnMenu', '')];
    if (ARIZA_LABELS.includes(label)) return [openApp(ctx, 'arizaOpen', 'btnAriza', 'ariza')];
  }
  if (ctx.mijoz.botStep === WELCOME_STEP_RU || ctx.mijoz.botStep === WELCOME_STEP_UZ) {
    return continueWelcomeEdit(ctx, message);
  }
  if (isRassilkaStep(ctx.mijoz.botStep) && (await isAdmin(ctx.deps.db, ctx.mijoz.telegramId))) {
    return continueRassilka(rassilkaCtx(ctx), message);
  }
  // TZ 9-b, until the AI-menejer (8-b) is connected: the message goes to the managers group and the
  // Mijoz gets the two buttons. Only text and voice are answered (an album is one update per photo).
  const forwarded = await toManagersGroup(ctx, message);
  if (message.kind !== 'text' && message.kind !== 'voice') return forwarded;
  return [fallbackReply(ctx, forwarded.length > 0), ...forwarded];
}

const RESTART_LABELS = LANGS.map((l) => texts(l).btnRestart);
const MENU_LABELS = LANGS.map((l) => texts(l).btnMenu);
const ARIZA_LABELS = LANGS.map((l) => texts(l).btnAriza);

/**
 * A bottom-keyboard tap answers with an inline button that opens the Mini App:
 * only inline (and menu) launches carry the signed initData the app logs in with.
 */
function openApp(ctx: Ctx, text: 'menuOpen' | 'arizaOpen', button: 'btnMenu' | 'btnAriza', startapp: string): BotAction {
  const t = texts(ctx.mijoz.lang);
  return { type: 'send', chatId: ctx.mijoz.telegramId, text: t[text], buttons: [[{ text: t[button], startapp }]] };
}

function fallbackReply(ctx: Ctx, forwarded: boolean): BotAction {
  const t = texts(ctx.mijoz.lang);
  return {
    type: 'send',
    chatId: ctx.mijoz.telegramId,
    text: forwarded ? t.fallbackForwarded : t.fallback,
    buttons: [[{ text: t.btnMenu, startapp: '' }], [{ text: t.btnAriza, startapp: 'ariza' }]],
  };
}

/** /restart: forget unfinished steps (and, later, the AI dialog); keep contact, language, Manba, Arizalar. */
async function restart(ctx: Ctx): Promise<BotAction[]> {
  await setBotStep(ctx.deps.db, ctx.mijoz.telegramId, null, null, ctx.now);
  if (!ctx.mijoz.langChosen || !ctx.mijoz.yashashShahri) return [askLang(ctx.mijoz)];
  const lang = ctx.mijoz.lang;
  return [
    { type: 'send', chatId: ctx.mijoz.telegramId, text: texts(lang).restarted, keyboard: mainKeyboard(lang) },
    ...(await welcome(ctx, lang)),
  ];
}

/** Header with who wrote + a copy of the message, to the managers group (if configured). */
async function toManagersGroup(ctx: Ctx, message: BotIncomingMessage): Promise<BotAction[]> {
  const groupId = await getSetting(ctx.deps.db, 'managersGroupId');
  if (!groupId) return [];
  const m = ctx.mijoz;
  const who = [m.name, m.username ? `@${m.username}` : null, `ID ${m.telegramId}`].filter(Boolean).join(' · ');
  const header =
    `💬 Mijoz xabari: ${who}\n` +
    `Til: ${m.lang.toUpperCase()}` +
    (m.yashashShahri ? ` · Yashaydi: ${YASHASH_NOMI[m.yashashShahri]}` : '') +
    ` · Manba: ${m.firstManba}` +
    (m.lastManba !== m.firstManba ? ` → ${m.lastManba}` : '');
  return [
    { type: 'send', chatId: groupId, text: header },
    { type: 'copy', chatId: groupId, fromChatId: m.telegramId, messageId: message.messageId },
  ];
}

const YASHASH_NOMI: Record<YashashShahri, string> = { toshkent: 'Toshkent', navoiy: 'Navoiy', boshqa: 'boshqa shahar' };

const WELCOME_STEP_RU = 'welcome_ru';
const WELCOME_STEP_UZ = 'welcome_uz';

async function beginWelcomeEdit(ctx: Ctx): Promise<BotAction[]> {
  await setBotStep(ctx.deps.db, ctx.mijoz.telegramId, WELCOME_STEP_RU, {}, ctx.now);
  return [{ type: 'send', chatId: ctx.mijoz.telegramId, text: texts(ctx.mijoz.lang).welcomeAskRu }];
}

async function continueWelcomeEdit(ctx: Ctx, message: BotIncomingMessage): Promise<BotAction[]> {
  const { db } = ctx.deps;
  const t = texts(ctx.mijoz.lang);
  const chatId = ctx.mijoz.telegramId;
  const text = message.text?.trim();
  if (!text) return [{ type: 'send', chatId, text: t.welcomeNeedText }];

  const media =
    (message.kind === 'photo' || message.kind === 'video') && message.fileId
      ? { kind: message.kind, fileId: message.fileId }
      : undefined;
  const part = media ? { text, media } : { text };

  if (ctx.mijoz.botStep === WELCOME_STEP_RU) {
    await setBotStep(db, chatId, WELCOME_STEP_UZ, { ru: part }, ctx.now);
    return [{ type: 'send', chatId, text: t.welcomeAskUz }];
  }

  const draft = ctx.mijoz.botStepData as { ru: WelcomeContent['ru'] };
  await setSetting(db, 'welcome', { ru: draft.ru, uz: part }, ctx.now);
  await setBotStep(db, chatId, null, null, ctx.now);
  return [{ type: 'send', chatId, text: t.welcomeSaved }, ...(await welcome(ctx, ctx.mijoz.lang))];
}

function rassilkaCtx(ctx: Ctx) {
  return { db: ctx.deps.db, mijoz: ctx.mijoz, now: ctx.now };
}

async function onCallback(ctx: Ctx, data: string, messageId?: number): Promise<BotAction[]> {
  if (data.startsWith('bc:')) {
    return (await isAdmin(ctx.deps.db, ctx.mijoz.telegramId)) ? onRassilkaCallback(rassilkaCtx(ctx), data) : [];
  }
  if (data === DOJIM_STOP_CALLBACK) {
    await toxtatDojim(ctx.deps.db, ctx.mijoz.telegramId, ctx.now);
    const t = texts(ctx.mijoz.lang);
    return [{ type: 'send', chatId: ctx.mijoz.telegramId, text: t.dojimStopped, buttons: [[{ text: t.btnMenu, startapp: '' }]] }];
  }
  const lang = /^lang:(\w+)$/.exec(data)?.[1] as Lang | undefined;
  if (lang && LANGS.includes(lang)) {
    await chooseLang(ctx.deps.db, ctx.mijoz.telegramId, lang, ctx.now);
    const t = texts(lang);
    return [
      // No «Til: …» confirmation: the prompt disappears and the next question follows.
      ...(messageId !== undefined ? [{ type: 'delete' as const, chatId: ctx.mijoz.telegramId, messageId }] : []),
      { type: 'menuButton', chatId: ctx.mijoz.telegramId, text: t.menuButton },
      // After the language: «Qayerda turasiz?» (once), then the welcome.
      ...(ctx.mijoz.yashashShahri ? await welcome(ctx, lang) : [askShahar(ctx.mijoz.telegramId, lang)]),
    ];
  }
  const shahar = /^shahar:(\w+)$/.exec(data)?.[1] as YashashShahri | undefined;
  if (shahar && YASHASH_SHAHARLARI.includes(shahar)) {
    await setYashashShahri(ctx.deps.db, ctx.mijoz.telegramId, shahar, ctx.now);
    if (shahar !== 'boshqa') await recordShaharQiziqish(ctx.deps.db, ctx.mijoz.telegramId, shahar, 'yashash', ctx.now);
    return welcome(ctx, ctx.mijoz.lang);
  }
  return [];
}

function askLang(mijoz: MijozRecord): BotAction {
  return {
    type: 'send',
    chatId: mijoz.telegramId,
    text: texts(mijoz.lang).chooseLang,
    buttons: [
      [
        { text: '🇷🇺 Русский', callbackData: 'lang:ru' },
        { text: "🇺🇿 O'zbekcha", callbackData: 'lang:uz' },
      ],
    ],
  };
}

/** «Qayerda turasiz?» with one button per answer. */
function askShahar(chatId: string, lang: Lang): BotAction {
  const t = texts(lang);
  return {
    type: 'send',
    chatId,
    text: t.askShahar,
    buttons: [
      [
        { text: t.shaharToshkent, callbackData: 'shahar:toshkent' },
        { text: t.shaharNavoiy, callbackData: 'shahar:navoiy' },
      ],
      [{ text: t.shaharBoshqa, callbackData: 'shahar:boshqa' }],
    ],
  };
}

/** The persistent bottom keyboard: «Menyuni ochish», «Ariza qoldirish» and restart (TZ 11-b). */
function mainKeyboard(lang: Lang): string[][] {
  const t = texts(lang);
  return [[t.btnMenu, t.btnAriza], [t.btnRestart]];
}

/** The welcome message (salomlashish) in `lang`, as set with /welcome. */
async function welcome(ctx: Ctx, lang: Lang, chatId = ctx.mijoz.telegramId): Promise<BotAction[]> {
  const t = texts(lang);
  const custom = (await getSetting(ctx.deps.db, 'welcome'))?.[lang];
  return [
    {
      type: 'send',
      chatId,
      text: custom?.text ?? t.defaultWelcome,
      ...(custom?.media ? { media: custom.media } : {}),
      buttons: [[{ text: t.btnMenu, startapp: '' }], [{ text: t.btnBooking, startapp: 'booking' }]],
    },
  ];
}
