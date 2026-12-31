import type { DesktopSettings } from '../types';
import { invokeCommand, isTauriEnvironment } from './bridge';
import { isPreviewRuntime } from './ui-helpers';

/**
 * Canonical Webbee notification chime bundled identically across Desktop, Panel & Mobile.
 */
export const WEBBEE_NOTIFICATION_SOUND_URL = '/sounds/webbee-uh-oh-playful-soft.wav';

export const WEBBEE_NOTIFICATION_CLICK_EVENT = 'webbee-notification-clicked';

export interface NotificationClickTarget {
  conversation_id?: string | null;
  session_id?: string | null;
  agent_id?: string | null;
  kind?: string | null;
  request_id?: string | null;
  confirmation_id?: string | null;
}

let pendingNotificationClickTarget: NotificationClickTarget | null = null;

export function consumePendingNotificationTarget(): NotificationClickTarget | null {
  const next = pendingNotificationClickTarget;
  pendingNotificationClickTarget = null;
  return next;
}

export function dispatchWebbeeNotificationClick(target: NotificationClickTarget): void {
  const normalized: NotificationClickTarget = {
    conversation_id: target.conversation_id?.trim() || null,
    session_id: target.session_id?.trim() || null,
    agent_id: target.agent_id?.trim() || null,
    kind: target.kind?.trim() || null,
    request_id: target.request_id?.trim() || null,
    confirmation_id: target.confirmation_id?.trim() || null,
  };
  pendingNotificationClickTarget = normalized;
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent<NotificationClickTarget>(WEBBEE_NOTIFICATION_CLICK_EVENT, {
        detail: normalized,
      })
    );
  } catch {
    // ignore in restricted environments
  }
}

let sharedAudioEl: HTMLAudioElement | null = null;
let lastSoundPlayedAt = 0;
let lastOsNotifAt = 0;

const SOUND_MIN_GAP_MS = 650;
const OS_NOTIF_MIN_GAP_MS = 900;

