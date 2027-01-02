import { gatewayFetch, invokeCommand, isTauriEnvironment } from '../bridge';
import { getClientSurface } from '../../features/mobile/platform';
import {
  buildDeviceIdentityHeaders,
  clientKindOf,
  getDeviceIdentitySync,
  type DeviceIdentityPayload,
} from '../deviceIdentity';
import type { UserAccount } from '../../types';
import type {
  ApiTransport,
  AuthSessionItem,
  AuthTokenResponse,
  DeviceAuthResponse,
  LoginApprovalPollResult,
  LoginPasswordResult,
  RevokeAllSessionsResponse,
} from './types';

export function createAuthApi(t: ApiTransport) {
  const api = {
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
          gateway_url: t.getBaseUrl(),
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
        t.setToken(null);
        return { access_token: '', refresh_token: '' };
      }
      const identity: DeviceIdentityPayload = getDeviceIdentitySync();
      const kind = clientKindOf(identity);
      const data = await t.request<Record<string, unknown>>('/v1/auth/login', {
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
          user_code:
            typeof data.user_code === 'string' && data.user_code.trim() ? data.user_code.trim() : undefined,
          request_id:
            typeof data.request_id === 'string' && data.request_id.trim()
              ? data.request_id.trim()
              : undefined,
          expires_in:
            typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 300,
          interval: typeof data.interval === 'number' && data.interval >= 2 ? data.interval : 3,
          active_sessions:
            typeof data.active_sessions === 'number' ? data.active_sessions : undefined,
          message:
            typeof data.message === 'string' && data.message.trim() ? data.message.trim() : undefined,
        };
      }
      return data as unknown as AuthTokenResponse;
    },

    async loginPassword(email: string, password: string): Promise<LoginPasswordResult> {
      return api.loginWithPassword(email, password);
    },

    /** Polls Zero-Trust login approval (`POST /v1/auth/login/poll`). */
    async pollLoginApproval(approvalToken: string): Promise<LoginApprovalPollResult> {
      const cleanToken = (approvalToken || '').trim();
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
          gateway_url: t.getBaseUrl(),
        });
        if (res?.signed_in) {
          t.setToken(null);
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

      const url = `${t.getBaseUrl()}/v1/auth/login/poll`;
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
    },

    async startDeviceFlow(account?: string): Promise<DeviceAuthResponse> {
      const cleanAccount = (account || '').trim().slice(0, 254);
      if (isTauriEnvironment()) {
        // Zero-trust: PKCE verifier stays in Rust (`auth.rs`).
        return invokeCommand<DeviceAuthResponse>('auth_start_device_flow', {
          gateway_url: t.getBaseUrl(),
          ...(cleanAccount ? { account: cleanAccount } : {}),
        });
      }
      const { verifier, challenge } = await t.generatePkce();
      const identity: DeviceIdentityPayload = getDeviceIdentitySync();
      const kind = clientKindOf(identity);
      const res = await t.request<DeviceAuthResponse>('/v1/auth/cli/device/authorize', {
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
    },

    async pollDeviceToken(
      deviceCode: string,
      codeVerifier: string
    ): Promise<{ pending: boolean; tokens?: AuthTokenResponse; error?: string }> {
      if (isTauriEnvironment()) {
        const res = await invokeCommand<{
          pending: boolean;
          signed_in: boolean;
          error?: string | null;
        }>('auth_poll_device_token', {
          device_code: deviceCode,
          gateway_url: t.getBaseUrl(),
        });
        if (res.signed_in) {
          t.setToken(null);
          return { pending: false, tokens: { access_token: '', refresh_token: '' } };
        }
        if (res.pending) {
          return { pending: true, error: res.error || undefined };
        }
        return { pending: false, error: res.error || 'Device flow failed' };
      }
      const url = `${t.getBaseUrl()}/v1/auth/cli/device/token`;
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
    },

    async refreshToken(refreshToken: string): Promise<AuthTokenResponse> {
      const identity: DeviceIdentityPayload = getDeviceIdentitySync();
      return t.request<AuthTokenResponse>('/v1/auth/refresh', {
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
    },

    async getMe(): Promise<UserAccount> {
      const me = await t.request<{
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
    },

    async saveCredentialsLocally(
      accessToken: string,
      refreshToken?: string,
      expiresIn?: number,
      email?: string,
      userId?: string
    ): Promise<void> {
      if (isTauriEnvironment()) {
        // Zero-trust: tokens are sealed directly by Rust `auth_login_password` / `auth_poll_device_token`.
        t.setToken(null);
        if (!accessToken) return;
      } else {
        t.setToken(accessToken);
      }
      const expiresAt = expiresIn ? Math.floor(Date.now() / 1000) + expiresIn : undefined;
      const { invokeCommand: invoke } = await import('../bridge');
      await invoke('save_credentials', {
        creds: {
          access_token: accessToken,
          refresh_token: refreshToken || '',
          access_expires_at: expiresAt,
          email: email || '',
          user_id: userId || '',
        },
      });
    },

    async getStoredCredentials(): Promise<{
      token: string;
      signed_in?: boolean;
      email: string;
      nickname?: string;
      plan?: string;
      plan_status?: string;
      user_id?: string;
    } | null> {
      const { invokeCommand: invoke } = await import('../bridge');
      if (isTauriEnvironment()) {
        // Zero-trust: never pull raw access_token into WKWebView JS memory.
        const info = await invoke<{
          signed_in?: boolean;
          email?: string;
          nickname?: string;
          plan?: string;
          plan_status?: string;
          user_id?: string;
        }>('get_session_info');
        if (info?.signed_in) {
          t.setToken(null);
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

      const creds = await invoke<{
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
        t.setToken(token);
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
    },

    async clearStoredCredentials(): Promise<void> {
      t.setToken(null);
      const { invokeCommand: invoke } = await import('../bridge');
      if (isTauriEnvironment()) {
        try {
          await invoke('auth_logout', { gateway_url: t.getBaseUrl() });
          return;
        } catch {
          // Fallback to local Keychain clear if gateway is unreachable
        }
      }
      await invoke('clear_credentials');
      try {
        await invoke('local_store_wipe');
      } catch {
        // Rust clear_credentials also wipes local_store; best-effort double guard
      }
    },

    async logout(): Promise<void> {
      await api.clearStoredCredentials();
    },

    async listAuthSessions(): Promise<AuthSessionItem[]> {
      const raw = await t.request<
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
    },

    async revokeAuthSession(sessionId: string): Promise<{ ok: boolean; session_id: string }> {
      const id = sessionId.trim();
      const res = await t.request<{ ok?: boolean; session_id?: string }>(
        `/v1/auth/sessions/${encodeURIComponent(id)}/revoke`,
        { method: 'POST' }
      );
      return { ok: res?.ok !== false, session_id: res?.session_id || id };
    },

    async revokeOtherAuthSessions(): Promise<{ ok: boolean; revoked_count?: number }> {
      const res = await t.request<{ ok?: boolean; revoked_count?: number; revoked?: number }>(
        '/v1/auth/sessions/revoke-others',
        { method: 'POST' }
      );
      return {
        ok: res?.ok !== false,
        revoked_count: typeof res?.revoked_count === 'number' ? res.revoked_count : res?.revoked,
      };
    },

    /** Global Zero-Trust kill-switch (`POST /v1/auth/sessions/revoke-all`). */
    async revokeAllAuthSessions(): Promise<RevokeAllSessionsResponse> {
      const res = await t.request<Record<string, unknown>>('/v1/auth/sessions/revoke-all', {
        method: 'POST',
      });
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
      return {
        ok: res?.ok !== false,
        sessions_revoked:
          num(res?.sessions_revoked) ?? num(res?.revoked_count) ?? num(res?.revoked),
        api_keys_revoked: num(res?.api_keys_revoked),
        oauth_tokens_revoked: num(res?.oauth_tokens_revoked),
        connectors_disconnected: num(res?.connectors_disconnected),
        device_keys_revoked: num(res?.device_keys_revoked),
      };
    },
  };

  return api;
}
