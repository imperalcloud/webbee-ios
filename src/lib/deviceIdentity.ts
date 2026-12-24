// Canonical Device Identity & Device Assertion metadata for Imperal Cloud Security Center
// Aligned 1-to-1 across iOS (webbee-ios), Apple Watch (WebbeeWatch), Desktop, and Gateway.

import { detectPlatform } from '../features/mobile/platform';
import { invokeCommand, isTauriEnvironment } from './bridge';
import { IMPERAL_APP_VERSION } from './imperalConfig';

export const WEBBEE_MOBILE_APP_VERSION = IMPERAL_APP_VERSION;

export type CanonicalDeviceType = 'mobile' | 'watch' | 'desktop' | 'web';

export interface DeviceIdentityPayload {
  device_type: CanonicalDeviceType;
  os_name: string;
  os_version: string;
  device_name: string;
  app_version: string;
  device_id?: string;
}

export interface NativeDeviceKeyInfo {
  supported: boolean;
  device_id: string;
  public_key_b64: string;
  algorithm: string;
  device_type: CanonicalDeviceType;
  os_name: string;
  os_version: string;
  device_name: string;
  app_version: string;
}

export interface DeviceAssertionPayload {
  device_id: string;
  challenge: string;
  signature_b64: string;
  algorithm: string;
  biometric_verified: boolean;
  auth_method: 'face_id' | 'touch_id' | 'passcode' | 'hardware_key' | string;
  signed_at: number;
  device_type?: CanonicalDeviceType;
  os_name?: string;
  os_version?: string;
  device_name?: string;
  app_version?: string;
}

const FALLBACK_DEVICE_ID_STORAGE_KEY = 'webbee_device_identity_id_v1';

