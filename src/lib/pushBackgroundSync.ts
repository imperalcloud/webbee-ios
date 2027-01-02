/**
 * Native iOS APNs Push Notifications & Background Sync bridge for Webbee Mobile.
 *
 * - Requests iOS notification authorization & APNs remote token registration (`request_push_notifications`)
 *   only after authentication (never on the login screen).
 * - Exposes Zero-Trust push registration status (`get_push_device_status` — SHA-256 fingerprint only,
 *   never exposes raw APNs device token bytes to the WebView).
 * - Triggers native Rust SSE reconnect wake (`hub_events_wake`) and native SQLite offline outbox
 *   flush (`hub_flush_offline_outbox`) on foreground resume and Wi-Fi <-> 5G interface switches.
 * - Degrades cleanly outside Tauri (web previews and unit tests).
 */

import { invokeCommand, isTauriEnvironment, listenEvent } from './bridge';

export interface PushDeviceStatus {
  registered: boolean;
  device_id: string;
  platform: string;
  environment: string;
  bundle_id?: string | null;
  token_fingerprint?: string | null;
}

export interface OutboxFlushSummary {
  inspected: number;
  sent: number;
  failed: number;
  skipped: number;
}

export interface RegisterPushDeviceInput {
  token: string;
  platform?: 'ios' | 'android' | 'web';
  environment?: 'production' | 'sandbox';
  bundleId?: string;
  gatewayUrl?: string;
}

const DEFAULT_PUSH_STATUS: PushDeviceStatus = {
  registered: false,
  device_id: '',
  platform: 'ios',
  environment: 'production',
  bundle_id: null,
  token_fingerprint: null,
};

const EMPTY_OUTBOX_SUMMARY: OutboxFlushSummary = {
  inspected: 0,
  sent: 0,
  failed: 0,
  skipped: 0,
};

/**
 * Prompts for iOS notification permission (if not determined) and triggers APNs remote
 * device token registration, which Swift forwards natively to Rust -> Auth Gateway
 * (`POST /v1/me/notifications/push/devices`).
 */
export async function requestIosPushRegistration(): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    return Boolean(await invokeCommand<boolean>('request_push_notifications'));
  } catch {
    return false;
  }
}

/**
 * Returns Zero-Trust APNs registration status from Rust (token SHA-256 fingerprint only).
 */
export async function getPushDeviceStatus(): Promise<PushDeviceStatus> {
  if (!isTauriEnvironment()) return { ...DEFAULT_PUSH_STATUS };
  try {
    const res = await invokeCommand<Partial<PushDeviceStatus>>('get_push_device_status');
    return {
      registered: Boolean(res?.registered),
      device_id: typeof res?.device_id === 'string' ? res.device_id : '',
      platform: typeof res?.platform === 'string' && res.platform ? res.platform : 'ios',
      environment:
        typeof res?.environment === 'string' && res.environment ? res.environment : 'production',
      bundle_id: typeof res?.bundle_id === 'string' ? res.bundle_id : null,
      token_fingerprint:
        typeof res?.token_fingerprint === 'string' ? res.token_fingerprint : null,
    };
  } catch {
    return { ...DEFAULT_PUSH_STATUS };
  }
}

/**
 * Explicitly registers an APNs/FCM push device token through Rust -> Auth Gateway.
 */
export async function registerPushDeviceToken(
  input: RegisterPushDeviceInput
): Promise<boolean> {
  const token = input.token.trim();
  if (!token || !isTauriEnvironment()) return false;
  try {
    return Boolean(
      await invokeCommand<boolean>('register_push_device_token', {
        token,
        platform: input.platform ?? 'ios',
        environment: input.environment ?? 'production',
        bundle_id: input.bundleId ?? null,
        gateway_url: input.gatewayUrl ?? null,
      })
    );
  } catch {
    return false;
  }
}

/**
 * Unregisters this device's push token from Auth Gateway (`DELETE /v1/me/notifications/push/devices/{id}`).
 */
export async function unregisterPushDeviceToken(gatewayUrl?: string): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    return Boolean(
      await invokeCommand<boolean>('unregister_push_device_token', {
        gateway_url: gatewayUrl ?? null,
      })
    );
  } catch {
    return false;
  }
}

/**
 * Drains queued offline SQLite outbox messages natively via Rust (`POST /v1/chat/send`).
 */
export async function flushNativeOfflineOutbox(gatewayUrl?: string): Promise<OutboxFlushSummary> {
  if (!isTauriEnvironment()) return { ...EMPTY_OUTBOX_SUMMARY };
  try {
    const res = await invokeCommand<Partial<OutboxFlushSummary>>('hub_flush_offline_outbox', {
      gateway_url: gatewayUrl ?? null,
    });
    return {
      inspected: Number(res?.inspected ?? 0),
      sent: Number(res?.sent ?? 0),
      failed: Number(res?.failed ?? 0),
      skipped: Number(res?.skipped ?? 0),
    };
  } catch {
    return { ...EMPTY_OUTBOX_SUMMARY };
  }
}

/**
 * Wakes the native Rust SSE hub loop (`hub_events_wake`) and triggers an immediate native
 * offline outbox flush. Used on iOS foreground resume and Wi-Fi <-> Cellular transitions.
 */
export async function wakeHubAndFlushOutbox(gatewayUrl?: string): Promise<{
  woke: boolean;
  outbox: OutboxFlushSummary;
}> {
  if (!isTauriEnvironment()) {
    return { woke: false, outbox: { ...EMPTY_OUTBOX_SUMMARY } };
  }
  const [wakeResult, outboxResult] = await Promise.allSettled([
    invokeCommand('hub_events_wake'),
    flushNativeOfflineOutbox(gatewayUrl),
  ]);
  return {
    woke: wakeResult.status === 'fulfilled',
    outbox:
      outboxResult.status === 'fulfilled'
        ? outboxResult.value
        : { ...EMPTY_OUTBOX_SUMMARY },
  };
}

/**
 * Subscribes to native `hub_outbox_flushed` events emitted when BGAppRefreshTask or
 * foreground wake delivers queued offline messages.
 */
export async function listenOutboxFlushed(
  handler: (summary: OutboxFlushSummary) => void
): Promise<() => void> {
  if (!isTauriEnvironment()) return () => {};
  return listenEvent<Partial<OutboxFlushSummary>>('hub_outbox_flushed', (payload) => {
    handler({
      inspected: Number(payload?.inspected ?? 0),
      sent: Number(payload?.sent ?? 0),
      failed: Number(payload?.failed ?? 0),
      skipped: Number(payload?.skipped ?? 0),
    });
  });
}
