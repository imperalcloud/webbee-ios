/**
 * Native iOS Biometrics (Face ID / Touch ID / Optic ID via LocalAuthentication / LAContext)
 * bridge for Webbee Mobile.
 *
 * - Protects the local encryption key (`SecAccessControl .userPresence` in iOS Keychain) without
 *   ever exposing raw key bytes to the WebView.
 * - Guards sensitive consent actions (2-step approvals, device sign-in approvals) when enabled.
 * - Degrades cleanly with `fallback_allowed: true` in iOS Simulator, browsers, and unit tests.
 */

import { invokeCommand, isTauriEnvironment } from './bridge';
import { getClientKvString, setClientKvString } from './clientKv';

export type BiometryKind = 'face_id' | 'touch_id' | 'optic_id' | 'passcode' | 'biometric' | 'none';

export interface BiometricsStatus {
  supported: boolean;
  available: boolean;
  biometry_type: BiometryKind;
  hardware_biometry_type: BiometryKind;
  passcode_fallback_available: boolean;
  simulator: boolean;
  error?: string;
}

export interface BiometricsAuthResult {
  ok: boolean;
  supported: boolean;
  available: boolean;
  auth_method: string;
  fallback_allowed?: boolean;
  authenticated_at?: number;
  error?: string;
}

export interface BiometricLocalKeyResult {
  ok: boolean;
  supported: boolean;
  protected: boolean;
  key_fingerprint?: string;
  fallback?: string;
  error?: string;
}

export const BIOMETRIC_CONSENT_GUARD_KV_KEY = 'webbee_ios_biometric_consent_guard_v1';

const DEFAULT_UNSUPPORTED_STATUS: BiometricsStatus = {
  supported: false,
  available: false,
  biometry_type: 'none',
  hardware_biometry_type: 'none',
  passcode_fallback_available: false,
  simulator: false,
};

/**
 * Whether native Face ID / Touch ID confirmation is enabled for sensitive consent actions.
 * Defaults to `true` on native iOS devices (falls back transparently when biometrics are unavailable).
 */
export function isBiometricConsentGuardEnabled(): boolean {
  const raw = getClientKvString(BIOMETRIC_CONSENT_GUARD_KV_KEY);
  if (raw === '0' || raw === 'false') return false;
  return true;
}

export function setBiometricConsentGuardEnabled(enabled: boolean): void {
  setClientKvString(BIOMETRIC_CONSENT_GUARD_KV_KEY, enabled ? '1' : '0');
}

export async function getBiometricsStatus(): Promise<BiometricsStatus> {
  if (!isTauriEnvironment()) return { ...DEFAULT_UNSUPPORTED_STATUS };
  try {
    const res = await invokeCommand<Partial<BiometricsStatus>>('ios_get_biometrics_status');
    return {
      supported: Boolean(res?.supported),
      available: Boolean(res?.available),
      biometry_type: (res?.biometry_type as BiometryKind) || 'none',
      hardware_biometry_type: (res?.hardware_biometry_type as BiometryKind) || 'none',
      passcode_fallback_available: Boolean(res?.passcode_fallback_available),
      simulator: Boolean(res?.simulator),
      ...(res?.error ? { error: res.error } : {}),
    };
  } catch {
    return { ...DEFAULT_UNSUPPORTED_STATUS };
  }
}

export async function authenticateBiometrics(
  reason: string,
  options?: { allowDevicePasscode?: boolean }
): Promise<BiometricsAuthResult> {
  if (!isTauriEnvironment()) {
    return {
      ok: false,
      supported: false,
      available: false,
      auth_method: 'unavailable',
      fallback_allowed: true,
    };
  }
  try {
    const res = await invokeCommand<Partial<BiometricsAuthResult>>('ios_authenticate_biometrics', {
      reason: reason.trim() || 'Confirm sensitive Webbee action',
      allow_device_passcode: options?.allowDevicePasscode ?? true,
    });
    return {
      ok: Boolean(res?.ok),
      supported: Boolean(res?.supported),
      available: Boolean(res?.available),
      auth_method: res?.auth_method || 'unavailable',
      fallback_allowed: Boolean(res?.fallback_allowed),
      ...(typeof res?.authenticated_at === 'number' ? { authenticated_at: res.authenticated_at } : {}),
      ...(res?.error ? { error: res.error } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      supported: false,
      available: false,
      auth_method: 'unavailable',
      fallback_allowed: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Ensures or unlocks the `.userPresence`-protected 32-byte local vault key in iOS Keychain.
 * Never returns raw secret bytes to JS; returns a non-secret 16-hex fingerprint on iOS.
 */
export async function ensureBiometricLocalKey(reason?: string): Promise<BiometricLocalKeyResult> {
  if (!isTauriEnvironment()) {
    return {
      ok: true,
      supported: false,
      protected: false,
      fallback: 'non_tauri_web',
    };
  }
  try {
    const res = await invokeCommand<Partial<BiometricLocalKeyResult>>(
      'ios_protect_local_key_with_biometrics',
      { reason: reason?.trim() || 'Unlock Webbee local encryption key' }
    );
    return {
      ok: Boolean(res?.ok),
      supported: Boolean(res?.supported),
      protected: Boolean(res?.protected),
      ...(res?.key_fingerprint ? { key_fingerprint: res.key_fingerprint } : {}),
      ...(res?.fallback ? { fallback: res.fallback } : {}),
      ...(res?.error ? { error: res.error } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      supported: false,
      protected: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Guards a sensitive consent action (e.g. approving a 2-step AI action or device login).
 * - If user disabled the biometric guard, or if running on simulator/non-iOS without enrolled
 *   biometrics/passcode (`fallback_allowed: true`), allows the action cleanly.
 * - If biometrics/passcode are available on iOS and the user cancels or fails LAContext, blocks.
 */
export async function verifySensitiveConsentAction(reason: string): Promise<{
  allowed: boolean;
  usedBiometrics: boolean;
  authMethod: string;
  error?: string;
}> {
  if (!isBiometricConsentGuardEnabled() || !isTauriEnvironment()) {
    return { allowed: true, usedBiometrics: false, authMethod: 'ui_fallback' };
  }
  const status = await getBiometricsStatus();
  if (!status.supported || (!status.available && !status.passcode_fallback_available)) {
    return { allowed: true, usedBiometrics: false, authMethod: 'ui_fallback' };
  }
  if (status.simulator && !status.available) {
    return { allowed: true, usedBiometrics: false, authMethod: 'simulator_fallback' };
  }
  const auth = await authenticateBiometrics(reason, { allowDevicePasscode: true });
  if (auth.ok) {
    return { allowed: true, usedBiometrics: true, authMethod: auth.auth_method };
  }
  if (auth.fallback_allowed) {
    return { allowed: true, usedBiometrics: false, authMethod: 'ui_fallback' };
  }
  return {
    allowed: false,
    usedBiometrics: true,
    authMethod: auth.auth_method,
    error: auth.error || 'Biometric verification cancelled',
  };
}