function getOrCreateFallbackDeviceId(): string {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const existing = window.localStorage.getItem(FALLBACK_DEVICE_ID_STORAGE_KEY)?.trim();
      if (existing) return existing;
      const generated =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `dev_${crypto.randomUUID()}`
          : `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem(FALLBACK_DEVICE_ID_STORAGE_KEY, generated);
      return generated;
    } catch {
      // ignore storage errors
    }
  }
  return 'dev_webbee_mobile_ephemeral';
}

function parseOsVersionFromUserAgent(ua: string, platform: string): string {
  if (platform === 'ios') {
    const m = /OS (\d+[_.\d]*)/i.exec(ua);
    if (m?.[1]) return m[1].replace(/_/g, '.');
  } else if (platform === 'android') {
    const m = /Android (\d+[.\d]*)/i.exec(ua);
    if (m?.[1]) return m[1];
  } else if (platform === 'macos') {
    const m = /Mac OS X (\d+[_.\d]*)/i.exec(ua);
    if (m?.[1]) return m[1].replace(/_/g, '.');
  } else if (platform === 'windows') {
    const m = /Windows NT (\d+[.\d]*)/i.exec(ua);
    if (m?.[1]) return m[1];
  }
  return '';
}

/**
 * The kind the gateway gives this app's token (client_kind): every app kind stays outside the money release, and
 * the session is listed under it (not as "Terminal"). A phone is "ios" -- the gateway has no other mobile kind, and
 * any kind is safer than none; a browser sends none (the web panel).
 */
export type ClientKind = 'ios' | 'watch' | 'desktop';

export function clientKindOf(identity: Pick<DeviceIdentityPayload, 'device_type'>): ClientKind | undefined {
  switch (identity.device_type) {
    case 'mobile':
      return 'ios';
    case 'watch':
      return 'watch';
    case 'desktop':
      return 'desktop';
    default:
      return undefined;
  }
}

let cachedNativeIdentity: DeviceIdentityPayload | null = null;

export function resetCachedDeviceIdentity(): void {
  cachedNativeIdentity = null;
}

/**
 * Synchronous best-effort Device Identity metadata used in auth/pairing/refresh requests
 * and HTTP headers. Hydrated with exact native iOS UIDevice values when Tauri native key info loads.
 */
export function getDeviceIdentitySync(override?: {
  userAgent?: string;
  maxTouchPoints?: number;
  explicitPlatform?: string;
  appVersion?: string;
}): DeviceIdentityPayload {
  if (!override && cachedNativeIdentity) {
    return { ...cachedNativeIdentity };
  }

  const ua =
    override?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const platform = detectPlatform({
    userAgent: ua,
    maxTouchPoints: override?.maxTouchPoints,
    explicitPlatform: override?.explicitPlatform,
  });
  const appVersion = (override?.appVersion || WEBBEE_MOBILE_APP_VERSION).trim();
  const osVersion = parseOsVersionFromUserAgent(ua, platform);

  if (platform === 'ios') {
    const isIpad = /ipad/i.test(ua) || (/macintosh/i.test(ua) && (override?.maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0)) > 1);
    return {
      device_type: 'mobile',
      os_name: 'iOS',
      os_version: osVersion || '18.0',
      device_name: isIpad ? 'Webbee iPad' : 'Webbee iPhone',
      app_version: appVersion,
      device_id: getOrCreateFallbackDeviceId(),
    };
  }

  if (platform === 'android') {
    return {
      device_type: 'mobile',
      os_name: 'Android',
      os_version: osVersion || '14',
      device_name: 'Webbee Android',
      app_version: appVersion,
      device_id: getOrCreateFallbackDeviceId(),
    };
  }

  if (platform === 'macos' || platform === 'linux' || platform === 'windows') {
    const osMap: Record<string, string> = {
      macos: 'macOS',
      linux: 'Linux',
      windows: 'Windows',
    };
    return {
      device_type: isTauriEnvironment() ? 'desktop' : 'web',
      os_name: osMap[platform],
      os_version: osVersion,
      device_name: `Webbee ${osMap[platform]}`,
      app_version: appVersion,
      device_id: getOrCreateFallbackDeviceId(),
    };
  }

  return {
    device_type: 'web',
    os_name: 'Web',
    os_version: osVersion,
    device_name: 'Webbee Web',
    app_version: appVersion,
    device_id: getOrCreateFallbackDeviceId(),
  };
}

/**
 * Fetches native iOS Keychain EC P-256 device key + exact UIDevice metadata (`os_version`, `device_name`).
 * Returns null gracefully when running outside iOS native runtime.
 */
export async function getNativeDeviceKeyInfo(): Promise<NativeDeviceKeyInfo | null> {
  if (!isTauriEnvironment()) return null;
  try {
    const info = await invokeCommand<NativeDeviceKeyInfo>('ios_get_device_key_info');
    if (info && info.supported && info.device_id) {
      cachedNativeIdentity = {
        device_type: info.device_type || 'mobile',
        os_name: info.os_name || 'iOS',
        os_version: info.os_version || '',
        device_name: info.device_name || 'Webbee iPhone',
        app_version: info.app_version || WEBBEE_MOBILE_APP_VERSION,
        device_id: info.device_id,
      };
      return info;
    }
  } catch {
    // Non-iOS or command unavailable
  }
  return null;
}

/**
 * Prompts native iOS Face ID / Touch ID (`LAContext`) and signs the Decision v1 challenge
 * with the device's Keychain EC P-256 private key.
 */
export async function signNativeDeviceAssertion(params: {
  challenge: string;
  reason: string;
}): Promise<DeviceAssertionPayload | null> {
  if (!isTauriEnvironment()) return null;
  try {
    const res = await invokeCommand<{
      ok?: boolean;
      supported?: boolean;
      device_id?: string;
      challenge?: string;
      signature_b64?: string;
      algorithm?: string;
      biometric_verified?: boolean;
      auth_method?: string;
      signed_at?: number;
      error?: string;
    }>('ios_sign_device_assertion', {
      challenge: params.challenge,
      reason: params.reason,
    });
    if (!res) return null;
    if (res.supported === false) return null;
    if (!res.ok) {
      throw new Error(res.error || 'Biometric verification was cancelled');
    }
    if (!res.device_id || !res.signature_b64) {
      throw new Error('Native device assertion returned incomplete signature');
    }
    const identity = getDeviceIdentitySync();
    return {
      device_id: res.device_id,
      challenge: res.challenge || params.challenge,
      signature_b64: res.signature_b64,
      algorithm: res.algorithm || 'ES256',
      biometric_verified: Boolean(res.biometric_verified),
      auth_method: res.auth_method || 'face_id',
      signed_at: typeof res.signed_at === 'number' ? res.signed_at : Math.floor(Date.now() / 1000),
      device_type: identity.device_type,
      os_name: identity.os_name,
      os_version: identity.os_version,
      device_name: identity.device_name,
      app_version: identity.app_version,
    };
  } catch (err) {
    if (err instanceof Error && /unknown command|not found/i.test(err.message)) {
      return null;
    }
    throw err;
  }
}

export function buildDeviceIdentityHeaders(identity: DeviceIdentityPayload = getDeviceIdentitySync()): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Imperal-Device-Type': identity.device_type,
    'X-Imperal-OS-Name': identity.os_name,
    'X-Imperal-Device-Name': identity.device_name,
    'X-Imperal-App-Version': identity.app_version,
  };
  if (identity.os_version) {
    headers['X-Imperal-OS-Version'] = identity.os_version;
  }
  if (identity.device_id) {
    headers['X-Imperal-Device-Id'] = identity.device_id;
  }
  return headers;
}
