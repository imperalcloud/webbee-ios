/**
 * Centralized runtime configuration and canonical protocol constants for Webbee Mobile (TypeScript).
 *
 * Single source of truth for:
 * - Default Imperal Gateway / Panel URLs (overridable via VITE_IMPERAL_* env vars)
 * - App version (injected from src-tauri/Cargo.toml at build time via vite.config.ts)
 * - Canonical surface identifiers (`ios`, `watch`, `android-phone`, `desktop`, `web-panel`)
 * - Live Voice WS subprotocol constants (`imperal.voice.v1`, `imperal.ticket.<ticket>`)
 * - Terminal auth event name emitted by Rust (`imperal:auth_terminal`)
 */

declare const __WEBBEE_APP_VERSION__: string | undefined;

const env = (typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env) || {};

export const IMPERAL_ROOT_DOMAIN = 'imperal.io';

export const DEFAULT_GATEWAY_URL = (
  env.VITE_IMPERAL_GATEWAY_URL?.trim() || 'https://auth.imperal.io'
).replace(/\/+$/, '');

export const DEFAULT_PANEL_URL = (
  env.VITE_IMPERAL_PANEL_URL?.trim() || 'https://panel.imperal.io'
).replace(/\/+$/, '');

export const IMPERAL_APP_VERSION =
  (env.VITE_IMPERAL_APP_VERSION?.trim()) ||
  (typeof __WEBBEE_APP_VERSION__ === 'string' && __WEBBEE_APP_VERSION__.trim()
    ? __WEBBEE_APP_VERSION__.trim()
    : '0.0.0-dev');

export const CANONICAL_SURFACE_IOS = 'ios' as const;
export const CANONICAL_SURFACE_WATCH = 'watch' as const;
export const CANONICAL_SURFACE_ANDROID = 'android-phone' as const;
export const CANONICAL_SURFACE_DESKTOP = 'desktop' as const;
export const CANONICAL_SURFACE_WEB = 'web-panel' as const;

export const VOICE_WS_SUBPROTOCOL_VERSION = 'imperal.voice.v1';
export const VOICE_WS_TICKET_SUBPROTOCOL_PREFIX = 'imperal.ticket.';

export const AUTH_PROTOCOL_VERSION = 'imperal-auth-v2';
export const PQ_AUTH_PROTOCOL = 'imperal-pq-auth-v1';

/** Event emitted by Rust `keychain.rs` when refresh returns a terminal auth error. */
export const AUTH_TERMINAL_EVENT = 'imperal:auth_terminal';

/**
 * Validates that a URL points strictly to HTTPS `*.imperal.io` or loopback HTTP/HTTPS.
 */
export function isImperalGatewayUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const isImperal =
      host === IMPERAL_ROOT_DOMAIN || host.endsWith(`.${IMPERAL_ROOT_DOMAIN}`);
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (parsed.protocol === 'https:') return isImperal || isLoopback;
    if (parsed.protocol === 'http:') return isLoopback;
    return false;
  } catch {
    return false;
  }
}

/**
 * Zero-trust check: returns true only for HTTPS URLs on `imperal.io` or `*.imperal.io`.
 */
export function isImperalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === IMPERAL_ROOT_DOMAIN || host.endsWith(`.${IMPERAL_ROOT_DOMAIN}`);
  } catch {
    return false;
  }
}

/** Alias kept for parity with Desktop SettingsTab validation. */
export const isValidGatewayUrl = isImperalGatewayUrl;

/**
 * Validates that a configured gateway base URL uses HTTPS (or HTTP only for loopback).
 */
export function normalizeGatewayBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_GATEWAY_URL;
  const parsed = new URL(trimmed);
  const isHttps = parsed.protocol === 'https:';
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isLoopbackHttp =
    parsed.protocol === 'http:' &&
    (host === 'localhost' || host === '127.0.0.1' || host === '::1');
  if (!isHttps && !isLoopbackHttp) {
    throw new Error('Gateway URL must use HTTPS (or HTTP only for localhost)');
  }
  return trimmed;
}
