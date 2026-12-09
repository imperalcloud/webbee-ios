import type {
  CloudByollmConfig,
  CloudByollmModel,
  CloudByollmModelsConfig,
  CloudByollmProviderId,
  CloudByollmUpdatePayload,
  FallbackMode,
  ReasoningEffort,
} from '../../types';

export type ProviderAvatarId = CloudByollmProviderId | 'local';

export interface ProviderMeta {
  id: ProviderAvatarId;
  label: string;
  shortLabel: string;
  monogram: string;
  accentBg: string;
  accentText: string;
  primary: boolean;
  recommended?: boolean;
  supportsOAuth?: boolean;
  isLocal?: boolean;
  requiresBaseUrl?: boolean;
  keyPrefixHint?: string;
  keyPlaceholder?: string;
  consoleUrl?: string;
  consoleLabelEn?: string;
  consoleLabelRu?: string;
  descriptionEn: string;
  descriptionRu: string;
}

export const PRIMARY_PROVIDERS: ProviderMeta[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    monogram: 'OR',
    accentBg: 'color-mix(in srgb, var(--imp-color-primary) 18%, transparent)',
    accentText: 'var(--imp-color-primary)',
    primary: true,
    recommended: true,
    supportsOAuth: true,
    keyPrefixHint: 'sk-or-v1-...',
    keyPlaceholder: 'sk-or-v1-...',
    consoleUrl: 'https://openrouter.ai/keys',
    consoleLabelEn: 'Open OpenRouter Keys',
    consoleLabelRu: 'Открыть ключи OpenRouter',
    descriptionEn: 'One account for 200+ compatible models with 1-click OAuth sign-in.',
    descriptionRu: 'Один аккаунт для 200+ совместимых моделей и подключение в 1 клик через OAuth.',
  },
  {
    id: 'anthropic',
    label: 'Claude',
    shortLabel: 'Claude',
    monogram: 'CL',
    accentBg: 'color-mix(in srgb, #d97757 18%, transparent)',
    accentText: '#d97757',
    primary: true,
    keyPrefixHint: 'sk-ant-...',
    keyPlaceholder: 'sk-ant-api03-...',
    consoleUrl: 'https://console.anthropic.com/settings/keys',
    consoleLabelEn: 'Open Anthropic Console',
    consoleLabelRu: 'Открыть Anthropic Console',
    descriptionEn: 'Direct Anthropic API key for Claude models.',
    descriptionRu: 'Прямой API-ключ Anthropic для моделей Claude.',
  },
  {
    id: 'openai',
    label: 'GPT',
    shortLabel: 'GPT',
    monogram: 'AI',
    accentBg: 'color-mix(in srgb, #10a37f 18%, transparent)',
    accentText: '#10a37f',
    primary: true,
    keyPrefixHint: 'sk-...',
    keyPlaceholder: 'sk-proj-...',
    consoleUrl: 'https://platform.openai.com/api-keys',
    consoleLabelEn: 'Open OpenAI API Keys',
    consoleLabelRu: 'Открыть OpenAI API Keys',
    descriptionEn: 'Direct OpenAI API key for GPT and reasoning models.',
    descriptionRu: 'Прямой API-ключ OpenAI для моделей GPT и reasoning.',
  },
  {
    id: 'google',
    label: 'Gemini',
    shortLabel: 'Gemini',
    monogram: 'GM',
    accentBg: 'color-mix(in srgb, #4285f4 18%, transparent)',
    accentText: '#4285f4',
    primary: true,
    keyPrefixHint: 'AIza...',
    keyPlaceholder: 'AIzaSy...',
    consoleUrl: 'https://aistudio.google.com/apikey',
    consoleLabelEn: 'Open Google AI Studio',
    consoleLabelRu: 'Открыть Google AI Studio',
    descriptionEn: 'Direct Google AI Studio key for Gemini models.',
    descriptionRu: 'Прямой ключ Google AI Studio для моделей Gemini.',
  },
  {
    id: 'groq',
    label: 'Groq',
    shortLabel: 'Groq',
    monogram: 'GQ',
    accentBg: 'color-mix(in srgb, #f55036 18%, transparent)',
    accentText: '#f55036',
    primary: true,
    keyPrefixHint: 'gsk_...',
    keyPlaceholder: 'gsk_...',
    consoleUrl: 'https://console.groq.com/keys',
    consoleLabelEn: 'Open Groq Console',
    consoleLabelRu: 'Открыть Groq Console',
    descriptionEn: 'Ultra-low-latency inference via Groq Cloud.',
    descriptionRu: 'Сверхбыстрый инференс через Groq Cloud.',
  },
  {
    id: 'local',
    label: 'Local',
    shortLabel: 'Local',
    monogram: 'LC',
    accentBg: 'color-mix(in srgb, var(--imp-color-success) 18%, transparent)',
    accentText: 'var(--imp-color-success)',
    primary: true,
    isLocal: true,
    descriptionEn: 'Run Ollama or LM Studio on this machine with zero cloud key storage.',
    descriptionRu: 'Запуск Ollama или LM Studio локально на этом компьютере без облачных ключей.',
  },
];

