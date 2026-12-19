import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiRequestError } from '../api';
import { invokeCommand } from '../bridge';
import {
  ALL_PROVIDERS,
  PRIMARY_PROVIDERS,
  buildCloudByollmModelsPayload,
  defaultCloudByollmConfig,
  formatContextTokens,
  formatModelPrice,
  normalizeCloudByollmConfig,
  sanitizeCandidateKey,
  validateCustomEndpointUrl,
  validateKeyFormat,
} from '@imperal/ui-kit/work';

describe('Desktop BYOLLM v3 — API client, validation & dual-run contracts', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    api.setBaseUrl('https://auth.imperal.io');
    api.setToken('test-user-jwt');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('defaults fallback_mode and answer_checker to platform', () => {
    const cfg = defaultCloudByollmConfig();
    expect(cfg.enabled).toBe(false);
    expect(cfg.fallback_mode).toBe('platform');
    expect(cfg.models.answer_checker.mode).toBe('platform');
    expect(cfg.models.answer_checker.verified_structured_output).toBe(false);
    expect(PRIMARY_PROVIDERS.map((p) => p.id)).toEqual([
      'openrouter',
      'anthropic',
      'openai',
      'google',
      'groq',
    ]);
    expect(ALL_PROVIDERS.some((p) => p.id === 'openai_compatible')).toBe(true);
  });

  it('validates Stage 1 API key formats and strips accidental Bearer prefix', () => {
    // Canonical @imperal/ui-kit/work rule (owner 12-13): no hardcoded prefix regexes
    // so new provider key formats (e.g. Google AQ.*) work; reject empty, whitespace, or <8 chars.
    expect(validateKeyFormat('openrouter', 'sk-or-v1-' + 'a'.repeat(40)).ok).toBe(true);
    expect(validateKeyFormat('openrouter', 'Bearer sk-or-v1-' + 'a'.repeat(40)).ok).toBe(true);
    expect(validateKeyFormat('openrouter', '').ok).toBe(false);
    expect(validateKeyFormat('openrouter', 'short').ok).toBe(false);
    expect(validateKeyFormat('openrouter', 'sk-or-v1-abc def').ok).toBe(false);

    expect(validateKeyFormat('anthropic', 'sk-ant-api03-' + 'x'.repeat(40)).ok).toBe(true);
    expect(validateKeyFormat('anthropic', '1234567').ok).toBe(false);

    expect(validateKeyFormat('groq', 'gsk_' + 'z'.repeat(40)).ok).toBe(true);
    expect(validateKeyFormat('groq', 'bad key with spaces').ok).toBe(false);

    expect(validateKeyFormat('google', 'AIzaSy' + 'A'.repeat(30)).ok).toBe(true);
    expect(validateKeyFormat('google', 'AQ.' + 'B'.repeat(30)).ok).toBe(true);
    expect(validateKeyFormat('google', 'short').ok).toBe(false);
  });

  it('blocks non-HTTPS and local/private URLs for cloud custom endpoints', () => {
    expect(validateCustomEndpointUrl('https://llm.example.com/v1')).toBeNull();
    expect(validateCustomEndpointUrl('http://llm.example.com/v1')).not.toBeNull();
    expect(validateCustomEndpointUrl('https://127.0.0.1/v1')).not.toBeNull();
    expect(validateCustomEndpointUrl('https://localhost/v1')).not.toBeNull();
    expect(validateCustomEndpointUrl('https://10.0.0.1/v1')).not.toBeNull();
    expect(validateCustomEndpointUrl('https://169.254.169.254/latest')).not.toBeNull();
    expect(validateCustomEndpointUrl('https://192.168.1.5/v1')).not.toBeNull();
  });

  it('formats context tokens and model pricing cleanly', () => {
    expect(formatContextTokens(200000)).toBe('200k');
    expect(formatContextTokens(1000000)).toBe('1M');
    expect(formatContextTokens(0)).toBe('');
    expect(
      formatModelPrice({
        id: 'm1',
        name: 'M1',
        provider: 'openrouter',
        context_length: 128000,
        capabilities: { tools: true, structured_output: true, reasoning: false, vision: false },
        pricing_per_1m: { prompt: 3, completion: 15 },
      })
    ).toBe('$3.0/$15.0 /1M');
    expect(
      formatModelPrice({
        id: 'm2',
        name: 'M2',
        provider: 'openrouter',
        context_length: 128000,
        capabilities: { tools: true, structured_output: true, reasoning: false, vision: false },
        pricing_per_1m: { prompt: 0, completion: 0 },
      })
    ).toBe('Free');
  });

  it('calls /v1/me/llm* gateway routes with Bearer auth and parses structured errors', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      expect(auth).toBe('Bearer test-user-jwt');

      if (url.endsWith('/v1/me/llm') && method === 'GET') {
        return new Response(
          JSON.stringify({
            enabled: true,
            fallback_mode: 'platform',
            providers: {
              openrouter: {
                has_key: true,
                key_hint: 'sk-or-v1-...a9f2',
                auth_mode: 'oauth_pkce',
                base_url: '',
                models_count: 250,
              },
            },
            models: defaultCloudByollmConfig().models,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/v1/me/llm/models') && method === 'GET') {
        expect(url).toContain('refresh=1');
        return new Response(
          JSON.stringify({
            models: [
              {
                id: 'anthropic/claude-sonnet-4',
                name: 'Claude Sonnet 4',
                provider: 'openrouter',
                context_length: 200000,
                capabilities: {
                  tools: true,
                  structured_output: true,
                  reasoning: true,
                  vision: true,
                },
              },
            ],
            count: 1,
            slot: '',
            errors: {},
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/v1/me/llm') && method === 'PUT') {
        return new Response(
          JSON.stringify({
            detail: {
              error_code: 'structured_output_unsupported',
              message: 'Model does not support strict structured output.',
              hint: 'Platform Answer checker will stay active to protect response accuracy.',
            },
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/v1/me/llm/oauth/openrouter/start') && method === 'POST') {
        return new Response(
          JSON.stringify({
            auth_url: 'https://openrouter.ai/auth?callback_url=http%3A%2F%2F127.0.0.1%3A43210%2Foauth%2Fopenrouter',
            state: 'st_123',
            expires_in: 600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/v1/me/llm/oauth/openrouter/exchange') && method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            connected: true,
            provider: 'openrouter',
            auth_mode: 'oauth_pkce',
            key_hint: 'sk-or-v1-...9999',
            models_count: 1,
            models: [],
            config: defaultCloudByollmConfig(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/v1/me/llm/keys/openrouter') && method === 'DELETE') {
        return new Response(
          JSON.stringify({
            ok: true,
            provider: 'openrouter',
            config: defaultCloudByollmConfig(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ detail: 'not found' }), { status: 404 });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const cfg = await api.getMyLlmConfig();
    expect(cfg.enabled).toBe(true);
    expect(cfg.providers.openrouter?.has_key).toBe(true);
    expect(cfg.providers.openrouter?.key_hint).toBe('sk-or-v1-...a9f2');

    const catalog = await api.listMyLlmModels({ refresh: true });
    expect(catalog.count).toBe(1);
    expect(catalog.models[0].capabilities.structured_output).toBe(true);

    await expect(
      api.updateMyLlmConfig({
        models: {
          answer_checker: {
            mode: 'custom',
            provider: 'openrouter',
            model: 'legacy/no-struct',
            reasoning_effort: 'off',
          },
        },
      })
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiRequestError &&
        err.status === 422 &&
        err.errorCode === 'structured_output_unsupported' &&
        Boolean(err.hint && err.hint.includes('Answer checker'))
      );
    });

    const started = await api.startOpenRouterOAuth('http://127.0.0.1:43210/oauth/openrouter');
    expect(started.state).toBe('st_123');
    expect(started.authorize_url).toBe(
      'https://openrouter.ai/auth?callback_url=http%3A%2F%2F127.0.0.1%3A43210%2Foauth%2Fopenrouter'
    );
    const exchanged = await api.exchangeOpenRouterOAuth('code_abc', 'st_123');
    expect(exchanged.ok).toBe(true);
    expect(exchanged.key_hint).toBe('sk-or-v1-...9999');

    const del = await api.deleteMyLlmProviderKey('openrouter');
    expect(del.ok).toBe(true);
  });

  it('normalizes live gateway payloads with null model slots and builds clean PUT payloads', () => {
    const normalized = normalizeCloudByollmConfig({
      enabled: false,
      fallback_mode: 'platform',
      providers: {
        openai_compatible: {
          has_key: true,
          key_hint: 'sk-or-v1-...016f',
          auth_mode: 'api_key',
          base_url: 'https://openrouter.ai/api/v1',
          verified_at: null,
          models_count: 0,
        },
      },
      models: {
        main_model: {
          provider: 'openai_compatible',
          model: 'google/gemini-3.8-flash:exacto',
          reasoning_effort: 'auto',
        },
        fast_model: null,
        reasoning_model: null,
        answer_checker: { mode: 'platform' },
      },
    });

    expect(normalized.fallback_mode).toBe('platform');
    expect(normalized.models.main_model.provider).toBe('openai_compatible');
    expect(normalized.models.fast_model.provider).toBe('');
    expect(normalized.models.reasoning_model.model).toBe('');
    expect(normalized.models.answer_checker.mode).toBe('platform');
    expect(normalized.models.answer_checker.verified_structured_output).toBe(false);

    const payload = buildCloudByollmModelsPayload(normalized.models);
    expect(payload).toEqual({
      main_model: {
        provider: 'openai_compatible',
        model: 'google/gemini-3.8-flash:exacto',
        reasoning_effort: 'auto',
      },
      fast_model: {
        provider: '',
        model: '',
        reasoning_effort: 'auto',
      },
      reasoning_model: {
        provider: '',
        model: '',
        reasoning_effort: 'auto',
      },
      answer_checker: { mode: 'platform' },
    });

    expect(sanitizeCandidateKey('  Bearer sk-or-v1-abc123  ')).toBe('sk-or-v1-abc123');
    expect(normalizeCloudByollmConfig({ fallback_mode: 'error' }).fallback_mode).toBe('error');
    expect(normalizeCloudByollmConfig({ fallback_mode: 'unexpected' }).fallback_mode).toBe('platform');
  });

  it('provides clean dual-run bridge fallbacks for new Tauri commands in non-Tauri env', async () => {
    const probes = await invokeCommand<Array<{ id: string; ok: boolean; endpoint: string }>>(
      'detect_local_llm_servers'
    );
    expect(Array.isArray(probes)).toBe(true);
    expect(probes.map((p) => p.id)).toEqual(['ollama', 'lm_studio']);

    await expect(
      invokeCommand('start_openrouter_oauth_loopback')
    ).rejects.toThrow(/Tauri Desktop runtime/i);

    const waitRes = await invokeCommand<{ ok: boolean; error?: string }>(
      'wait_openrouter_oauth_loopback',
      { sessionId: 'preview-session' }
    );
    expect(waitRes.ok).toBe(false);

    const cancelRes = await invokeCommand<{ ok: boolean }>(
      'cancel_openrouter_oauth_loopback',
      { sessionId: 'preview-session' }
    );
    expect(cancelRes.ok).toBe(true);
  });
});
