import { api } from './api';
import { listenEvent } from './bridge';
import { playWebbeeNotificationSound } from './notifications';
import { isPreviewRuntime } from './ui-helpers';
import type { BellSource } from '@imperal/ui-kit/shell';

/**
 * Canonical Imperal Notification Bell source for Webbee Mobile:
 * - Reads `/v1/me/notifications` and marks seen via `/v1/me/notifications/seen`
 * - Subscribes to live `hub_notifications` & `hub_events_reconnect` SSE frames from Rust `hub_events.rs`
 * - Plays the Webbee notification sound when a new notification arrives (if sound is enabled)
 */
function subscribeBell(onChange: () => void): () => void {
  const unsubs: Array<() => void> = [];
  let disposed = false;
  for (const name of ['hub_notifications', 'hub_events_reconnect']) {
    void listenEvent<unknown>(name, () => onChange()).then((fn) => {
      if (disposed) fn();
      else unsubs.push(fn);
    });
  }
  const onResume = () => onChange();
  if (typeof window !== 'undefined') {
    window.addEventListener('webbee-foreground-resume', onResume);
  }
  return () => {
    disposed = true;
    unsubs.forEach((fn) => fn());
    if (typeof window !== 'undefined') {
      window.removeEventListener('webbee-foreground-resume', onResume);
    }
  };
}

export const mobileBellSource: BellSource = {
  list: (limit, options) => api.listMyNotifications(limit, options),
  markSeen: () => api.markMyNotificationsSeen(),
  onNewArrived: () => void playWebbeeNotificationSound(),
  subscribe: subscribeBell,
  get enabled() {
    return !isPreviewRuntime();
  },
};