export const SECONDARY_PROVIDERS: ProviderMeta[] = [
  {
    id: 'qwen',
    label: 'Qwen',
    shortLabel: 'Qwen',
    monogram: 'QW',
    accentBg: 'color-mix(in srgb, #6366f1 18%, transparent)',
    accentText: '#6366f1',
    primary: false,
    keyPrefixHint: 'sk-...',
    keyPlaceholder: 'sk-...',
    consoleUrl: 'https://dashscope.console.aliyun.com/apiKey',
    consoleLabelEn: 'Open Qwen DashScope Keys',
    consoleLabelRu: 'Открыть ключи Qwen DashScope',
    descriptionEn: 'Alibaba Cloud DashScope API key for Qwen models.',
    descriptionRu: 'Ключ Alibaba Cloud DashScope для моделей Qwen.',
  },
  {
    id: 'kimi',
    label: 'Kimi',
    shortLabel: 'Kimi',
    monogram: 'KM',
    accentBg: 'color-mix(in srgb, #0ea5e9 18%, transparent)',
    accentText: '#0ea5e9',
    primary: false,
    keyPrefixHint: 'sk-...',
    keyPlaceholder: 'sk-...',
    consoleUrl: 'https://platform.moonshot.ai/console/api-keys',
    consoleLabelEn: 'Open Moonshot Console',
    consoleLabelRu: 'Открыть Moonshot Console',
    descriptionEn: 'Moonshot AI API key for Kimi models.',
    descriptionRu: 'API-ключ Moonshot AI для моделей Kimi.',
  },
  {
    id: 'zhipu',
    label: 'Zhipu',
    shortLabel: 'Zhipu',
    monogram: 'ZP',
    accentBg: 'color-mix(in srgb, #8b5cf6 18%, transparent)',
    accentText: '#8b5cf6',
    primary: false,
    keyPrefixHint: 'API key',
    keyPlaceholder: 'Paste Zhipu API key...',
    consoleUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    consoleLabelEn: 'Open Zhipu Console',
    consoleLabelRu: 'Открыть Zhipu Console',
    descriptionEn: 'Zhipu AI API key for GLM models.',
    descriptionRu: 'API-ключ Zhipu AI для моделей GLM.',
  },
  {
    id: 'openai_compatible',
    label: 'Custom HTTPS',
    shortLabel: 'Custom',
    monogram: 'CU',
    accentBg: 'color-mix(in srgb, var(--imp-color-text-muted) 18%, transparent)',
    accentText: 'var(--imp-color-text-secondary)',
    primary: false,
    requiresBaseUrl: true,
    keyPlaceholder: 'Optional API key (sk-...)',
    descriptionEn: 'Any public HTTPS OpenAI-compatible API endpoint.',
    descriptionRu: 'Любой публичный HTTPS-эндпоинт, совместимый с OpenAI API.',
  },
];

export const ALL_PROVIDERS: ProviderMeta[] = [...PRIMARY_PROVIDERS, ...SECONDARY_PROVIDERS];

export function getProviderMeta(id: string): ProviderMeta | undefined {
  return ALL_PROVIDERS.find((p) => p.id === id);
}

