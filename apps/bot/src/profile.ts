import type { Api } from 'grammy';

/**
 * Bot profile texts shown in Telegram (BotFather: About, Description, Commands).
 * Telegram limits: short description 120 chars, description 512 chars.
 * Uzbek for everyone: no language_code, so Russian-language clients see it too.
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
} as const;

/** Language overrides set by an earlier version; cleared so everyone sees the default texts. */
const OLD_OVERRIDES = ['uz', 'ru'] as const;

/**
 * Sets the bot's About, Description and command list for everyone, in Uzbek, and
 * clears the per-language overrides an earlier version set (an empty text removes
 * an override). Called once at start; a failure only logs, like the menu button.
 * The bot name is not set here: Telegram rate-limits setMyName hard, so change it
 * once in BotFather.
 */
export async function setBotProfile(api: Api): Promise<void> {
  const p = BOT_PROFILE.uz;
  const steps: Array<[string, () => Promise<unknown>]> = [
    ['short', () => api.setMyShortDescription(p.shortDescription)],
    ['description', () => api.setMyDescription(p.description)],
    ['commands', () => api.setMyCommands([...p.commands])],
    ...OLD_OVERRIDES.flatMap((language_code): Array<[string, () => Promise<unknown>]> => [
      [`short:${language_code}`, () => api.setMyShortDescription('', { language_code })],
      [`description:${language_code}`, () => api.setMyDescription('', { language_code })],
      [`commands:${language_code}`, () => api.deleteMyCommands({ language_code })],
    ]),
  ];
  for (const [name, run] of steps) {
    try {
      await run();
    } catch (err) {
      console.error(`setBotProfile ${name} failed`, err);
    }
  }
}
