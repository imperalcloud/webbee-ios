import { sanitizeAppIconSvg, type AppIconSource, type IconState } from '@imperal/ui-kit/shell';
import { api } from './api';
import { gatewayFetch } from './bridge';

/**
 * Mobile app-icon store for @imperal/ui-kit/shell's AppIcon (AppIconSource: get + subscribe).
 * Loads each marketplace app SVG once through the CORS-safe gatewayFetch bridge and caches it.
 */
const cache = new Map<string, IconState>();
const listeners = new Map<string, Set<() => void>>();
const MISSING: IconState = { status: 'missing' };
const LOADING: IconState = { status: 'loading' };

function load(appId: string): void {
  if (cache.has(appId)) return;
  cache.set(appId, LOADING);
  void gatewayFetch(api.getMarketplaceAppIconUrl(appId))
    .then(async (res) => (res.ok ? sanitizeAppIconSvg(await res.text()) : null))
    .catch(() => null)
    .then((svg) => {
      cache.set(appId, svg ? { status: 'svg', svg } : MISSING);
      listeners.get(appId)?.forEach((listener) => listener());
    });
}

export const mobileAppIconSource: AppIconSource = {
  get(appId) {
    if (!appId) return MISSING;
    load(appId);
    return cache.get(appId) ?? LOADING;
  },
  subscribe(appId, onChange) {
    let set = listeners.get(appId);
    if (!set) listeners.set(appId, (set = new Set()));
    set.add(onChange);
    return () => set.delete(onChange);
  },
};