export const EMPTY_CLOUD_CONFIG: CloudByollmConfig = {
  enabled: false,
  fallback_mode: 'platform',
  providers: {},
  models: {
    main_model: { provider: '', model: '', reasoning_effort: 'auto' },
    fast_model: { provider: '', model: '', reasoning_effort: 'off' },
    reasoning_model: { provider: '', model: '', reasoning_effort: 'high' },
    answer_checker: {
      mode: 'platform',
      provider: '',
      model: '',
      reasoning_effort: 'auto',
      verified_structured_output: false,
    },
  },
};

export function defaultCloudByollmConfig(): CloudByollmConfig {
  return {
    enabled: false,
    fallback_mode: 'platform',
    providers: {},
    models: {
      main_model: { provider: '', model: '', reasoning_effort: 'auto' },
      fast_model: { provider: '', model: '', reasoning_effort: 'off' },
      reasoning_model: { provider: '', model: '', reasoning_effort: 'high' },
      answer_checker: {
        mode: 'platform',
        provider: '',
        model: '',
        reasoning_effort: 'auto',
        verified_structured_output: false,
      },
    },
  };
}

/**
 * Safely normalize a raw `/v1/me/llm` payload from the gateway.
 * The server returns `null` for unset optional slots (`fast_model`, `reasoning_model`)
 * and may omit nested keys on fresh accounts; normalizing once prevents UI crashes.
 */
export function normalizeCloudByollmConfig(
  raw?: Partial<CloudByollmConfig> | Record<string, unknown> | null
): CloudByollmConfig {
  const base = defaultCloudByollmConfig();
  if (!raw || typeof raw !== 'object') return base;
  type RawModels = {
    main_model?: Partial<CloudByollmModelsConfig['main_model']> | null;
    fast_model?: Partial<CloudByollmModelsConfig['fast_model']> | null;
    reasoning_model?: Partial<CloudByollmModelsConfig['reasoning_model']> | null;
    answer_checker?: Partial<CloudByollmModelsConfig['answer_checker']> | null;
  };
  const r = raw as Omit<Partial<CloudByollmConfig>, 'models'> & {
    models?: RawModels | null;
  };

  const fallbackMode: FallbackMode = r.fallback_mode === 'error' ? 'error' : 'platform';
  const rawModels: RawModels =
    r.models && typeof r.models === 'object' ? r.models : {};

  return {
    enabled: Boolean(r.enabled),
    fallback_mode: fallbackMode,
    providers: r.providers && typeof r.providers === 'object' ? { ...r.providers } : {},
    models: {
      main_model: {
        ...base.models.main_model,
        ...(rawModels.main_model && typeof rawModels.main_model === 'object'
          ? rawModels.main_model
          : {}),
      },
      fast_model: {
        ...base.models.fast_model,
        ...(rawModels.fast_model && typeof rawModels.fast_model === 'object'
          ? rawModels.fast_model
          : {}),
      },
      reasoning_model: {
        ...base.models.reasoning_model,
        ...(rawModels.reasoning_model && typeof rawModels.reasoning_model === 'object'
          ? rawModels.reasoning_model
          : {}),
      },
      answer_checker: {
        ...base.models.answer_checker,
        ...(rawModels.answer_checker && typeof rawModels.answer_checker === 'object'
          ? rawModels.answer_checker
          : {}),
      },
    },
    updated_at: r.updated_at ?? null,
  };
}

/**
 * Build a clean `models` payload for `PUT /v1/me/llm`:
 * unset optional slots send `{ provider: '', model: '', reasoning_effort: 'auto' }`
 * (the gateway skips `null` as "keep existing", so explicit empty strings are required to clear a slot),
 * and platform answer_checker sends only `{ mode: 'platform' }`.
 */