export function formatNotificationPreview(raw?: string | null, maxLen = 140): string {
  const cleaned = (raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#>*_~\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Primes the shared HTMLAudioElement during a user gesture (e.g. Send tap)
 * so iOS WKWebView permits playback when Webbee's async reply finishes.
 */
export function unlockWebbeeNotificationAudio(): void {
  if (typeof Audio === 'undefined') return;
  try {
    if (!sharedAudioEl) {
      sharedAudioEl = new Audio(WEBBEE_NOTIFICATION_SOUND_URL);
      sharedAudioEl.preload = 'auto';
      sharedAudioEl.volume = 0.85;
    }
    sharedAudioEl.load();
  } catch {
    // Best-effort prime only
  }
}

/**
 * Plays the canonical `webbee-uh-oh-playful-soft.wav` notification sound.
 * Safe in headless/Vitest environments (never throws).
 */
export async function playWebbeeNotificationSound(opts?: { force?: boolean }): Promise<boolean> {
  const now = Date.now();
  if (!opts?.force && now - lastSoundPlayedAt < SOUND_MIN_GAP_MS) {
    return false;
  }
  lastSoundPlayedAt = now;

  if (isTauriEnvironment()) {
    try {
      const playedNative = await invokeCommand<boolean>('play_notification_sound');
      if (playedNative) {
        return true;
      }
    } catch {
      // Fall through to HTMLAudioElement playback
    }
  }

  if (typeof Audio === 'undefined') {
    return false;
  }

  try {
    if (!sharedAudioEl) {
      sharedAudioEl = new Audio(WEBBEE_NOTIFICATION_SOUND_URL);
      sharedAudioEl.preload = 'auto';
      sharedAudioEl.volume = 0.85;
    }
    sharedAudioEl.currentTime = 0;
    const playPromise = sharedAudioEl.play();
    if (playPromise && typeof playPromise.then === 'function') {
      await playPromise;
    }
    return true;
  } catch {
    // Fallback to a fresh Audio instance if the cached element is blocked or busy
    try {
      const fresh = new Audio(WEBBEE_NOTIFICATION_SOUND_URL);
      fresh.volume = 0.85;
      const p = fresh.play();
      if (p && typeof p.then === 'function') {
        await p;
      }
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Sends a native OS notification via Tauri mobile/desktop command, falling back to
 * Web Notifications API when running outside Tauri.
 */
export async function sendWebbeeOsNotification(
  title: string,
  body: string,
  opts?: {
    force?: boolean;
    conversationId?: string | null;
    agentId?: string | null;
    kind?: string;
    requestId?: string | null;
    confirmationId?: string | null;
  }
): Promise<boolean> {
  const now = Date.now();
  if (!opts?.force && now - lastOsNotifAt < OS_NOTIF_MIN_GAP_MS) {
    return false;
  }
  lastOsNotifAt = now;

  const cleanTitle = title.trim() || 'Webbee';
  const cleanBody = body.trim() || 'Waiting for your reply';

  if (isTauriEnvironment()) {
    try {
      const ok = await invokeCommand<boolean>('send_os_notification', {
        title: cleanTitle,
        body: cleanBody,
        kind: opts?.kind?.trim() || null,
        conversation_id: opts?.conversationId?.trim() || null,
        agent_id: opts?.agentId?.trim() || null,
        request_id: opts?.requestId?.trim() || null,
        confirmation_id: opts?.confirmationId?.trim() || null,
      });
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  const NotificationCtor =
    typeof Notification !== 'undefined'
      ? Notification
      : typeof window !== 'undefined' && 'Notification' in window
        ? window.Notification
        : undefined;

  if (NotificationCtor) {
    try {
      let perm = NotificationCtor.permission;
      if (perm === 'default' && opts?.force && typeof NotificationCtor.requestPermission === 'function') {
        perm = await NotificationCtor.requestPermission();
      }
      if (perm === 'granted') {
        new NotificationCtor(cleanTitle, {
          body: cleanBody,
          icon: '/icons/webbee.png',
          badge: '/icons/webbee.png',
        });
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export interface WebbeeAttentionParams {
  kind: 'reply' | 'confirm' | 'waiting';
  preview?: string | null;
  settings: Pick<DesktopSettings, 'notifications_desktop' | 'notifications_sound' | 'language'>;
  isRu?: boolean;
  force?: boolean;
}

/**
 * Triggers the canonical Webbee notification sound (`webbee-uh-oh-playful-soft.wav`)
 * and OS notification (e.g. "Waiting for your reply") according to user settings.
 */
export async function notifyWebbeeAttention(params: WebbeeAttentionParams): Promise<{
  soundPlayed: boolean;
  osNotified: boolean;
}> {
  if (!params.force && isPreviewRuntime()) {
    return { soundPlayed: false, osNotified: false };
  }

  const isRu =
    typeof params.isRu === 'boolean' ? params.isRu : params.settings.language === 'ru';
  const snippet = formatNotificationPreview(params.preview, 130);

  let title = 'Webbee';
  let body: string;

  if (params.kind === 'confirm') {
    title = isRu ? 'Webbee · Требуется подтверждение' : 'Webbee · Approval needed';
    body = snippet
      ? isRu
        ? `Ждёт подтверждения: ${snippet}`
        : `Waiting for approval: ${snippet}`
      : isRu
        ? 'Агент ждёт твоего подтверждения'
        : 'Agent is waiting for your approval';
  } else if (params.kind === 'waiting') {
    title = 'Webbee';
    body = snippet || (isRu ? 'Ждёт твоего ответа' : 'Waiting for your reply');
  } else {
    title = isRu ? 'Webbee ответила' : 'Webbee replied';
    body = snippet
      ? `${snippet}`
      : isRu
        ? 'Ждёт твоего ответа'
        : 'Waiting for your reply';
  }

  const soundPromise = params.settings.notifications_sound
    ? playWebbeeNotificationSound({ force: params.force })
    : Promise.resolve(false);

  const osPromise = params.settings.notifications_desktop
    ? sendWebbeeOsNotification(title, body, { force: params.force })
    : Promise.resolve(false);

  const [soundPlayed, osNotified] = await Promise.all([soundPromise, osPromise]);
  return { soundPlayed, osNotified };
}

/** Test-only helper to reset debounce timers and cached audio element. */
export function _resetNotificationDebounceForTests(): void {
  sharedAudioEl = null;
  lastSoundPlayedAt = 0;
  lastOsNotifAt = 0;
}
