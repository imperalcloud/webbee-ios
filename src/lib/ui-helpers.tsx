import React, { createContext, useContext, useMemo } from 'react';
import type { LanguageMode } from '../types';
import {
  FALLBACK_LOCALE,
  resolveLocaleCode,
  setCurrentLocale,
  translate,
  type TxParams,
} from './i18n';
import type { ResolvedLocale } from '@imperal/ui-kit/work';

export type { ResolvedLocale };
export {
  UiMarkdown,
  UiAlert,
  UiEmpty,
  UiBadge,
  isPreviewRuntime,
  formatUnixRelative,
  formatIsoShort,
  formatMessageTime,
  formatIsoExact,
} from '@imperal/ui-kit/work';

export function resolveLocale(lang?: LanguageMode | string): ResolvedLocale {
  return resolveLocaleCode(lang);
}

interface I18nContextValue {
  locale: ResolvedLocale;
  t: (key: string, fallbackOrParams?: string | TxParams) => string;
}

const tFor = (locale: string) => (key: string, fallbackOrParams?: string | TxParams) =>
  typeof fallbackOrParams === 'string'
    ? translate(locale, key, undefined, fallbackOrParams)
    : translate(locale, key, fallbackOrParams);

const I18nContext = createContext<I18nContextValue>({
  locale: FALLBACK_LOCALE,
  t: tFor(FALLBACK_LOCALE),
});

export const I18nProvider: React.FC<{
  language: LanguageMode | string;
  children: React.ReactNode;
}> = ({ language, children }) => {
  const locale = resolveLocale(language);
  setCurrentLocale(locale);
  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      t: tFor(locale),
    }),
    [locale]
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
