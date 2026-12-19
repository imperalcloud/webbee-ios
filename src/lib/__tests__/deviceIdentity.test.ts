import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WEBBEE_MOBILE_APP_VERSION,
  buildDeviceIdentityHeaders,
  clientKindOf,
  getDeviceIdentitySync,
  getNativeDeviceKeyInfo,
  resetCachedDeviceIdentity,
  signNativeDeviceAssertion,
} from '../deviceIdentity';

describe('Device Identity & Native Decision v1 Assertion (src/lib/deviceIdentity.ts)', () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;

  beforeEach(() => {
    resetCachedDeviceIdentity();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {};
  });

  afterEach(() => {
    if (originalWindow !== undefined) {
      (globalThis as unknown as { window?: unknown }).window = originalWindow;
    } else {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
    vi.restoreAllMocks();
  });

  it('produces explicit canonical Device Identity metadata and headers for iOS, Android, and desktop', () => {
    const iosIdentity = getDeviceIdentitySync({
      explicitPlatform: 'ios',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15',
    });
    expect(iosIdentity).toMatchObject({
      device_type: 'mobile',
      os_name: 'iOS',
      os_version: '18.5',
      device_name: 'Webbee iPhone',
      app_version: WEBBEE_MOBILE_APP_VERSION,
    });
    expect(iosIdentity.device_id).toBeTruthy();

    const headers = buildDeviceIdentityHeaders(iosIdentity);
    expect(headers).toMatchObject({
      'X-Imperal-Device-Type': 'mobile',
      'X-Imperal-OS-Name': 'iOS',
      'X-Imperal-OS-Version': '18.5',
      'X-Imperal-Device-Name': 'Webbee iPhone',
      'X-Imperal-App-Version': WEBBEE_MOBILE_APP_VERSION,
      'X-Imperal-Device-Id': iosIdentity.device_id,
    });

    const androidIdentity = getDeviceIdentitySync({
      explicitPlatform: 'android',
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36',
    });
    expect(androidIdentity).toMatchObject({
      device_type: 'mobile',
      os_name: 'Android',
      os_version: '15',
      device_name: 'Webbee Android',
    });
  });

  it('loads native iOS Keychain EC P-256 device key info and hydrates cached Device Identity', async () => {
    const mockInvoke = vi.fn().mockResolvedValue({
      supported: true,
      device_id: 'dev_ios_secure_01',
      public_key_b64: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEtestkey',
      algorithm: 'ES256',
      device_type: 'mobile',
      os_name: 'iOS',
      os_version: '26.5',
      device_name: 'Val iPhone 16 Pro',
      app_version: WEBBEE_MOBILE_APP_VERSION,
    });
    (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
      __TAURI_INTERNALS__: { invoke: mockInvoke },
    };

    const info = await getNativeDeviceKeyInfo();
    expect(mockInvoke).toHaveBeenCalledWith('ios_get_device_key_info', {}, undefined);
    expect(info?.device_id).toBe('dev_ios_secure_01');
    expect(info?.algorithm).toBe('ES256');

    // Cached native metadata overrides UA fallback
    const cached = getDeviceIdentitySync();
    expect(cached).toMatchObject({
      device_type: 'mobile',
      os_name: 'iOS',
      os_version: '26.5',
      device_name: 'Val iPhone 16 Pro',
      device_id: 'dev_ios_secure_01',
    });
  });

  it('signs Decision v1 challenge via native iOS LAContext (Face ID) and propagates cancellation errors', async () => {
    const mockInvoke = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        supported: true,
        device_id: 'dev_ios_secure_01',
        challenge: 'decision:cnf_99:confirm:1700000000',
        signature_b64: 'MEUCIQDsignedAssertionBase64==',
        algorithm: 'ES256',
        biometric_verified: true,
        auth_method: 'face_id',
        signed_at: 1700000000,
      })
      .mockResolvedValueOnce({
        ok: false,
        supported: true,
        error: 'User cancelled Face ID',
      })
      .mockResolvedValueOnce({
        supported: false,
      });

    (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
      __TAURI_INTERNALS__: { invoke: mockInvoke },
    };

    const signed = await signNativeDeviceAssertion({
      challenge: 'decision:cnf_99:confirm:1700000000',
      reason: 'Confirm deployment',
    });
    expect(signed).toMatchObject({
      device_id: 'dev_ios_secure_01',
      challenge: 'decision:cnf_99:confirm:1700000000',
      signature_b64: 'MEUCIQDsignedAssertionBase64==',
      algorithm: 'ES256',
      biometric_verified: true,
      auth_method: 'face_id',
      signed_at: 1700000000,
    });

    await expect(
      signNativeDeviceAssertion({
        challenge: 'decision:cnf_100:confirm',
        reason: 'Confirm charge',
      })
    ).rejects.toThrow('User cancelled Face ID');

    const unsupported = await signNativeDeviceAssertion({
      challenge: 'decision:cnf_101:confirm',
      reason: 'Unsupported host',
    });
    expect(unsupported).toBeNull();
  });
});

describe('clientKindOf -- the token kind every app sends at sign-in and pairing', () => {
  it('names a phone ios, a watch watch, a desktop desktop, and a browser nothing', () => {
    expect(clientKindOf({ device_type: 'mobile' })).toBe('ios');
    expect(clientKindOf({ device_type: 'watch' })).toBe('watch');
    expect(clientKindOf({ device_type: 'desktop' })).toBe('desktop');
    expect(clientKindOf({ device_type: 'web' })).toBeUndefined();
  });
});
