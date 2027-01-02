import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
let tauriEnv = true;

vi.mock('../bridge', () => ({
  isTauriEnvironment: () => tauriEnv,
  invokeCommand: (...args: unknown[]) => invokeMock(...args),
}));

import {
  CLIENT_KV_MIGRATION_MARKER_KEY,
  deleteClientKv,
  getClientKvJson,
  getClientKvString,
  hydrateClientKv,
  resetClientKvMemory,
  setClientKvJson,
  setClientKvString,
} from '../clientKv';

function installMockWindow(initialLegacy: Record<string, string> = {}) {
  const legacyMap = new Map<string, string>(Object.entries(initialLegacy));
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const win = {
    localStorage: {
      getItem: (k: string) => legacyMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        legacyMap.set(k, v);
      },
      removeItem: (k: string) => {
        legacyMap.delete(k);
      },
    },
    dispatchEvent: (ev: Event) => {
      dispatched.push({
        type: ev.type,
        detail: (ev as CustomEvent).detail,
      });
      return true;
    },
  };
  Object.defineProperty(globalThis, 'window', {
    value: win,
    configurable: true,
    writable: true,
  });
  return { legacyMap, dispatched };
}

describe('clientKv (imperal_client_core::kv_state bridge)', () => {
  const sqliteStore = new Map<string, string>();

  beforeEach(() => {
    tauriEnv = true;
    sqliteStore.clear();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'local_db_kv_list_prefix') {
        const prefix = String(args?.prefix ?? '');
        const rows: Array<{ key: string; value_json: string; updated_at: string }> = [];
        for (const [key, value_json] of sqliteStore.entries()) {
          if (!prefix || key.startsWith(prefix)) {
            rows.push({ key, value_json, updated_at: '2027-01-02T00:00:00Z' });
          }
        }
        return rows;
      }
      if (cmd === 'local_db_kv_set') {
        const key = String(args?.key ?? '');
        const value_json = String(args?.value_json ?? '');
        sqliteStore.set(key, value_json);
        return null;
      }
      if (cmd === 'local_db_kv_delete') {
        const key = String(args?.key ?? '');
        return sqliteStore.delete(key);
      }
      if (cmd === 'local_db_kv_get') {
        const key = String(args?.key ?? '');
        const val = sqliteStore.get(key);
        return val !== undefined ? { key, value_json: val, updated_at: '2027-01-02T00:00:00Z' } : null;
      }
      return null;
    });
    resetClientKvMemory({ includeDeviceScoped: true });
    installMockWindow();
  });

  afterEach(() => {
    resetClientKvMemory({ includeDeviceScoped: true });
  });

  it('hydrates existing kv_state rows and performs one-time safe migration from legacy browser storage', async () => {
    sqliteStore.set('webbee.sendShortcut', JSON.stringify('mod_enter'));
    const { legacyMap } = installMockWindow({
      'webbee.sendShortcut': 'enter',
      'webbee.ttsSpeed': '1.5',
      'imp_gateway_url': 'https://auth.imperal.io',
      'access_token': 'secret_should_never_migrate',
    });

    const first = await hydrateClientKv();

    // Existing SQLite kv_state value takes precedence over legacy storage
    expect(getClientKvString('webbee.sendShortcut')).toBe('mod_enter');
    // Missing SQLite keys are safely migrated
    expect(getClientKvString('webbee.ttsSpeed')).toBe('1.5');
    expect(getClientKvString('imp_gateway_url')).toBe('https://auth.imperal.io');
    expect(first.migratedKeys).toContain('webbee.ttsSpeed');
    expect(first.migratedKeys).toContain('imp_gateway_url');
    expect(first.migratedKeys).not.toContain('access_token');

    // Secret keys are never migrated into kv_state
    expect(sqliteStore.has('access_token')).toBe(false);
    expect(sqliteStore.has(CLIENT_KV_MIGRATION_MARKER_KEY)).toBe(true);

    // Migrated non-secret legacy keys are cleaned up from legacy storage
    expect(legacyMap.has('webbee.ttsSpeed')).toBe(false);
    expect(legacyMap.has('imp_gateway_url')).toBe(false);
    expect(legacyMap.has('webbee.sendShortcut')).toBe(false);

    // Re-running hydrateClientKv is idempotent and does not re-migrate
    legacyMap.set('webbee.ttsSpeed', '2.5');
    const second = await hydrateClientKv();
    expect(second.migratedKeys).toEqual([]);
    expect(getClientKvString('webbee.ttsSpeed')).toBe('1.5');
  });

  it('buffers pre-hydration writes and flushes them into SQLite kv_state upon hydrateClientKv', async () => {
    setClientKvString('webbee_voice_playback_rate', '2');
    setClientKvJson('webbee_mobile_2step_ledger_v1', [{ id: '1', title: 'Approve' }]);

    expect(getClientKvString('webbee_voice_playback_rate')).toBe('2');
    expect(getClientKvJson<Array<{ id: string }>>('webbee_mobile_2step_ledger_v1')).toEqual([
      { id: '1', title: 'Approve' },
    ]);

    const res = await hydrateClientKv();
    expect(res.flushedPendingCount).toBeGreaterThanOrEqual(0);
    expect(sqliteStore.get('webbee_voice_playback_rate')).toBe(JSON.stringify('2'));
    expect(sqliteStore.get('webbee_mobile_2step_ledger_v1')).toBe(
      JSON.stringify(JSON.stringify([{ id: '1', title: 'Approve' }]))
    );

    deleteClientKv('webbee_voice_playback_rate');
    expect(getClientKvString('webbee_voice_playback_rate')).toBeNull();
  });

  it('preserves device-scoped non-secret hints on logout reset while clearing user-scoped keys', () => {
    setClientKvString('webbee.last_account', 'admin@imperal.io');
    setClientKvString('webbee_device_identity_id_v1', 'dev-abc-123');
    setClientKvString('webbee_chat_projects_v1', '{"projects":[]}');
    setClientKvString('webbee_mobile_2step_ledger_v1', '[{"id":"1"}]');

    resetClientKvMemory();

    expect(getClientKvString('webbee.last_account')).toBe('admin@imperal.io');
    expect(getClientKvString('webbee_device_identity_id_v1')).toBe('dev-abc-123');
    expect(getClientKvString('webbee_chat_projects_v1')).toBeNull();
    expect(getClientKvString('webbee_mobile_2step_ledger_v1')).toBeNull();
  });
});
