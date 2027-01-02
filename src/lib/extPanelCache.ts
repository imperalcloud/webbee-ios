import type {
  UIAction,
  UINode,
  UploadFilesContext,
  UploadedFileRef,
  ViewSkeletonHint,
} from '@imperal/ui-kit';
import type { ViewSpec } from '@imperal/ui-kit/view-spec';
import type { ExtensionViewSpecResponse } from './api/types';
import { uploadFile, type UnifiedFileUploadOptions } from './files';

export interface CachedExtPanelEntry {
  node: UINode;
  updatedAt: number;
  etag?: string;
}

export interface CachedExtPanelLookup {
  node: UINode;
  updatedAt: number;
  etag?: string;
  fresh: boolean;
  stale: boolean;
}

export const EXT_PANEL_FRESH_TTL_MS = 15_000;
export const EXT_PANEL_STALE_MAX_AGE_MS = 5 * 60_000;
const EXT_PANEL_MAX_ENTRIES = 64;
const SESSION_STORAGE_PREFIX = 'webbee.extPanelCache.v1:';

export interface CachedExtViewSpecEntry {
  etag: string;
  response: ExtensionViewSpecResponse;
  updatedAt: number;
}

export interface CachedExtViewSpecLookup {
  etag: string;
  response: ExtensionViewSpecResponse;
  updatedAt: number;
  fresh: boolean;
  stale: boolean;
}

export interface ResolvedViewSpecSlots {
  left: ViewSpec | null;
  center: ViewSpec | null;
  right: ViewSpec | null;
}

const memoryCache = new Map<string, CachedExtPanelEntry>();
const viewSpecMemoryCache = new Map<string, CachedExtViewSpecEntry>();
let activeOwnerId: string | null = null;

function stableSerialize(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSerialize(obj[k])}`).join(',')}}`;
}

export function normalizeCacheOwner(userId?: string | null): string {
  const clean = (userId || '').trim();
  return clean || 'anonymous';
}

export function buildExtPanelCacheKey(
  appId: string,
  fnName: string,
  params: Record<string, unknown> = {},
  ownerId?: string | null
): string {
  const owner = normalizeCacheOwner(ownerId ?? activeOwnerId);
  const app = appId.trim().toLowerCase();
  const fn = fnName.trim();
  return `${owner}::${app}::${fn}::${stableSerialize(params)}`;
}

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // storage disabled in restricted WKWebView/tests
  }
  return null;
}

function persistKeyToSession(key: string, entry: CachedExtPanelEntry): void {
  const storage = getSessionStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(`${SESSION_STORAGE_PREFIX}${key}`, JSON.stringify(entry));
  } catch {
    // ignore quota errors; memory cache still serves SWR
  }
}

