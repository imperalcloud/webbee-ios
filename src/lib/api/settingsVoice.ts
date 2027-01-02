import { applyBrowserAuthHeader, gatewayFetch, invokeCommand, isTauriEnvironment } from '../bridge';
import { getClientSurface } from '../../features/mobile/platform';
import type {
  CloudByollmConfig,
  CloudByollmModelsResponse,
  CloudByollmTestRequest,
  CloudByollmTestResponse,
  CloudByollmUpdatePayload,
  OpenRouterOAuthExchangeResponse,
  OpenRouterOAuthStartResponse,
} from '../../types';
import {
  ApiRequestError,
  isDoorMissing,
  normalizeBellNotification,
  type ApiTransport,
  type BellNotification,
  type SecuritySettings,
} from './types';

export function createSettingsVoiceApi(t: ApiTransport) {
  return {
    async listAutomations(): Promise<unknown> {
      return t.request('/v1/automations');
    },

    async pauseAutomation(automationId: string): Promise<unknown> {
      return t.request(`/v1/automations/${encodeURIComponent(automationId)}/pause`, {
        method: 'POST',
      });
    },

    async resumeAutomation(automationId: string): Promise<unknown> {
      return t.request(`/v1/automations/${encodeURIComponent(automationId)}/resume`, {
        method: 'POST',
      });
    },

    async deleteAutomation(automationId: string): Promise<{ ok: boolean }> {
      await t.request(`/v1/automations/${encodeURIComponent(automationId)}`, {
        method: 'DELETE',
      });
      return { ok: true };
    },

    async getMySettings(): Promise<Record<string, unknown>> {
      return t.request<Record<string, unknown>>('/v1/me/settings', { method: 'GET' });
    },

    async updateMySettings(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
      return t.request<Record<string, unknown>>('/v1/me/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
    },

    /** Reads canonical Zero-Trust security settings (`GET /v1/me/settings` -> `settings.security.*`). */
    async getSecuritySettings(): Promise<SecuritySettings> {
      const raw = await t.request<Record<string, unknown>>('/v1/me/settings', { method: 'GET' });
      const root = raw && typeof raw === 'object' ? raw : {};
      const nested =
        root.settings && typeof root.settings === 'object' && !Array.isArray(root.settings)
          ? (root.settings as Record<string, unknown>)
          : root;
      const sec =
        nested.security && typeof nested.security === 'object' && !Array.isArray(nested.security)
          ? (nested.security as Record<string, unknown>)
          : {};
      const boolOrTrue = (v: unknown) => (typeof v === 'boolean' ? v : true);
      return {
        require_approval_on_new_login: boolOrTrue(sec.require_approval_on_new_login),
        revoke_all_clears_api_keys: boolOrTrue(sec.revoke_all_clears_api_keys),
        revoke_all_clears_oauth_tokens: boolOrTrue(sec.revoke_all_clears_oauth_tokens),
        revoke_all_clears_connectors: boolOrTrue(sec.revoke_all_clears_connectors),
        revoke_all_clears_device_keys: boolOrTrue(sec.revoke_all_clears_device_keys),
      };
    },

    /** Updates canonical Zero-Trust security settings (`PATCH /v1/me/settings` with `{ security: patch }`). */
    async updateSecuritySettings(patch: Partial<SecuritySettings>): Promise<SecuritySettings> {
      const raw = await t.request<Record<string, unknown>>('/v1/me/settings', {
        method: 'PATCH',
        body: JSON.stringify({ security: patch }),
      });
      const root = raw && typeof raw === 'object' ? raw : {};
      const nested =
        root.settings && typeof root.settings === 'object' && !Array.isArray(root.settings)
          ? (root.settings as Record<string, unknown>)
          : root;
      const sec =
        nested.security && typeof nested.security === 'object' && !Array.isArray(nested.security)
          ? (nested.security as Record<string, unknown>)
          : {};
      const boolOr = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
      return {
        require_approval_on_new_login: boolOr(
          sec.require_approval_on_new_login,
          patch.require_approval_on_new_login ?? true
        ),
        revoke_all_clears_api_keys: boolOr(
          sec.revoke_all_clears_api_keys,
          patch.revoke_all_clears_api_keys ?? true
        ),
        revoke_all_clears_oauth_tokens: boolOr(
          sec.revoke_all_clears_oauth_tokens,
          patch.revoke_all_clears_oauth_tokens ?? true
        ),
        revoke_all_clears_connectors: boolOr(
          sec.revoke_all_clears_connectors,
          patch.revoke_all_clears_connectors ?? true
        ),
        revoke_all_clears_device_keys: boolOr(
          sec.revoke_all_clears_device_keys,
          patch.revoke_all_clears_device_keys ?? true
        ),
      };
    },

    /**
     * Canonical one-bell notification feed (`GET /v1/me/notifications`), shared with Panel & Desktop.
     */
    async listMyNotifications(
      limit = 30,
      options?: { before?: number }
    ): Promise<{ available: boolean; items: BellNotification[]; unseen: number }> {
      try {
        const before = typeof options?.before === 'number' ? `&before=${options.before}` : '';
        const body = await t.request<{ items?: unknown[]; unseen?: number }>(
          `/v1/me/notifications?limit=${Math.max(1, Math.min(limit, 200))}${before}`
        );
        const items = (Array.isArray(body?.items) ? body.items : [])
          .map(normalizeBellNotification)
          .filter((n): n is BellNotification => n !== null);
        return { available: true, items, unseen: Math.max(0, Number(body?.unseen) || 0) };
      } catch (err) {
        if (err instanceof ApiRequestError && isDoorMissing(err)) {
          return { available: false, items: [], unseen: 0 };
        }
        throw err;
      }
    },

    /**
     * Marks the account notification bell seen (`POST /v1/me/notifications/seen`).
     */
    async markMyNotificationsSeen(): Promise<void> {
      try {
        await t.request('/v1/me/notifications/seen', { method: 'POST' });
      } catch (err) {
        if (err instanceof ApiRequestError && isDoorMissing(err)) return;
        throw err;
      }
    },

    async gateway<T = unknown>(
      path: string,
      options: RequestInit & { silent?: boolean } = {}
    ): Promise<T> {
      const { silent: _silent, ...init } = options;
      return t.request<T>(path, init);
    },

    async listVoices(): Promise<unknown> {
      return t.request('/v1/voice/voices');
    },

    async getVoiceReplyPref(): Promise<{ reply_mode: string; voice_reply_mode?: string; voice?: string }> {
      return t.request('/v1/voice/reply-pref');
    },

    async setVoiceReplyPref(
      replyMode: string,
      _voice?: string
    ): Promise<{ reply_mode: string; voice_reply_mode?: string; voice?: string }> {
      // Live gateway `_ReplyPrefReq` accepts strictly `{ mode }` where mode is
      // `on | off | always | when_spoken` (never `voice` or `reply_mode`).
      const normalized = replyMode.trim().toLowerCase();
      const gatewayMode =
        normalized === 'off' ||
        normalized === 'on' ||
        normalized === 'always' ||
        normalized === 'when_spoken'
          ? normalized
          : 'on';
      return t.request('/v1/voice/reply-pref', {
        method: 'PUT',
        body: JSON.stringify({ mode: gatewayMode }),
      });
    },

    async transcribeAudio(
      blob: Blob,
      filename = 'voice.webm'
    ): Promise<{ text: string; duration_s?: number | null; lang?: string | null; transcript?: string }> {
      const form = new FormData();
      form.append('audio', blob, filename);
      const headers: Record<string, string> = { Accept: 'application/json' };
      applyBrowserAuthHeader(headers, t.getToken());
      let response = await gatewayFetch(`${t.getBaseUrl()}/v1/voice/stt`, {
        method: 'POST',
        headers,
        body: form,
      });
      if (!isTauriEnvironment() && response.status === 401) {
        const fresh = await t.refreshTokenOnUnauthorized();
        if (fresh) {
          applyBrowserAuthHeader(headers, fresh, { overwrite: true });
          const retryForm = new FormData();
          retryForm.append('audio', blob, filename);
          response = await gatewayFetch(`${t.getBaseUrl()}/v1/voice/stt`, {
            method: 'POST',
            headers,
            body: retryForm,
          });
        }
      }
      if (!response.ok) {
        const txt = await response.text().catch(() => '');
        throw new ApiRequestError(response.status, txt || `HTTP ${response.status}`);
      }
      return (await response.json()) as {
        text: string;
        duration_s?: number | null;
        lang?: string | null;
        transcript?: string;
      };
    },

    async speakText(params: {
      text?: string;
      message_id?: string;
      voice?: string;
      mode?: 'live' | 'standard';
      stream?: boolean;
      turn_id?: string;
    }): Promise<{ audio_blob: Blob; content_type: string }> {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Imperal-Surface': getClientSurface(),
      };
      applyBrowserAuthHeader(headers, t.getToken());

      const isLive = params.mode === 'live';
      const basePayload: Record<string, unknown> = {};
      if (params.text !== undefined) basePayload.text = params.text;
      if (params.message_id !== undefined) basePayload.message_id = params.message_id;
      if (params.voice !== undefined) basePayload.voice = params.voice;

      const livePayload: Record<string, unknown> = { ...basePayload };
      if (isLive) {
        livePayload.mode = 'live';
        livePayload.stream = params.stream ?? true;
        const tid = typeof params.turn_id === 'string' ? params.turn_id.trim() : '';
        if (tid) livePayload.turn_id = tid;
      }

      const primaryUrl = isLive
        ? `${t.getBaseUrl()}/v1/voice/speak/live`
        : `${t.getBaseUrl()}/v1/voice/speak`;

      let response = await gatewayFetch(primaryUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(isLive ? livePayload : basePayload),
        responseBase64: true,
      });

      if (isLive && (response.status === 404 || response.status === 405 || response.status >= 500)) {
        response = await gatewayFetch(`${t.getBaseUrl()}/v1/voice/speak`, {
          method: 'POST',
          headers,
          body: JSON.stringify(basePayload),
          responseBase64: true,
        });
      }

      if (!response.ok) {
        const txt = await response.text().catch(() => '');
        throw new ApiRequestError(response.status, txt || `HTTP ${response.status}`);
      }
      const contentType = response.headers.get('content-type') || 'audio/mpeg';
      const blob = await response.blob();
      return { audio_blob: blob, content_type: contentType };
    },

    async createVoiceLiveTicket(): Promise<{
      ticket: string;
      ws_url?: string;
      expires_in?: number;
      gateway_url?: string;
    }> {
      if (isTauriEnvironment()) {
        const res = await invokeCommand<{
          ticket?: string;
          ws_url?: string;
          path?: string;
          expires_in?: number;
          gateway_url?: string;
        }>('voice_live_ticket', { gateway_url: t.getBaseUrl() });
        return {
          ticket: String(res?.ticket || ''),
          ws_url: typeof res?.ws_url === 'string' ? res.ws_url : undefined,
          expires_in: typeof res?.expires_in === 'number' ? res.expires_in : undefined,
          gateway_url: res?.gateway_url || t.getBaseUrl(),
        };
      }
      const res = await t.request<{
        ticket?: string;
        ws_url?: string;
        expires_in?: number;
      }>('/v1/voice/live/ticket', {
        method: 'POST',
      });
      return {
        ticket: String(res?.ticket || ''),
        ws_url: typeof res?.ws_url === 'string' ? res.ws_url : undefined,
        expires_in: typeof res?.expires_in === 'number' ? res.expires_in : undefined,
        gateway_url: t.getBaseUrl(),
      };
    },

    // Cloud Account-Synced BYOLLM (/v1/me/llm*)
    async getMyLlmConfig(): Promise<CloudByollmConfig> {
      return t.request<CloudByollmConfig>('/v1/me/llm', { method: 'GET' });
    },

    async updateMyLlmConfig(payload: CloudByollmUpdatePayload): Promise<CloudByollmConfig> {
      return t.request<CloudByollmConfig>('/v1/me/llm', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },

    async deleteMyLlmProviderKey(
      provider: string
    ): Promise<{ ok: boolean; provider: string; config: CloudByollmConfig }> {
      return t.request<{ ok: boolean; provider: string; config: CloudByollmConfig }>(
        `/v1/me/llm/keys/${encodeURIComponent(provider)}`,
        { method: 'DELETE' }
      );
    },

    async deleteMyLlmConfig(): Promise<{ ok: boolean; config: CloudByollmConfig }> {
      return t.request<{ ok: boolean; config: CloudByollmConfig }>('/v1/me/llm', {
        method: 'DELETE',
      });
    },

    async listMyLlmModels(params?: {
      provider?: string;
      slot?: string;
      refresh?: boolean;
    }): Promise<CloudByollmModelsResponse> {
      const qs = new URLSearchParams();
      if (params?.provider) qs.set('provider', params.provider);
      if (params?.slot) qs.set('slot', params.slot);
      if (params?.refresh) qs.set('refresh', '1');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return t.request<CloudByollmModelsResponse>(`/v1/me/llm/models${suffix}`, {
        method: 'GET',
      });
    },

    async testMyLlm(payload: CloudByollmTestRequest): Promise<CloudByollmTestResponse> {
      return t.request<CloudByollmTestResponse>('/v1/me/llm/test', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async startOpenRouterOAuth(callbackUrl: string): Promise<OpenRouterOAuthStartResponse> {
      const res = await t.request<OpenRouterOAuthStartResponse>(
        '/v1/me/llm/oauth/openrouter/start',
        {
          method: 'POST',
          body: JSON.stringify({ callback_url: callbackUrl }),
        }
      );
      const resolvedUrl = (res.authorize_url || res.auth_url || '').trim();
      if (resolvedUrl) {
        let parsed: URL;
        try {
          parsed = new URL(resolvedUrl);
        } catch {
          throw new Error('Invalid OpenRouter authorization URL returned by gateway');
        }
        if (parsed.protocol !== 'https:') {
          throw new Error('OpenRouter authorization URL must use HTTPS');
        }
      }
      return {
        ...res,
        authorize_url: resolvedUrl,
        auth_url: res.auth_url || resolvedUrl,
      };
    },

    async exchangeOpenRouterOAuth(
      code: string,
      state: string
    ): Promise<OpenRouterOAuthExchangeResponse> {
      return t.request<OpenRouterOAuthExchangeResponse>('/v1/me/llm/oauth/openrouter/exchange', {
        method: 'POST',
        body: JSON.stringify({ code, state }),
      });
    },

    async getTelegramStatus(): Promise<{
      linked: boolean;
      username?: string | null;
      chat_id?: string | number | null;
    }> {
      return t.request('/v1/connectors/telegram/status');
    },

    async linkTelegram(): Promise<{ deep_link?: string; url?: string; ttl?: number; code?: string }> {
      return t.request('/v1/connectors/telegram/link', { method: 'POST' });
    },

    async unlinkTelegram(): Promise<{ ok?: boolean; linked?: boolean }> {
      return t.request('/v1/connectors/telegram/unlink', { method: 'POST' });
    },
  };
}
