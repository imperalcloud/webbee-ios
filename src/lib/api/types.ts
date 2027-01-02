import type { BellNotification } from '@imperal/ui-kit/shell';
import { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL } from '../imperalConfig';

export type { BellNotification };
export { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL };

export function isDoorMissing(err: ApiRequestError): boolean {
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
  const target =
    r.target && typeof r.target === 'object' ? (r.target as Record<string, unknown>) : {};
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
      ...(str(r.status)
        ? { status: str(r.status) }
        : typeof meta.status === 'string'
          ? { status: meta.status }
          : {}),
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

export type ExtensionViewSpecUiMode = 'view_spec' | 'legacy_panel' | 'none';

export interface ExtensionViewSpecResponse {
  app_id: string;
  etag: string;
  has_view_spec: boolean;
  ui_mode: ExtensionViewSpecUiMode;
  slots: string[];
  version?: string | null;
  view_spec?: Record<string, unknown> | null;
  views: Record<string, Record<string, unknown>>;
}

export interface ExtensionViewSpecFetchResult {
  not_modified: boolean;
  app_id: string;
  etag: string;
  response: ExtensionViewSpecResponse | null;
}

export interface ApiTransport {
  request<T = unknown>(
    path: string,
    options?: RequestInit & { silent?: boolean }
  ): Promise<T>;
  getBaseUrl(): string;
  getToken(): string | null;
  setToken(token: string | null): void;
  refreshTokenOnUnauthorized(): Promise<string | null>;
  generatePkce(): Promise<{ verifier: string; challenge: string }>;
  extractUserIdFromToken(): string | null;
  fetchSseResponse(
    url: string,
    headers: Record<string, string>,
    signal?: AbortSignal,
    connectTimeoutMs?: number
  ): Promise<Response>;
}
