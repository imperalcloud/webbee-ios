/**
 * Imperal Cloud Gateway API Client Facade for Webbee Mobile (`webbee-ios`).
 *
 * Modular architecture:
 * - Core HTTP/SSE transport, device identity headers, and auth refresh live here.
 * - Domain endpoints are decomposed into focused modules under `src/lib/api/`:
 *   - `auth.ts`          — Login, Zero-Trust approval, PKCE device flow, keychain/session revocation
 *   - `billing.ts`       — Wallet, plans, modular payment providers, payment methods, top-up, portal
 *   - `chat.ts`          — Messages, send/control/steer, File Reader uploads, SSE turn streaming
 *   - `extensions.ts`    — Marketplace catalog, reviews, install/uninstall, call/batch/NDJSON stream
 *   - `projectsRooms.ts` — Conversations CRUD, chat projects, project members, orchestra rooms
 *   - `settingsVoice.ts` — Settings, security, one-bell notifications, voice STT/TTS/live, BYOLLM, Telegram
 *   - `sharing.ts`       — Centralized Sharing v1 (`/v1/shares*`, `/v1/shared-with-me`) and Presence
 * - 100% public export & method compatibility with all callers and tests.
 */

import { applyBrowserAuthHeader, gatewayFetch, invokeCommand, isTauriEnvironment } from './bridge';
import { getClientSurface } from '../features/mobile/platform';
import { buildDeviceIdentityHeaders } from './deviceIdentity';
import {
  DEFAULT_GATEWAY_URL,
  DEFAULT_PANEL_URL,
  normalizeGatewayBaseUrl,
} from './imperalConfig';
import {
  ApiRequestError,
  DEFAULT_SECURITY_SETTINGS,
  normalizeBellNotification,
  type ApiTransport,
  type AuthSessionItem,
  type AuthTokenResponse,
  type BellNotification,
  type DeviceAuthResponse,
  type ExtensionViewSpecFetchResult,
  type ExtensionViewSpecResponse,
  type ExtensionViewSpecUiMode,
  type LoginApprovalChallenge,
  type LoginApprovalPollResult,
  type LoginPasswordResult,
  type RevokeAllSessionsResponse,
  type SecuritySettings,
} from './api/types';
import { createAuthApi } from './api/auth';
import { createBillingApi } from './api/billing';
import { createChatApi } from './api/chat';
import { createExtensionsApi } from './api/extensions';
import { createProjectsRoomsApi } from './api/projectsRooms';
import { createSettingsVoiceApi } from './api/settingsVoice';
import { createSharingApi } from './api/sharing';

export {
  ApiRequestError,
  DEFAULT_GATEWAY_URL,
  DEFAULT_PANEL_URL,
  DEFAULT_SECURITY_SETTINGS,
  normalizeBellNotification,
};

export type {
  AuthSessionItem,
  AuthTokenResponse,
  BellNotification,
  DeviceAuthResponse,
  ExtensionViewSpecFetchResult,
  ExtensionViewSpecResponse,
  ExtensionViewSpecUiMode,
  LoginApprovalChallenge,
  LoginApprovalPollResult,
  LoginPasswordResult,
  RevokeAllSessionsResponse,
  SecuritySettings,
};

class ApiClientCore implements ApiTransport {
  private baseUrl: string = DEFAULT_GATEWAY_URL;
  private token: string | null = null;

  setToken(token: string | null) {
    this.token = token;
  }

  getToken(): string | null {
    return this.token;
  }

