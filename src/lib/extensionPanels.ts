import type {
  ExtensionApp,
  ExtensionPanelSlotConfig,
  ExtensionUiManifest,
  MarketplaceToolInfo,
} from '../types';
import { extractDeclarativeUiNode } from '@imperal/ui-kit/shell';
import { api } from './api';
import { invokeCommand, isTauriRuntime } from './bridge';
import { sanitizeExternalHttpsUrl } from './extUrlSafety';
import {
  extractBatchCallResponses,
  getCachedExtPanel,
  getCachedExtViewSpec,
  resolveViewSpecSlots,
  runDeduplicatedExtPrefetch,
  setCachedExtPanel,
  setCachedExtViewSpec,
  touchCachedExtViewSpec,
} from './extPanelCache';

export interface ExtensionRuntimeMeta {
  app_id: string;
  name: string;
  description: string;
  category?: string;
  version?: string;
  enabled: boolean;
  ui?: ExtensionUiManifest;
  tools: MarketplaceToolInfo[];
}

export interface ResolvedExtensionPanels {
  left?: ExtensionPanelSlotConfig & { fnName: string };
  center?: ExtensionPanelSlotConfig & { fnName: string };
  right?: ExtensionPanelSlotConfig & { fnName: string };
  overlay?: ExtensionPanelSlotConfig & { fnName: string };
}

let cachedMetaMap: Map<string, ExtensionRuntimeMeta> | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 60_000;

function normalizePanelSlot(raw: unknown): ExtensionPanelSlotConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const panelId = typeof obj.panel_id === 'string' ? obj.panel_id.trim() : '';
  if (!panelId) return undefined;
  return {
    panel_id: panelId,
    title: typeof obj.title === 'string' ? obj.title : undefined,
    icon: typeof obj.icon === 'string' ? obj.icon : undefined,
    default_width: typeof obj.default_width === 'number' ? obj.default_width : undefined,
    min_width: typeof obj.min_width === 'number' ? obj.min_width : undefined,
    max_width: typeof obj.max_width === 'number' ? obj.max_width : undefined,
    center_overlay: typeof obj.center_overlay === 'boolean' ? obj.center_overlay : undefined,
  };
}

export function normalizeExtensionUiManifest(
  raw: unknown,
  topLevelFallback?: unknown
): ExtensionUiManifest | undefined {
  const candidates: Array<Record<string, unknown>> = [];
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    candidates.push(rec);
    if (rec.ui && typeof rec.ui === 'object') {
      candidates.push(rec.ui as Record<string, unknown>);
    }
  }
  if (topLevelFallback && typeof topLevelFallback === 'object') {
    const fallbackRec = topLevelFallback as Record<string, unknown>;
    candidates.push(fallbackRec);
    if (fallbackRec.manifest && typeof fallbackRec.manifest === 'object') {
      candidates.push(fallbackRec.manifest as Record<string, unknown>);
    }
  }

  for (const obj of candidates) {
    const rawPanels = obj.panels;
    if (!rawPanels || typeof rawPanels !== 'object') continue;
    const panelsObj = rawPanels as Record<string, unknown>;
    const panels: NonNullable<ExtensionUiManifest['panels']> = {};
    let hasAny = false;
    for (const [slot, cfg] of Object.entries(panelsObj)) {
      const parsed = normalizePanelSlot(cfg);
      if (parsed) {
        panels[slot] = parsed;
        hasAny = true;
      }
    }
    if (hasAny) {
      return {
        panels,
        refresh: typeof obj.refresh === 'string' ? obj.refresh : undefined,
      };
    }
  }
  return undefined;
}

function normalizeTools(raw: unknown): MarketplaceToolInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    .map((t) => ({
      name: String(t.name || '').trim(),
      description: typeof t.description === 'string' ? t.description : undefined,
      price: typeof t.price === 'number' && Number.isFinite(t.price) ? t.price : undefined,
    }))
    .filter((t) => t.name.length > 0 && !t.name.startsWith('__'));
}

export function panelFnName(panelId: string): string {
  const trimmed = panelId.trim();
  return trimmed.startsWith('__panel__') ? trimmed : `__panel__${trimmed}`;
}

export function resolveExtensionPanels(
  appId: string,
  ui?: ExtensionUiManifest | null
): ResolvedExtensionPanels {
  const panels = ui?.panels;
  const out: ResolvedExtensionPanels = {};
  if (panels?.left?.panel_id) {
    out.left = { ...panels.left, fnName: panelFnName(panels.left.panel_id) };
  }
  if (panels?.center?.panel_id) {
    out.center = { ...panels.center, fnName: panelFnName(panels.center.panel_id) };
  }
  if (panels?.right?.panel_id) {
    out.right = { ...panels.right, fnName: panelFnName(panels.right.panel_id) };
  }
  if (panels?.overlay?.panel_id) {
    out.overlay = { ...panels.overlay, fnName: panelFnName(panels.overlay.panel_id) };
  }

  // Canonical fallback for billing when manifest is not loaded yet
  if (appId === 'billing' && !out.left && !out.center) {
    out.left = { panel_id: 'sidebar', title: 'Billing', fnName: '__panel__sidebar' };
    out.center = { panel_id: 'dashboard', title: 'Billing', fnName: '__panel__dashboard' };
  }

  return out;
}