function readKeyFromSession(key: string): CachedExtPanelEntry | null {
  const storage = getSessionStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(`${SESSION_STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedExtPanelEntry>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.node ||
      typeof parsed.node !== 'object' ||
      typeof parsed.updatedAt !== 'number'
    ) {
      storage.removeItem(`${SESSION_STORAGE_PREFIX}${key}`);
      return null;
    }
    return {
      node: parsed.node as UINode,
      updatedAt: parsed.updatedAt,
      ...(typeof parsed.etag === 'string' && parsed.etag ? { etag: parsed.etag } : {}),
    };
  } catch {
    return null;
  }
}

function removeSessionKeysMatching(predicate: (cacheKey: string) => boolean): void {
  const storage = getSessionStorageSafe();
  if (!storage) return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (!k || !k.startsWith(SESSION_STORAGE_PREFIX)) continue;
      const cacheKey = k.slice(SESSION_STORAGE_PREFIX.length);
      if (predicate(cacheKey)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      storage.removeItem(k);
    }
  } catch {
    // ignore storage access errors
  }
}

/**
 * Zero-Trust owner binding: switching accounts wipes all cached extension UI
 * from memory and sessionStorage so no declarative payload leaks across users.
 */
export function setExtPanelCacheOwner(userId: string | null | undefined): void {
  const nextOwner = userId && userId.trim() ? userId.trim() : null;
  if (activeOwnerId !== null && nextOwner !== activeOwnerId) {
    clearExtPanelCache();
  }
  activeOwnerId = nextOwner;
}

export function getCachedExtPanel(
  appId: string,
  fnName: string,
  params: Record<string, unknown> = {},
  opts?: { ownerId?: string | null; now?: number }
): CachedExtPanelLookup | null {
  const now = opts?.now ?? Date.now();
  const key = buildExtPanelCacheKey(appId, fnName, params, opts?.ownerId);
  let entry = memoryCache.get(key) ?? null;
  if (!entry) {
    entry = readKeyFromSession(key);
    if (entry) {
      memoryCache.set(key, entry);
    }
  }
  if (!entry) return null;

  const age = now - entry.updatedAt;
  if (age < 0 || age > EXT_PANEL_STALE_MAX_AGE_MS) {
    memoryCache.delete(key);
    removeSessionKeysMatching((k) => k === key);
    return null;
  }

  // Refresh LRU order
  memoryCache.delete(key);
  memoryCache.set(key, entry);

  const fresh = age <= EXT_PANEL_FRESH_TTL_MS;
  return {
    node: entry.node,
    updatedAt: entry.updatedAt,
    ...(entry.etag ? { etag: entry.etag } : {}),
    fresh,
    stale: !fresh,
  };
}

export function setCachedExtPanel(
  appId: string,
  fnName: string,
  params: Record<string, unknown>,
  node: UINode,
  opts?: { ownerId?: string | null; now?: number; etag?: string }
): void {
  const key = buildExtPanelCacheKey(appId, fnName, params, opts?.ownerId);
  const entry: CachedExtPanelEntry = {
    node,
    updatedAt: opts?.now ?? Date.now(),
    ...(opts?.etag ? { etag: opts.etag } : {}),
  };
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  }
  memoryCache.set(key, entry);
  while (memoryCache.size > EXT_PANEL_MAX_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (!oldest) break;
    memoryCache.delete(oldest);
  }
  persistKeyToSession(key, entry);
}

export function invalidateExtPanelCache(appId?: string, ownerId?: string | null): void {
  if (!appId || !appId.trim()) {
    clearExtPanelCache();
    return;
  }
  const needle = `::${appId.trim().toLowerCase()}::`;
  const ownerPrefix = ownerId && ownerId.trim() ? `${normalizeCacheOwner(ownerId)}::` : null;
  const matches = (key: string) =>
    key.includes(needle) && (!ownerPrefix || key.startsWith(ownerPrefix));
  for (const key of Array.from(memoryCache.keys())) {
    if (matches(key)) {
      memoryCache.delete(key);
    }
  }
  for (const key of Array.from(viewSpecMemoryCache.keys())) {
    if (matches(key)) {
      viewSpecMemoryCache.delete(key);
    }
  }
  removeSessionKeysMatching(matches);
}

export function clearExtPanelCache(): void {
  memoryCache.clear();
  viewSpecMemoryCache.clear();
  removeSessionKeysMatching(() => true);
}

function buildExtViewSpecCacheKey(appId: string, ownerId?: string | null): string {
  const owner = normalizeCacheOwner(ownerId ?? activeOwnerId);
  const app = appId.trim().toLowerCase();
  return `${owner}::${app}::__view_spec__`;
}

export function getCachedExtViewSpec(
  appId: string,
  opts?: { ownerId?: string | null; now?: number }
): CachedExtViewSpecLookup | null {
  const now = opts?.now ?? Date.now();
  const key = buildExtViewSpecCacheKey(appId, opts?.ownerId);
  const entry = viewSpecMemoryCache.get(key);
  if (!entry) return null;
  const age = now - entry.updatedAt;
  if (age < 0 || age > EXT_PANEL_STALE_MAX_AGE_MS) {
    viewSpecMemoryCache.delete(key);
    return null;
  }
  viewSpecMemoryCache.delete(key);
  viewSpecMemoryCache.set(key, entry);
  const fresh = age <= EXT_PANEL_FRESH_TTL_MS;
  return {
    etag: entry.etag,
    response: entry.response,
    updatedAt: entry.updatedAt,
    fresh,
    stale: !fresh,
  };
}

export function setCachedExtViewSpec(
  appId: string,
  etag: string,
  response: ExtensionViewSpecResponse,
  opts?: { ownerId?: string | null; now?: number }
): void {
  const key = buildExtViewSpecCacheKey(appId, opts?.ownerId);
  const entry: CachedExtViewSpecEntry = {
    etag: etag.trim() || response.etag || '',
    response,
    updatedAt: opts?.now ?? Date.now(),
  };
  if (viewSpecMemoryCache.has(key)) {
    viewSpecMemoryCache.delete(key);
  }
  viewSpecMemoryCache.set(key, entry);
  while (viewSpecMemoryCache.size > EXT_PANEL_MAX_ENTRIES) {
    const oldest = viewSpecMemoryCache.keys().next().value;
    if (!oldest) break;
    viewSpecMemoryCache.delete(oldest);
  }
}

export function touchCachedExtViewSpec(
  appId: string,
  etag?: string,
  opts?: { ownerId?: string | null; now?: number }
): ExtensionViewSpecResponse | null {
  const key = buildExtViewSpecCacheKey(appId, opts?.ownerId);
  const entry = viewSpecMemoryCache.get(key);
  if (!entry) return null;
  const updated: CachedExtViewSpecEntry = {
    etag: (etag && etag.trim()) || entry.etag,
    response: entry.response,
    updatedAt: opts?.now ?? Date.now(),
  };
  viewSpecMemoryCache.delete(key);
  viewSpecMemoryCache.set(key, updated);
  return updated.response;
}

/**
 * Resolves left / center / right Zero-Worker `ViewSpec` slots from a Gateway
 * `GET /v1/extensions/{ext_id}/view-spec` response. Returns all-null slots when
 * `ui_mode !== 'view_spec'` or `has_view_spec` is false so callers fall back to legacy panels.
 */
export function resolveViewSpecSlots(
  payload: ExtensionViewSpecResponse | null | undefined
): ResolvedViewSpecSlots {
  if (!payload || !payload.has_view_spec || payload.ui_mode !== 'view_spec') {
    return { left: null, center: null, right: null };
  }
  const views = payload.views && typeof payload.views === 'object' ? payload.views : {};
  const pickSlot = (keys: string[]): ViewSpec | null => {
    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(views, k)) {
        const spec = extractViewSpec(views[k]);
        if (spec) return spec;
      }
    }
    return null;
  };
  const left = pickSlot(['left', 'sidebar']);
  let center = pickSlot(['center', 'main', 'dashboard', 'overlay', 'primary']);
  const right = pickSlot(['right', 'drawer', 'settings', 'inspector']);
  if (!center && payload.view_spec) {
    center = extractViewSpec(payload.view_spec);
  }
  if (!center && !left && !right) {
    for (const rawSpec of Object.values(views)) {
      const spec = extractViewSpec(rawSpec);
      if (spec) {
        center = spec;
        break;
      }
    }
  }
  return { left, center, right };
}

/**
 * Resolves a canonical `@imperal/ui-kit` v0.22.0 `ViewSkeletonHint` for an
 * extension panel slot before the first server response arrives.
 */
export function resolveSlotSkeletonHint(
  appId: string,
  slot: 'left' | 'center' | 'right' | 'overlay',
  params?: Record<string, unknown>
): ViewSkeletonHint {
  if (slot === 'left') {
    return { variant: 'list', rows: 6 };
  }
  if (slot === 'right') {
    return { variant: 'form', rows: 4 };
  }
  const app = appId.trim().toLowerCase();
  if (app === 'billing') {
    const section = typeof params?.section === 'string' ? params.section : 'account';
    if (section === 'invoices') return { variant: 'table', rows: 6, columns: 4 };
    if (section === 'analytics') return { variant: 'metrics', rows: 4, columns: 3 };
    return { variant: 'metrics', rows: 4, columns: 3 };
  }
  if (app.includes('notes') || app.includes('article') || app.includes('mail')) {
    return { variant: 'list', rows: 6 };
  }
  if (app.includes('analytics') || app.includes('search-console') || app.includes('matomo')) {
    return { variant: 'metrics', rows: 4, columns: 3 };
  }
  return { variant: 'card', rows: 4 };
}

/**
 * Extracts merged canonical params from a Declarative UI `UIAction`
 * (supports both `action.params` and top-level kwargs from `ui.Call(...)`).
 */
export function mergeDeclarativeActionParams(action: UIAction): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(action as unknown as Record<string, unknown>)) {
    if (
      k === 'action' ||
      k === 'function' ||
      k === 'params' ||
      k === 'confirm' ||
      k === 'type'
    ) {
      continue;
    }
    if (v !== undefined) {
      merged[k] = v;
    }
  }
  if (action.params && typeof action.params === 'object') {
    Object.assign(merged, action.params as Record<string, unknown>);
  }
  return merged;
}

/**
 * Host `onUploadFiles` implementation for `@imperal/ui-kit` v0.22.0 `DFileUpload`
 * and Zero-Worker `ViewFieldKind.file_ref`:
 * uploads binary `File` objects strictly via canonical Unified File Bus v1 (`POST /v1/files`,
 * multipart/form-data) — NO base64 payload inflation — and returns `UploadedFileRef[]`
 * with canonical `file_ref` (`file_id`).
 */
export async function uploadDeclarativeFiles(
  files: Array<{ client_id: string; file: File }>,
  context: UploadFilesContext,
  opts: {
    appId: string;
    ownerId?: string | null;
    uploadOptions?: UnifiedFileUploadOptions;
  }
): Promise<UploadedFileRef[]> {
  const uploaded: UploadedFileRef[] = [];
  for (const item of files) {
    if (context.signal?.aborted) {
      throw new Error('Upload aborted');
    }
    const mime = item.file.type || 'application/octet-stream';
    const res = await uploadFile(
      {
        file: item.file,
        name: item.file.name || 'attachment',
        mime_type: mime,
        size: item.file.size,
        purpose: `extension:${opts.appId}`,
        ...(opts.ownerId ? { owner_id: opts.ownerId } : {}),
      },
      opts.uploadOptions
    );
    if (context.signal?.aborted) {
      throw new Error('Upload aborted');
    }
    if (!res.ok || !res.file?.file_id) {
      throw new Error(res.error || `Failed to upload "${item.file.name}"`);
    }
    uploaded.push({
      client_id: item.client_id,
      file_ref: res.file.file_id,
      name: res.file.filename || res.file.name || item.file.name,
      size: res.file.size_bytes ?? res.file.size ?? item.file.size,
      mime_type: res.file.mime_type || mime,
    });
  }
  return uploaded;
}

/**
 * Normalizes a single batch/stream item envelope into its inner extension payload.
 */
export function unwrapBatchEntryPayload(entry: unknown): Record<string, unknown> {
  if (!entry || typeof entry !== 'object') return {};
  const rec = entry as Record<string, unknown>;
  if (rec.result && typeof rec.result === 'object' && !rec.ui && !rec.type) {
    return rec.result as Record<string, unknown>;
  }
  if (rec.body && typeof rec.body === 'object' && !rec.ui && !rec.type) {
    return rec.body as Record<string, unknown>;
  }
  return rec;
}

/**
 * Normalizes a Gateway `POST /v1/extensions/{app_id}/batch` response into an ordered
 * array of per-call payloads aligned with the requested `calls` list.
 * Returns `null` when the response shape is not a valid batch envelope so the caller
 * can fall back to individual `/call` requests.
 */
export function extractBatchCallResponses(
  raw: unknown,
  expectedCount: number
): Array<Record<string, unknown>> | null {
  if (!raw) return null;
  let items: unknown[] | null = null;
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.results)) {
      items = obj.results;
    } else if (Array.isArray(obj.responses)) {
      items = obj.responses;
    } else if (Array.isArray(obj.items)) {
      items = obj.items;
    } else if (obj.data && typeof obj.data === 'object') {
      const dataObj = obj.data as Record<string, unknown>;
      if (Array.isArray(dataObj.results)) {
        items = dataObj.results;
      } else if (Array.isArray(dataObj.items)) {
        items = dataObj.items;
      }
    }
  }
  if (!items || items.length < expectedCount) return null;
  return items.slice(0, expectedCount).map((entry) => unwrapBatchEntryPayload(entry));
}

export interface NdjsonBatchChunk {
  index?: number;
  id?: string;
  function?: string;
  ok?: boolean;
  error?: string;
  payload: Record<string, unknown>;
}

/**
 * Parses one NDJSON line from `POST /v1/extensions/{app_id}/batch/stream`.
 * Returns `null` for blank/keepalive lines or malformed frames.
 */
export function parseNdjsonBatchLine(line: string): NdjsonBatchChunk | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':')) return null;
  const jsonText = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
  if (!jsonText || jsonText === '[DONE]') return null;
  try {
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const index =
      typeof parsed.index === 'number' && Number.isInteger(parsed.index) && parsed.index >= 0
        ? parsed.index
        : typeof parsed.i === 'number' && Number.isInteger(parsed.i) && parsed.i >= 0
          ? parsed.i
          : undefined;
    const id = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : undefined;
    const fn =
      typeof parsed.function === 'string' && parsed.function.trim()
        ? parsed.function.trim()
        : undefined;
    const ok = typeof parsed.ok === 'boolean' ? parsed.ok : undefined;
    const error = typeof parsed.error === 'string' && parsed.error.trim() ? parsed.error.trim() : undefined;
    return {
      index,
      id,
      function: fn,
      ok,
      error,
      payload: unwrapBatchEntryPayload(parsed),
    };
  } catch {
    return null;
  }
}

function isCanonicalViewSpecCandidate(raw: unknown): raw is ViewSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  // Never confuse a Declarative UI UINode (`{ id, type, props }`) with a Zero-Worker ViewSpec
  if (typeof obj.type === 'string' && !('view_id' in obj)) return false;
  const viewId = typeof obj.view_id === 'string' ? obj.view_id.trim() : '';
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  if (!viewId || !title) return false;
  const hasSpecStructure =
    typeof obj.layout === 'string' ||
    Array.isArray(obj.blocks) ||
    Array.isArray(obj.columns) ||
    Array.isArray(obj.fields) ||
    (obj.source !== null && typeof obj.source === 'object');
  return hasSpecStructure;
}

/**
 * Extracts a canonical Zero-Worker `ViewSpec` (aligned with `imperal-sdk v6.21.0` &
 * `@imperal/ui-kit v0.23.0`) from an extension Gateway response payload when present.
 * Returns `null` for standard Declarative UI (`UINode`) or non-UI responses.
 */
export function extractViewSpec(raw: unknown): ViewSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  if (isCanonicalViewSpecCandidate(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  const candidates: unknown[] = [
    obj.view_spec,
    obj.view,
    obj.spec,
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>).view_spec : undefined,
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>).view : undefined,
    obj.data,
    obj.result && typeof obj.result === 'object' ? (obj.result as Record<string, unknown>).view_spec : undefined,
    obj.result && typeof obj.result === 'object' ? (obj.result as Record<string, unknown>).view : undefined,
    obj.result,
  ];
  for (const candidate of candidates) {
    if (isCanonicalViewSpecCandidate(candidate)) {
      return candidate;
    }
  }
  return null;
}

const inFlightPrefetches = new Map<string, Promise<void>>();

/**
 * Deduplicated SWR prewarm helper: avoids firing duplicate network requests when
 * hovering/touching an extension card or opening the app while a prewarm is in flight.
 */
export function runDeduplicatedExtPrefetch(
  key: string,
  loader: () => Promise<void>
): Promise<void> {
  const existing = inFlightPrefetches.get(key);
  if (existing) return existing;
  const promise = Promise.resolve()
    .then(loader)
    .catch(() => {})
    .finally(() => {
      if (inFlightPrefetches.get(key) === promise) {
        inFlightPrefetches.delete(key);
      }
    });
  inFlightPrefetches.set(key, promise);
  return promise;
}
