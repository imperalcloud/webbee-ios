/**
 * Voice settings of the account - one truth for every device: the reply mode (off | always |
 * when_spoken - answer by voice only when I spoke) and the playback speed live in the account's
 * settings at the gateway (/v1/me/settings: voice_reply_mode, voice_speed, voice). The app keeps
 * only a cache. Until the gateway has these fields, the old reply-pref door is written too.
 */
import { api } from './api';

export type VoiceReplyMode = 'off' | 'always' | 'when_spoken';

export interface AccountVoice {
  reply_mode?: VoiceReplyMode;
  speed?: number;
  voice?: string;
}

/** PURE. The account's voice fields, unwrapping `{ user_id, settings }` from `GET /v1/me/settings`. */
export function readAccountVoice(settings: Record<string, unknown> | null | undefined): AccountVoice {
  const root = settings ?? {};
  const s =
    root.settings && typeof root.settings === 'object' && !Array.isArray(root.settings)
      ? (root.settings as Record<string, unknown>)
      : root;
  const out: AccountVoice = {};
  const mode = String(s.voice_reply_mode ?? '').toLowerCase();
  if (mode === 'off' || mode === 'always' || mode === 'when_spoken') out.reply_mode = mode;
  const speed = typeof s.voice_speed === 'number' ? s.voice_speed : Number(s.voice_speed);
  if (Number.isFinite(speed) && speed >= 0.5 && speed <= 2) out.speed = Math.round(speed * 100) / 100;
  if (typeof s.voice === 'string' && s.voice.trim()) out.voice = s.voice.trim();
  return out;
}

export async function loadAccountVoice(): Promise<AccountVoice> {
  try {
    return readAccountVoice(await api.getMySettings());
  } catch {
    return {};
  }
}

/** Save to the account (every device reads it); the old door too while the gateway has no fields of its own. */
export async function saveAccountVoice(patch: AccountVoice): Promise<void> {
  const body: Record<string, unknown> = {};
  if (patch.reply_mode) body.voice_reply_mode = patch.reply_mode;
  if (typeof patch.speed === 'number') body.voice_speed = Math.min(2, Math.max(0.5, Math.round(patch.speed * 20) / 20));
  if (patch.voice) body.voice = patch.voice;
  await api.updateMySettings(body).catch(() => {});
  if (patch.reply_mode) await api.setVoiceReplyPref(patch.reply_mode, patch.voice).catch(() => {});
}
