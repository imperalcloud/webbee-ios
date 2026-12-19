import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetNotificationDebounceForTests,
  formatNotificationPreview,
  notifyWebbeeAttention,
  playWebbeeNotificationSound,
  WEBBEE_NOTIFICATION_SOUND_URL,
} from '../notifications';

describe('Webbee notifications (sound + OS notification)', () => {
  const originalAudio = globalThis.Audio;
  const originalNotification = globalThis.Notification;
  let audioInstances: Array<{
    src: string;
    play: ReturnType<typeof vi.fn>;
    load: ReturnType<typeof vi.fn>;
    currentTime: number;
    volume: number;
  }>;
  let osNotifications: Array<{ title: string; body?: string }>;

  beforeEach(() => {
    _resetNotificationDebounceForTests();
    audioInstances = [];
    osNotifications = [];

    class FakeAudio {
      src: string;
      preload = '';
      volume = 1;
      currentTime = 0;
      play = vi.fn().mockResolvedValue(undefined);
      load = vi.fn();

      constructor(src: string) {
        this.src = src;
        audioInstances.push(this);
      }
    }

    class FakeNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn().mockResolvedValue('granted');

      constructor(title: string, options?: NotificationOptions) {
        osNotifications.push({ title, body: options?.body });
      }
    }

    (globalThis as unknown as { Audio: typeof Audio }).Audio = FakeAudio as unknown as typeof Audio;
    (globalThis as unknown as { Notification: typeof Notification }).Notification =
      FakeNotification as unknown as typeof Notification;
  });

  afterEach(() => {
    (globalThis as unknown as { Audio?: typeof Audio }).Audio = originalAudio;
    (globalThis as unknown as { Notification?: typeof Notification }).Notification = originalNotification;
    vi.restoreAllMocks();
  });

  it('uses the canonical ecosystem sound path webbee-uh-oh-playful-soft.wav', () => {
    expect(WEBBEE_NOTIFICATION_SOUND_URL).toBe('/sounds/webbee-uh-oh-playful-soft.wav');
  });

  it('formats markdown previews cleanly for notification bodies', () => {
    const formatted = formatNotificationPreview('**Done!** Check `src/App.tsx` ```ts\nconst x = 1;\n```');
    expect(formatted).toBe('Done! Check src/App.tsx');
  });

  it('plays sound and sends OS notification when both toggles are enabled', async () => {
    const res = await notifyWebbeeAttention({
      kind: 'reply',
      preview: 'Ready for your review!',
      settings: {
        notifications_desktop: true,
        notifications_sound: true,
        language: 'en',
      },
      isRu: false,
      force: true,
    });

    expect(res.soundPlayed).toBe(true);
    expect(res.osNotified).toBe(true);
    expect(audioInstances).toHaveLength(1);
    expect(audioInstances[0].src).toBe('/sounds/webbee-uh-oh-playful-soft.wav');
    expect(audioInstances[0].play).toHaveBeenCalledTimes(1);
    expect(osNotifications).toHaveLength(1);
    expect(osNotifications[0].title).toBe('Webbee replied');
    expect(osNotifications[0].body).toContain('Ready for your review!');
  });

  it('respects notifications_sound=false and notifications_desktop=false independently', async () => {
    const soundOff = await notifyWebbeeAttention({
      kind: 'waiting',
      settings: {
        notifications_desktop: true,
        notifications_sound: false,
        language: 'en',
      },
      isRu: false,
      force: true,
    });

    expect(soundOff.soundPlayed).toBe(false);
    expect(soundOff.osNotified).toBe(true);
    expect(osNotifications[0].body).toBe('Waiting for your reply');

    const desktopOff = await notifyWebbeeAttention({
      kind: 'confirm',
      preview: 'git push',
      settings: {
        notifications_desktop: false,
        notifications_sound: true,
        language: 'ru',
      },
      isRu: true,
      force: true,
    });

    expect(desktopOff.soundPlayed).toBe(true);
    expect(desktopOff.osNotified).toBe(false);
    expect(osNotifications).toHaveLength(1);
  });

  it('debounces rapid duplicate sound triggers unless forced', async () => {
    expect(await playWebbeeNotificationSound()).toBe(true);
    expect(await playWebbeeNotificationSound()).toBe(false);
    expect(await playWebbeeNotificationSound({ force: true })).toBe(true);
  });
});