export function buildCloudByollmModelsPayload(
  models: CloudByollmModelsConfig
): NonNullable<CloudByollmUpdatePayload['models']> {
  const payload: NonNullable<CloudByollmUpdatePayload['models']> = {
    fast_model:
      models.fast_model?.provider && models.fast_model?.model
        ? {
            provider: models.fast_model.provider,
            model: models.fast_model.model,
            reasoning_effort: models.fast_model.reasoning_effort || 'off',
          }
        : {
            provider: '',
            model: '',
            reasoning_effort: 'auto',
          },
    reasoning_model:
      models.reasoning_model?.provider && models.reasoning_model?.model
        ? {
            provider: models.reasoning_model.provider,
            model: models.reasoning_model.model,
            reasoning_effort: models.reasoning_model.reasoning_effort || 'high',
          }
        : {
            provider: '',
            model: '',
            reasoning_effort: 'auto',
          },
    answer_checker:
      models.answer_checker?.mode === 'custom'
        ? {
            mode: 'custom',
            provider: models.answer_checker.provider || '',
            model: models.answer_checker.model || '',
            reasoning_effort: models.answer_checker.reasoning_effort || 'auto',
          }
        : { mode: 'platform' },
  };

  if (models.main_model?.provider && models.main_model?.model) {
    payload.main_model = {
      provider: models.main_model.provider,
      model: models.main_model.model,
      reasoning_effort: models.main_model.reasoning_effort || 'auto',
    };
  }

  return payload;
}

export interface ClientKeyValidation {
  valid: boolean;
  warning?: string;
  error?: string;
}

export interface KeyFormatValidationResult {
  ok: boolean;
  cleaned: string;
  message?: string;
  hint?: string;
}

function resolveIsRu(localeOrIsRu: 'en' | 'ru' | boolean): boolean {
  return typeof localeOrIsRu === 'boolean' ? localeOrIsRu : localeOrIsRu === 'ru';
}

export function sanitizeCandidateKey(raw: string): string {
  let clean = raw.trim();
  if (/^bearer\s+/i.test(clean)) {
    clean = clean.replace(/^bearer\s+/i, '').trim();
  }
  return clean;
}

export function validateKeyFormat(
  provider: CloudByollmProviderId,
  rawKey: string,
  localeOrIsRu: 'en' | 'ru' | boolean = false
): KeyFormatValidationResult {
  const isRu = resolveIsRu(localeOrIsRu);
  const key = sanitizeCandidateKey(rawKey);
  if (!key) {
    if (provider === 'openai_compatible') return { ok: true, cleaned: '' };
    return {
      ok: false,
      cleaned: '',
      message: isRu ? 'Введите API-ключ провайдера.' : 'Enter an API key for this provider.',
    };
  }
  if (/\s/.test(key)) {
    return {
      ok: false,
      cleaned: key,
      message: isRu
        ? 'Ключ содержит пробелы или переносы строк.'
        : 'API key contains whitespace or line breaks.',
      hint: isRu
        ? 'Скопируйте ключ целиком без лишних пробелов.'
        : 'Check that you copied the full key without spaces or newlines.',
    };
  }

  switch (provider) {
    case 'openrouter':
      if (!key.startsWith('sk-or-') || key.length < 32) {
        return {
          ok: false,
          cleaned: key,
          message: isRu
            ? 'Это не похоже на корректный API-ключ OpenRouter.'
            : "This doesn't look like a valid OpenRouter API key.",
          hint: isRu
            ? 'Ключ OpenRouter начинается с sk-or-v1-... (минимум 32 символа).'
            : 'Check that you copied the full key (expected sk-or-v1-...).',
        };
      }
      return { ok: true, cleaned: key };
    case 'anthropic':
      if (!key.startsWith('sk-ant-') || key.length < 40) {
        return {
          ok: false,
          cleaned: key,
          message: isRu
            ? 'Это не похоже на корректный API-ключ Anthropic.'
            : "This doesn't look like a valid Anthropic API key.",
          hint: isRu
            ? 'Ключ Anthropic начинается с sk-ant-... (минимум 40 символов).'
            : 'Check that you copied the full key (expected sk-ant-...).',
        };
      }
      return { ok: true, cleaned: key };
    case 'openai':
      if (!key.startsWith('sk-') || key.length < 32) {
        return {
          ok: false,
          cleaned: key,
          message: isRu
            ? 'Это не похоже на корректный API-ключ OpenAI.'
            : "This doesn't look like a valid OpenAI API key.",
          hint: isRu
            ? 'Ключ OpenAI начинается с sk-... (минимум 32 символа).'
            : 'Check that you copied the full key (expected sk-...).',
        };
      }
      return { ok: true, cleaned: key };
    case 'google':
      if (!key.startsWith('AIza') || key.length < 30) {
        return {
          ok: false,
          cleaned: key,
          message: isRu
            ? 'Это не похоже на корректный API-ключ Google AI Studio.'
            : "This doesn't look like a valid Google AI Studio API key.",
          hint: isRu
            ? 'Ключ Google AI Studio начинается с AIza... (минимум 30 символов).'
            : 'Check that you copied the full key (expected AIza...).',
        };
      }
      return { ok: true, cleaned: key };
    case 'groq':
      if (!key.startsWith('gsk_') || key.length < 32) {
        return {
          ok: false,
          cleaned: key,
          message: isRu
            ? 'Это не похоже на корректный API-ключ Groq.'
            : "This doesn't look like a valid Groq API key.",
          hint: isRu
            ? 'Ключ Groq начинается с gsk_... (минимум 32 символа).'
            : 'Check that you copied the full key (expected gsk_...).',
        };
      }
      return { ok: true, cleaned: key };
    default:
      if (provider !== 'openai_compatible' && key.length < 16) {
        return {
          ok: false,
          cleaned: key,
          message: isRu
            ? 'Ключ выглядит слишком коротким.'
            : 'This API key looks too short.',
          hint: isRu
            ? 'Проверьте, что скопировали ключ целиком.'
            : 'Check that you copied the full key.',
        };
      }
      return { ok: true, cleaned: key };
  }
}