export function invalidateExtensionMetaCache(): void {
  cachedMetaMap = null;
  cachedAt = 0;
}

export async function fetchInstalledExtensionMetaMap(
  force = false
): Promise<Map<string, ExtensionRuntimeMeta>> {
  if (!force && cachedMetaMap && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedMetaMap;
  }

  const raw = isTauriRuntime()
    ? await invokeCommand<unknown>('list_installed_extensions')
    : await api.getInstalledExtensions();

  const arr: Array<Record<string, unknown>> = Array.isArray(raw)
    ? (raw as Array<Record<string, unknown>>)
    : raw && typeof raw === 'object'
      ? ((((raw as Record<string, unknown>).extensions as Array<Record<string, unknown>>) ||
          ((raw as Record<string, unknown>).apps as Array<Record<string, unknown>>) ||
          ((raw as Record<string, unknown>).items as Array<Record<string, unknown>>) ||
          []) as Array<Record<string, unknown>>)
      : [];

  const next = new Map<string, ExtensionRuntimeMeta>();
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const appId = String(item.app_id || item.id || '').trim();
    if (!appId) continue;
    next.set(appId.toLowerCase(), {
      app_id: appId,
      name: String(item.display_name || item.title || item.name || appId),
      description: String(item.description || item.short_description || ''),
      category: typeof item.category === 'string' ? item.category : undefined,
      version: typeof item.version === 'string' ? item.version : undefined,
      enabled: item.enabled !== false && item.disabled !== true,
      ui: normalizeExtensionUiManifest(item.ui, item),
      tools: normalizeTools(item.tools),
    });
  }

  cachedMetaMap = next;
  cachedAt = Date.now();
  return next;
}

export async function resolveExtensionRuntimeMeta(
  appId: string,
  apps: ExtensionApp[] = [],
  force = false
): Promise<ExtensionRuntimeMeta | null> {
  const key = appId.trim().toLowerCase();
  if (!key) return null;

  const fromProp = apps.find((a) => a.app_id.trim().toLowerCase() === key);
  const propUi = normalizeExtensionUiManifest(fromProp?.ui);
  if (!force && fromProp && propUi) {
    return {
      app_id: fromProp.app_id,
      name: fromProp.display_name || fromProp.title || fromProp.name || fromProp.app_id,
      description: fromProp.short_description || fromProp.description || '',
      category: fromProp.category_name || fromProp.category,
      version: fromProp.version,
      enabled: fromProp.enabled !== false,
      ui: propUi,
      tools: fromProp.tools || [],
    };
  }

  try {
    const map = await fetchInstalledExtensionMetaMap(force);
    const hit = map.get(key);
    if (hit) {
      return {
        ...hit,
        name:
          (hit.name && hit.name !== hit.app_id ? hit.name : '') ||
          fromProp?.display_name ||
          fromProp?.title ||
          fromProp?.name ||
          hit.app_id,
        description: hit.description || fromProp?.short_description || fromProp?.description || '',
        tools: hit.tools.length > 0 ? hit.tools : fromProp?.tools || [],
      };
    }
  } catch {
    // fall back to prop metadata
  }

  if (fromProp) {
    return {
      app_id: fromProp.app_id,
      name: fromProp.display_name || fromProp.title || fromProp.name || fromProp.app_id,
      description: fromProp.short_description || fromProp.description || '',
      category: fromProp.category_name || fromProp.category,
      version: fromProp.version,
      enabled: fromProp.enabled !== false,
      ui: propUi,
      tools: fromProp.tools || [],
    };
  }

  return null;
}

/**
 * Extracts a redirect/checkout/portal URL from an extension tool response if present.
 * Strictly enforces HTTPS-only external URLs (blocks javascript:, data:, file:, http:, //).
 */
export function extractActionRedirectUrl(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== 'object') return null;
  const containers: Array<Record<string, unknown>> = [res];
  if (res.data && typeof res.data === 'object') {
    containers.push(res.data as Record<string, unknown>);
  }
  if (res.result && typeof res.result === 'object') {
    containers.push(res.result as Record<string, unknown>);
  }
  const keys = ['checkout_url', 'portal_url', 'redirect_url', 'auth_url', 'oauth_url', 'url'];
  for (const obj of containers) {
    for (const k of keys) {
      const safe = sanitizeExternalHttpsUrl(obj[k]);
      if (safe) {
        return safe;
      }
    }
  }
  return null;
}

