import { useEffect, useState } from 'react';

export type WebbeePlatform = 'ios' | 'android' | 'macos' | 'linux' | 'windows' | 'web';

/**
 * Canonical Imperal Gateway chat surface tag for `POST /v1/chat/send` and `POST /v1/conversations`.
 *   - iOS (iPhone / iPad): `ios` (with automatic HTTP 400 fallback to `ios-phone` on older gateways)
 *   - Android: `android-phone`
 *   - Desktop: `desktop`
 *   - Web: `web-panel`
 */
export type GatewayChatSurface = 'ios' | 'ios-phone' | 'android-phone' | 'desktop' | 'web-panel';

export interface PlatformCapabilities {
  platform: WebbeePlatform;
  isMobile: boolean;
  isTauri: boolean;
  chatSurface: GatewayChatSurface;
  /** Local PTY terminal & shell execution (desktop-only, excluded via #[cfg(not(mobile))]). */
  supportsLocalPty: boolean;
  /** Local git/filesystem workspace picker (desktop-only). */
  supportsLocalWorkspace: boolean;
  /** Desktop window chrome & macOS traffic lights. */
  supportsDesktopWindowChrome: boolean;
  /** Mobile bottom navigation bar + safe-area chrome. */
  usesMobileChrome: boolean;
  /** OS secure keychain / keystore available via native plugin. */
  supportsBiometricGate: boolean;
}

export interface PlatformProbeInput {
  userAgent?: string;
  maxTouchPoints?: number;
  viewportWidth?: number;
  hasTauriInternals?: boolean;
  explicitPlatform?: string | null;
}

export const MOBILE_BREAKPOINT_PX = 768;

/**
 * Pure platform detector — safe for SSR, Vitest, Tauri WebView (WKWebView on iOS,
 * Android WebView on Android), macOS/Linux/Windows desktop, and browser previews.
 */
export function detectPlatform(input?: PlatformProbeInput): WebbeePlatform {
  const explicit = (input?.explicitPlatform ?? '').trim().toLowerCase();
  if (explicit === 'ios' || explicit === 'iphone' || explicit === 'ipad') return 'ios';
  if (explicit === 'android') return 'android';
  if (explicit === 'macos' || explicit === 'darwin') return 'macos';
  if (explicit === 'linux') return 'linux';
  if (explicit === 'windows' || explicit === 'win32') return 'windows';

  const ua = (
    input?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).toLowerCase();
  const touchPoints =
    input?.maxTouchPoints ??
    (typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0);

  if (/iphone|ipod/.test(ua)) return 'ios';
  if (/ipad/.test(ua) || (/macintosh/.test(ua) && touchPoints > 1)) return 'ios';
  if (/android/.test(ua)) return 'android';
  if (/macintosh|mac os x/.test(ua)) return 'macos';
  if (/windows/.test(ua)) return 'windows';
  if (/linux/.test(ua)) return 'linux';
  return 'web';
}

export function isTauriRuntime(explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') return explicit;
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

export function resolveChatSurface(platform: WebbeePlatform, isTauri: boolean): GatewayChatSurface {
  if (platform === 'ios') return 'ios';
  if (platform === 'android') return 'android-phone';
  if (isTauri) return 'desktop';
  return 'web-panel';
}

export function getPlatformCapabilities(input?: PlatformProbeInput): PlatformCapabilities {
  const platform = detectPlatform(input);
  const tauri = isTauriRuntime(input?.hasTauriInternals);
  const isMobileOs = platform === 'ios' || platform === 'android';
  const width =
    input?.viewportWidth ??
    (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const isCompactViewport = width > 0 && width < MOBILE_BREAKPOINT_PX;
  const usesMobileChrome = isMobileOs || isCompactViewport;

  return {
    platform,
    isMobile: isMobileOs,
    isTauri: tauri,
    chatSurface: resolveChatSurface(platform, tauri),
    supportsLocalPty: !isMobileOs && tauri,
    supportsLocalWorkspace: !isMobileOs && tauri,
    supportsDesktopWindowChrome: !isMobileOs && tauri,
    usesMobileChrome,
    supportsBiometricGate: isMobileOs && tauri,
  };
}

/**
 * Reactive viewport & platform capabilities hook.
 * Updates cleanly on window resize and orientation changes.
 */
export function usePlatformCapabilities(explicitPlatform?: string | null): PlatformCapabilities {
  const [caps, setCaps] = useState<PlatformCapabilities>(() =>
    getPlatformCapabilities({ explicitPlatform })
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => {
      setCaps(
        getPlatformCapabilities({
          explicitPlatform,
          viewportWidth: window.innerWidth,
        })
      );
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, [explicitPlatform]);

  return caps;
}

/**
 * Canonical Imperal Gateway surface identifier for the current client runtime.
 * iOS reports "ios" (distinct from generic phone/mobile), Android "android-phone",
 * and desktop runtimes "desktop".
 */
export function getClientSurface(): 'ios' | 'android-phone' | 'desktop' {
  const os = detectPlatform();
  if (os === 'ios') return 'ios';
  if (os === 'android') return 'android-phone';
  return 'desktop';
}