export function validateClientKeyFormat(
  provider: CloudByollmProviderId,
  rawKey: string,
  locale: 'en' | 'ru'
): ClientKeyValidation {
  const res = validateKeyFormat(provider, rawKey, locale);
  if (res.ok) return { valid: true };
  return { valid: false, error: res.message, warning: res.hint };
}

export function validateCustomEndpointUrl(
  url: string,
  localeOrIsRu: 'en' | 'ru' | boolean = false
): string | null {
  return validateCustomHttpsUrl(url, resolveIsRu(localeOrIsRu) ? 'ru' : 'en');
}

export function validateCustomHttpsUrl(url: string, locale: 'en' | 'ru'): string | null {
  const isRu = locale === 'ru';
  const trimmed = url.trim();
  if (!trimmed) {
    return isRu ? 'Укажите публичный https:// URL эндпоинта.' : 'Enter a public https:// endpoint URL.';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return isRu
        ? 'Кастомный облачный эндпоинт должен использовать https://. Для Ollama/LM Studio выберите локальный режим.'
        : 'Custom cloud endpoints must use https://. For Ollama or LM Studio, switch to Local mode.';
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.')
    ) {
      return isRu
        ? 'Локальные и приватные адреса заблокированы в облачном режиме. Используйте Local mode на этой машине.'
        : 'Local and private addresses are blocked in Cloud mode. Use Local mode for this machine.';
    }
    return null;
  } catch {
    return isRu ? 'Некорректный формат URL.' : 'Invalid URL format.';
  }
}

export function formatContextTokens(tokens?: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  return `${Math.round(tokens / 1000)}k`;
}

export function formatModelPrice(model: CloudByollmModel): string {
  const p = model.pricing_per_1m;
  if (!p) return '';
  const prompt = p.prompt ?? p.prompt_per_1m;
  const completion = p.completion ?? p.completion_per_1m;
  if (prompt == null || completion == null) return '';
  if (prompt === 0 && completion === 0) return 'Free';
  const fmt = (v: number) => (v < 0.1 ? v.toFixed(3) : v < 1 ? v.toFixed(2) : v.toFixed(1));
  return `$${fmt(prompt)}/$${fmt(completion)} /1M`;
}

export const REASONING_EFFORT_OPTIONS: Array<{
  value: ReasoningEffort;
  labelEn: string;
  labelRu: string;
}> = [
  { value: 'auto', labelEn: 'Auto', labelRu: 'Авто' },
  { value: 'off', labelEn: 'Off', labelRu: 'Выкл' },
  { value: 'low', labelEn: 'Low', labelRu: 'Низкий' },
  { value: 'medium', labelEn: 'Medium', labelRu: 'Средний' },
  { value: 'high', labelEn: 'High', labelRu: 'Высокий' },
];
