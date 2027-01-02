import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
let tauriEnv = true;

vi.mock('../bridge', () => ({
  isTauriEnvironment: () => tauriEnv,
  invokeCommand: (...args: unknown[]) => invokeMock(...args),
}));

import {
  authenticateBiometrics,
  ensureBiometricLocalKey,
  getBiometricsStatus,
  isBiometricConsentGuardEnabled,
  setBiometricConsentGuardEnabled,
  verifySensitiveConsentAction,
} from '../biometrics';
import { resetClientKvMemory } from '../clientKv';

describe('biometrics (native iOS LAContext & .userPresence Keychain bridge)', () => {
  beforeEach(() => {
    tauriEnv = true;
    invokeMock.mockReset();
    resetClientKvMemory({ includeDeviceScoped: true });
  });

  it('degrades cleanly outside Tauri (web/unit tests) with fallback allowed', async () => {
    tauriEnv = false;
    const status = await getBiometricsStatus();
    expect(status.supported).toBe(false);
    expect(status.available).toBe(false);

    const auth = await authenticateBiometrics('Approve deploy');
    expect(auth.ok).toBe(false);
    expect(auth.fallback_allowed).toBe(true);

    const guard = await verifySensitiveConsentAction('Approve deploy');
    expect(guard.allowed).toBe(true);
    expect(guard.usedBiometrics).toBe(false);

    const localKey = await ensureBiometricLocalKey();
    expect(localKey.ok).toBe(true);
    expect(localKey.supported).toBe(false);
  });

  it('prompts Face ID on physical iOS devices and blocks sensitive consent when cancelled', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'ios_get_biometrics_status') {
        return {
          supported: true,
          available: true,
          biometry_type: 'face_id',
          hardware_biometry_type: 'face_id',
          passcode_fallback_available: true,
          simulator: false,
        };
      }
      if (cmd === 'ios_authenticate_biometrics') {
        return {
          ok: false,
          supported: true,
          available: true,
          auth_method: 'face_id',
          fallback_allowed: false,
          error: 'User cancelled',
        };
      }
      return null;
    });

    const denied = await verifySensitiveConsentAction('Approve destructive action');
    expect(denied.allowed).toBe(false);
    expect(denied.usedBiometrics).toBe(true);
    expect(denied.authMethod).toBe('face_id');
    expect(denied.error).toContain('cancelled');
  });

  it('allows simulator fallback when Face ID is not enrolled in Simulator', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'ios_get_biometrics_status') {
        return {
          supported: true,
          available: false,
          biometry_type: 'passcode',
          hardware_biometry_type: 'none',
          passcode_fallback_available: true,
          simulator: true,
        };
      }
      return null;
    });

    const res = await verifySensitiveConsentAction('Approve device login');
    expect(res.allowed).toBe(true);
    expect(res.authMethod).toBe('simulator_fallback');
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('persists biometric consent guard preference in clientKv and unlocks local biometric key metadata', async () => {
    expect(isBiometricConsentGuardEnabled()).toBe(true);
    setBiometricConsentGuardEnabled(false);
    expect(isBiometricConsentGuardEnabled()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith('local_db_kv_set', {
      key: 'webbee_ios_biometric_consent_guard_v1',
      value_json: JSON.stringify('0'),
    });
    invokeMock.mockClear();

    const bypass = await verifySensitiveConsentAction('Approve');
    expect(bypass.allowed).toBe(true);
    expect(invokeMock).not.toHaveBeenCalled();

    invokeMock.mockResolvedValueOnce({
      ok: true,
      supported: true,
      protected: true,
      key_fingerprint: 'a1b2c3d4e5f60708',
    });
    const key = await ensureBiometricLocalKey('Unlock local database');
    expect(key.ok).toBe(true);
    expect(key.protected).toBe(true);
    expect(key.key_fingerprint).toBe('a1b2c3d4e5f60708');
  });
});
