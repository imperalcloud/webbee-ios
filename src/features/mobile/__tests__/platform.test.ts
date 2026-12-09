import { describe, expect, it } from 'vitest';
import {
  MOBILE_BREAKPOINT_PX,
  detectPlatform,
  getPlatformCapabilities,
} from '../platform';

describe('mobile platform detection & capabilities', () => {
  it('detects iOS from userAgent and iPadOS touch Macintosh', () => {
    expect(
      detectPlatform({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15',
      })
    ).toBe('ios');

    expect(
      detectPlatform({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        maxTouchPoints: 5,
      })
    ).toBe('ios');
  });

  it('detects Android from userAgent and explicit platform overrides', () => {
    expect(
      detectPlatform({
        userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36',
      })
    ).toBe('android');

    expect(detectPlatform({ explicitPlatform: 'android' })).toBe('android');
    expect(detectPlatform({ explicitPlatform: 'ios' })).toBe('ios');
  });

  it('detects macOS, Linux, and Windows desktops cleanly', () => {
    expect(
      detectPlatform({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15',
        maxTouchPoints: 0,
      })
    ).toBe('macos');

    expect(
      detectPlatform({
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
      })
    ).toBe('linux');

    expect(
      detectPlatform({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      })
    ).toBe('windows');
  });

  it('maps mobile platforms to mobile capabilities without local PTY/workspace', () => {
    const iosCaps = getPlatformCapabilities({
      explicitPlatform: 'ios',
      hasTauriInternals: true,
      viewportWidth: 390,
    });
    expect(iosCaps).toMatchObject({
      platform: 'ios',
      isMobile: true,
      isTauri: true,
      chatSurface: 'ios',
      supportsLocalPty: false,
      supportsLocalWorkspace: false,
      supportsDesktopWindowChrome: false,
      usesMobileChrome: true,
      supportsBiometricGate: true,
    });

    const androidCaps = getPlatformCapabilities({
      explicitPlatform: 'android',
      hasTauriInternals: true,
      viewportWidth: 412,
    });
    expect(androidCaps).toMatchObject({
      platform: 'android',
      isMobile: true,
      isTauri: true,
      chatSurface: 'android-phone',
      supportsLocalPty: false,
      supportsLocalWorkspace: false,
      usesMobileChrome: true,
      supportsBiometricGate: true,
    });
  });

  it('enables desktop PTY/workspace on Tauri desktop and switches chrome on narrow viewport', () => {
    const macDesktop = getPlatformCapabilities({
      explicitPlatform: 'macos',
      hasTauriInternals: true,
      viewportWidth: 1440,
    });
    expect(macDesktop).toMatchObject({
      platform: 'macos',
      isMobile: false,
      chatSurface: 'desktop',
      supportsLocalPty: true,
      supportsLocalWorkspace: true,
      supportsDesktopWindowChrome: true,
      usesMobileChrome: false,
    });

    const narrowDesktop = getPlatformCapabilities({
      explicitPlatform: 'macos',
      hasTauriInternals: true,
      viewportWidth: MOBILE_BREAKPOINT_PX - 100,
    });
    expect(narrowDesktop.isMobile).toBe(false);
    expect(narrowDesktop.usesMobileChrome).toBe(true);
  });
});
