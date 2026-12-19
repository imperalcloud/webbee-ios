import { setTextSource } from '@imperal/ui-kit/work';

/**
 * Unified JSON locale loader (1:1 parity with Webbee Desktop):
 * every `src/locales/*.json` file is auto-discovered at build time.
 * Adding a new `<code >.json` file immediately registers a new language.
 */
interface LocaleFile {
  _meta: { code: string; name: string };
  [key: string]: unknown;
}

export const FALLBACK_LOCALE = 'en';

const files = import.meta.glob<{ default: LocaleFile }>('../../locales/*.json', { eager: true });

const MESSAGES: Record<string, Record<string, string>> = {};
const NAMES: Record<string, string> = {};
for (const mod of Object.values(files)) {
  const file = mod.default;
  const code = file?._meta?.code;
  if (!code) continue;
  NAMES[code] = file._meta.name || code;
  const messages: Record<string, string> = {};
  for (const [key, value] of Object.entries(file)) {
    if (key !== '_meta' && typeof value === 'string') messages[key] = value;
  }
  MESSAGES[code] = messages;
}

/** Languages that have a JSON file in src/locales: English first, the rest sorted by name. */
export const LOCALES: { code: string; name: string }[] = Object.keys(MESSAGES)
  .map((code) => ({ code, name: NAMES[code] }))
  .sort((a, b) =>
    a.code === FALLBACK_LOCALE ? -1 : b.code === FALLBACK_LOCALE ? 1 : a.name.localeCompare(b.name)
  );

export function hasLocale(code: string): boolean {
  return code in MESSAGES;
}

export function hasText(locale: string, key: string): boolean {
  return typeof MESSAGES[locale]?.[key] === 'string';
}

export function keysWithPrefix(prefix: string): string[] {
  return Object.keys(MESSAGES[FALLBACK_LOCALE] ?? {}).filter((k) => k.startsWith(prefix));
}

export function resolveLocaleCode(setting?: string | null): string {
  if (setting && setting !== 'auto' && hasLocale(setting)) return setting;
  const wanted =
    typeof navigator !== 'undefined' ? [...(navigator.languages ?? []), navigator.language] : [];
  for (const tag of wanted) {
    if (!tag) continue;
    const lower = tag.toLowerCase();
    const exact = Object.keys(MESSAGES).find((c) => c.toLowerCase() === lower);
    if (exact) return exact;
    const base = Object.keys(MESSAGES).find((c) => c.toLowerCase() === lower.split('-')[0]);
    if (base) return base;
  }
  return FALLBACK_LOCALE;
}

export type TxParams = Record<string, string | number | null | undefined>;

export function translate(
  locale: string,
  key: string,
  params?: TxParams,
  fallback?: string
): string {
  const text = MESSAGES[locale]?.[key] ?? MESSAGES[FALLBACK_LOCALE]?.[key] ?? fallback ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name] ?? '') : whole
  );
}

let current = FALLBACK_LOCALE;

export function setCurrentLocale(code: string): void {
  current = hasLocale(code) ? code : FALLBACK_LOCALE;
}

export function currentLocale(): string {
  return current;
}

export function txOr(key: string, fallback: string): string {
  return translate(current, key, undefined, fallback);
}

export function translateCount(
  locale: string,
  key: string,
  count: number,
  params?: TxParams
): string {
  let form = 'other';
  try {
    form = new Intl.PluralRules(locale).select(count);
  } catch {
    form = 'other';
  }
  const all = { count, ...params };
  for (const k of [`${key}.${form}`, `${key}.other`]) {
    if (hasText(locale, k)) return translate(locale, k, all);
  }
  let enForm = 'other';
  try {
    enForm = new Intl.PluralRules(FALLBACK_LOCALE).select(count);
  } catch {
    enForm = 'other';
  }
  return translate(
    FALLBACK_LOCALE,
    hasText(FALLBACK_LOCALE, `${key}.${enForm}`) ? `${key}.${enForm}` : `${key}.other`,
    all
  );
}

export function txCount(key: string, count: number, params?: TxParams): string {
  return translateCount(current, key, count, params);
}

export function tx(key: string, params?: TxParams): string {
  return translate(current, key, params);
}

export function textGroup<T = Record<string, unknown>>(locale: string, prefix: string): T {
  const out: Record<string, unknown> = {};
  for (const full of keysWithPrefix(prefix)) {
    const path = full.slice(prefix.length).split('.');
    let node = out;
    for (const part of path.slice(0, -1)) {
      node = (node[part] ??= {}) as Record<string, unknown>;
    }
    node[path[path.length - 1]] = translate(locale, full);
  }
  return out as T;
}

// Wire @imperal/ui-kit shell & work text source to the same JSON locale files
setTextSource({
  get locale() {
    return currentLocale();
  },
  t: tx,
  tCount: (key, count, params) => {
    const got = txCount(key, count, params);
    return got.startsWith(`${key}.`) ? key : got;
  },
});
