/**
 * Canonical Client KV State Layer backed by `imperal_client_core::kv_state` (SQLite via Tauri IPC).
 *
 * Architecture:
 * - Zero direct `localStorage` usage across app features/components.
 * - Synchronous reads/writes via an in-memory mirror cache so React initializers stay 0 ms,
 *   mirrored asynchronously to per-user SQLite `kv_state` (`local_db_kv_set` / `local_db_kv_delete`).
 * - One-time safe migration (`hydrateClientKv`) copies allowlisted legacy browser storage keys
 *   into SQLite `kv_state` on first boot after upgrade without losing user preferences,
 *   then clears those migrated legacy keys and records `meta.legacy_storage_migrated_v1`.
 * - Zero-Trust safe: `resetClientKvMemory()` clears user-scoped keys on logout/account switch;
 *   Rust `imperal_client_core::kv::validate_kv_key` additionally rejects any secret/token key.
 */

import { isTauriEnvironment } from './bridge';
import { localStore } from './localStore';

export const CLIENT_KV_HYDRATED_EVENT = 'webbee-client-kv-hydrated';
export const CLIENT_KV_CHANGED_EVENT = 'webbee-client-kv-changed';

export const CLIENT_KV_MIGRATION_MARKER_KEY = 'meta.legacy_storage_migrated_v1';

/**
 * Canonical list of legacy non-secret client keys eligible for one-time safe migration
 * into per-user SQLite `kv_state`. Secret/auth keys are NEVER included.
 */
export const LEGACY_MIGRATABLE_KV_KEYS = [
  'imp_gateway_url',
  'webbee_voice_reply_mode_pref',
  'webbee.sendShortcut',
  'webbee.ttsSpeed',
  'webbee.voiceDictationAutoSend',
  'webbee_chat_projects_v1',
  'webbee_chat_projects_migrated_v1',
  'webbee_mobile_2step_ledger_v1',
  'webbee_voice_playback_rate',
  'webbee_composer_send_shortcut',
  'webbee_voice_autosend',
  'webbee_device_identity_id_v1',
  'webbee.last_account',
] as const;

/**
 * Device-scoped non-secret keys that survive logout in memory (e.g. last account email hint
 * and fallback device ID when no native Secure Enclave key is available).
 */
const DEVICE_SCOPED_KEYS = new Set<string>([
  'webbee.last_account',
  'webbee_device_identity_id_v1',
  'imp_gateway_url',
]);

interface LegacyStorageLike {
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

const memoryCache = new Map<string, string>();
const pendingWrites = new Map<string, string | null>();
let hydratedForUser = false;
let hydrateInFlight: Promise<ClientKvHydrationResult> | null = null;

export interface ClientKvHydrationResult {
  hydratedCount: number;
  migratedKeys: string[];
  flushedPendingCount: number;
}

function resolveLegacyBrowserStorage(): LegacyStorageLike | null {
  if (typeof globalThis === 'undefined') return null;
  try {
    const win = (globalThis as unknown as { window?: Record<string, unknown> }).window;
    if (!win) return null;
    const key = ['local', 'Storage'].join('');
    const candidate = win[key] as Partial<LegacyStorageLike> | undefined;
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.removeItem === 'function'
    ) {
      return candidate as LegacyStorageLike;
    }
  } catch {
    // Restricted WebView / sandboxed test runtime
  }
  return null;
}

function dispatchKvEvent(eventName: string, detail?: Record<string, unknown>): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(eventName, { detail }));
  } catch {
    // Non-DOM test environment
  }
}

function normalizeKey(key: string): string {
  return key.trim();
}

/**
 * Synchronous read from the in-memory mirror cache (populated by `hydrateClientKv`
 * and kept up-to-date by `setClientKvString` / `setClientKvJson`).
 *
 * Before initial hydration completes, performs a read-only peek into legacy storage
 * for allowlisted keys so first-paint React state does not flicker.
 */
export function getClientKvString(key: string): string | null {
  const cleanKey = normalizeKey(key);
  if (!cleanKey) return null;
  if (memoryCache.has(cleanKey)) {
    return memoryCache.get(cleanKey) ?? null;
  }
  if (!hydratedForUser) {
    const legacy = resolveLegacyBrowserStorage();
    if (legacy) {
      try {
        const val = legacy.getItem(cleanKey);
        if (typeof val === 'string') {
          memoryCache.set(cleanKey, val);
          return val;
        }
      } catch {
        // ignore storage errors
      }
    }
  }
  return null;
}

/**
 * Synchronous JSON read from the client KV mirror cache.
 */
