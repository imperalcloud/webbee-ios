import { applyBrowserAuthHeader, gatewayFetch, invokeCommand, isTauriEnvironment } from './bridge';
import { getClientSurface } from '../features/mobile/platform';
import { normalizeResourceAccess, resolveResourceAccess } from './access';
import {
  buildDeviceIdentityHeaders,
  clientKindOf,
  getDeviceIdentitySync,
  type DeviceIdentityPayload,
} from './deviceIdentity';
// Imperal Cloud Gateway API Client
import {
  UserAccount,
  ExtensionApp,
  MarketplaceCategoryCount,
  MarketplaceListResponse,
  MarketplaceReview,
  ChatFileUploadResult,
  ChatFileUploadRejected,
  ChatUploadedAttachment,
  CloudByollmConfig,
  CloudByollmModelsResponse,
  CloudByollmTestRequest,
  CloudByollmTestResponse,
  CloudByollmUpdatePayload,
  OpenRouterOAuthExchangeResponse,
  OpenRouterOAuthStartResponse,
} from '../types';
import {
  filterMarketplaceCatalogApps,
  filterMarketplaceCategories,
  type BellNotification,
} from '@imperal/ui-kit/shell';

export type { BellNotification };

function isDoorMissing(err: ApiRequestError): boolean {
  return err.status === 404 || err.status === 405 || err.status === 501;
}

export function normalizeBellNotification(raw: unknown): BellNotification | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const title = str(r.title);
  const body = str(r.body);
  const message = title ? (body && body !== title ? `${title} - ${body}` : title) : str(r.message);
  if (!message) return null;
  const target = r.target && typeof r.target === 'object' ? (r.target as Record<string, unknown>) : {};
  const meta = r.meta && typeof r.meta === 'object' ? (r.meta as Record<string, unknown>) : {};
  if (title) {
    const t: Record<string, unknown> = {};
    if (str(target.app_id)) t.app_id = str(target.app_id);
    if (str(target.url)) t.url = str(target.url);
    if (target.share && typeof target.share === 'object') t.share = target.share;
    if (typeof target.rule_id === 'number') t.rule_id = target.rule_id;
    return {
      ...(typeof r.seq === 'number' ? { seq: r.seq } : {}),
      ...(str(r.id) || typeof r.id === 'number' ? { id: String(r.id) } : {}),
      ...(str(r.kind) ? { kind: str(r.kind) } : {}),
      title,
      ...(body ? { body } : {}),
      ...(Object.keys(t).length ? { target: t as BellNotification['target'] } : {}),
      seen: r.seen_at != null,
      message,
      timestamp: str(r.created_at) || str(r.timestamp),
      extension_id: str(target.app_id) || str(r.extension_id),
      channel: str(r.kind) || str(r.channel),
      chips: (Array.isArray(r.chips) ? r.chips : Array.isArray(meta.chips) ? meta.chips : [])
        .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
        .filter((c) => typeof c.label === 'string' && c.label)
        .map((c) => ({
          label: String(c.label),
          kind: typeof c.kind === 'string' ? c.kind : '',
          ...(typeof c.value === 'number' ? { value: c.value } : {}),
        })),
      ...(str(r.status) ? { status: str(r.status) } : typeof meta.status === 'string' ? { status: meta.status } : {}),
    };
  }
  const chips = (Array.isArray(meta.chips) ? meta.chips : [])
    .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
    .filter((c) => typeof c.label === 'string' && c.label)
    .map((c) => ({
      label: String(c.label),
      kind: typeof c.kind === 'string' ? c.kind : '',
      ...(typeof c.value === 'number' ? { value: c.value } : {}),
    }));
  return {
    message,
    timestamp: typeof r.timestamp === 'string' ? r.timestamp : '',
    extension_id: typeof r.extension_id === 'string' ? r.extension_id : '',
    channel: typeof r.channel === 'string' ? r.channel : '',
    chips,
    ...(typeof meta.status === 'string' ? { status: meta.status } : {}),
  };
}

import {
  DEFAULT_GATEWAY_URL,
  DEFAULT_PANEL_URL,
  normalizeGatewayBaseUrl,
} from './imperalConfig';

export { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL };

export class ApiRequestError extends Error {
  status: number;
  detail: string;
  errorCode?: string;
  hint?: string;

  constructor(status: number, detail: string, errorCode?: string, hint?: string) {
    super(`API Error [${status}]: ${detail}`);
    this.name = 'ApiRequestError';
    this.status = status;
    this.detail = detail;
    this.errorCode = errorCode;
    this.hint = hint;
  }
}

export interface DeviceAuthResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
  code_verifier?: string;
}

export interface AuthTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  expires_in?: number;
  access_expires_at?: number;
}

export interface LoginApprovalChallenge {
  approval_required: true;
  approval_token: string;
  user_code?: string;
  request_id?: string;
  expires_in: number;
  interval: number;
  active_sessions?: number;
  message?: string;
}

export type LoginPasswordResult =
  | (AuthTokenResponse & { approval_required?: false })
  | LoginApprovalChallenge;

export interface LoginApprovalPollResult {
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'error';
  pending: boolean;
  tokens?: AuthTokenResponse;
  error?: string;
}

export interface SecuritySettings {
  require_approval_on_new_login: boolean;
  revoke_all_clears_api_keys: boolean;
  revoke_all_clears_oauth_tokens: boolean;
  revoke_all_clears_connectors: boolean;
  revoke_all_clears_device_keys: boolean;
}

export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  require_approval_on_new_login: true,
  revoke_all_clears_api_keys: true,
  revoke_all_clears_oauth_tokens: true,
  revoke_all_clears_connectors: true,
  revoke_all_clears_device_keys: true,
};

export interface RevokeAllSessionsResponse {
  ok: boolean;
  sessions_revoked?: number;
  api_keys_revoked?: number;
  oauth_tokens_revoked?: number;
  connectors_disconnected?: number;
  device_keys_revoked?: number;
}

export interface AuthSessionItem {
  session_id: string;
  device_name?: string;
  surface?: string;
  platform?: string;
  user_agent?: string;
  ip_address?: string;
  created_at?: number | string;
  last_seen_at?: number | string;
  expires_at?: number | string;
  is_current?: boolean;
  scopes?: string[];
}

class ApiClient {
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

  private async refreshTokenOnUnauthorized(): Promise<string | null> {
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

  private async request<T = unknown>(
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

  // PKCE S256 helper for CLI Device Flow
  private async generatePkce(): Promise<{ verifier: string; challenge: string }> {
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

  async loginWithPassword(email: string, password: string): Promise<LoginPasswordResult> {
    if (isTauriEnvironment()) {
      // Zero-trust: login executes in Rust (`auth.rs`), sealing tokens directly in OS Keychain.
      const res = await invokeCommand<{
        signed_in?: boolean;
        approval_required?: boolean;
        approval_token?: string | null;
        user_code?: string | null;
        request_id?: string | null;
        expires_in?: number | null;
        interval?: number | null;
        active_sessions?: number | null;
        message?: string | null;
      }>('auth_login_password', {
        email,
        password,
        gateway_url: this.baseUrl,
      });
      if (res?.approval_required && res.approval_token) {
        return {
          approval_required: true,
          approval_token: res.approval_token,
          user_code: res.user_code || undefined,
          request_id: res.request_id || undefined,
          expires_in: typeof res.expires_in === 'number' && res.expires_in > 0 ? res.expires_in : 300,
          interval: typeof res.interval === 'number' && res.interval >= 2 ? res.interval : 3,
          active_sessions: typeof res.active_sessions === 'number' ? res.active_sessions : undefined,
          message: res.message || undefined,
        };
      }
      this.setToken(null);
      return { access_token: '', refresh_token: '' };
    }
    const identity: DeviceIdentityPayload = getDeviceIdentitySync();
    const kind = clientKindOf(identity);
    const data = await this.request<Record<string, unknown>>('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email,
        password,
        ...(kind ? { client_kind: kind } : {}),
        device_type: identity.device_type,
        os_name: identity.os_name,
        os_version: identity.os_version,
        device_name: identity.device_name,
        app_version: identity.app_version,
        ...(identity.device_id ? { device_id: identity.device_id } : {}),
      }),
    });
    const isApproval =
      data?.approval_required === true ||
      String(data?.status || '').toLowerCase() === 'approval_required';
    if (isApproval && typeof data?.approval_token === 'string' && data.approval_token.trim()) {
      return {
        approval_required: true,
        approval_token: data.approval_token.trim(),
        user_code: typeof data.user_code === 'string' && data.user_code.trim() ? data.user_code.trim() : undefined,
        request_id: typeof data.request_id === 'string' && data.request_id.trim() ? data.request_id.trim() : undefined,
        expires_in: typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 300,
        interval: typeof data.interval === 'number' && data.interval >= 2 ? data.interval : 3,
        active_sessions: typeof data.active_sessions === 'number' ? data.active_sessions : undefined,
        message: typeof data.message === 'string' && data.message.trim() ? data.message.trim() : undefined,
      };
    }
    return data as unknown as AuthTokenResponse;
  }

  // Alias for compatibility
  async loginPassword(email: string, password: string): Promise<LoginPasswordResult> {
    return this.loginWithPassword(email, password);
  }

