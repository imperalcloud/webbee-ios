import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
const listenMock = vi.fn();
let tauriEnv = true;

vi.mock('../bridge', () => ({
  isTauriEnvironment: () => tauriEnv,
  invokeCommand: (...args: unknown[]) => invokeMock(...args),
  listenEvent: (...args: unknown[]) => listenMock(...args),
}));

import {
  flushNativeOfflineOutbox,
  getPushDeviceStatus,
  listenOutboxFlushed,
  registerPushDeviceToken,
  requestIosPushRegistration,
  unregisterPushDeviceToken,
  wakeHubAndFlushOutbox,
} from '../pushBackgroundSync';

describe('pushBackgroundSync (APNs Push & Native Background Outbox Flush)', () => {
  beforeEach(() => {
    tauriEnv = true;
    invokeMock.mockReset();
    listenMock.mockReset();
  });

  it('degrades cleanly outside Tauri (web previews and unit tests)', async () => {
    tauriEnv = false;
    expect(await requestIosPushRegistration()).toBe(false);
    expect(await registerPushDeviceToken({ token: 'abc123' })).toBe(false);
    expect(await unregisterPushDeviceToken()).toBe(false);

    const status = await getPushDeviceStatus();
    expect(status.registered).toBe(false);
    expect(status.token_fingerprint).toBeNull();

    const wake = await wakeHubAndFlushOutbox();
    expect(wake.woke).toBe(false);
    expect(wake.outbox.sent).toBe(0);

    const unlisten = await listenOutboxFlushed(() => {});
    expect(typeof unlisten).toBe('function');
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('requests iOS APNs registration and reads Zero-Trust fingerprint status', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'request_push_notifications') return true;
      if (cmd === 'get_push_device_status') {
        return {
          registered: true,
          device_id: 'ios_dev_42',
          platform: 'ios',
          environment: 'production',
          bundle_id: 'io.imperal.webbee.mobile',
          token_fingerprint: '0123456789abcdef',
        };
      }
      if (cmd === 'register_push_device_token') return true;
      if (cmd === 'unregister_push_device_token') return true;
      return null;
    });

    expect(await requestIosPushRegistration()).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('request_push_notifications');

    const status = await getPushDeviceStatus();
    expect(status.registered).toBe(true);
    expect(status.device_id).toBe('ios_dev_42');
    expect(status.token_fingerprint).toBe('0123456789abcdef');

    expect(
      await registerPushDeviceToken({
        token: 'deadbeef00112233',
        platform: 'ios',
        environment: 'production',
        bundleId: 'io.imperal.webbee.mobile',
      })
    ).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('register_push_device_token', {
      token: 'deadbeef00112233',
      platform: 'ios',
      environment: 'production',
      bundle_id: 'io.imperal.webbee.mobile',
      gateway_url: null,
    });

    expect(await unregisterPushDeviceToken('https://auth.imperal.io')).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('unregister_push_device_token', {
      gateway_url: 'https://auth.imperal.io',
    });
  });

  it('wakes Rust SSE hub and flushes offline outbox in parallel, plus forwards flushed events', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'hub_events_wake') return undefined;
      if (cmd === 'hub_flush_offline_outbox') {
        return { inspected: 3, sent: 2, failed: 0, skipped: 1 };
      }
      return null;
    });

    const res = await wakeHubAndFlushOutbox('https://auth.imperal.io');
    expect(res.woke).toBe(true);
    expect(res.outbox).toEqual({ inspected: 3, sent: 2, failed: 0, skipped: 1 });
    expect(invokeMock).toHaveBeenCalledWith('hub_events_wake');
    expect(invokeMock).toHaveBeenCalledWith('hub_flush_offline_outbox', {
      gateway_url: 'https://auth.imperal.io',
    });

    const direct = await flushNativeOfflineOutbox();
    expect(direct.sent).toBe(2);

    const captured: { cb: ((payload: Record<string, unknown>) => void) | null } = { cb: null };
    listenMock.mockImplementation(async (_ev: string, cb: (payload: Record<string, unknown>) => void) => {
      captured.cb = cb;
      return () => {};
    });

    const seen: Array<{ sent: number; inspected: number }> = [];
    await listenOutboxFlushed((summary) => {
      seen.push({ sent: summary.sent, inspected: summary.inspected });
    });
    expect(captured.cb).toBeTypeOf('function');
    captured.cb?.({ inspected: 2, sent: 2, failed: 0, skipped: 0 });
    expect(seen).toEqual([{ sent: 2, inspected: 2 }]);
  });
});
