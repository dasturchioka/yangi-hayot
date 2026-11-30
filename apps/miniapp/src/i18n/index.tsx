import type { Lang } from '@yh/shared';
import { createContext, useContext, type ReactNode } from 'react';
import { ru, type Dictionary, type MessageKey } from './ru';
import { uz } from './uz';

const dictionaries: Record<Lang, Dictionary> = { ru, uz };

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** Looks up `key` in the language's dictionary and fills `{param}` placeholders. */
export function translate(lang: Lang, key: MessageKey, params?: Record<string, string | number>): string {
  const template = dictionaries[lang][key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
}

const LangContext = createContext<Lang>('uz');
const SetLangContext = createContext<(lang: Lang) => void>(() => {});

export function I18nProvider({
  lang,
  onLang = () => {},
  children,
}: {
  lang: Lang;
  /** Switches the language (Profil → «Til»). */
  onLang?: (lang: Lang) => void;
  children: ReactNode;
}) {
  return (
    <SetLangContext.Provider value={onLang}>
      <LangContext.Provider value={lang}>{children}</LangContext.Provider>
    </SetLangContext.Provider>
  );
}

/** Switches the Mini App to another language and remembers it for the Mijoz. */
export function useSetLang(): (lang: Lang) => void {
  return useContext(SetLangContext);
}

/** One function per language, so `t` is stable across renders and safe in effect deps. */
const translators: Record<Lang, Translate> = {
  ru: (key, params) => translate('ru', key, params),
  uz: (key, params) => translate('uz', key, params),
};

/** `const t = useT(); t('greeting.hello', { name })` */
export function useT(): Translate {
  return translators[useContext(LangContext)];
}

export function useLang(): Lang {
  return useContext(LangContext);
}

export type { MessageKey };