  /** Polls Zero-Trust login approval (`POST /v1/auth/login/poll`). */
  async pollLoginApproval(approvalToken: string): Promise<LoginApprovalPollResult> {
    const cleanToken = approvalToken.trim();
    if (!cleanToken) {
      return { status: 'error', pending: false, error: 'Missing approval_token' };
    }
    if (isTauriEnvironment()) {
      const res = await invokeCommand<{
        status?: string;
        pending?: boolean;
        signed_in?: boolean;
        error?: string | null;
      }>('auth_poll_login_approval', {
        approval_token: cleanToken,
        gateway_url: this.baseUrl,
      });
      if (res?.signed_in) {
        this.setToken(null);
        return {
          status: 'approved',
          pending: false,
          tokens: { access_token: '', refresh_token: '' },
        };
      }
      if (res?.pending) {
        return { status: 'pending', pending: true, error: res.error || undefined };
      }
      const st = (res?.status || '').toLowerCase();
      if (st === 'denied' || res?.error === 'access_denied') {
        return { status: 'denied', pending: false, error: 'access_denied' };
      }
      if (st === 'expired' || res?.error === 'expired_token') {
        return { status: 'expired', pending: false, error: 'expired_token' };
      }
      return { status: 'error', pending: false, error: res?.error || 'Approval poll failed' };
    }

    const url = `${this.baseUrl}/v1/auth/login/poll`;
    const identity: DeviceIdentityPayload = getDeviceIdentitySync();
    const response = await gatewayFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Imperal-Surface': getClientSurface(),
        ...buildDeviceIdentityHeaders(identity),
      },
      body: JSON.stringify({ approval_token: cleanToken }),
    });

    if (response.status === 403) {
      return { status: 'denied', pending: false, error: 'access_denied' };
    }
    if (response.status === 404 || response.status === 410) {
      return { status: 'expired', pending: false, error: 'expired_token' };
    }

    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) {
      const accessToken =
        (typeof data.access_token === 'string' && data.access_token.trim()) ||
        (typeof data.token === 'string' && data.token.trim()) ||
        '';
      if (accessToken) {
        return {
          status: 'approved',
          pending: false,
          tokens: {
            ...(data as unknown as AuthTokenResponse),
            access_token: accessToken,
            refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : '',
          },
        };
      }
      const st = String(data.status || 'pending').toLowerCase();
      if (st === 'denied' || st === 'access_denied') {
        return { status: 'denied', pending: false, error: 'access_denied' };
      }
      if (st === 'expired' || st === 'expired_token') {
        return { status: 'expired', pending: false, error: 'expired_token' };
      }
      return { status: 'pending', pending: true };
    }

    const errCode = String(data.error || data.detail || '').trim();
    if (errCode === 'authorization_pending' || errCode === 'slow_down') {
      return { status: 'pending', pending: true, error: errCode };
    }
    return { status: 'error', pending: false, error: errCode || `HTTP ${response.status}` };
  }

  async startDeviceFlow(account?: string): Promise<DeviceAuthResponse> {
    const cleanAccount = (account || '').trim().slice(0, 254);
    if (isTauriEnvironment()) {
      // Zero-trust: PKCE verifier stays in Rust (`auth.rs`).
      return invokeCommand<DeviceAuthResponse>('auth_start_device_flow', {
        gateway_url: this.baseUrl,
        ...(cleanAccount ? { account: cleanAccount } : {}),
      });
    }
    const { verifier, challenge } = await this.generatePkce();
    const identity: DeviceIdentityPayload = getDeviceIdentitySync();
    const kind = clientKindOf(identity);
    const res = await this.request<DeviceAuthResponse>('/v1/auth/cli/device/authorize', {
      method: 'POST',
      body: JSON.stringify({
        code_challenge: challenge,
        code_challenge_method: 'S256',
        ...(kind ? { client_kind: kind } : {}),
        ...(cleanAccount ? { account: cleanAccount } : {}),
        surface: getClientSurface(),
        device_type: identity.device_type,
        os_name: identity.os_name,
        os_version: identity.os_version,
        device_name: identity.device_name,
        app_version: identity.app_version,
        ...(identity.device_id ? { device_id: identity.device_id } : {}),
      }),
    });
    res.code_verifier = verifier;
    return res;
  }

  async pollDeviceToken(deviceCode: string, codeVerifier: string): Promise<{ pending: boolean; tokens?: AuthTokenResponse; error?: string }> {
    if (isTauriEnvironment()) {
      const res = await invokeCommand<{
        pending: boolean;
        signed_in: boolean;
        error?: string | null;
      }>('auth_poll_device_token', {
        device_code: deviceCode,
        gateway_url: this.baseUrl,
      });
      if (res.signed_in) {
        this.setToken(null);
        return { pending: false, tokens: { access_token: '', refresh_token: '' } };
      }
      if (res.pending) {
        return { pending: true, error: res.error || undefined };
      }
      return { pending: false, error: res.error || 'Device flow failed' };
    }
    const url = `${this.baseUrl}/v1/auth/cli/device/token`;
    const identity: DeviceIdentityPayload = getDeviceIdentitySync();
    const response = await gatewayFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Imperal-Surface': getClientSurface(),
        ...buildDeviceIdentityHeaders(identity),
      },
      body: JSON.stringify({
        device_code: deviceCode,
        code_verifier: codeVerifier,
        device_type: identity.device_type,
        os_name: identity.os_name,
        os_version: identity.os_version,
        device_name: identity.device_name,
        app_version: identity.app_version,
        ...(identity.device_id ? { device_id: identity.device_id } : {}),
      }),
    });

    const data = await response.json().catch(() => ({}));
    const errCode = data.error || data.detail;

    if (errCode === 'authorization_pending' || errCode === 'slow_down') {
      return { pending: true, error: errCode };
    }

    if (response.ok && data.access_token) {
      return { pending: false, tokens: data as AuthTokenResponse };
    }

    if (errCode) {
      return { pending: false, error: errCode };
    }

    return { pending: false, error: `HTTP ${response.status}` };
  }

  async refreshToken(refreshToken: string): Promise<AuthTokenResponse> {
    const identity: DeviceIdentityPayload = getDeviceIdentitySync();
    return this.request<AuthTokenResponse>('/v1/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({
        refresh_token: refreshToken,
        device_type: identity.device_type,
        os_name: identity.os_name,
        os_version: identity.os_version,
        device_name: identity.device_name,
        app_version: identity.app_version,
        ...(identity.device_id ? { device_id: identity.device_id } : {}),
      }),
    });
  }

  async getMe(): Promise<UserAccount> {
    const me = await this.request<{
      id?: string;
      user_id?: string;
      imperal_id?: string;
      email: string;
      nickname?: string;
      plan?: string;
      plan_status?: string;
      plan_renews?: string;
      dev_tier?: string;
      member_since?: string;
    }>('/v1/auth/me');

    const uid = me.user_id || me.imperal_id || me.id || '';

    return {
      signed_in: true,
      user_id: uid,
      imperal_id: me.imperal_id || uid,
      id: uid,
      email: me.email || '',
      nickname: me.nickname || me.email?.split('@')[0] || 'User',
      plan: me.plan || 'free',
      plan_status: me.plan_status || 'active',
      plan_renews: me.plan_renews,
      dev_tier: me.dev_tier || 'standard',
      member_since: me.member_since,
    };
  }

  async getWallet(opts?: { silent?: boolean }): Promise<{ balance: number; plan: string; status: string; cap: number; included_tokens: number; balance_tokens?: number }> {
    const res = await this.request<Record<string, unknown>>('/v1/billing/wallet', {
      silent: opts?.silent,
    });
    const balance = typeof res.balance === 'number' ? res.balance : (typeof res.balance_tokens === 'number' ? res.balance_tokens : 0);
    const plan = typeof res.plan === 'string' && res.plan.trim() ? res.plan.trim() : 'free';
    const cap = typeof res.cap === 'number' && Number.isFinite(res.cap) ? res.cap : 0;
    const includedTokens =
      typeof res.included_tokens === 'number' && Number.isFinite(res.included_tokens)
        ? res.included_tokens
        : 0;
    return {
      balance,
      plan,
      status: (typeof res.status === 'string' && res.status.trim()) ? res.status.trim() : 'active',
      cap,
      included_tokens: includedTokens,
      balance_tokens: balance,
    };
  }

  async getBillingPlans(opts?: { silent?: boolean }): Promise<
    Array<{
      id: string;
      name: string;
      display_name: string;
      price: number;
      interval: string;
      included_tokens: number;
      balance_cap: number;
      storage_bytes?: number;
      storage_label?: string;
      is_public?: boolean;
      is_active?: boolean;
      credits_rollover?: boolean;
      sort_order?: number;
      discount_annual?: number;
      discount_3yr?: number;
    }>
  > {
    const res = await this.request<unknown>('/v1/billing/plans', {
      method: 'GET',
      silent: opts?.silent,
    });
    const list = Array.isArray(res)
      ? res
      : res && typeof res === 'object' && Array.isArray((res as { plans?: unknown[] }).plans)
        ? (res as { plans: unknown[] }).plans
        : [];
    return list
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id : '',
        name: typeof item.name === 'string' ? item.name.trim() : '',
        display_name:
          typeof item.display_name === 'string' && item.display_name.trim()
            ? item.display_name.trim()
            : typeof item.name === 'string'
              ? item.name.trim()
              : '',
        price: typeof item.price === 'number' && Number.isFinite(item.price) ? item.price : 0,
        interval: typeof item.interval === 'string' ? item.interval : 'monthly',
        included_tokens:
          typeof item.included_tokens === 'number' && Number.isFinite(item.included_tokens)
            ? item.included_tokens
            : 0,
        balance_cap:
          typeof item.balance_cap === 'number' && Number.isFinite(item.balance_cap)
            ? item.balance_cap
            : 0,
        storage_bytes: typeof item.storage_bytes === 'number' ? item.storage_bytes : undefined,
        storage_label: typeof item.storage_label === 'string' ? item.storage_label : undefined,
        is_public: typeof item.is_public === 'boolean' ? item.is_public : undefined,
        is_active: typeof item.is_active === 'boolean' ? item.is_active : undefined,
        credits_rollover: typeof item.credits_rollover === 'boolean' ? item.credits_rollover : undefined,
        sort_order: typeof item.sort_order === 'number' ? item.sort_order : undefined,
        discount_annual: typeof item.discount_annual === 'number' ? item.discount_annual : undefined,
        discount_3yr: typeof item.discount_3yr === 'number' ? item.discount_3yr : undefined,
      }))
      .filter((p) => p.name.length > 0);
  }

  async getBillingPricingSchema(opts?: { silent?: boolean }): Promise<Record<string, unknown>> {
    return await this.request<Record<string, unknown>>('/v1/billing/pricing-schema', {
      method: 'GET',
      silent: opts?.silent,
    });
  }

  async createBillingCheckoutSession(
    plan: string,
    period: string = 'monthly',
    provider?: string
  ): Promise<{
    checkout_url?: string;
    redirect_url?: string;
    url?: string;
    client_secret?: string;
    publishable_key?: string;
    session_id?: string;
    payment_intent_id?: string;
    provider?: string;
    mode?: string;
    crypto_address?: string;
    crypto_network?: string;
    currency?: string;
    succeeded?: boolean;
    requires_action?: boolean;
  }> {
    const cleanPlan = plan.trim().toLowerCase();
    const cleanPeriod = period.trim().toLowerCase() || 'monthly';
    const body: Record<string, unknown> = { plan: cleanPlan, period: cleanPeriod };
    if (provider && provider.trim()) {
      body.provider = provider.trim();
    }
    try {
      return await this.request(
        '/v1/billing/checkout',
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      );
    } catch (err) {
      if (err instanceof ApiRequestError && (err.status === 404 || err.status === 405)) {
        return await this.request(
          '/v1/billing/subscribe',
          {
            method: 'POST',
            body: JSON.stringify({ plan_id: cleanPlan, period: cleanPeriod }),
          }
        );
      }
      throw err;
    }
  }

  async getBillingPaymentProviders(opts?: { silent?: boolean }): Promise<Record<string, unknown>> {
    return await this.request<Record<string, unknown>>('/v1/billing/payment-providers', {
      method: 'GET',
      silent: opts?.silent,
    });
  }

  async getBillingPaymentMethods(opts?: { silent?: boolean }): Promise<unknown> {
    return await this.request<unknown>('/v1/billing/payment-methods', {
      method: 'GET',
      silent: opts?.silent,
    });
  }

  async setupBillingPaymentMethod(provider?: string): Promise<{
    client_secret?: string;
    provider?: string;
    publishable_key?: string;
    redirect_url?: string;
  }> {
    const body = provider && provider.trim() ? { provider: provider.trim() } : {};
    return await this.request('/v1/billing/payment-methods/setup', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async setDefaultBillingPaymentMethod(methodId: string): Promise<{ status?: string }> {
    const cleanId = encodeURIComponent(methodId.trim());
    return await this.request<{ status?: string }>(`/v1/billing/payment-methods/${cleanId}/default`, {
      method: 'PUT',
    });
  }

  async deleteBillingPaymentMethod(methodId: string): Promise<{ status?: string }> {
    const cleanId = encodeURIComponent(methodId.trim());
    return await this.request<{ status?: string }>(`/v1/billing/payment-methods/${cleanId}`, {
      method: 'DELETE',
    });
  }

  async getBillingTopUpConfig(opts?: { silent?: boolean }): Promise<Record<string, unknown>> {
    return await this.request<Record<string, unknown>>('/v1/billing/topup-config', {
      method: 'GET',
      silent: opts?.silent,
    });
  }

  async createBillingTopUp(req: {
    tokens: number;
    price_cents: number;
    provider?: string;
    off_session?: boolean;
    save_payment_method?: boolean;
    purchase_key?: string;
  }): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = {
      tokens: Math.round(req.tokens),
      price_cents: Math.round(req.price_cents),
    };
    if (req.provider && req.provider.trim()) body.provider = req.provider.trim();
    if (typeof req.off_session === 'boolean') body.off_session = req.off_session;
    if (typeof req.save_payment_method === 'boolean') body.save_payment_method = req.save_payment_method;
    if (req.purchase_key && req.purchase_key.trim()) body.purchase_key = req.purchase_key.trim();
    return await this.request<Record<string, unknown>>('/v1/billing/topup', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async createBillingPortalSession(provider?: string): Promise<{ url?: string }> {
    const body = provider && provider.trim() ? { provider: provider.trim() } : {};
    return await this.request<{ url?: string }>('/v1/billing/portal', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async listSharedConversations(limit = 100): Promise<import('../types').ConversationSummary[]> {
    const lim = Math.max(1, Math.min(200, Math.round(limit)));
    try {
      const body = await this.request<Record<string, unknown> | unknown[]>(
        `/v1/conversations/shared?limit=${lim}`,
        { method: 'GET', silent: true }
      );
      const rawList = Array.isArray(body)
        ? body
        : Array.isArray(body?.conversations)
          ? body.conversations
          : Array.isArray(body?.items)
            ? body.items
            : Array.isArray(body?.data)
              ? body.data
              : [];
      const out: import('../types').ConversationSummary[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
        const id = str(r.id) || str(r.conversation_id);
        if (!id) continue;
        const access = normalizeResourceAccess(r.access, {
          owner_id: str(r.owner_id) || null,
          owner_label: str(r.owner_label) || str(r.owner_email) || null,
          my_role: str(r.my_role) || str(r.role) || null,
          my_right: str(r.my_right) || str(r.right) || null,
          shared: true,
          direction: str(r.direction) || 'incoming',
          share_id: str(r.share_id) || null,
          via: str(r.via) || 'direct',
        });
        out.push({
          id,
          title: str(r.title) || str(r.name) || `Conversation ${id.slice(0, 8)}`,
          room_id: str(r.room_id),
          room_name: str(r.room_name),
          surface: str(r.surface) || str(r.primary_surface) || 'shared',
          updated_at: str(r.updated_at) || str(r.last_message_at) || new Date().toISOString(),
          message_count: typeof r.message_count === 'number' ? r.message_count : 0,
          last_message_preview: str(r.preview) || str(r.last_message_preview) || null,
          pinned: Boolean(r.pinned),
          archived: Boolean(r.archived),
          project_id: str(r.project_id) || null,
          owner_id: str(r.owner_id) || access?.owner_id || null,
          owner_label: str(r.owner_label) || str(r.owner_email) || access?.owner_label || null,
          my_role: str(r.my_role) || str(r.role) || access?.role || null,
          my_right: str(r.my_right) || str(r.right) || access?.right || null,
          direction: str(r.direction) || 'incoming',
          via: str(r.via) || access?.via || null,
          share_id: str(r.share_id) || access?.share_id || null,
          shared: true,
          access: access ?? null,
        });
      }
      return out;
    } catch (err) {
      if (err instanceof ApiRequestError && isDoorMissing(err)) return [];
      return [];
    }
  }

  async getConversationMessages(
    conversationId: string,
    limit = 100,
    ownerId?: string | null,
    opts?: { after_seq?: number | null; before_seq?: number | null }
  ): Promise<import('../types').ConversationMessage[]> {
    const cid = conversationId.trim();
    const lim = Math.max(1, Math.min(250, Math.round(limit)));
    const qs = new URLSearchParams({ limit: String(lim) });
    const cleanOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
    if (cleanOwner) qs.set('owner_id', cleanOwner);
    if (typeof opts?.after_seq === 'number' && Number.isFinite(opts.after_seq) && opts.after_seq >= 0) {
      qs.set('after_seq', String(Math.floor(opts.after_seq)));
    } else if (typeof opts?.before_seq === 'number' && Number.isFinite(opts.before_seq) && opts.before_seq > 0) {
      qs.set('before_seq', String(Math.floor(opts.before_seq)));
    }
    const raw = await this.request<Record<string, unknown> | unknown[]>(
      `/v1/conversations/${encodeURIComponent(cid)}/messages?${qs.toString()}`,
      { method: 'GET' }
    );
    const arr = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.messages)
        ? raw.messages
        : Array.isArray(raw?.items)
          ? raw.items
          : Array.isArray(raw?.data)
            ? raw.data
            : [];
    return arr
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m, idx) => ({
        id: String(m.id ?? m.message_id ?? `msg_${idx}`),
        role: String(m.role ?? m.sender ?? 'assistant'),
        content: String(m.content ?? m.text ?? m.body ?? ''),
        created_at: String(m.created_at ?? m.timestamp ?? m.ts ?? ''),
        surface: typeof m.surface === 'string' ? m.surface : null,
        model: typeof m.model === 'string' ? m.model : typeof m.model_tier === 'string' ? m.model_tier : null,
        seq: typeof m.seq === 'number' && Number.isFinite(m.seq) ? m.seq : null,
        client_msg_id: typeof m.client_msg_id === 'string' && m.client_msg_id.trim() ? m.client_msg_id.trim() : null,
        status: typeof m.status === 'string' ? m.status : null,
        type: typeof m.type === 'string' ? m.type : null,
        actor_id: typeof m.actor_id === 'string' ? m.actor_id : null,
        sender_id: typeof m.sender_id === 'string' ? m.sender_id : null,
        attachments: Array.isArray(m.attachments)
          ? (m.attachments as import('../types').ChatAttachmentRef[])
          : null,
        guide: Array.isArray(m.guide)
          ? m.guide.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
          : typeof m.guide === 'string' && m.guide.trim()
            ? [m.guide.trim()]
            : null,
        metadata:
          m.metadata && typeof m.metadata === 'object' && !Array.isArray(m.metadata)
            ? (m.metadata as Record<string, unknown>)
            : null,
        optimistic_state: 'sent' as const,
      }));
  }

  async getRealtimeEventsContract(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/v1/events/contract', { method: 'GET' });
  }

  async createConversation(
    title: string,
    _roomId?: string,
    projectId?: string | null
  ): Promise<Record<string, unknown>> {
    const cleanPid = typeof projectId === 'string' && projectId.trim() ? projectId.trim() : null;
    const body: Record<string, unknown> = { title, primary_surface: getClientSurface() };
    if (cleanPid) {
      body.project_id = cleanPid;
    }
    try {
      return await this.request('/v1/conversations', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (cleanPid && err instanceof ApiRequestError && err.status === 422) {
        return this.request('/v1/conversations', {
          method: 'POST',
          body: JSON.stringify({ title, primary_surface: getClientSurface() }),
        });
      }
      throw err;
    }
  }

  async sendChatMessage(params: {
    text: string;
    conversation_id?: string;
    ext_id?: string;
    client_msg_id?: string;
    attachments?: unknown[];
    voice_mode?: 'off' | 'live';
    owner_id?: string | null;
  }): Promise<import('../types').ChatSendResponse> {
    const cleanText = String(params.text ?? '').trim();
    if (!cleanText) {
      throw new Error('Message text must not be empty');
    }
    const surface = getClientSurface();
    const body: Record<string, unknown> = {
      text: cleanText,
      surface,
    };
    const cid = typeof params.conversation_id === 'string' ? params.conversation_id.trim() : '';
    if (cid && /^[A-Za-z0-9_-]{1,128}$/.test(cid)) {
      body.conversation_id = cid;
    }
    const eid = typeof params.ext_id === 'string' ? params.ext_id.trim() : '';
    if (eid && /^[A-Za-z0-9_.-]{1,128}$/.test(eid)) {
      body.ext_id = eid;
    }
    const cmid = typeof params.client_msg_id === 'string' ? params.client_msg_id.trim() : '';
    if (cmid && /^[A-Za-z0-9_.:-]{1,128}$/.test(cmid)) {
      body.client_msg_id = cmid;
    }
    const oid = typeof params.owner_id === 'string' ? params.owner_id.trim() : '';
    if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
      body.owner_id = oid;
    }
    if (Array.isArray(params.attachments) && params.attachments.length > 0) {
      const validAtt = params.attachments
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .slice(0, 20);
      if (validAtt.length > 0) {
        body.attachments = validAtt;
      }
    }
    if (params.voice_mode === 'live' || params.voice_mode === 'off') {
      body.voice_mode = params.voice_mode;
    }

    try {
      return await this.request('/v1/chat/send', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (
        surface === 'ios' &&
        err instanceof ApiRequestError &&
        err.status === 400 &&
        /surface/i.test(err.detail || err.message)
      ) {
        return this.request('/v1/chat/send', {
          method: 'POST',
          body: JSON.stringify({ ...body, surface: 'ios-phone' }),
        });
      }
      throw err;
    }
  }

  /**
   * POST /v1/conversations/{id}/control — canonical control act (steer | cancel | mode) with optional owner_id.
   */
  async controlConversation(
    conversationId: string,
    payload: import('../types').ConversationControlPayload
  ): Promise<import('../types').ConversationControlResponse> {
    const cid = conversationId.trim();
    if (!cid) {
      return { ok: false, status: 422, error: 'Missing conversation_id' };
    }
    const body: Record<string, unknown> = {
      action: payload.action,
      surface: payload.surface?.trim() || getClientSurface(),
    };
    if (typeof payload.text === 'string' && payload.text.trim()) {
      body.text = payload.text.trim();
    }
    if (typeof payload.mode === 'string' && payload.mode.trim()) {
      body.mode = payload.mode.trim();
    }
    if (typeof payload.turn_id === 'string' && payload.turn_id.trim()) {
      body.turn_id = payload.turn_id.trim();
    }
    if (typeof payload.client_msg_id === 'string' && payload.client_msg_id.trim()) {
      body.client_msg_id = payload.client_msg_id.trim();
    }
    const oid = typeof payload.owner_id === 'string' ? payload.owner_id.trim() : '';
    let qs = '';
    if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
      body.owner_id = oid;
      qs = `?owner_id=${encodeURIComponent(oid)}`;
    }
    try {
      const res = await this.request<Record<string, unknown>>(
        `/v1/conversations/${encodeURIComponent(cid)}/control${qs}`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      );
      return {
        ok: res?.ok !== false,
        status: 200,
        action: typeof res?.action === 'string' ? res.action : payload.action,
        conversation_id: typeof res?.conversation_id === 'string' ? res.conversation_id : cid,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return { ok: false, status: err.status, conversation_id: cid, error: err.detail };
      }
      return {
        ok: false,
        status: 0,
        conversation_id: cid,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * POST /v1/conversations/{id}/steer — injects instruction into an active coding session with optional owner_id.
   */
  async steerConversation(
    conversationId: string,
    payload: import('../types').ConversationSteerPayload
  ): Promise<import('../types').ConversationControlResponse> {
    const cid = conversationId.trim();
    const cleanText = String(payload.text ?? '').trim();
    if (!cid || !cleanText) {
      return { ok: false, status: 422, error: 'Missing conversation_id or text' };
    }
    const body: Record<string, unknown> = {
      text: cleanText,
      surface: payload.surface?.trim() || getClientSurface(),
    };
    if (typeof payload.client_msg_id === 'string' && payload.client_msg_id.trim()) {
      body.client_msg_id = payload.client_msg_id.trim();
    }
    const oid = typeof payload.owner_id === 'string' ? payload.owner_id.trim() : '';
    let qs = '';
    if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
      body.owner_id = oid;
      qs = `?owner_id=${encodeURIComponent(oid)}`;
    }
    try {
      const res = await this.request<Record<string, unknown>>(
        `/v1/conversations/${encodeURIComponent(cid)}/steer${qs}`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      );
      return {
        ok: res?.ok !== false,
        status: 200,
        action: 'steer',
        conversation_id: typeof res?.conversation_id === 'string' ? res.conversation_id : cid,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return { ok: false, status: err.status, conversation_id: cid, error: err.detail };
      }
      return {
        ok: false,
        status: 0,
        conversation_id: cid,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private extractUserIdFromToken(): string | null {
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

  async uploadChatFile(params: {
    name: string;
    mime_type?: string;
    size: number;
    data_base64: string;
    user_id?: string;
  }): Promise<ChatFileUploadResult> {
    if (params.data_base64.length > 38 * 1024 * 1024) {
      return {
        ok: false,
        status: 413,
        payment_required: false,
        items: [],
        rejected: [{ name: params.name, reason: 'File exceeds 29 MB upload limit' }],
        error: 'File exceeds 29 MB upload limit',
      };
    }

    let userId = params.user_id?.trim() || this.extractUserIdFromToken();
    if (!userId) {
      const me = await this.getMe();
      userId = me.user_id || me.imperal_id || me.id || '';
    }
    if (!userId) {
      throw new Error('Could not resolve user_id for file upload');
    }

    const mime = (params.mime_type || '').trim() || 'application/octet-stream';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    applyBrowserAuthHeader(headers, this.token);

    const resp = await gatewayFetch(`${this.baseUrl}/v1/extensions/file-reader/call`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        user_id: userId,
        function: 'receive_files',
        params: {
          files: [
            {
              data_base64: params.data_base64,
              name: params.name,
              mime_type: mime,
              size: params.size,
            },
          ],
        },
      }),
    });

    const status = resp.status;
    const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    const extractMsg = (): string | undefined => {
      for (const k of ['detail', 'error', 'message', 'summary']) {
        const v = payload[k];
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
      return undefined;
    };

    if (status === 402) {
      return {
        ok: false,
        status: 402,
        payment_required: true,
        items: [],
        rejected: [],
        error: extractMsg() || 'File Reader subscription required (HTTP 402)',
      };
    }

    if (status < 200 || status >= 300) {
      return {
        ok: false,
        status,
        payment_required: false,
        items: [],
        rejected: [],
        error: extractMsg() || `Gateway HTTP ${status}`,
      };
    }

    const extStatus = typeof payload.status === 'string' ? payload.status : undefined;
    const data =
      payload.data && typeof payload.data === 'object'
        ? (payload.data as Record<string, unknown>)
        : payload;

    const rawItems = Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.received)
        ? data.received
        : [];
    const items: ChatUploadedAttachment[] = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const el = raw as Record<string, unknown>;
      const fidRaw = el.file_id ?? el.id;
      if (typeof fidRaw !== 'string' || !fidRaw.trim()) continue;
      const itemNameRaw = el.name ?? el.filename;
      items.push({
        file_id: fidRaw.trim(),
        name:
          typeof itemNameRaw === 'string' && itemNameRaw.trim()
            ? itemNameRaw.trim()
            : params.name,
        mime_type: typeof el.mime_type === 'string' ? el.mime_type : mime,
        size: typeof el.size === 'number' ? el.size : params.size,
      });
    }

    const rejected: ChatFileUploadRejected[] = Array.isArray(data.rejected)
      ? (data.rejected as ChatFileUploadRejected[])
      : [];
    const rejectedReason = rejected[0]
      ? [rejected[0].reason, rejected[0].message, rejected[0].error].find(
          (v): v is string => typeof v === 'string' && v.trim().length > 0
        )
      : undefined;

    const ok =
      (extStatus ? extStatus === 'success' : true) &&
      items.length > 0 &&
      rejected.length === 0;

    return {
      ok,
      status,
      payment_required: false,
      items,
      rejected,
      error: ok
        ? undefined
        : rejectedReason || extractMsg() || 'File upload rejected by File Reader',
    };
  }

  async pollChatTurnLive(
    assistantMessageId: string,
    after: string = '0-0'
  ): Promise<{
    assistant_message_id?: string;
    phase?: string;
    delta?: string;
    text?: string;
    done?: boolean;
    error?: string | null;
    cursor?: string;
  }> {
    const afterPattern = /^[0-9]{1,20}-[0-9]{1,10}$/;
    const cursor = after && afterPattern.test(after.trim()) ? after.trim() : '0-0';
    return this.request(
      `/v1/chat/turn/${encodeURIComponent(assistantMessageId)}/live?after=${encodeURIComponent(cursor)}`
    );
  }

  async stopChatTurn(params?: {
    assistant_message_id?: string;
    workflow_id?: string;
    conversation_id?: string;
  }): Promise<Record<string, unknown>> {
    return this.request('/v1/chat/stop', {
      method: 'POST',
      body: JSON.stringify(params || {}),
    });
  }

  async getChatMessages(limit: number = 50): Promise<Record<string, unknown>> {
    return this.request(`/v1/chat/messages?limit=${encodeURIComponent(String(limit))}`);
  }

  /**
   * Browser-fallback SSE fetch wrapper with explicit connect timeout and external AbortSignal binding.
   * Clears the connect timeout as soon as response headers arrive so long-lived agent SSE turns are never cut short.
   */
  private async fetchSseResponse(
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
        timeoutSignal?.reason ?? new DOMException(`SSE connect timeout after ${connectTimeoutMs}ms`, 'TimeoutError')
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
        // Keep external abort forwarding detached once response headers are returned;
        // the caller cancels reader directly via `signal.addEventListener('abort', ...)`.
        signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async streamChatTurn(
    assistantMessageId: string,
    options: {
      after?: string;
      signal?: AbortSignal;
      connectTimeoutMs?: number;
      onEvent?: (evt: { id: string; event: string; data: Record<string, unknown> }) => void;
      onError?: (err: Error) => void;
      onDone?: () => void;
    } = {}
  ): Promise<{ lastId: string; closedByEof: boolean; events: string[] }> {
    const { signal, connectTimeoutMs = 30_000, onEvent, onError, onDone } = options;
    const afterPattern = /^[0-9]{1,20}-[0-9]{1,10}$/;
    let after = options.after && afterPattern.test(options.after) ? options.after : '0-0';
    const seenEvents: string[] = [];
    let reopened = 0;
    let closedByEof = false;
    let sawDone = false;

    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
    };
    applyBrowserAuthHeader(headers, this.token);

    try {
      while (true) {
        if (signal?.aborted) break;
        const url = `${this.baseUrl}/v1/chat/turn/${encodeURIComponent(assistantMessageId)}/stream?after=${encodeURIComponent(after)}`;
        let response = await this.fetchSseResponse(url, headers, signal, connectTimeoutMs);

        if (response.status === 401) {
          const fresh = await this.refreshTokenOnUnauthorized();
          if (fresh) {
            applyBrowserAuthHeader(headers, fresh, { overwrite: true });
            response = await this.fetchSseResponse(url, headers, signal, connectTimeoutMs);
          }
        }

        if (!response.ok) {
          let detail = `${response.status} ${response.statusText}`;
          try {
            const body = await response.json();
            detail = body.detail || body.message || detail;
          } catch {
            // fallback
          }
          throw new Error(`API Error [${response.status}]: ${detail}`);
        }

        if (!response.body || typeof response.body.getReader !== 'function') {
          break;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let curId = '';
        let curEvent = 'message';
        let dataLines: string[] = [];
        let reopenAfter: string | null = null;
        let failedReopen = false;

        const dispatch = () => {
          if (dataLines.length === 0 && !curId && curEvent === 'message') return;
          const eid = curId || after;
          if (afterPattern.test(eid)) after = eid;
          const raw = dataLines.join('\n');
          dataLines = [];
          const evType = curEvent || 'message';
          curEvent = 'message';
          curId = '';

          let parsed: Record<string, unknown> = {};
          if (raw.trim()) {
            try {
              parsed = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              parsed = { raw };
            }
          }
          if (evType === 'done') {
            sawDone = true;
          }
          seenEvents.push(evType);
          onEvent?.({ id: eid, event: evType, data: parsed });
        };

        const abortHandler = () => {
          reader.cancel().catch(() => {});
        };
        signal?.addEventListener('abort', abortHandler, { once: true });

        let readError: unknown = null;
        try {
          while (true) {
            if (signal?.aborted) {
              await reader.cancel().catch(() => {});
              break;
            }
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            let idx: number;
            while ((idx = buffer.indexOf('\n')) !== -1) {
              const line = buffer.slice(0, idx).replace(/\r$/, '');
              buffer = buffer.slice(idx + 1);

              if (!line) {
                dispatch();
                continue;
              }
              if (line.startsWith(':')) {
                const comment = line.slice(1).trim();
                if (comment.startsWith('reopen after=')) {
                  const candidate = comment.slice('reopen after='.length).trim();
                  if (afterPattern.test(candidate)) reopenAfter = candidate;
                } else if (comment.startsWith('failed, reopen')) {
                  failedReopen = true;
                }
                continue;
              }
              if (line.startsWith('id:')) {
                curId = line.slice(3).trim();
              } else if (line.startsWith('event:')) {
                curEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
          }
          dispatch();
        } catch (err: unknown) {
          if (signal?.aborted) {
            throw err;
          }
          readError = err;
        } finally {
          signal?.removeEventListener('abort', abortHandler);
          reader.releaseLock();
        }

        if (sawDone) {
          closedByEof = true;
          break;
        }
        if (reopenAfter && reopened < 8) {
          reopened += 1;
          after = reopenAfter;
          continue;
        }
        if (readError !== null) {
          if (reopened < 8) {
            reopened += 1;
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          throw readError instanceof Error ? readError : new Error(String(readError));
        }
        if (failedReopen && reopened < 3) {
          reopened += 1;
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        break;
      }

      onDone?.();
      return { lastId: after, closedByEof, events: seenEvents };
    } catch (err: unknown) {
      if (signal?.aborted) {
        throw err;
      }
      const errorObj = err instanceof Error ? err : new Error(String(err));
      onError?.(errorObj);
      throw errorObj;
    }
  }

  private sanitizeHttpUrl(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private normalizeMarketplaceApp(raw: Record<string, unknown>): ExtensionApp {
    const appId = String(raw.app_id || raw.id || '').trim();
    const displayName = String(raw.display_name || raw.title || raw.name || appId);
    const shortDesc = String(raw.short_description || raw.description || '');
    const longDesc = typeof raw.long_description === 'string' ? raw.long_description : undefined;
    const isInstalled =
      typeof raw.is_installed === 'boolean'
        ? raw.is_installed
        : typeof raw.installed === 'boolean'
          ? raw.installed
          : undefined;
    const devName = String(raw.developer_name || raw.developer_nickname || raw.author || '');
    const tools = Array.isArray(raw.tools)
      ? raw.tools
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
          .map((t) => ({
            name: String(t.name || '').trim(),
            description: typeof t.description === 'string' ? t.description : undefined,
            price: typeof t.price === 'number' && Number.isFinite(t.price) ? t.price : undefined,
          }))
          .filter((t) => t.name.length > 0)
      : undefined;
    return {
      ...(raw as Partial<ExtensionApp>),
      id: typeof raw.id === 'string' ? raw.id : appId,
      app_id: appId,
      display_name: displayName,
      title: typeof raw.title === 'string' ? raw.title : displayName,
      name: typeof raw.name === 'string' ? raw.name : displayName,
      short_description: shortDesc,
      description: typeof raw.description === 'string' ? raw.description : shortDesc,
      long_description: longDesc,
      category: String(raw.category || ''),
      category_id: typeof raw.category_id === 'string' ? raw.category_id : undefined,
      category_name: typeof raw.category_name === 'string' ? raw.category_name : undefined,
      category_icon: typeof raw.category_icon === 'string' ? raw.category_icon : undefined,
      category_group: typeof raw.category_group === 'string' ? raw.category_group : undefined,
      website_url: this.sanitizeHttpUrl(raw.website_url),
      support_url: this.sanitizeHttpUrl(raw.support_url),
      git_url: this.sanitizeHttpUrl(raw.git_url),
      pricing_model: String(raw.pricing_model || 'free'),
      install_count: Number(raw.install_count ?? 0) || 0,
      total_actions: Number(raw.total_actions ?? 0) || 0,
      avg_rating: Number(raw.avg_rating ?? 0) || 0,
      review_count: Number(raw.review_count ?? 0) || 0,
      featured: Boolean(raw.featured),
      tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
      developer_id: String(raw.developer_id || ''),
      developer_name: devName,
      developer_nickname: typeof raw.developer_nickname === 'string' ? raw.developer_nickname : undefined,
      tools,
      tool_count: typeof raw.tool_count === 'number' ? raw.tool_count : tools?.length,
      version: typeof raw.version === 'string' ? raw.version : undefined,
      changelog: typeof raw.changelog === 'string' ? raw.changelog : undefined,
      is_installed: isInstalled,
      installed: isInstalled,
      is_system: typeof raw.is_system === 'boolean' ? raw.is_system : undefined,
      system: typeof raw.system === 'boolean' ? raw.system : undefined,
      hidden: typeof raw.hidden === 'boolean' ? raw.hidden : undefined,
      is_hidden: typeof raw.is_hidden === 'boolean' ? raw.is_hidden : undefined,
      internal: typeof raw.internal === 'boolean' ? raw.internal : undefined,
      is_internal: typeof raw.is_internal === 'boolean' ? raw.is_internal : undefined,
      is_public: typeof raw.is_public === 'boolean' ? raw.is_public : undefined,
      listed: typeof raw.listed === 'boolean' ? raw.listed : undefined,
      published: typeof raw.published === 'boolean' ? raw.published : undefined,
      visibility: typeof raw.visibility === 'string' ? raw.visibility : undefined,
      status: typeof raw.status === 'string' ? raw.status : undefined,
      created_at: String(raw.created_at || ''),
    };
  }

  getMarketplaceAppIconUrl(appId: string): string {
    const cleanId = appId.trim();
    if (!cleanId) return '';
    return `${this.baseUrl}/v1/marketplace/apps/${encodeURIComponent(cleanId)}/icon`;
  }

  async getMarketplaceAppsPage(params: {
    search?: string;
    category?: string;
    sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
    page?: number;
    per_page?: number;
  } = {}): Promise<MarketplaceListResponse> {
    const qs = new URLSearchParams();
    qs.set('sort', params.sort || 'installs');
    qs.set('page', String(Math.max(1, params.page ?? 1)));
    qs.set('per_page', String(Math.min(500, Math.max(1, params.per_page ?? 50))));
    if (params.category && params.category !== 'all') {
      qs.set('category', params.category);
    }
    if (params.search && params.search.trim()) {
      qs.set('search', params.search.trim());
    }

    const data = await this.request<
      | ExtensionApp[]
      | {
          apps?: Array<Record<string, unknown>>;
          extensions?: Array<Record<string, unknown>>;
          total?: number;
          page?: number;
          per_page?: number;
          pages?: number;
        }
    >(`/v1/marketplace/apps?${qs.toString()}`);

    const rawList = Array.isArray(data)
      ? (data as unknown as Array<Record<string, unknown>>)
      : (data.apps ?? data.extensions ?? []);
    const apps = filterMarketplaceCatalogApps(
      rawList.map((item) => this.normalizeMarketplaceApp(item))
    );

    const total = Array.isArray(data) ? apps.length : Number(data.total ?? apps.length) || apps.length;
    const page = Array.isArray(data) ? 1 : Number(data.page ?? (params.page ?? 1)) || 1;
    const perPage = Array.isArray(data) ? apps.length || 50 : Number(data.per_page ?? (params.per_page ?? 50)) || 50;
    const pages = Array.isArray(data) ? 1 : Math.max(1, Number(data.pages ?? 1) || 1);

    return { apps, total, page, per_page: perPage, pages };
  }

  async getMarketplaceApps(options?: {
    sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
    onFirstPage?: (apps: ExtensionApp[], meta: { total: number; pages: number }) => void;
  }): Promise<ExtensionApp[]> {
    const sort = options?.sort || 'installs';
    const first = await this.getMarketplaceAppsPage({ sort, page: 1, per_page: 50 });
    const seen = new Map<string, ExtensionApp>();
    for (const app of first.apps as ExtensionApp[]) {
      seen.set(app.app_id, app);
    }
    const firstMerged = Array.from(seen.values());
    options?.onFirstPage?.(firstMerged, { total: first.total, pages: first.pages });

    const maxPages = Math.min(first.pages, 20);
    for (let page = 2; page <= maxPages; page++) {
      const next = await this.getMarketplaceAppsPage({ sort, page, per_page: 50 });
      for (const app of next.apps as ExtensionApp[]) {
        if (!seen.has(app.app_id)) {
          seen.set(app.app_id, app);
        }
      }
      if (next.apps.length === 0) break;
    }

    return Array.from(seen.values());
  }

  async getMarketplaceCategories(lang = 'en', includeAll = true): Promise<MarketplaceCategoryCount[]> {
    const qs = new URLSearchParams();
    if (lang) qs.set('lang', lang);
    if (includeAll) qs.set('all', 'true');
    const data = await this.request<
      MarketplaceCategoryCount[] | { categories?: MarketplaceCategoryCount[] }
    >(`/v1/marketplace/categories?${qs.toString()}`);
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data.categories)
        ? data.categories
        : [];
    return filterMarketplaceCategories(list);
  }

  async getMarketplaceAppDetail(appId: string): Promise<ExtensionApp> {
    const data = await this.request<Record<string, unknown>>(
      `/v1/marketplace/apps/${encodeURIComponent(appId.trim())}`
    );
    return this.normalizeMarketplaceApp(data);
  }

  async getMarketplaceAppReviews(appId: string, limit = 20): Promise<MarketplaceReview[]> {
    const perPage = Math.min(50, Math.max(1, Math.trunc(limit)));
    const data = await this.request<
      MarketplaceReview[] | { reviews?: MarketplaceReview[]; items?: MarketplaceReview[] }
    >(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/reviews?per_page=${perPage}`);
    if (Array.isArray(data)) return data;
    return data.reviews ?? data.items ?? [];
  }

  async installExtension(appId: string): Promise<unknown> {
    return this.request(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/install`, {
      method: 'POST',
    });
  }

  async uninstallExtension(appId: string): Promise<unknown> {
    return this.request(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/install`, {
      method: 'DELETE',
    });
  }

  async getInstalledExtensions(): Promise<ExtensionApp[]> {
    const data = await this.request<
      | Array<Record<string, unknown>>
      | { apps?: Array<Record<string, unknown>>; extensions?: Array<Record<string, unknown>> }
    >('/v1/me/extensions');
    const rawList = Array.isArray(data) ? data : (data.extensions ?? data.apps ?? []);
    const hiddenMetaIds = new Set(['marketplace', 'system', 'kernel', 'gateway', 'auth']);
    return rawList
      .map((item) => this.normalizeMarketplaceApp(item))
      .filter((app) => {
        if (!app.app_id) return false;
        const id = app.app_id.toLowerCase();
        if (hiddenMetaIds.has(id)) return false;
        if (app.hidden === true || app.is_hidden === true) return false;
        const rawRec = app as unknown as Record<string, unknown>;
        const isOwner = rawRec.is_owner === true;
        const isSystem =
          app.is_system === true ||
          app.system === true ||
          (app.category || '').trim().toLowerCase() === 'system';
        if (app.is_installed === false && !isOwner && !isSystem) return false;
        return true;
      });
  }

  async callExtension(
    appId: string,
    fnOrAction: string,
    params: Record<string, unknown> = {},
    userId?: string,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ): Promise<unknown> {
    let resolvedUserId = userId?.trim() || this.extractUserIdFromToken() || '';
    if (!resolvedUserId) {
      try {
        const me = await this.getMe();
        resolvedUserId = String(me.user_id || me.imperal_id || me.id || '').trim();
      } catch {
        // leave empty if unauthenticated
      }
    }
    const payload: Record<string, unknown> = {
      function: fnOrAction,
      action: fnOrAction,
      params,
    };
    if (resolvedUserId) {
      payload.user_id = resolvedUserId;
    }
    return this.request(`/v1/extensions/${encodeURIComponent(appId)}/call`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: opts?.signal,
      silent: opts?.silent,
    });
  }

  async callExtensionBatch(
    appId: string,
    calls: Array<{ function: string; params?: Record<string, unknown> }>,
    userId?: string,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ): Promise<unknown> {
    let resolvedUserId = userId?.trim() || this.extractUserIdFromToken() || '';
    if (!resolvedUserId) {
      try {
        const me = await this.getMe();
        resolvedUserId = String(me.user_id || me.imperal_id || me.id || '').trim();
      } catch {
        // leave empty if unauthenticated
      }
    }
    const payload: Record<string, unknown> = {
      calls: calls.map((c) => ({
        function: c.function,
        params: c.params ?? {},
      })),
    };
    if (resolvedUserId) {
      payload.user_id = resolvedUserId;
    }
    return this.request(`/v1/extensions/${encodeURIComponent(appId)}/batch`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: opts?.signal,
      silent: opts?.silent,
    });
  }

  async callExtensionBatchStream(
    appId: string,
    calls: Array<{ function: string; params?: Record<string, unknown> }>,
    onFrame: (frame: { index?: number; function?: string; result?: Record<string, unknown> }) => void,
    userId?: string,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ): Promise<number> {
    let resolvedUserId = userId?.trim() || this.extractUserIdFromToken() || '';
    if (!resolvedUserId) {
      try {
        const me = await this.getMe();
        resolvedUserId = String(me.user_id || me.imperal_id || me.id || '').trim();
      } catch {
        // leave empty if unauthenticated
      }
    }
    const payload: Record<string, unknown> = {
      calls: calls.map((c) => ({
        function: c.function,
        params: c.params ?? {},
      })),
    };
    if (resolvedUserId) {
      payload.user_id = resolvedUserId;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson, application/json',
      'X-Imperal-Surface': getClientSurface(),
    };
    applyBrowserAuthHeader(headers, this.token);

    const url = `${this.baseUrl}/v1/extensions/${encodeURIComponent(appId)}/batch/stream`;
    let response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: opts?.signal,
    });

    if (response.status === 401) {
      const fresh = await this.refreshTokenOnUnauthorized();
      if (fresh) {
        applyBrowserAuthHeader(headers, fresh, { overwrite: true });
        response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: opts?.signal,
        });
      }
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} streaming extension batch for ${appId}`);
    }

    const emitLine = (rawLine: string, countRef: { count: number }) => {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith(':')) return;
      const jsonText = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
      if (!jsonText || jsonText === '[DONE]') return;
      try {
        const parsed = JSON.parse(jsonText) as {
          index?: number;
          function?: string;
          result?: Record<string, unknown>;
        };
        if (parsed && typeof parsed === 'object') {
          countRef.count += 1;
          onFrame(parsed);
        }
      } catch {
        // ignore malformed NDJSON keepalive fragments
      }
    };

    const countRef = { count: 0 };
    if (!response.body) {
      const fullText = await response.text();
      for (const line of fullText.split('\n')) {
        emitLine(line, countRef);
      }
      return countRef.count;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        if (opts?.signal?.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl !== -1) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          emitLine(line, countRef);
          nl = buffer.indexOf('\n');
        }
      }
      if (buffer.trim()) {
        emitLine(buffer, countRef);
      }
    } finally {
      reader.releaseLock();
    }
    return countRef.count;
  }

  async toggleExtensionEnabled(appId: string, enabled: boolean): Promise<{ ok: boolean }> {
    if (enabled) {
      await this.request(`/v1/me/extensions/disable/${encodeURIComponent(appId)}`, {
        method: 'DELETE',
      });
    } else {
      await this.request('/v1/me/extensions/disable', {
        method: 'POST',
        body: JSON.stringify({ app_id: appId }),
      });
    }
    return { ok: true };
  }

  async listAutomations(): Promise<unknown> {
    return this.request('/v1/automations');
  }

  async pauseAutomation(automationId: string): Promise<unknown> {
    return this.request(`/v1/automations/${encodeURIComponent(automationId)}/pause`, {
      method: 'POST',
    });
  }

  async resumeAutomation(automationId: string): Promise<unknown> {
    return this.request(`/v1/automations/${encodeURIComponent(automationId)}/resume`, {
      method: 'POST',
    });
  }

  async deleteAutomation(automationId: string): Promise<{ ok: boolean }> {
    await this.request(`/v1/automations/${encodeURIComponent(automationId)}`, {
      method: 'DELETE',
    });
    return { ok: true };
  }

  async getMySettings(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/v1/me/settings', { method: 'GET' });
  }

  async updateMySettings(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/v1/me/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  /** Reads canonical Zero-Trust security settings (`GET /v1/me/settings` -> `settings.security.*`). */
  async getSecuritySettings(): Promise<SecuritySettings> {
    const raw = await this.request<Record<string, unknown>>('/v1/me/settings', { method: 'GET' });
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
  }

  /** Updates canonical Zero-Trust security settings (`PATCH /v1/me/settings` with `{ security: patch }`). */
  async updateSecuritySettings(patch: Partial<SecuritySettings>): Promise<SecuritySettings> {
    const raw = await this.request<Record<string, unknown>>('/v1/me/settings', {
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
  }

  /**
   * Canonical one-bell notification feed (`GET /v1/me/notifications`), shared with Panel & Desktop.
   */
  async listMyNotifications(
    limit = 30,
    options?: { before?: number }
  ): Promise<{ available: boolean; items: BellNotification[]; unseen: number }> {
    try {
      const before = typeof options?.before === 'number' ? `&before=${options.before}` : '';
      const body = await this.request<{ items?: unknown[]; unseen?: number }>(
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
  }

  /**
   * Marks the account notification bell seen (`POST /v1/me/notifications/seen`).
   */
  async markMyNotificationsSeen(): Promise<void> {
    try {
      await this.request('/v1/me/notifications/seen', { method: 'POST' });
    } catch (err) {
      if (err instanceof ApiRequestError && isDoorMissing(err)) return;
      throw err;
    }
  }

  async gateway<T = unknown>(
    path: string,
    options: RequestInit & { silent?: boolean } = {}
  ): Promise<T> {
    const { silent: _silent, ...init } = options;
    return this.request<T>(path, init);
  }

  async listVoices(): Promise<unknown> {
    return this.request('/v1/voice/voices');
  }

  async getVoiceReplyPref(): Promise<{ reply_mode: string; voice_reply_mode?: string; voice?: string }> {
    return this.request('/v1/voice/reply-pref');
  }

  async setVoiceReplyPref(
    replyMode: string,
    _voice?: string
  ): Promise<{ reply_mode: string; voice_reply_mode?: string; voice?: string }> {
    // Live gateway `_ReplyPrefReq` accepts strictly `{ mode }` where mode is
    // `on | off | always | when_spoken` (never `voice` or `reply_mode`).
    const normalized = replyMode.trim().toLowerCase();
    const gatewayMode =
      normalized === 'off' || normalized === 'on' || normalized === 'always' || normalized === 'when_spoken'
        ? normalized
        : 'on';
    return this.request('/v1/voice/reply-pref', {
      method: 'PUT',
      body: JSON.stringify({ mode: gatewayMode }),
    });
  }

  async transcribeAudio(
    blob: Blob,
    filename = 'voice.webm'
  ): Promise<{ text: string; duration_s?: number | null; lang?: string | null; transcript?: string }> {
    const form = new FormData();
    form.append('audio', blob, filename);
    const headers: Record<string, string> = { Accept: 'application/json' };
    applyBrowserAuthHeader(headers, this.token);
    let response = await gatewayFetch(`${this.baseUrl}/v1/voice/stt`, {
      method: 'POST',
      headers,
      body: form,
    });
    if (!isTauriEnvironment() && response.status === 401) {
      const fresh = await this.refreshTokenOnUnauthorized();
      if (fresh) {
        applyBrowserAuthHeader(headers, fresh, { overwrite: true });
        const retryForm = new FormData();
        retryForm.append('audio', blob, filename);
        response = await gatewayFetch(`${this.baseUrl}/v1/voice/stt`, {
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
  }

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
    applyBrowserAuthHeader(headers, this.token);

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
      ? `${this.baseUrl}/v1/voice/speak/live`
      : `${this.baseUrl}/v1/voice/speak`;

    let response = await gatewayFetch(primaryUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(isLive ? livePayload : basePayload),
      responseBase64: true,
    });

    if (isLive && (response.status === 404 || response.status === 405 || response.status >= 500)) {
      response = await gatewayFetch(`${this.baseUrl}/v1/voice/speak`, {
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
  }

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
      }>('voice_live_ticket', { gateway_url: this.baseUrl });
      return {
        ticket: String(res?.ticket || ''),
        ws_url: typeof res?.ws_url === 'string' ? res.ws_url : undefined,
        expires_in: typeof res?.expires_in === 'number' ? res.expires_in : undefined,
        gateway_url: res?.gateway_url || this.baseUrl,
      };
    }
    const res = await this.request<{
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
      gateway_url: this.baseUrl,
    };
  }

  async getAgentsRoom(): Promise<unknown> {
    return this.request('/v1/agents');
  }

  async renameConversation(conversationId: string, title: string): Promise<unknown> {
    return this.updateConversation(conversationId, { title });
  }

  async updateConversation(
    conversationId: string,
    patch: { title?: string; pinned?: boolean; archived?: boolean; project_id?: string | null }
  ): Promise<unknown> {
    const body: Record<string, unknown> = {};
    if (typeof patch.title === 'string') body.title = patch.title;
    if (typeof patch.pinned === 'boolean') body.pinned = patch.pinned;
    if (typeof patch.archived === 'boolean') body.archived = patch.archived;
    if (patch.project_id !== undefined) {
      body.project_id =
        patch.project_id === null
          ? null
          : typeof patch.project_id === 'string' && patch.project_id.trim()
            ? patch.project_id.trim()
            : null;
    }
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  async listChatProjects(opts?: {
    include_archived?: boolean;
    silent?: boolean;
  }): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    version: number;
    projects: Array<Record<string, unknown>>;
    error?: string | null;
  }> {
    const qs = opts?.include_archived ? '?include_archived=true' : '?include_archived=false';
    try {
      const body = await this.request<Record<string, unknown>>(`/v1/chat/projects${qs}`, {
        method: 'GET',
      });
      const projects = Array.isArray(body?.projects)
        ? (body.projects as Array<Record<string, unknown>>)
        : Array.isArray(body)
          ? (body as Array<Record<string, unknown>>)
          : [];
      return {
        ok: true,
        status: 200,
        unsupported: false,
        version: typeof body?.version === 'number' ? body.version : 1,
        projects,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          version: 0,
          projects: [],
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        version: 0,
        projects: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async createChatProject(input: {
    name: string;
    description?: string | null;
    icon?: string | null;
    color?: string | null;
  }): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    project: Record<string, unknown> | null;
    error?: string | null;
  }> {
    const payload: Record<string, unknown> = { name: input.name.trim() };
    if (input.description !== undefined) payload.description = input.description;
    if (input.icon !== undefined) payload.icon = input.icon;
    if (input.color !== undefined) payload.color = input.color;
    try {
      const body = await this.request<Record<string, unknown>>('/v1/chat/projects', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const proj =
        body && typeof body.project === 'object' && body.project !== null
          ? (body.project as Record<string, unknown>)
          : body;
      return { ok: true, status: 201, unsupported: false, project: proj, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          project: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        project: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async updateChatProject(
    projectId: string,
    patch: {
      name?: string;
      description?: string | null;
      icon?: string | null;
      color?: string | null;
      archived?: boolean;
    }
  ): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    project: Record<string, unknown> | null;
    error?: string | null;
  }> {
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/chat/projects/${encodeURIComponent(projectId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      const proj =
        body && typeof body.project === 'object' && body.project !== null
          ? (body.project as Record<string, unknown>)
          : body;
      return { ok: true, status: 200, unsupported: false, project: proj, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          project: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        project: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async deleteChatProject(projectId: string): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    deleted_id?: string | null;
    unassigned_conversations?: number;
    error?: string | null;
  }> {
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/chat/projects/${encodeURIComponent(projectId)}`,
        { method: 'DELETE' }
      );
      return {
        ok: true,
        status: 200,
        unsupported: false,
        deleted_id: typeof body?.deleted_id === 'string' ? body.deleted_id : projectId,
        unassigned_conversations:
          typeof body?.unassigned_conversations === 'number' ? body.unassigned_conversations : 0,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getProjectMembers(projectId: string): Promise<import('../types').ProjectMembersResponse> {
    const cleanId = projectId.trim();
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/chat/projects/${encodeURIComponent(cleanId)}/members`,
        { method: 'GET', silent: true }
      );
      const rawList = Array.isArray(body?.members) ? body.members : [];
      const members: import('../types').ProjectMember[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
        const label = str(r.label) || str(r.email) || str(r.user_id) || str(r.share_id);
        if (!label) continue;
        const surfaces = Array.isArray(r.surfaces)
          ? r.surfaces.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          : undefined;
        members.push({
          share_id: str(r.share_id) || null,
          kind: str(r.kind) || 'user',
          label,
          role: str(r.role) || str(r.right) || 'view',
          right: str(r.right) || str(r.role) || null,
          status: str(r.status) || 'active',
          is_you: Boolean(r.is_you),
          user_id: str(r.user_id) || null,
          online: typeof r.online === 'boolean' ? r.online : undefined,
          surfaces,
          surface: str(r.surface) || surfaces?.[0] || null,
        });
      }
      const ownerId =
        typeof body?.owner_id === 'string' && body.owner_id.trim() ? body.owner_id.trim() : null;
      const ownerLabel =
        typeof body?.owner_label === 'string' && body.owner_label.trim()
          ? body.owner_label.trim()
          : null;
      const myRole =
        typeof body?.my_role === 'string' && body.my_role.trim() ? body.my_role.trim() : null;
      const myRight =
        typeof body?.my_right === 'string' && body.my_right.trim() ? body.my_right.trim() : null;
      const access = normalizeResourceAccess(body?.access, {
        owner_id: ownerId,
        owner_label: ownerLabel,
        my_role: myRole,
        my_right: myRight,
        shared: members.length > 1 || (myRole !== null && myRole !== 'owner'),
      });
      return {
        ok: true,
        status: 200,
        unsupported: false,
        project_id:
          typeof body?.project_id === 'string' && body.project_id.trim()
            ? body.project_id.trim()
            : cleanId,
        owner_id: ownerId ?? access?.owner_id ?? null,
        owner_label: ownerLabel ?? access?.owner_label ?? null,
        my_role: myRole ?? access?.role ?? null,
        my_right: myRight ?? access?.right ?? null,
        access: access ?? null,
        members,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          project_id: cleanId,
          members: [],
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        project_id: cleanId,
        members: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async deleteConversation(conversationId: string): Promise<{ ok: boolean }> {
    await this.request(`/v1/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'DELETE',
    });
    return { ok: true };
  }

  async activateConversation(conversationId: string): Promise<unknown> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/activate`, {
      method: 'POST',
    });
  }

  async getOrchestraRooms(): Promise<{
    status: number;
    ok: boolean;
    version: number;
    rooms: Array<Record<string, unknown>>;
    detail?: unknown;
    error?: string | null;
  }> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    applyBrowserAuthHeader(headers, this.token);
    const response = await gatewayFetch(`${this.baseUrl}/v1/agents/rooms`, {
      method: 'GET',
      headers,
    });
    const status = response.status;
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    if (response.ok) {
      return {
        status,
        ok: Boolean(body.ok ?? true),
        version: Number(body.version ?? 0) || 0,
        rooms: Array.isArray(body.rooms) ? (body.rooms as Array<Record<string, unknown>>) : [],
        detail: body.detail,
        error: null,
      };
    }
    const detail = body.detail;
    const error =
      typeof detail === 'string' && detail.trim()
        ? detail.trim()
        : detail && typeof detail === 'object' && typeof (detail as Record<string, unknown>).message === 'string'
          ? String((detail as Record<string, unknown>).message)
          : typeof body.error === 'string' && body.error.trim()
            ? body.error.trim()
            : status === 502
              ? 'kernel did not respond (502)'
              : status === 403
                ? "a role is given with the user's own sign-in only (403)"
                : `HTTP ${status}`;
    return { status, ok: false, version: 0, rooms: [], detail, error };
  }

  async getOrchestraSessionRooms(sessionId: string): Promise<{
    status: number;
    ok: boolean;
    version: number;
    in: Array<Record<string, unknown>>;
    detail?: unknown;
    error?: string | null;
  }> {
    const sid = (sessionId || '').trim();
    if (!sid) {
      return { status: 200, ok: true, version: 0, in: [], error: null };
    }
    const headers: Record<string, string> = { Accept: 'application/json' };
    applyBrowserAuthHeader(headers, this.token);
    const response = await gatewayFetch(
      `${this.baseUrl}/v1/agents/rooms/of/${encodeURIComponent(sid)}`,
      {
        method: 'GET',
        headers,
      }
    );
    const status = response.status;
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    if (response.ok) {
      return {
        status,
        ok: Boolean(body.ok ?? true),
        version: Number(body.version ?? 0) || 0,
        in: Array.isArray(body.in) ? (body.in as Array<Record<string, unknown>>) : [],
        detail: body.detail,
        error: null,
      };
    }
    const detail = body.detail;
    const error =
      typeof detail === 'string' && detail.trim()
        ? detail.trim()
        : detail && typeof detail === 'object' && typeof (detail as Record<string, unknown>).message === 'string'
          ? String((detail as Record<string, unknown>).message)
          : typeof body.error === 'string' && body.error.trim()
            ? body.error.trim()
            : status === 502
              ? 'kernel did not respond (502)'
              : status === 403
                ? "a role is given with the user's own sign-in only (403)"
                : `HTTP ${status}`;
    return { status, ok: false, version: 0, in: [], detail, error };
  }

  async actOrchestraRoom(params: {
    op: 'open' | 'join' | 'leave' | 'order';
    room: string;
    version: number;
    name?: string;
    goal?: string;
    board?: string;
    session?: string;
    role?: string;
    order?: string[];
  }): Promise<{
    status: number;
    ok: boolean;
    version: number;
    rooms: Array<Record<string, unknown>>;
    conflict: boolean;
    detail?: unknown;
    error?: string | null;
  }> {
    const body: Record<string, unknown> = {
      op: params.op,
      room: params.room,
      version: Math.trunc(params.version),
    };
    if (params.name !== undefined) body.name = params.name;
    if (params.goal !== undefined) body.goal = params.goal;
    if (params.board !== undefined) body.board = params.board;
    if (params.session !== undefined) body.session = params.session;
    if (params.role !== undefined) body.role = params.role;
    if (params.order !== undefined) body.order = params.order;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    applyBrowserAuthHeader(headers, this.token);
    const response = await gatewayFetch(`${this.baseUrl}/v1/agents/rooms/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const status = response.status;
    let respBody: Record<string, unknown> = {};
    try {
      respBody = (await response.json()) as Record<string, unknown>;
    } catch {
      respBody = {};
    }
    const detail = respBody.detail;
    const detailObj = detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : null;
    if (response.ok) {
      return {
        status,
        ok: Boolean(respBody.ok ?? true),
        version: Number(respBody.version ?? 0) || 0,
        rooms: Array.isArray(respBody.rooms)
          ? (respBody.rooms as Array<Record<string, unknown>>)
          : [],
        conflict: false,
        detail,
        error: null,
      };
    }
    const conflict = status === 409 || Boolean(detailObj?.conflict);
    const conflictVersion = Number(detailObj?.version ?? respBody.version ?? 0) || 0;
    const conflictRooms = Array.isArray(detailObj?.rooms)
      ? (detailObj!.rooms as Array<Record<string, unknown>>)
      : Array.isArray(respBody.rooms)
        ? (respBody.rooms as Array<Record<string, unknown>>)
        : [];
    const error =
      typeof detail === 'string' && detail.trim()
        ? detail.trim()
        : detailObj && typeof detailObj.message === 'string' && detailObj.message.trim()
          ? detailObj.message.trim()
          : detailObj && typeof detailObj.error === 'string' && detailObj.error.trim()
            ? detailObj.error.trim()
            : typeof respBody.error === 'string' && respBody.error.trim()
              ? respBody.error.trim()
              : status === 409
                ? 'version conflict (409)'
                : status === 502
                  ? 'kernel did not respond (502)'
                  : status === 403
                    ? "a role is given with the user's own sign-in only (403)"
                    : `HTTP ${status}`;
    return {
      status,
      ok: false,
      version: conflictVersion,
      rooms: conflictRooms,
      conflict,
      detail,
      error,
    };
  }

  async saveCredentialsLocally(
    accessToken: string,
    refreshToken?: string,
    expiresIn?: number,
    email?: string,
    userId?: string
  ): Promise<void> {
    if (isTauriEnvironment()) {
      // Zero-trust: tokens are sealed directly by Rust `auth_login_password` / `auth_poll_device_token`.
      this.setToken(null);
      if (!accessToken) return;
    } else {
      this.setToken(accessToken);
    }
    const expiresAt = expiresIn ? Math.floor(Date.now() / 1000) + expiresIn : undefined;
    const { invokeCommand } = await import('./bridge');
    await invokeCommand('save_credentials', {
      creds: {
        access_token: accessToken,
        refresh_token: refreshToken || '',
        access_expires_at: expiresAt,
        email: email || '',
        user_id: userId || '',
      },
    });
  }

  async getStoredCredentials(): Promise<{ token: string; signed_in?: boolean; email: string; nickname?: string; plan?: string; plan_status?: string; user_id?: string } | null> {
    const { invokeCommand } = await import('./bridge');
    if (isTauriEnvironment()) {
      // Zero-trust: never pull raw access_token into WKWebView JS memory.
      const info = await invokeCommand<{
        signed_in?: boolean;
        email?: string;
        nickname?: string;
        plan?: string;
        plan_status?: string;
        user_id?: string;
      }>('get_session_info');
      if (info?.signed_in) {
        this.setToken(null);
        return {
          token: '',
          signed_in: true,
          email: info.email || '',
          nickname: info.nickname,
          plan: info.plan,
          plan_status: info.plan_status,
          user_id: info.user_id,
        };
      }
      return null;
    }

    const creds = await invokeCommand<{
      access_token?: string;
      token?: string;
      email?: string;
      nickname?: string;
      plan?: string;
      plan_status?: string;
      user_id?: string;
    }>('get_credentials');
    
    const token = creds?.access_token || creds?.token;
    if (token) {
      this.setToken(token);
      return {
        token,
        signed_in: true,
        email: creds.email || '',
        nickname: creds.nickname,
        plan: creds.plan,
        plan_status: creds.plan_status,
        user_id: creds.user_id,
      };
    }
    return null;
  }

  async clearStoredCredentials(): Promise<void> {
    this.setToken(null);
    const { invokeCommand } = await import('./bridge');
    if (isTauriEnvironment()) {
      try {
        await invokeCommand('auth_logout', { gateway_url: this.baseUrl });
        return;
      } catch {
        // Fallback to local Keychain clear if gateway is unreachable
      }
    }
    await invokeCommand('clear_credentials');
    try {
      await invokeCommand('local_store_wipe');
    } catch {
      // Rust clear_credentials also wipes local_store; best-effort double guard
    }
  }

  async logout(): Promise<void> {
    await this.clearStoredCredentials();
  }

  // ─── Active Auth Sessions (/v1/auth/sessions*) ───────────────────────────

  async listAuthSessions(): Promise<AuthSessionItem[]> {
    const raw = await this.request<
      | Array<Record<string, unknown>>
      | { sessions?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>> }
    >('/v1/auth/sessions', { method: 'GET' });
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.sessions)
        ? raw.sessions
        : Array.isArray(raw?.items)
          ? raw.items
          : [];
    const normalized: AuthSessionItem[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const sessionId =
        typeof item.session_id === 'string' && item.session_id.trim()
          ? item.session_id.trim()
          : typeof item.id === 'string' && item.id.trim()
            ? item.id.trim()
            : '';
      if (!sessionId) continue;
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
      const ts = (v: unknown): number | string | undefined =>
        typeof v === 'number' || (typeof v === 'string' && v.trim()) ? v : undefined;
      normalized.push({
        session_id: sessionId,
        device_name:
          str(item.device_name) ?? str(item.label) ?? str(item.name) ?? str(item.client_name),
        surface: str(item.surface) ?? str(item.client_type),
        platform: str(item.platform) ?? str(item.os),
        ip_address: str(item.ip_address) ?? str(item.ip),
        user_agent: str(item.user_agent),
        created_at: ts(item.created_at) ?? ts(item.started_at),
        last_seen_at: ts(item.last_seen_at) ?? ts(item.updated_at),
        expires_at: ts(item.expires_at),
        is_current: Boolean(item.is_current ?? item.current),
        scopes: Array.isArray(item.scopes)
          ? item.scopes.filter((s): s is string => typeof s === 'string')
          : undefined,
      });
    }
    return normalized.sort((a, b) => Number(Boolean(b.is_current)) - Number(Boolean(a.is_current)));
  }

  async revokeAuthSession(sessionId: string): Promise<{ ok: boolean; session_id: string }> {
    const id = sessionId.trim();
    const res = await this.request<{ ok?: boolean; session_id?: string }>(
      `/v1/auth/sessions/${encodeURIComponent(id)}/revoke`,
      { method: 'POST' }
    );
    return { ok: res?.ok !== false, session_id: res?.session_id || id };
  }

  async revokeOtherAuthSessions(): Promise<{ ok: boolean; revoked_count?: number }> {
    const res = await this.request<{ ok?: boolean; revoked_count?: number; revoked?: number }>(
      '/v1/auth/sessions/revoke-others',
      { method: 'POST' }
    );
    return {
      ok: res?.ok !== false,
      revoked_count: typeof res?.revoked_count === 'number' ? res.revoked_count : res?.revoked,
    };
  }

  /** Global Zero-Trust kill-switch (`POST /v1/auth/sessions/revoke-all`). */
  async revokeAllAuthSessions(): Promise<RevokeAllSessionsResponse> {
    const res = await this.request<Record<string, unknown>>('/v1/auth/sessions/revoke-all', {
      method: 'POST',
    });
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    return {
      ok: res?.ok !== false,
      sessions_revoked: num(res?.sessions_revoked) ?? num(res?.revoked_count) ?? num(res?.revoked),
      api_keys_revoked: num(res?.api_keys_revoked),
      oauth_tokens_revoked: num(res?.oauth_tokens_revoked),
      connectors_disconnected: num(res?.connectors_disconnected),
      device_keys_revoked: num(res?.device_keys_revoked),
    };
  }

  // ─── Cloud Account-Synced BYOLLM (/v1/me/llm*) ───────────────────────────

  async getMyLlmConfig(): Promise<CloudByollmConfig> {
    return this.request<CloudByollmConfig>('/v1/me/llm', { method: 'GET' });
  }

  async updateMyLlmConfig(payload: CloudByollmUpdatePayload): Promise<CloudByollmConfig> {
    return this.request<CloudByollmConfig>('/v1/me/llm', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteMyLlmProviderKey(
    provider: string
  ): Promise<{ ok: boolean; provider: string; config: CloudByollmConfig }> {
    return this.request<{ ok: boolean; provider: string; config: CloudByollmConfig }>(
      `/v1/me/llm/keys/${encodeURIComponent(provider)}`,
      { method: 'DELETE' }
    );
  }

  async deleteMyLlmConfig(): Promise<{ ok: boolean; config: CloudByollmConfig }> {
    return this.request<{ ok: boolean; config: CloudByollmConfig }>('/v1/me/llm', {
      method: 'DELETE',
    });
  }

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
    return this.request<CloudByollmModelsResponse>(`/v1/me/llm/models${suffix}`, {
      method: 'GET',
    });
  }

  async testMyLlm(payload: CloudByollmTestRequest): Promise<CloudByollmTestResponse> {
    return this.request<CloudByollmTestResponse>('/v1/me/llm/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async startOpenRouterOAuth(callbackUrl: string): Promise<OpenRouterOAuthStartResponse> {
    const res = await this.request<OpenRouterOAuthStartResponse>(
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
  }

  async exchangeOpenRouterOAuth(
    code: string,
    state: string
  ): Promise<OpenRouterOAuthExchangeResponse> {
    return this.request<OpenRouterOAuthExchangeResponse>('/v1/me/llm/oauth/openrouter/exchange', {
      method: 'POST',
      body: JSON.stringify({ code, state }),
    });
  }

  async getTelegramStatus(): Promise<{ linked: boolean; username?: string | null; chat_id?: string | number | null }> {
    return this.request('/v1/connectors/telegram/status');
  }

  async linkTelegram(): Promise<{ deep_link?: string; url?: string; ttl?: number; code?: string }> {
    return this.request('/v1/connectors/telegram/link', { method: 'POST' });
  }

  async unlinkTelegram(): Promise<{ ok?: boolean; linked?: boolean }> {
    return this.request('/v1/connectors/telegram/unlink', { method: 'POST' });
  }

    // ─── Centralized Sharing v1 (/v1/shares — live gateway aab2116 contract) ──

  private normalizeShareRight(raw: unknown): import('../types').CentralShareRight {
    const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    switch (s) {
      case 'view':
      case 'read':
      case 'viewer':
        return 'view';
      case 'work':
      case 'write':
      case 'commenter':
      case 'editor':
        return 'work';
      case 'decide':
      case 'approve':
        return 'decide';
      case 'manage':
      case 'admin':
      case 'owner':
        return 'manage';
      default:
        return 'view';
    }
  }

  private normalizeCentralShare(raw: unknown): import('../types').CentralShareGrant | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const str = (v: unknown): string | undefined =>
      typeof v === 'string' && v.trim() ? v.trim() : undefined;
    const id = str(obj.id) ?? str(obj.share_id) ?? str(obj.grant_id);
    const resourceId = str(obj.resource_id) ?? str(obj.target_id) ?? '';
    if (!id) return null;
    const right = this.normalizeShareRight(obj.right ?? obj.role ?? obj.permission);
    const rawKind = (str(obj.grantee_kind) ?? str(obj.grantee_type) ?? str(obj.subject_type) ?? 'user').toLowerCase();
    const granteeKind: import('../types').CentralShareGranteeKind =
      rawKind === 'agent' || rawKind === 'bot' ? 'agent' : 'user';
    const inviteEmail = str(obj.invite_email) ?? str(obj.grantee_email) ?? str(obj.email) ?? null;
    const granteeId = str(obj.grantee_id) ?? str(obj.subject_id) ?? inviteEmail ?? null;
    const resourceLabel = str(obj.resource_label) ?? str(obj.resource_title) ?? str(obj.title) ?? str(obj.label) ?? null;
    const status = str(obj.status) ?? (obj.revoked ? 'revoked' : 'active');
    const ownerId = str(obj.owner_id) ?? str(obj.granted_by) ?? null;
    const ownerLabel =
      str(obj.owner_label) ?? str(obj.granted_by_label) ?? str(obj.owner_email) ?? null;
    const direction = str(obj.direction) ?? 'outgoing';
    const access = normalizeResourceAccess(obj.access, {
      owner_id: ownerId,
      owner_label: ownerLabel,
      my_right: right,
      my_role: right,
      direction,
      share_id: id,
      shared: true,
      via: str(obj.via) ?? 'direct',
    });
    return {
      id,
      resource_type: str(obj.resource_type) ?? str(obj.kind) ?? 'conversation',
      resource_id: resourceId,
      resource_label: resourceLabel,
      resource_title: resourceLabel,
      right,
      role: right,
      grantee_kind: granteeKind,
      grantee_type: str(obj.grantee_type) ?? granteeKind,
      grantee_id: granteeId,
      invite_email: inviteEmail,
      grantee_email: inviteEmail,
      grantee_label:
        str(obj.grantee_label) ??
        inviteEmail ??
        granteeId ??
        null,
      owner_id: ownerId ?? access?.owner_id ?? null,
      owner_label: ownerLabel ?? access?.owner_label ?? null,
      granted_by: str(obj.granted_by) ?? ownerId ?? null,
      granted_by_label: ownerLabel,
      direction,
      status,
      surface: str(obj.surface) ?? null,
      constraints:
        obj.constraints && typeof obj.constraints === 'object' && !Array.isArray(obj.constraints)
          ? (obj.constraints as Record<string, unknown>)
          : null,
      share_url: str(obj.share_url) ?? str(obj.url) ?? str(obj.link) ?? null,
      expires_at:
        typeof obj.expires_at === 'string' || typeof obj.expires_at === 'number'
          ? obj.expires_at
          : null,
      created_at: str(obj.created_at) ?? null,
      updated_at: str(obj.updated_at) ?? null,
      revoked: Boolean(obj.revoked || status === 'revoked' || status === 'expired'),
      access: access ?? null,
    };
  }

  async listCentralShares(params?: {
    resource_type?: string;
    resource_id?: string;
    direction?: 'all' | 'outgoing' | 'incoming';
    scope?: 'owned' | 'shared_with_me' | 'all';
  }): Promise<import('../types').CentralShareListResult> {
    const qs = new URLSearchParams();
    if (params?.resource_type) qs.set('resource_type', params.resource_type);
    if (params?.resource_id) qs.set('resource_id', params.resource_id);
    const direction =
      params?.direction ??
      (params?.scope === 'owned'
        ? 'outgoing'
        : params?.scope === 'shared_with_me'
          ? 'incoming'
          : 'all');
    if (direction) qs.set('direction', direction);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    try {
      const body = await this.request<Record<string, unknown> | unknown[]>(
        `/v1/shares${suffix}`,
        { method: 'GET' }
      );
      const rawList = Array.isArray(body)
        ? body
        : Array.isArray(body?.shares)
          ? body.shares
          : Array.isArray(body?.items)
            ? body.items
            : Array.isArray(body?.grants)
              ? body.grants
              : [];
      const shares = rawList
        .map((item) => this.normalizeCentralShare(item))
        .filter((s): s is import('../types').CentralShareGrant => s !== null);
      const version =
        !Array.isArray(body) && typeof body?.version === 'number' ? body.version : undefined;
      return { ok: true, status: 200, unsupported: false, shares, version, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          shares: [],
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        shares: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async createCentralShare(
    payload: import('../types').CentralShareCreatePayload
  ): Promise<import('../types').CentralShareMutationResult> {
    const right = this.normalizeShareRight(payload.right ?? payload.role ?? 'view');
    const granteeKind: import('../types').CentralShareGranteeKind =
      payload.grantee_kind === 'agent' || payload.grantee_type === 'agent' ? 'agent' : 'user';
    const granteeId = (payload.grantee_id || payload.grantee_email || '').trim();
    const bodyPayload: Record<string, unknown> = {
      resource_type: payload.resource_type,
      resource_id: payload.resource_id,
      grantee_kind: granteeKind,
      grantee_id: granteeId,
      right,
    };
    const resLabel = (payload.resource_label ?? payload.label ?? '').trim();
    if (resLabel) bodyPayload.resource_label = resLabel;
    const gLabel = (payload.grantee_label ?? '').trim();
    if (gLabel) bodyPayload.grantee_label = gLabel;
    if (payload.constraints && typeof payload.constraints === 'object') {
      bodyPayload.constraints = payload.constraints;
    }
    if (payload.expires_at) {
      bodyPayload.expires_at = payload.expires_at;
    }
    try {
      const body = await this.request<Record<string, unknown>>('/v1/shares', {
        method: 'POST',
        body: JSON.stringify(bodyPayload),
      });
      const rawShare =
        body && typeof body.share === 'object' && body.share !== null
          ? body.share
          : body && typeof body.grant === 'object' && body.grant !== null
            ? body.grant
            : body;
      return {
        ok: true,
        status: 201,
        unsupported: false,
        share: this.normalizeCentralShare(rawShare),
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          share: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        share: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async updateCentralShare(
    shareId: string,
    patch: {
      right?: import('../types').CentralShareRight;
      role?: import('../types').CentralShareRole;
      constraints?: Record<string, unknown> | null;
      expires_at?: string | null;
      label?: string;
    }
  ): Promise<import('../types').CentralShareMutationResult> {
    const bodyPatch: Record<string, unknown> = {};
    if (patch.right !== undefined || patch.role !== undefined) {
      bodyPatch.right = this.normalizeShareRight(patch.right ?? patch.role);
    }
    if (patch.constraints !== undefined) bodyPatch.constraints = patch.constraints;
    if (patch.expires_at !== undefined) bodyPatch.expires_at = patch.expires_at;
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/shares/${encodeURIComponent(shareId.trim())}`,
        {
          method: 'PATCH',
          body: JSON.stringify(bodyPatch),
        }
      );
      const rawShare =
        body && typeof body.share === 'object' && body.share !== null
          ? body.share
          : body && typeof body.grant === 'object' && body.grant !== null
            ? body.grant
            : body;
      return {
        ok: true,
        status: 200,
        unsupported: false,
        share: this.normalizeCentralShare(rawShare),
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          share: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        share: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async createCentralShareLink(
    shareId: string
  ): Promise<{ ok: boolean; url: string | null; error: string | null }> {
    const cleanId = shareId.trim();
    try {
      const body = await this.request<{ url?: string; link?: string; share_url?: string }>(
        `/v1/shares/${encodeURIComponent(cleanId)}/link`,
        { method: 'POST' }
      );
      const url = (body?.url || body?.link || body?.share_url || '').trim() || null;
      return { ok: Boolean(url), url, error: url ? null : 'Empty share link response' };
    } catch (err) {
      return {
        ok: false,
        url: null,
        error: err instanceof ApiRequestError ? err.detail : err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * GET /v1/shared-with-me — unified fast incoming shared inbox across projects, conversations, agents, files, accounts.
   * Gracefully falls back to GET /v1/shares?direction=incoming on 404/405/501 so older gateways continue working.
   */
  async listSharedWithMe(
    resourceType?: string
  ): Promise<import('../types').SharedWithMeResponse> {
    const cleanType = typeof resourceType === 'string' ? resourceType.trim() : '';
    const suffix = cleanType ? `?resource_type=${encodeURIComponent(cleanType)}` : '';
    const mapShareToItem = (
      raw: Record<string, unknown>
    ): import('../types').SharedWithMeItem | null => {
      const str = (v: unknown): string | undefined =>
        typeof v === 'string' && v.trim() ? v.trim() : undefined;
      const shareId = str(raw.share_id) ?? str(raw.id);
      const resourceId = str(raw.resource_id) ?? str(raw.target_id);
      const rType = str(raw.resource_type) ?? str(raw.kind);
      if (!shareId || !resourceId || !rType) return null;
      const right = this.normalizeShareRight(raw.right ?? raw.my_right ?? raw.role);
      const ownerId = str(raw.owner_id) ?? str(raw.granted_by) ?? '';
      const ownerLabel =
        str(raw.owner_label) ?? str(raw.granted_by_label) ?? str(raw.owner_email) ?? ownerId;
      const access = resolveResourceAccess({
        access: raw.access as import('../types').ResourceAccess | null | undefined,
        owner_id: ownerId,
        owner_label: ownerLabel,
        my_right: right,
        my_role: str(raw.role) ?? str(raw.my_role) ?? right,
        direction: 'incoming',
        share_id: shareId,
        via: str(raw.via) ?? 'direct',
        shared: true,
      });
      return {
        share_id: shareId,
        resource_type: rType,
        resource_id: resourceId,
        resource_title:
          str(raw.resource_title) ??
          str(raw.resource_label) ??
          str(raw.title) ??
          str(raw.name) ??
          resourceId,
        owner_id: access.owner_id || ownerId,
        owner_label: access.owner_label || ownerLabel,
        right,
        role: access.role,
        status: str(raw.status) ?? (raw.revoked ? 'revoked' : 'active'),
        surface: str(raw.surface) ?? null,
        via: access.via,
        created_at: str(raw.created_at) ?? null,
        updated_at: str(raw.updated_at) ?? null,
        access,
      };
    };

    try {
      const body = await this.request<Record<string, unknown> | unknown[]>(
        `/v1/shared-with-me${suffix}`,
        { method: 'GET', silent: true }
      );
      const rawList = Array.isArray(body)
        ? body
        : Array.isArray(body?.items)
          ? body.items
          : Array.isArray(body?.shares)
            ? body.shares
            : Array.isArray(body?.data)
              ? body.data
              : [];
      const items = rawList
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map(mapShareToItem)
        .filter((x): x is import('../types').SharedWithMeItem => x !== null);
      const counts =
        !Array.isArray(body) && body?.counts && typeof body.counts === 'object'
          ? (body.counts as import('../types').SharedWithMeResponse['counts'])
          : undefined;
      return { ok: true, status: 200, unsupported: false, items, counts, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError && (err.status === 404 || err.status === 405 || err.status === 501)) {
        const fallback = await this.listCentralShares({
          direction: 'incoming',
          ...(cleanType ? { resource_type: cleanType } : {}),
        });
        if (fallback.ok) {
          const items = fallback.shares
            .filter((s) => !s.revoked && s.status !== 'revoked' && s.status !== 'expired')
            .map((s) =>
              mapShareToItem({
                share_id: s.id,
                resource_type: s.resource_type,
                resource_id: s.resource_id,
                resource_title: s.resource_title ?? s.resource_label,
                owner_id: s.owner_id ?? s.granted_by,
                owner_label: s.owner_label ?? s.granted_by_label,
                right: s.right,
                role: s.role,
                status: s.status,
                surface: s.surface,
                created_at: s.created_at,
                updated_at: s.updated_at,
                access: s.access,
              })
            )
            .filter((x): x is import('../types').SharedWithMeItem => x !== null);
          return { ok: true, status: 200, unsupported: false, items, error: null };
        }
        return {
          ok: false,
          status: err.status,
          unsupported: true,
          items: [],
          error: err.detail,
        };
      }
      if (err instanceof ApiRequestError) {
        return { ok: false, status: err.status, unsupported: false, items: [], error: err.detail };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        items: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async acceptCentralShare(shareId: string): Promise<import('../types').CentralShareMutationResult> {
    return this.answerCentralShare(shareId, 'accept');
  }

  async declineCentralShare(shareId: string): Promise<import('../types').CentralShareMutationResult> {
    return this.answerCentralShare(shareId, 'decline');
  }

  private async answerCentralShare(
    shareId: string,
    action: 'accept' | 'decline'
  ): Promise<import('../types').CentralShareMutationResult> {
    const cleanId = shareId.trim();
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/shares/${encodeURIComponent(cleanId)}/${action}`,
        { method: 'POST' }
      );
      const rawShare =
        body && typeof body.share === 'object' && body.share !== null ? body.share : body;
      return {
        ok: true,
        status: 200,
        unsupported: false,
        share: this.normalizeCentralShare(rawShare),
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          share: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        share: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async resendCentralShare(shareId: string): Promise<import('../types').ShareResendResponse> {
    const cleanId = shareId.trim();
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/shares/${encodeURIComponent(cleanId)}/resend`,
        { method: 'POST' }
      );
      return {
        ok: body?.ok !== false,
        status: 200,
        share_id: cleanId,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return { ok: false, status: err.status, share_id: cleanId, error: err.detail };
      }
      return {
        ok: false,
        status: 0,
        share_id: cleanId,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async openCentralShare(
    shareId: string,
    ownerId?: string | null
  ): Promise<import('../types').ShareOpenResponse> {
    const cleanId = shareId.trim();
    const cleanOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
    const qs = cleanOwner ? `?owner=${encodeURIComponent(cleanOwner)}` : '';
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/shares/${encodeURIComponent(cleanId)}/open${qs}`,
        { method: 'GET' }
      );
      const rawShare =
        body && typeof body.share === 'object' && body.share !== null ? body.share : body;
      const share = this.normalizeCentralShare(rawShare);
      const access = normalizeResourceAccess(body?.access ?? share?.access, {
        owner_id: share?.owner_id,
        owner_label: share?.owner_label,
        my_right: share?.right,
        share_id: cleanId,
        direction: 'incoming',
        shared: true,
      });
      return {
        ok: true,
        status: 200,
        share,
        resource_type:
          (typeof body?.resource_type === 'string' && body.resource_type.trim()) ||
          share?.resource_type ||
          null,
        resource_id:
          (typeof body?.resource_id === 'string' && body.resource_id.trim()) ||
          share?.resource_id ||
          null,
        owner_id:
          (typeof body?.owner_id === 'string' && body.owner_id.trim()) ||
          access?.owner_id ||
          share?.owner_id ||
          null,
        owner_label:
          (typeof body?.owner_label === 'string' && body.owner_label.trim()) ||
          access?.owner_label ||
          share?.owner_label ||
          null,
        access: access ?? null,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return { ok: false, status: err.status, error: err.detail };
      }
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async revokeCentralShare(shareId: string): Promise<import('../types').CentralShareRevokeResult> {
    const cleanId = shareId.trim();
    try {
      await this.request(`/v1/shares/${encodeURIComponent(cleanId)}`, {
        method: 'DELETE',
      });
      return {
        ok: true,
        status: 200,
        unsupported: false,
        share_id: cleanId,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          share_id: cleanId,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        share_id: cleanId,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async sendPresenceHeartbeat(
    payload: import('../types').PresenceHeartbeatPayload
  ): Promise<{ ok: boolean; status: number; error?: string | null }> {
    const resourceType = payload.resource_type.trim();
    const resourceId = payload.resource_id.trim();
    if (!resourceType || !resourceId) {
      return { ok: false, status: 400, error: 'Missing resource_type or resource_id' };
    }
    const body: Record<string, string> = {
      resource_type: resourceType,
      resource_id: resourceId,
      surface: (payload.surface || getClientSurface()).trim(),
    };
    if (payload.owner_id?.trim()) body.owner_id = payload.owner_id.trim();
    if (payload.session_id?.trim()) body.session_id = payload.session_id.trim();
    if (payload.device_id?.trim()) body.device_id = payload.device_id.trim();
    if (payload.status?.trim()) body.status = payload.status.trim();
    try {
      await this.request('/v1/presence/heartbeat', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return { ok: true, status: 200, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return { ok: false, status: err.status, error: err.detail };
      }
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getResourcePresence(
    resourceType: string,
    resourceId: string,
    ownerId?: string | null
  ): Promise<import('../types').PresenceSnapshot> {
    const cleanType = resourceType.trim();
    const cleanId = resourceId.trim();
    const cleanOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
    const qs = cleanOwner ? `?owner_id=${encodeURIComponent(cleanOwner)}` : '';
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/presence/${encodeURIComponent(cleanType)}/${encodeURIComponent(cleanId)}${qs}`,
        { method: 'GET' }
      );
      const rawList = Array.isArray(body?.participants)
        ? body.participants
        : Array.isArray(body?.presence)
          ? body.presence
          : Array.isArray(body?.items)
            ? body.items
            : Array.isArray(body?.viewers)
              ? body.viewers
              : [];
      const participants: import('../types').PresenceParticipant[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
        participants.push({
          user_id: str(r.user_id) ?? str(r.uid) ?? str(r.actor_id),
          session_id: str(r.session_id),
          label: str(r.label) ?? str(r.display_name) ?? str(r.name) ?? str(r.email) ?? str(r.user_id),
          kind: str(r.kind) ?? (str(r.session_id) && !str(r.user_id) ? 'agent' : 'user'),
          surface: str(r.surface),
          status: str(r.status) ?? 'active',
          device_id: str(r.device_id),
          last_seen: str(r.last_seen) ?? str(r.updated_at),
        });
      }
      return {
        ok: true,
        status: 200,
        resource_type: cleanType,
        resource_id: cleanId,
        participants,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          resource_type: cleanType,
          resource_id: cleanId,
          participants: [],
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        resource_type: cleanType,
        resource_id: cleanId,
        participants: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export const api = new ApiClient();