  setBaseUrl(url: string) {
    const trimmed = url.trim().replace(/\/+$/, '');
    if (!trimmed) return;
    this.baseUrl = normalizeGatewayBaseUrl(trimmed);
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  async refreshTokenOnUnauthorized(): Promise<string | null> {
    if (!isTauriEnvironment()) return null;
    try {
      const refreshed = await invokeCommand<{ access_token?: string }>(
        'refresh_stored_credentials',
        {
          gateway_url: this.baseUrl,
          force: true,
        }
      );
      const nextToken =
        typeof refreshed?.access_token === 'string' ? refreshed.access_token.trim() : '';
      if (nextToken) {
        this.token = nextToken;
        return nextToken;
      }
    } catch {
      // fall through and let the caller handle the 401
    }
    return null;
  }

  async request<T = unknown>(
    path: string,
    options: RequestInit & { silent?: boolean } = {}
  ): Promise<T> {
    const { silent: _silent, ...fetchOptions } = options;
    const deviceHeaders = buildDeviceIdentityHeaders();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Imperal-Surface': getClientSurface(),
      ...deviceHeaders,
      ...((fetchOptions.headers as Record<string, string>) || {}),
    };

    applyBrowserAuthHeader(headers, this.token);

    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const response = await gatewayFetch(url, {
      ...fetchOptions,
      headers,
    });

    if (!response.ok) {
      let errDetail = `${response.status} ${response.statusText}`;
      let errorCode: string | undefined;
      let hint: string | undefined;
      try {
        const body = await response.json();
        const rawDetail = body?.detail;
        if (rawDetail && typeof rawDetail === 'object') {
          errDetail = String(rawDetail.message || rawDetail.error || errDetail);
          if (typeof rawDetail.error_code === 'string') errorCode = rawDetail.error_code;
          if (typeof rawDetail.hint === 'string') hint = rawDetail.hint;
        } else {
          errDetail = String(rawDetail || body?.message || body?.error || errDetail);
          if (typeof body?.error_code === 'string') errorCode = body.error_code;
          if (typeof body?.hint === 'string') hint = body.hint;
        }
      } catch {
        // fallback to status text
      }
      throw new ApiRequestError(response.status, errDetail, errorCode, hint);
    }

    return response.json() as Promise<T>;
  }

  async generatePkce(): Promise<{ verifier: string; challenge: string }> {
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    const verifier = Array.from(array, (b) => ('0' + b.toString(16)).slice(-2)).join('');

    const encoder = new TextEncoder();
    const data = encoder.encode(verifier);
    const hash = await crypto.subtle.digest('SHA-256', data);
    const base64url = btoa(String.fromCharCode(...new Uint8Array(hash)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    return { verifier, challenge: base64url };
  }

  extractUserIdFromToken(): string | null {
    if (!this.token) return null;
    const parts = this.token.split('.');
    if (parts.length < 2) return null;
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const json = atob(padded);
      const claims = JSON.parse(json) as Record<string, unknown>;
      const candidate = claims.user_id ?? claims.imperal_id ?? claims.sub;
      return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null;
    } catch {
      return null;
    }
  }

  /**
   * Browser-fallback SSE fetch wrapper with explicit connect timeout and external AbortSignal binding.
   * Clears the connect timeout as soon as response headers arrive so long-lived agent SSE turns are never cut short.
   */
  async fetchSseResponse(
    url: string,
    headers: Record<string, string>,
    signal?: AbortSignal,
    connectTimeoutMs = 30_000
  ): Promise<Response> {
    const controller = new AbortController();
    const onExternalAbort = () => {
      controller.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };

    if (signal?.aborted) {
      onExternalAbort();
    } else if (signal) {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timeoutSignal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(connectTimeoutMs)
        : null;
    const onTimeout = () => {
      controller.abort(
        timeoutSignal?.reason ??
          new DOMException(`SSE connect timeout after ${connectTimeoutMs}ms`, 'TimeoutError')
      );
    };

    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    if (timeoutSignal) {
      timeoutSignal.addEventListener('abort', onTimeout, { once: true });
    } else {
      fallbackTimer = setTimeout(onTimeout, connectTimeoutMs);
    }

    try {
      return await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } finally {
      if (timeoutSignal) {
        timeoutSignal.removeEventListener('abort', onTimeout);
      }
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
      }
      if (signal && !controller.signal.aborted) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}

function createApiClient() {
  const core = new ApiClientCore();
  const authApi = createAuthApi(core);
  const getMe = () => authApi.getMe();
  const billingApi = createBillingApi(core);
  const chatApi = createChatApi(core, getMe);
  const extensionsApi = createExtensionsApi(core, getMe);
  const projectsRoomsApi = createProjectsRoomsApi(core);
  const settingsVoiceApi = createSettingsVoiceApi(core);
  const sharingApi = createSharingApi(core);

  // Use typed <=4-arg Object.assign chains so TypeScript preserves full intersection types
  // instead of falling back to the variadic `(...sources: any[]): any` overload.
  const merged = Object.assign(
    Object.assign(
      Object.assign(core, authApi, billingApi, chatApi),
      extensionsApi,
      projectsRoomsApi,
      settingsVoiceApi
    ),
    sharingApi
  );
  return merged;
}

export type ApiClient = ReturnType<typeof createApiClient>;
export const api: ApiClient = createApiClient();
