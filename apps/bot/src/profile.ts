import type { Api } from 'grammy';

/**
 * Bot profile texts shown in Telegram (BotFather: About, Description, Commands).
 * Telegram limits: short description 120 chars, description 512 chars.
 * The default (no language_code) texts are Uzbek, the main audience.
 */
export const BOT_PROFILE = {
  uz: {
    shortDescription: "Toshkent va Navoiydagi turar-joy majmualari: planirovka, narxlar va ko'rishga yozilish.",
    description:
      "Yangi Hayot — Toshkent va Navoiyda turar-joy majmualarini quramiz. Bu bot orqali planirovkalar va narxlarni ko'rishingiz, uyni ko'rishga yozilishingiz yoki ariza qoldirishingiz mumkin. Savolingiz bo'lsa yozing — menejer javob beradi.",
    commands: [
      { command: 'start', description: 'Boshlash' },
      { command: 'restart', description: 'Qayta ishga tushirish' },
    ],
  },
  ru: {
    shortDescription: 'Жилые комплексы в Ташкенте и Навои: планировки, цены и запись на просмотр.',
    description:
      'Yangi Hayot — строим жилые комплексы в Ташкенте и Навои. Через бота можно посмотреть планировки и цены, записаться на просмотр или оставить заявку. Есть вопрос — напишите, менеджер ответит.',
    commands: [
      { command: 'start', description: 'Начать' },
      { command: 'restart', description: 'Перезапустить' },
    ],
  },
} as const;

/**
 * Sets the bot's About, Description and command list for Uzbek (default) and Russian.
 * Called once at start; a failure only logs, like the menu button. The bot name is
 * not set here: Telegram rate-limits setMyName hard, so change it once in BotFather.
 */
export async function setBotProfile(api: Api): Promise<void> {
  const targets = [
    { lang: undefined, p: BOT_PROFILE.uz },
    { lang: 'uz', p: BOT_PROFILE.uz },
    { lang: 'ru', p: BOT_PROFILE.ru },
  ] as const;
  for (const { lang, p } of targets) {
    const language_code = lang ? { language_code: lang } : {};
    try {
      await api.setMyShortDescription(p.shortDescription, language_code);
      await api.setMyDescription(p.description, language_code);
      await api.setMyCommands([...p.commands], language_code);
    } catch (err) {
      console.error(`setBotProfile failed (${lang ?? 'default'})`, err);
    }
  }
}