/**
 * 0ms SWR prewarm for an installed extension (triggered on touch/hover/focus of an AppCard).
 * Strictly ViewSpec-first: probes `GET /v1/extensions/{ext_id}/view-spec` with ETag/If-None-Match
 * and skips waking extension workers when `has_view_spec` is true (`ui_mode === 'view_spec'`).
 * Falls back to mounted legacy panel routes (`/v1/extensions/{app_id}/batch` -> `/call`) only
 * for extensions without Zero-Worker ViewSpec.
 */
export function prefetchExtensionApp(
  appId: string,
  apps: ExtensionApp[] = [],
  opts?: { userId?: string | null; ownerId?: string | null }
): Promise<void> {
  const cleanId = appId.trim();
  if (!cleanId) return Promise.resolve();
  const ownerId = opts?.ownerId ?? opts?.userId ?? null;
  const dedupKey = `${ownerId || 'anon'}::${cleanId.toLowerCase()}`;
  return runDeduplicatedExtPrefetch(dedupKey, async () => {
    // 1. Zero-Worker ViewSpec-first prewarm with ETag/304 conditional revalidation
    const cachedSpec = getCachedExtViewSpec(cleanId, { ownerId });
    if (cachedSpec?.fresh) {
      if (cachedSpec.response.has_view_spec && cachedSpec.response.ui_mode === 'view_spec') {
        const slots = resolveViewSpecSlots(cachedSpec.response);
        if (slots.left || slots.center || slots.right) {
          return;
        }
      }
    } else {
      try {
        const specRes = await api.getExtensionViewSpec(cleanId, {
          ifNoneMatch: cachedSpec?.etag || undefined,
          silent: true,
        });
        if (specRes.not_modified) {
          const refreshed = touchCachedExtViewSpec(cleanId, specRes.etag, { ownerId });
          if (refreshed?.has_view_spec && refreshed.ui_mode === 'view_spec') {
            const slots = resolveViewSpecSlots(refreshed);
            if (slots.left || slots.center || slots.right) {
              return;
            }
          }
        } else if (specRes.response) {
          setCachedExtViewSpec(
            cleanId,
            specRes.etag || specRes.response.etag,
            specRes.response,
            { ownerId }
          );
          if (specRes.response.has_view_spec && specRes.response.ui_mode === 'view_spec') {
            const slots = resolveViewSpecSlots(specRes.response);
            if (slots.left || slots.center || slots.right) {
              return;
            }
          }
        }
      } catch {
        // Non-fatal: fall through to legacy panel prewarm when view-spec is unavailable
      }
    }

    // 2. Legacy Declarative UI fallback (only for extensions without Zero-Worker ViewSpec)
    const meta = await resolveExtensionRuntimeMeta(cleanId, apps);
    const resolved = resolveExtensionPanels(cleanId, meta?.ui);
    const calls: Array<{ function: string; params: Record<string, unknown> }> = [];
    if (resolved.left) {
      const hit = getCachedExtPanel(cleanId, resolved.left.fnName, {}, { ownerId });
      if (!hit?.fresh) {
        calls.push({ function: resolved.left.fnName, params: {} });
      }
    }
    const primary =
      resolved.center ||
      resolved.overlay ||
      (!resolved.left && resolved.right ? resolved.right : undefined);
    if (primary) {
      const primaryParams =
        cleanId.toLowerCase() === 'billing' && primary.fnName === '__panel__dashboard'
          ? { section: 'account' }
          : {};
      const hit = getCachedExtPanel(cleanId, primary.fnName, primaryParams, { ownerId });
      if (!hit?.fresh) {
        calls.push({ function: primary.fnName, params: primaryParams });
      }
    }
    if (calls.length === 0) return;

    if (calls.length > 1) {
      try {
        const raw = isTauriRuntime()
          ? await invokeCommand<unknown>('call_extension_batch', {
              app_id: cleanId,
              calls,
            })
          : await api.callExtensionBatch(cleanId, calls, opts?.userId || undefined, { silent: true });
        const responses = extractBatchCallResponses(raw, calls.length);
        if (responses) {
          for (let i = 0; i < calls.length; i += 1) {
            const ui = extractDeclarativeUiNode(responses[i]);
            if (ui) {
              setCachedExtPanel(cleanId, calls[i].function, calls[i].params, ui, { ownerId });
            }
          }
          return;
        }
      } catch {
        // Fall through to individual /call requests
      }
    }

    await Promise.all(
      calls.map(async (c) => {
        try {
          const res = (isTauriRuntime()
            ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
                app_id: cleanId,
                function: c.function,
                params: c.params,
              })
            : await api.callExtension(cleanId, c.function, c.params, opts?.userId || undefined, {
                silent: true,
              })) as Record<string, unknown>;
          const ui = extractDeclarativeUiNode(res);
          if (ui) {
            setCachedExtPanel(cleanId, c.function, c.params, ui, { ownerId });
          }
        } catch {
          // Non-fatal prefetch error
        }
      })
    );
  });
}