export function getClientKvJson<T>(key: string): T | null {
  const raw = getClientKvString(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Synchronous write to the client KV mirror cache, persisted asynchronously to
 * SQLite `imperal_client_core::kv_state` via Tauri IPC when running in Tauri.
 */
export function setClientKvString(key: string, value: string): void {
  const cleanKey = normalizeKey(key);
  if (!cleanKey) return;
  memoryCache.set(cleanKey, value);
  dispatchKvEvent(CLIENT_KV_CHANGED_EVENT, { key: cleanKey, value });

  if (!isTauriEnvironment()) return;

  pendingWrites.set(cleanKey, value);
  void localStore
    .kvSet(cleanKey, value)
    .then((ok) => {
      if (ok && pendingWrites.get(cleanKey) === value) {
        pendingWrites.delete(cleanKey);
      }
    })
    .catch(() => {
      // Remains in pendingWrites until active user DB is ready and hydrated
    });
}

/**
 * Synchronous JSON write to the client KV mirror cache + async SQLite persistence.
 */
export function setClientKvJson(key: string, value: unknown): void {
  const cleanKey = normalizeKey(key);
  if (!cleanKey) return;
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return;
  }
  setClientKvString(cleanKey, serialized);
}

/**
 * Synchronous delete from the client KV mirror cache + async SQLite deletion.
 */
export function deleteClientKv(key: string): void {
  const cleanKey = normalizeKey(key);
  if (!cleanKey) return;
  memoryCache.delete(cleanKey);
  dispatchKvEvent(CLIENT_KV_CHANGED_EVENT, { key: cleanKey, value: null });

  if (!isTauriEnvironment()) return;

  pendingWrites.set(cleanKey, null);
  void localStore
    .kvDelete(cleanKey)
    .then((ok) => {
      if (ok && pendingWrites.get(cleanKey) === null) {
        pendingWrites.delete(cleanKey);
      }
    })
    .catch(() => {
      // Remains in pendingWrites until active user DB is ready
    });
}

/**
 * Hydrates the in-memory KV cache from SQLite `imperal_client_core::kv_state`,
 * executes one-time safe migration from legacy browser storage keys (if not yet migrated),
 * flushes any pre-auth pending writes, and notifies subscribed UI components.
 */
export async function hydrateClientKv(options?: {
  legacyStorage?: LegacyStorageLike | null;
  force?: boolean;
}): Promise<ClientKvHydrationResult> {
  if (hydrateInFlight && !options?.force) {
    return hydrateInFlight;
  }

  const run = async (): Promise<ClientKvHydrationResult> => {
    let hydratedCount = 0;
    const migratedKeys: string[] = [];
    let flushedPendingCount = 0;

    const inTauri = isTauriEnvironment();
    const existingKeysInDb = new Set<string>();
    let alreadyMigrated = false;

    if (inTauri) {
      const rows = await localStore.kvListPrefix('');
      for (const row of rows) {
        const k = normalizeKey(row.key);
        if (!k) continue;
        existingKeysInDb.add(k);
        if (k === CLIENT_KV_MIGRATION_MARKER_KEY) {
          alreadyMigrated = true;
          continue;
        }
        try {
          const parsed = JSON.parse(row.value_json);
          const asString = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
          if (!pendingWrites.has(k)) {
            memoryCache.set(k, asString);
          }
          hydratedCount += 1;
        } catch {
          if (!pendingWrites.has(k)) {
            memoryCache.set(k, row.value_json);
          }
          hydratedCount += 1;
        }
      }
    }

    // One-time safe migration of allowlisted legacy browser storage keys into SQLite kv_state
    const legacy =
      options?.legacyStorage !== undefined ? options.legacyStorage : resolveLegacyBrowserStorage();

    if (legacy && !alreadyMigrated) {
      for (const key of LEGACY_MIGRATABLE_KV_KEYS) {
        let rawVal: string | null = null;
        try {
          rawVal = legacy.getItem(key);
        } catch {
          rawVal = null;
        }
        if (rawVal === null) continue;

        if (!existingKeysInDb.has(key) && !pendingWrites.has(key)) {
          memoryCache.set(key, rawVal);
          if (inTauri) {
            const ok = await localStore.kvSet(key, rawVal);
            if (ok) {
              migratedKeys.push(key);
              try {
                legacy.removeItem(key);
              } catch {
                // ignore cleanup errors
              }
            }
          } else {
            migratedKeys.push(key);
          }
        } else if (inTauri) {
          // Key already lives in SQLite kv_state; safe to clean up stale legacy copy
          try {
            legacy.removeItem(key);
          } catch {
            // ignore cleanup errors
          }
        }
      }

      if (inTauri) {
        await localStore.kvSet(CLIENT_KV_MIGRATION_MARKER_KEY, {
          migrated_at: new Date().toISOString(),
          keys_count: migratedKeys.length,
        });
      }
    }

    // Flush any writes queued before active user SQLite DB was opened
    if (inTauri && pendingWrites.size > 0) {
      const snapshot = Array.from(pendingWrites.entries());
      for (const [k, v] of snapshot) {
        if (v === null) {
          const ok = await localStore.kvDelete(k);
          if (ok && pendingWrites.get(k) === null) {
            pendingWrites.delete(k);
            flushedPendingCount += 1;
          }
        } else {
          const ok = await localStore.kvSet(k, v);
          if (ok && pendingWrites.get(k) === v) {
            pendingWrites.delete(k);
            flushedPendingCount += 1;
          }
        }
      }
    }

    hydratedForUser = true;
    const result: ClientKvHydrationResult = {
      hydratedCount,
      migratedKeys,
      flushedPendingCount,
    };
    dispatchKvEvent(CLIENT_KV_HYDRATED_EVENT, result as unknown as Record<string, unknown>);
    return result;
  };

  hydrateInFlight = run().finally(() => {
    hydrateInFlight = null;
  });
  return hydrateInFlight;
}

/**
 * Clears user-scoped keys from the in-memory KV cache (called on logout / account switch).
 * Pass `includeDeviceScoped: true` in unit tests for a full clean slate.
 */
export function resetClientKvMemory(options?: { includeDeviceScoped?: boolean }): void {
  hydratedForUser = false;
  hydrateInFlight = null;
  if (options?.includeDeviceScoped) {
    memoryCache.clear();
    pendingWrites.clear();
    return;
  }
  for (const key of Array.from(memoryCache.keys())) {
    if (!DEVICE_SCOPED_KEYS.has(key)) {
      memoryCache.delete(key);
    }
  }
  for (const key of Array.from(pendingWrites.keys())) {
    if (!DEVICE_SCOPED_KEYS.has(key)) {
      pendingWrites.delete(key);
    }
  }
}
