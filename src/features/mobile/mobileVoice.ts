/**
 * Mobile & iOS WKWebView Voice Engine for Webbee.
 *
 * Solves the real iOS WKWebView audio constraints:
 * 1. Format negotiation: prefers `audio/mp4` (AAC) on iOS/WebKit where `audio/webm` is unsupported.
 * 2. PCM -> WAV fallback: if MediaRecorder is unavailable or yields an empty blob, records via
 *    Web Audio API and encodes a compact 16kHz mono 16-bit WAV accepted by `/v1/voice/stt`.
 * 3. iOS playback unlock: unlocks a shared AudioContext synchronously during the user's tap gesture
 *    so asynchronous TTS replies (`voice_speak`) always play cleanly without NotAllowedError.
 * 4. Voice Activity Detection (VAD) energy tracker for hands-free Live Conversation mode.
 */

import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { detectPlatform } from './platform';

export interface AudioFormatChoice {
  mimeType: string;
  filename: string;
  useWavFallback: boolean;
}

export const VOICE_SPEED_OPTIONS = [1, 1.2, 1.5, 2, 2.5] as const;
export type VoicePlaybackSpeed = (typeof VOICE_SPEED_OPTIONS)[number];
export const DEFAULT_VOICE_SPEED: VoicePlaybackSpeed = 1.2;
export const VOICE_SPEED_STORAGE_KEY = 'webbee_voice_playback_rate';

export function normalizeVoiceSpeed(raw: unknown): VoicePlaybackSpeed {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_VOICE_SPEED;
  let best: VoicePlaybackSpeed = DEFAULT_VOICE_SPEED;
  let bestDiff = Infinity;
  for (const opt of VOICE_SPEED_OPTIONS) {
    const diff = Math.abs(opt - num);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = opt;
    }
  }
  return best;
}

export function formatVoiceSpeed(speed: number): string {
  const normalized = normalizeVoiceSpeed(speed);
  return Number.isInteger(normalized) ? `${normalized}x` : `${normalized.toFixed(1)}x`;
}

export function nextVoiceSpeed(current: number): VoicePlaybackSpeed {
  const norm = normalizeVoiceSpeed(current);
  const idx = VOICE_SPEED_OPTIONS.indexOf(norm);
  return VOICE_SPEED_OPTIONS[(idx + 1) % VOICE_SPEED_OPTIONS.length];
}

export function loadSavedVoiceSpeed(): VoicePlaybackSpeed {
  if (typeof window === 'undefined') return DEFAULT_VOICE_SPEED;
  try {
    const raw = window.localStorage.getItem(VOICE_SPEED_STORAGE_KEY);
    if (!raw) return DEFAULT_VOICE_SPEED;
    return normalizeVoiceSpeed(parseFloat(raw));
  } catch {
    return DEFAULT_VOICE_SPEED;
  }
}

export function saveVoiceSpeed(speed: VoicePlaybackSpeed): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_SPEED_STORAGE_KEY, String(speed));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Rejects accidental speakerphone bleed where STT transcribes Webbee's own
 * immediately preceding spoken reply right after playback finishes.
 */
export function isLikelyAssistantEcho(
  transcript: string,
  lastAssistantReply: string
): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const t = norm(transcript);
  const r = norm(lastAssistantReply);
  if (!t || !r) return false;
  if (t.length >= 6 && r.includes(t)) return true;
  const tWords = t.split(' ').filter((w) => w.length >= 2);
  if (tWords.length < 3) return false;
  const rWordSet = new Set(r.split(' ').filter((w) => w.length >= 2));
  let hits = 0;
  for (const w of tWords) {
    if (rWordSet.has(w)) hits += 1;
  }
  return hits / tWords.length >= 0.78;
}

export interface VadConfig {
  /** RMS amplitude threshold [0..1] above which audio counts as speech. */
  speechThreshold: number;
  /** Milliseconds of silence after detected speech before auto-committing turn. */
  silenceCommitMs: number;
  /** Minimum speech duration in ms to avoid triggering on transient clicks/taps. */
  minSpeechMs: number;
  /** Maximum single utterance duration in ms. */
  maxUtteranceMs: number;
}

export const DEFAULT_VAD_CONFIG: VadConfig = {
  speechThreshold: 0.020,
  silenceCommitMs: 720,
  minSpeechMs: 220,
  maxUtteranceMs: 45_000,
};

export interface VadState {
  speechDetected: boolean;
  speechStartedAt: number | null;
  lastSpeechAt: number | null;
  startedAt: number;
}

export function createInitialVadState(now = Date.now()): VadState {
  return {
    speechDetected: false,
    speechStartedAt: null,
    lastSpeechAt: null,
    startedAt: now,
  };
}

export interface VadTickResult {
  next: VadState;
  shouldCommit: boolean;
  isSpeakingNow: boolean;
}

/**
 * Pure VAD state machine step for deterministic testing and Live mode auto-send.
 */
export function stepVadState(
  state: VadState,
  rms: number,
  now: number,
  config: VadConfig = DEFAULT_VAD_CONFIG
): VadTickResult {
  const isSpeakingNow = rms >= config.speechThreshold;
  const next: VadState = { ...state };

  if (isSpeakingNow) {
    if (!next.speechDetected) {
      next.speechDetected = true;
      next.speechStartedAt = now;
    }
    next.lastSpeechAt = now;
  }

  const elapsedTotal = now - next.startedAt;
  if (elapsedTotal >= config.maxUtteranceMs) {
    return { next, shouldCommit: next.speechDetected, isSpeakingNow };
  }

  if (
    next.speechDetected &&
    next.speechStartedAt !== null &&
    next.lastSpeechAt !== null
  ) {
    const speechDuration = next.lastSpeechAt - next.speechStartedAt;
    const silenceDuration = now - next.lastSpeechAt;
    if (
      speechDuration >= config.minSpeechMs &&
      silenceDuration >= config.silenceCommitMs
    ) {
      return { next, shouldCommit: true, isSpeakingNow };
    }
  }

  return { next, shouldCommit: false, isSpeakingNow };
}

// ── Full-Duplex Voice Barge-In Detector (with Hardware AEC) ──────────────────

export interface BargeInConfig {
  /** Higher RMS threshold than normal VAD to ignore residual AEC speaker bleed. */
  speechThreshold: number;
  /** Sustained speech duration (ms) required before interrupting Webbee. */
  sustainMs: number;
  /** Initial grace window (ms) after entering monitor mode to skip tap/turn transients. */
  graceAfterMonitorMs: number;
}

export const DEFAULT_BARGE_IN_CONFIG: BargeInConfig = {
  speechThreshold: 0.042,
  sustainMs: 180,
  graceAfterMonitorMs: 240,
};

export interface BargeInState {
  monitorStartedAt: number;
  loudStartedAt: number | null;
}

export function createInitialBargeInState(now = Date.now()): BargeInState {
  return {
    monitorStartedAt: now,
    loudStartedAt: null,
  };
}

export interface BargeInTickResult {
  next: BargeInState;
  shouldInterrupt: boolean;
}

/**
 * Pure deterministic barge-in detector: triggers only when human speech stays above
 * `speechThreshold` for `sustainMs` after `graceAfterMonitorMs`.
 */
export function stepBargeInState(
  state: BargeInState,
  rms: number,
  now: number,
  config: BargeInConfig = DEFAULT_BARGE_IN_CONFIG
): BargeInTickResult {
  if (now - state.monitorStartedAt < config.graceAfterMonitorMs) {
    return { next: { ...state, loudStartedAt: null }, shouldInterrupt: false };
  }
  if (rms >= config.speechThreshold) {
    const loudStartedAt = state.loudStartedAt ?? now;
    const sustained = now - loudStartedAt;
    return {
      next: { ...state, loudStartedAt },
      shouldInterrupt: sustained >= config.sustainMs,
    };
  }
  return {
    next: { ...state, loudStartedAt: null },
    shouldInterrupt: false,
  };
}

/**
 * Computes root-mean-square energy [0..1] for a Float32 PCM buffer.
 */
export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / samples.length);
}

/**
 * Negotiates the best supported MediaRecorder audio MIME type for the runtime.
 * Prioritizes MP4/AAC on iOS/WebKit to avoid silent/corrupted webm recordings.
 */
export function pickMobileAudioFormat(options?: {
  userAgent?: string;
  isTypeSupported?: (mime: string) => boolean;
  hasMediaRecorder?: boolean;
}): AudioFormatChoice {
  const ua =
    options?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const isAppleWebKit =
    /iPhone|iPad|iPod/i.test(ua) ||
    (/Safari/i.test(ua) && !/Chrome|Chromium|Android/i.test(ua));

  const hasRecorder =
    options?.hasMediaRecorder ?? typeof MediaRecorder !== 'undefined';

  const checkSupported =
    options?.isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => {
          try {
            return MediaRecorder.isTypeSupported(mime);
          } catch {
            return false;
          }
        }
      : undefined);

  if (!hasRecorder) {
    return { mimeType: 'audio/wav', filename: 'voice.wav', useWavFallback: true };
  }

  const iosOrder: Array<{ mimeType: string; filename: string }> = [
    { mimeType: 'audio/mp4', filename: 'voice.m4a' },
    { mimeType: 'audio/mp4;codecs=mp4a.40.2', filename: 'voice.m4a' },
    { mimeType: 'audio/aac', filename: 'voice.aac' },
    { mimeType: 'audio/webm;codecs=opus', filename: 'voice.webm' },
    { mimeType: 'audio/webm', filename: 'voice.webm' },
  ];

  const defaultOrder: Array<{ mimeType: string; filename: string }> = [
    { mimeType: 'audio/webm;codecs=opus', filename: 'voice.webm' },
    { mimeType: 'audio/webm', filename: 'voice.webm' },
    { mimeType: 'audio/mp4', filename: 'voice.m4a' },
    { mimeType: 'audio/ogg;codecs=opus', filename: 'voice.ogg' },
  ];

  const candidates = isAppleWebKit ? iosOrder : defaultOrder;
  if (checkSupported) {
    for (const c of candidates) {
      if (checkSupported(c.mimeType)) {
        return { ...c, useWavFallback: false };
      }
    }
  }

  return isAppleWebKit
    ? { mimeType: 'audio/mp4', filename: 'voice.m4a', useWavFallback: false }
    : { mimeType: 'audio/webm', filename: 'voice.webm', useWavFallback: false };
}

/**
 * Downsamples Float32 PCM chunks and encodes a valid 16-bit mono WAV ArrayBuffer.
 */
export function encodePcmToWav(
  chunks: Float32Array[],
  inputSampleRate: number,
  targetSampleRate = 16_000
): ArrayBuffer {
  let totalLength = 0;
  for (const c of chunks) totalLength += c.length;
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const ratio = inputSampleRate > targetSampleRate ? inputSampleRate / targetSampleRate : 1;
  const outRate = ratio > 1 ? targetSampleRate : inputSampleRate;
  const outLength = Math.max(1, Math.floor(merged.length / ratio));
  const dataBytes = outLength * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(pos + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, Math.round(outRate), true);
  view.setUint32(28, Math.round(outRate) * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let writePos = 44;
  for (let i = 0; i < outLength; i += 1) {
    const srcIdx = Math.min(merged.length - 1, Math.floor(i * ratio));
    const clamped = Math.max(-1, Math.min(1, merged[srcIdx] || 0));
    const sample = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(writePos, sample, true);
    writePos += 2;
  }

  return buffer;
}

/**
 * Downsamples a single Float32 PCM frame to 16 kHz mono signed 16-bit little-endian PCM
 * for real-time streaming over `WS /v1/voice/live`.
 */
export function downsampleFloat32ToPcm16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16_000
): ArrayBuffer {
  if (input.length === 0) return new ArrayBuffer(0);
  const ratio = inputSampleRate > targetSampleRate ? inputSampleRate / targetSampleRate : 1;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const buffer = new ArrayBuffer(outLength * 2);
  const view = new DataView(buffer);

  for (let i = 0; i < outLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j += 1) {
      sum += input[j] || 0;
    }
    const avg = sum / (end - start);
    const clamped = Math.max(-1, Math.min(1, avg));
    const sample = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(i * 2, sample, true);
  }

  return buffer;
}

export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const clean = b64.includes(',') ? b64.split(',')[1] : b64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

// ── Shared iOS-safe Audio Playback Controller ───────────────────────────────

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function applyPitchPreservation(audio: HTMLAudioElement, rate: number): void {
  const anyAudio = audio as HTMLAudioElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ('preservesPitch' in anyAudio) anyAudio.preservesPitch = true;
  if ('mozPreservesPitch' in anyAudio) anyAudio.mozPreservesPitch = true;
  if ('webkitPreservesPitch' in anyAudio) anyAudio.webkitPreservesPitch = true;
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
}

class MobileAudioPlayer {
  private ctx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private scheduledSources: Set<AudioBufferSourceNode> = new Set();
  private nextStartTime = 0;
  private activeHtmlAudio: HTMLAudioElement | null = null;
  private unlockedHtmlAudio: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;
  private activeResolve: (() => void) | null = null;
  private scheduledIdleResolvers: Array<() => void> = [];
  private playbackRate: VoicePlaybackSpeed = loadSavedVoiceSpeed();
  private nativeVoiceSessionActive = false;
  private nativeScheduledUntilMs = 0;

  private isNativeIosAudioSupported(): boolean {
    return isTauriEnvironment() && detectPlatform() === 'ios';
  }

  /**
   * Starts the native iOS AVAudioEngine session so Live Voice TTS keeps playing
   * uninterrupted when the app enters the background / Dynamic Island.
   */
  startNativeVoiceSession(): void {
    if (!this.isNativeIosAudioSupported()) return;
    this.nativeVoiceSessionActive = true;
    this.nativeScheduledUntilMs = 0;
    void invokeCommand('ios_voice_audio_start_session').catch(() => {});
  }

  /** Tears down the native iOS Live Voice audio session when the overlay closes. */
  endNativeVoiceSession(): void {
    const wasActive = this.nativeVoiceSessionActive;
    this.nativeVoiceSessionActive = false;
    this.nativeScheduledUntilMs = 0;
    if (wasActive && this.isNativeIosAudioSupported()) {
      void invokeCommand('ios_voice_audio_end_session').catch(() => {});
    }
  }

  getPlaybackRate(): VoicePlaybackSpeed {
    return this.playbackRate;
  }

  setPlaybackRate(rate: number): VoicePlaybackSpeed {
    const next = normalizeVoiceSpeed(rate);
    this.playbackRate = next;
    saveVoiceSpeed(next);
    if (this.activeHtmlAudio) {
      try {
        applyPitchPreservation(this.activeHtmlAudio, next);
      } catch {
        // ignore live rate adjustment error
      }
    }
    if (this.activeSource) {
      try {
        this.activeSource.playbackRate.value = next;
      } catch {
        // ignore live rate adjustment error
      }
    }
    return next;
  }

  /**
   * Must be called synchronously inside a user gesture (tap/click) on iOS WKWebView
   * to unlock both Web Audio API and a reusable pitch-preserving HTMLAudioElement.
   */
  unlock(): void {
    const Ctor = getAudioContextCtor();
    if (Ctor) {
      try {
        if (!this.ctx || this.ctx.state === 'closed') {
          this.ctx = new Ctor();
        }
        if (this.ctx.state === 'suspended') {
          void this.ctx.resume().catch(() => {});
        }
        const buf = this.ctx.createBuffer(1, 1, 22050);
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.ctx.destination);
        src.start(0);
      } catch {
        // ignore unlock errors on restricted environments
      }
    }

    if (typeof Audio !== 'undefined') {
      try {
        if (!this.unlockedHtmlAudio) {
          const el = new Audio();
          el.setAttribute('playsinline', 'true');
          el.setAttribute('webkit-playsinline', 'true');
          el.preload = 'auto';
          this.unlockedHtmlAudio = el;
        }
        const el = this.unlockedHtmlAudio;
        if (!this.activeHtmlAudio) {
          el.muted = true;
          el.src = SILENT_WAV_DATA_URI;
          const p = el.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              el.pause();
              el.currentTime = 0;
              el.muted = false;
            }).catch(() => {
              el.muted = false;
            });
          } else {
            el.muted = false;
          }
        }
      } catch {
        // ignore HTMLAudio unlock errors
      }
    }
  }

  stop(): void {
    this.nextStartTime = 0;
    this.nativeScheduledUntilMs = 0;
    if (this.nativeVoiceSessionActive && this.isNativeIosAudioSupported()) {
      void invokeCommand('ios_voice_audio_stop').catch(() => {});
    }
    for (const src of this.scheduledSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore already stopped
      }
    }
    this.scheduledSources.clear();
    if (this.scheduledIdleResolvers.length > 0) {
      const resolvers = this.scheduledIdleResolvers;
      this.scheduledIdleResolvers = [];
      for (const resolve of resolvers) resolve();
    }
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // ignore already stopped
      }
      this.activeSource = null;
    }
    if (this.activeHtmlAudio) {
      try {
        this.activeHtmlAudio.onended = null;
        this.activeHtmlAudio.onerror = null;
        this.activeHtmlAudio.pause();
        this.activeHtmlAudio.currentTime = 0;
        if (this.activeHtmlAudio !== this.unlockedHtmlAudio) {
          this.activeHtmlAudio.src = '';
        }
      } catch {
        // ignore
      }
      this.activeHtmlAudio = null;
    }
    if (this.activeObjectUrl) {
      try {
        URL.revokeObjectURL(this.activeObjectUrl);
      } catch {
        // ignore
      }
      this.activeObjectUrl = null;
    }
    if (this.activeResolve) {
      const done = this.activeResolve;
      this.activeResolve = null;
      done();
    }
  }

  private async playViaHtmlAudio(arrayBuf: ArrayBuffer, contentType: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const blob = new Blob([arrayBuf], { type: contentType });
      const url = URL.createObjectURL(blob);
      this.activeObjectUrl = url;
      const audio = this.unlockedHtmlAudio ?? new Audio();
      audio.muted = false;
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
      applyPitchPreservation(audio, this.playbackRate);
      audio.src = url;
      this.activeHtmlAudio = audio;

      let settled = false;
      const cleanup = () => {
        audio.onended = null;
        audio.onerror = null;
        if (this.activeHtmlAudio === audio) {
          this.activeHtmlAudio = null;
        }
        if (this.activeObjectUrl === url) {
          URL.revokeObjectURL(url);
          this.activeObjectUrl = null;
        }
        if (this.activeResolve === finishResolve) {
          this.activeResolve = null;
        }
      };

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      this.activeResolve = finishResolve;

      audio.onended = () => finishResolve();
      audio.onerror = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Audio playback failed'));
      };

      const startPlay = () => {
        applyPitchPreservation(audio, this.playbackRate);
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch((err) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
          });
        }
      };
      startPlay();
    });
  }

  /**
   * Plays a synthesized TTS chunk with natural pitch-preserved speed when rate !== 1x,
   * and zero-gap WebAudio scheduling at 1x (with seamless fallback between both paths).
   */
  async playChunk(chunk: {
    base64: string;
    contentType: string;
    decoded?: AudioBuffer | null;
  }): Promise<void> {
    if (this.nativeVoiceSessionActive && this.isNativeIosAudioSupported()) {
      try {
        const ok = await invokeCommand<boolean>('ios_voice_audio_play_encoded', {
          audio_base64: chunk.base64,
          playback_rate: this.playbackRate || 1,
        });
        if (ok) {
          const approxBytes = Math.floor((chunk.base64.length * 3) / 4);
          const approxMs = Math.max(250, Math.min(25_000, Math.round((approxBytes / 6_000) * 1000 / (this.playbackRate || 1))));
          this.nativeScheduledUntilMs = Math.max(Date.now(), this.nativeScheduledUntilMs) + approxMs;
          return;
        }
      } catch {
        // Fall through to WebView audio playback
      }
    }
    if (this.playbackRate !== 1 && typeof Audio !== 'undefined') {
      try {
        const arrayBuf = base64ToArrayBuffer(chunk.base64);
        await this.playViaHtmlAudio(arrayBuf, chunk.contentType || 'audio/mpeg');
        return;
      } catch {
        // Fall through to Web Audio API (immune to strict autoplay policies)
      }
    }
    if (chunk.decoded) {
      await this.playDecodedBuffer(chunk.decoded);
    } else {
      await this.playBase64(chunk.base64, chunk.contentType || 'audio/mpeg');
    }
  }

  /**
   * Plays TTS audio bytes reliably on iOS WKWebView.
   */
  async playBase64(audioBase64: string, contentType = 'audio/mpeg'): Promise<void> {
    this.stop();
    const arrayBuf = base64ToArrayBuffer(audioBase64);

    if (this.playbackRate !== 1 && typeof Audio !== 'undefined') {
      try {
        await this.playViaHtmlAudio(arrayBuf, contentType);
        return;
      } catch {
        // Fall through to Web Audio API
      }
    }

    const Ctor = getAudioContextCtor();
    if (Ctor) {
      try {
        if (!this.ctx || this.ctx.state === 'closed') {
          this.ctx = new Ctor();
        }
        if (this.ctx.state === 'suspended') {
          await this.ctx.resume();
        }
        const decoded = await this.ctx.decodeAudioData(arrayBuf.slice(0));
        await this.playDecodedBuffer(decoded);
        return;
      } catch {
        // Fall through to HTMLAudioElement
      }
    }

    await this.playViaHtmlAudio(arrayBuf, contentType);
  }

  private async ensureContext(): Promise<AudioContext | null> {
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  /** Pre-decodes a base64 audio chunk into an AudioBuffer while the previous chunk plays. */
  async decodeBase64(audioBase64: string): Promise<AudioBuffer | null> {
    try {
      const ctx = await this.ensureContext();
      if (!ctx) return null;
      const arrayBuf = base64ToArrayBuffer(audioBase64);
      return await ctx.decodeAudioData(arrayBuf.slice(0));
    } catch {
      return null;
    }
  }

  /**
   * Plays a pre-decoded AudioBuffer scheduled back-to-back on the Web Audio clock
   * for zero inter-sentence gap. Resolves when playback finishes (or is stopped).
   */
  async playDecodedBuffer(decoded: AudioBuffer): Promise<void> {
    const ctx = await this.ensureContext();
    if (!ctx) return;
    const rate = this.playbackRate || 1;
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.playbackRate.value = rate;
      src.connect(ctx.destination);
      const startAt = Math.max(ctx.currentTime + 0.005, this.nextStartTime);
      this.nextStartTime = startAt + decoded.duration / rate;
      this.activeSource = src;
      this.scheduledSources.add(src);
      const done = () => {
        this.scheduledSources.delete(src);
        if (this.activeSource === src) {
          this.activeSource = null;
        }
        if (this.activeResolve === done) {
          this.activeResolve = null;
        }
        resolve();
      };
      this.activeResolve = done;
      src.onended = done;
      src.start(startAt);
    });
  }

  /**
   * Schedules a raw mono signed 16-bit little-endian PCM chunk (from WS `/v1/voice/live`,
   * typically 24 kHz) directly onto the Web Audio timeline for zero-gap streaming playback.
   */
  async playPcm16Chunk(pcm16: Uint8Array, sampleRate = 24_000): Promise<void> {
    if (!pcm16 || pcm16.byteLength < 2) return;
    const sampleCount = Math.floor(pcm16.byteLength / 2);
    if (sampleCount <= 0) return;
    const rate = this.playbackRate || 1;

    if (this.nativeVoiceSessionActive && this.isNativeIosAudioSupported()) {
      try {
        const copy = new Uint8Array(sampleCount * 2);
        copy.set(pcm16.subarray(0, sampleCount * 2));
        const b64 = arrayBufferToBase64(copy.buffer);
        const ok = await invokeCommand<boolean>('ios_voice_audio_play_pcm16', {
          pcm16_base64: b64,
          sample_rate: sampleRate,
          playback_rate: rate,
        });
        if (ok) {
          const durationMs = Math.round(((sampleCount / sampleRate) * 1000) / rate);
          const now = Date.now();
          this.nativeScheduledUntilMs = Math.max(now, this.nativeScheduledUntilMs) + durationMs;
          return;
        }
      } catch {
        // Fall through to Web Audio API
      }
    }

    const ctx = await this.ensureContext();
    if (!ctx) return;

    const audioBuffer = ctx.createBuffer(1, sampleCount, sampleRate);
    const channel = audioBuffer.getChannelData(0);
    const view = new DataView(pcm16.buffer, pcm16.byteOffset, sampleCount * 2);
    for (let i = 0; i < sampleCount; i += 1) {
      channel[i] = view.getInt16(i * 2, true) / 32768;
    }

    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.playbackRate.value = rate;
    src.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.008, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration / rate;
    this.activeSource = src;
    this.scheduledSources.add(src);
    src.onended = () => {
      this.scheduledSources.delete(src);
      if (this.activeSource === src) {
        this.activeSource = null;
      }
      if (this.scheduledSources.size === 0 && this.scheduledIdleResolvers.length > 0) {
        const resolvers = this.scheduledIdleResolvers;
        this.scheduledIdleResolvers = [];
        for (const resolve of resolvers) resolve();
      }
    };
    src.start(startAt);
  }

  /** Resolves once all currently scheduled Web Audio or native iOS PCM chunks finish playing (or stop() is called). */
  waitForScheduledIdle(): Promise<void> {
    const remainingNativeMs = this.nativeScheduledUntilMs - Date.now();
    const waitNative =
      this.nativeVoiceSessionActive && remainingNativeMs > 20
        ? new Promise<void>((resolve) => {
            window.setTimeout(resolve, Math.min(remainingNativeMs + 80, 15_000));
          })
        : Promise.resolve();

    if (this.scheduledSources.size === 0) {
      return waitNative;
    }
    const ctxRemainingMs =
      this.ctx && this.nextStartTime > this.ctx.currentTime
        ? Math.round((this.nextStartTime - this.ctx.currentTime) * 1000) + 600
        : 2_500;
    const maxWebWaitMs = Math.max(800, Math.min(ctxRemainingMs, 15_000));
    const waitWeb = new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(() => {
        // Safety valve: if iOS suspended AudioContext mid-utterance and onended never fires,
        // release the waiter so Live Voice never freezes waiting for a stalled audio source.
        this.scheduledSources.clear();
        this.activeSource = null;
        done();
      }, maxWebWaitMs);
      this.scheduledIdleResolvers.push(done);
    });
    return Promise.all([waitWeb, waitNative]).then(() => undefined);
  }
}

export const mobileAudioPlayer = new MobileAudioPlayer();

// ── Unified Mobile Audio Recorder (MediaRecorder + PCM WAV fallback + Live RMS) ─

export const MIN_VALID_AUDIO_BYTES = 1024;
export const MAX_SPEAK_TEXT_CHARS = 1400;

export function normalizeAudioMimeType(mimeType?: string | null): string {
  const clean = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (!clean) return 'audio/mp4';
  if (clean === 'audio/x-m4a' || clean === 'audio/m4a') return 'audio/mp4';
  return clean;
}

export function isValidRecordedClip(clip: RecordedAudioClip | null | undefined): boolean {
  if (!clip || !clip.base64) return false;
  if (clip.byteLength < MIN_VALID_AUDIO_BYTES) return false;
  // Reject header-only 44-byte WAV stubs or tiny MP4 ftyp stubs that cause gateway STT 502
  if (clip.durationMs > 0 && clip.durationMs < 200 && clip.byteLength < 2048) return false;
  return true;
}

export function sanitizeSpeakText(raw: string | null | undefined, maxChars = MAX_SPEAK_TEXT_CHARS): string {
  if (!raw) return '';
  // Strip fenced code blocks and collapse excess markdown/whitespace for clean TTS
  const stripped = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[(L[1-4]\s+[^\]]+|unchecked)\]/gi, '')
    .replace(/[*_~#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '';
  return stripped.length > maxChars ? `${stripped.slice(0, maxChars - 1).trimEnd()}…` : stripped;
}

export interface RecordedAudioClip {
  base64: string;
  mimeType: string;
  filename: string;
  durationMs: number;
  byteLength: number;
}

export interface MobileRecorderCallbacks {
  onLevel?: (rms: number) => void;
  onSpectrum?: (bands: number[]) => void;
  onBands?: (bands: number[]) => void;
  onVadAutoStop?: () => void;
}

export class MobileVoiceRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private mediaChunks: Blob[] = [];
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private pcmChunks: Float32Array[] = [];
  private scriptNode: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private rafId: number | null = null;
  private startedAt = 0;
  private format: AudioFormatChoice = { mimeType: 'audio/mp4', filename: 'voice.m4a', useWavFallback: false };
  private vadState: VadState = createInitialVadState();
  private vadEnabled = false;
  private vadConfig: VadConfig = DEFAULT_VAD_CONFIG;
  private vadTriggered = false;
  private callbacks: MobileRecorderCallbacks = {};

  async start(options?: {
    vadEnabled?: boolean;
    vadConfig?: VadConfig;
    callbacks?: MobileRecorderCallbacks;
  }): Promise<void> {
    this.cleanup();
    this.vadEnabled = Boolean(options?.vadEnabled);
    this.vadConfig = options?.vadConfig ?? DEFAULT_VAD_CONFIG;
    this.callbacks = options?.callbacks ?? {};
    this.vadTriggered = false;
    this.startedAt = Date.now();
    this.vadState = createInitialVadState(this.startedAt);
    this.format = pickMobileAudioFormat();

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      throw new Error('Microphone access is unavailable in this WebView');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.stream = stream;

    // Setup WebAudio analyser for real-time voice level meter + optional PCM capture
    const Ctor = getAudioContextCtor();
    if (Ctor) {
      try {
        const ctx = new Ctor();
        this.audioCtx = ctx;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);
        this.analyser = analyser;

        // Always attach a muted PCM tap so iOS WKWebView MediaRecorder empty-stub bugs
        // transparently fall back to a valid 16kHz mono WAV without speaker feedback.
        const proc = ctx.createScriptProcessor(4096, 1, 1);
        const zeroGain = ctx.createGain();
        zeroGain.gain.value = 0;
        this.scriptNode = proc;
        this.silentGain = zeroGain;
        proc.onaudioprocess = (ev) => {
          const data = ev.inputBuffer.getChannelData(0);
          this.pcmChunks.push(new Float32Array(data));
        };
        source.connect(proc);
        proc.connect(zeroGain);
        zeroGain.connect(ctx.destination);

        const timeData = new Float32Array(analyser.fftSize);
        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const BAND_COUNT = 12;
        const tick = () => {
          if (!this.analyser) return;
          this.analyser.getFloatTimeDomainData(timeData);
          const rms = computeRms(timeData);
          this.callbacks.onLevel?.(rms);

          if (this.callbacks.onSpectrum || this.callbacks.onBands) {
            this.analyser.getByteFrequencyData(freqData);
            const usefulBins = Math.max(BAND_COUNT, Math.min(freqData.length, 48));
            const binSize = Math.max(1, Math.floor(usefulBins / BAND_COUNT));
            const bands: number[] = [];
            const rmsBoost = Math.min(1, rms * 6.5);
            for (let b = 0; b < BAND_COUNT; b += 1) {
              let sum = 0;
              const startIdx = b * binSize;
              for (let j = 0; j < binSize && startIdx + j < freqData.length; j += 1) {
                sum += freqData[startIdx + j];
              }
              const avg = sum / (binSize * 255);
              // Gentle arch weighting + blend with RMS so quiet speech stays visibly alive on iOS
              const centerWeight = 0.72 + 0.28 * Math.sin(((b + 0.5) / BAND_COUNT) * Math.PI);
              const val = Math.min(1, Math.max(0.08, (avg * 1.45 + rmsBoost * 0.45) * centerWeight));
              bands.push(val);
            }
            this.callbacks.onSpectrum?.(bands);
            this.callbacks.onBands?.(bands);
          }

          if (this.vadEnabled && !this.vadTriggered) {
            const res = stepVadState(this.vadState, rms, Date.now(), this.vadConfig);
            this.vadState = res.next;
            if (res.shouldCommit) {
              this.vadTriggered = true;
              this.callbacks.onVadAutoStop?.();
              return;
            }
          }
          this.rafId = requestAnimationFrame(tick);
        };
        this.rafId = requestAnimationFrame(tick);
      } catch {
        // Proceed with MediaRecorder even if analyser fails
      }
    }

    if (!this.format.useWavFallback) {
      this.mediaChunks = [];
      let rec: MediaRecorder | null = null;
      try {
        rec = this.format.mimeType
          ? new MediaRecorder(stream, { mimeType: this.format.mimeType })
          : new MediaRecorder(stream);
      } catch {
        // Fallback to default MediaRecorder or WAV PCM capture if WKWebView rejects mimeType
        try {
          rec = new MediaRecorder(stream);
        } catch {
          rec = null;
        }
      }
      if (rec) {
        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            this.mediaChunks.push(ev.data);
          }
        };
        this.recorder = rec;
        try {
          rec.start(250);
        } catch {
          rec.start();
        }
      } else {
        this.format = { mimeType: 'audio/wav', filename: 'voice.wav', useWavFallback: true };
        if (this.audioCtx && !this.scriptNode) {
          try {
            const src = this.audioCtx.createMediaStreamSource(stream);
            const proc = this.audioCtx.createScriptProcessor(4096, 1, 1);
            this.scriptNode = proc;
            proc.onaudioprocess = (ev) => {
              const data = ev.inputBuffer.getChannelData(0);
              this.pcmChunks.push(new Float32Array(data));
            };
            src.connect(proc);
            proc.connect(this.audioCtx.destination);
          } catch {
            // ignore
          }
        }
      }
    }
  }

  /**
   * Encodes the currently captured PCM chunks as a compact 16 kHz mono WAV clip
   * without stopping the active recording (used for progressive live dictation).
   */
  snapshotWav(): RecordedAudioClip | null {
    if (this.pcmChunks.length === 0) return null;
    const sampleRate = this.audioCtx?.sampleRate ?? 44_100;
    const wav = encodePcmToWav(this.pcmChunks, sampleRate, 16_000);
    if (wav.byteLength < MIN_VALID_AUDIO_BYTES) return null;
    return {
      base64: arrayBufferToBase64(wav),
      mimeType: 'audio/wav',
      filename: 'voice-live.wav',
      durationMs: Math.max(0, Date.now() - this.startedAt),
      byteLength: wav.byteLength,
    };
  }

  getCapturedChunkCount(): number {
    return this.pcmChunks.length;
  }

  async stop(): Promise<RecordedAudioClip> {
    const durationMs = Math.max(0, Date.now() - this.startedAt);

    if (this.format.useWavFallback || !this.recorder) {
      const sampleRate = this.audioCtx?.sampleRate ?? 44_100;
      const wav = encodePcmToWav(this.pcmChunks, sampleRate, 16_000);
      this.cleanup();
      return {
        base64: arrayBufferToBase64(wav),
        mimeType: 'audio/wav',
        filename: 'voice.wav',
        durationMs,
        byteLength: wav.byteLength,
      };
    }

    const rec = this.recorder;
    const blob = await new Promise<Blob>((resolve) => {
      if (rec.state === 'inactive') {
        resolve(new Blob(this.mediaChunks, { type: this.format.mimeType || 'audio/mp4' }));
        return;
      }
      rec.onstop = () => {
        const mime = rec.mimeType || this.format.mimeType || 'audio/mp4';
        resolve(new Blob(this.mediaChunks, { type: mime }));
      };
      try {
        rec.stop();
      } catch {
        resolve(new Blob(this.mediaChunks, { type: this.format.mimeType || 'audio/mp4' }));
      }
    });

    const buf = await blob.arrayBuffer();
    // iOS WKWebView MediaRecorder occasionally resolves with a 0-byte or tiny ftyp-only blob
    // that triggers OpenRouter 400 -> gateway 502. Recover from our muted PCM tap automatically.
    if (buf.byteLength < MIN_VALID_AUDIO_BYTES && this.pcmChunks.length > 0) {
      const sampleRate = this.audioCtx?.sampleRate ?? 44_100;
      const wav = encodePcmToWav(this.pcmChunks, sampleRate, 16_000);
      this.cleanup();
      return {
        base64: arrayBufferToBase64(wav),
        mimeType: 'audio/wav',
        filename: 'voice.wav',
        durationMs,
        byteLength: wav.byteLength,
      };
    }

    const mimeType = normalizeAudioMimeType(blob.type || this.format.mimeType || 'audio/mp4');
    const filename = mimeType.includes('mp4') || mimeType.includes('m4a')
      ? 'voice.m4a'
      : mimeType.includes('ogg')
      ? 'voice.ogg'
      : mimeType.includes('wav')
      ? 'voice.wav'
      : 'voice.webm';

    this.cleanup();
    return {
      base64: arrayBufferToBase64(buf),
      mimeType,
      filename,
      durationMs,
      byteLength: buf.byteLength,
    };
  }

  /**
   * Produces a non-destructive 16kHz WAV snapshot of the PCM recorded so far
   * so iOS WKWebView can show live incremental transcription while the user is still dictating.
   */
  getLiveSnapshotClip(): RecordedAudioClip | null {
    if (this.pcmChunks.length === 0) return null;
    const sampleRate = this.audioCtx?.sampleRate ?? 44_100;
    const wav = encodePcmToWav(this.pcmChunks, sampleRate, 16_000);
    if (wav.byteLength < MIN_VALID_AUDIO_BYTES) return null;
    return {
      base64: arrayBufferToBase64(wav),
      mimeType: 'audio/wav',
      filename: 'live_snapshot.wav',
      durationMs: Math.max(0, Date.now() - this.startedAt),
      byteLength: wav.byteLength,
    };
  }

  cancel(): void {
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.onstop = null;
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.cleanup();
  }

  private cleanup(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.scriptNode) {
      try {
        this.scriptNode.disconnect();
      } catch {
        // ignore
      }
      this.scriptNode = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // ignore
      }
      this.silentGain = null;
    }
    if (this.audioCtx) {
      try {
        void this.audioCtx.close();
      } catch {
        // ignore
      }
      this.audioCtx = null;
    }
    this.analyser = null;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      this.stream = null;
    }
    this.recorder = null;
    this.mediaChunks = [];
    this.pcmChunks = [];
  }
}

// ── Full-Duplex Continuous Live Microphone (Hardware AEC + Pre-Roll + Barge-In) ─

export type LiveMicMode = 'capture' | 'monitor' | 'paused';

export interface FullDuplexLiveMicCallbacks {
  onLevel?: (rms: number) => void;
  onBands?: (bands: number[]) => void;
  /** Fires continuously in capture mode with 16 kHz mono PCM16 frames for WS `/v1/voice/live`. */
  onPcm16Frame?: (pcm16: ArrayBuffer) => void;
  /** Fires in capture mode once VAD detects end of utterance (or commitNow is called). */
  onUtteranceReady?: (clip: RecordedAudioClip) => void;
  /** Fires in capture mode on silence/commit when streaming directly over WS without WAV encoding. */
  onUtteranceEnd?: () => void;
  /** Fires in monitor mode when sustained human voice interrupts Webbee. */
  onBargeIn?: () => void;
}

export interface FullDuplexLiveMicOptions {
  vadConfig?: VadConfig;
  bargeInConfig?: BargeInConfig;
  /** Pre-roll audio (ms) retained before barge-in so the first syllable is never clipped. */
  preRollMs?: number;
  callbacks?: FullDuplexLiveMicCallbacks;
}

/**
 * Keeps the microphone stream open continuously across an entire Live Conversation
 * session so Webbee can listen and speak simultaneously (full-duplex):
 * - In `capture` mode: buffers PCM and commits a compact 16kHz WAV clip on VAD silence.
 * - In `monitor` mode (while Webbee thinks/speaks): watches live mic energy with
 *   hardware AEC active; sustained human speech triggers `onBargeIn()` and flips
 *   straight into `capture` mode pre-seeded with the last 600ms of PCM pre-roll.
 */
export class FullDuplexLiveMic {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private rafId: number | null = null;
  private mode: LiveMicMode = 'capture';
  private active = false;

  private sampleRate = 48_000;
  private preRollMs = 600;
  private preRollChunks: Float32Array[] = [];
  private preRollSamples = 0;
  private utteranceChunks: Float32Array[] = [];
  private utteranceStartedAt = 0;

  private vadConfig: VadConfig = {
    speechThreshold: 0.024,
    silenceCommitMs: 950,
    minSpeechMs: 280,
    maxUtteranceMs: 45_000,
  };
  private vadState: VadState = createInitialVadState();
  private bargeInConfig: BargeInConfig = DEFAULT_BARGE_IN_CONFIG;
  private bargeInState: BargeInState = createInitialBargeInState();
  private callbacks: FullDuplexLiveMicCallbacks = {};

  get currentMode(): LiveMicMode {
    return this.mode;
  }

  get isRunning(): boolean {
    return this.active;
  }

  async start(options?: FullDuplexLiveMicOptions): Promise<void> {
    this.stop();
    if (options?.vadConfig) this.vadConfig = options.vadConfig;
    if (options?.bargeInConfig) this.bargeInConfig = options.bargeInConfig;
    if (typeof options?.preRollMs === 'number') this.preRollMs = Math.max(100, options.preRollMs);
    this.callbacks = options?.callbacks ?? {};

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone API unavailable on this device');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.stream = stream;

    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      this.stop();
      throw new Error('Web Audio API unavailable for full-duplex capture');
    }

    const ctx = new Ctor();
    this.audioCtx = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    this.sampleRate = ctx.sampleRate || 48_000;

    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.72;
    src.connect(analyser);
    this.analyser = analyser;

    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    this.scriptNode = proc;
    this.silentGain = silentGain;

    proc.onaudioprocess = (ev) => {
      if (!this.active) return;
      const now = Date.now();
      this.lastAudioProcessAt = now;
      const copy = new Float32Array(ev.inputBuffer.getChannelData(0));
      // Always maintain rolling pre-roll ring buffer
      this.preRollChunks.push(copy);
      this.preRollSamples += copy.length;
      const maxPreRollSamples = Math.ceil((this.sampleRate * this.preRollMs) / 1000);
      while (this.preRollSamples > maxPreRollSamples && this.preRollChunks.length > 1) {
        const dropped = this.preRollChunks.shift();
        if (dropped) this.preRollSamples -= dropped.length;
      }
      if (this.mode === 'capture') {
        if (this.callbacks.onPcm16Frame) {
          const pcm16 = downsampleFloat32ToPcm16(copy, this.sampleRate, 16_000);
          if (pcm16.byteLength > 0) {
            this.callbacks.onPcm16Frame(pcm16);
          }
        }
        if (this.callbacks.onUtteranceReady || !this.callbacks.onUtteranceEnd) {
          this.utteranceChunks.push(copy);
        }
        // Fallback VAD tick when iOS throttles requestAnimationFrame (background / Dynamic Island)
        if (now - this.lastRafTickAt > 250) {
          const rms = computeRms(copy);
          this.callbacks.onLevel?.(rms);
          const res = stepVadState(this.vadState, rms, now, this.vadConfig);
          this.vadState = res.next;
          if (res.shouldCommit) {
            this.commitNow();
          }
        }
      }
    };

    src.connect(proc);
    proc.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.active = true;
    this.enterCaptureMode(false);

    const timeBuf = new Float32Array(analyser.fftSize);
    const freqBuf = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      if (!this.active || !this.analyser) return;
      this.lastRafTickAt = Date.now();
      this.analyser.getFloatTimeDomainData(timeBuf);
      const rms = computeRms(timeBuf);
      this.callbacks.onLevel?.(rms);

      if (this.callbacks.onBands) {
        this.analyser.getByteFrequencyData(freqBuf);
        const bandCount = 12;
        const maxBin = Math.min(freqBuf.length, Math.max(24, Math.floor(freqBuf.length * 0.45)));
        const step = Math.max(1, Math.floor(maxBin / bandCount));
        const bands: number[] = [];
        for (let b = 0; b < bandCount; b += 1) {
          let sum = 0;
          const start = b * step;
          const end = Math.min(maxBin, start + step);
          for (let i = start; i < end; i += 1) sum += freqBuf[i];
          const avg = end > start ? sum / ((end - start) * 255) : 0;
          bands.push(Math.min(1, Math.max(0.06, avg * 1.45)));
        }
        this.callbacks.onBands(bands);
      }

      const now = Date.now();
      if (this.mode === 'capture') {
        const res = stepVadState(this.vadState, rms, now, this.vadConfig);
        this.vadState = res.next;
        if (res.shouldCommit) {
          this.commitNow();
        }
      } else if (this.mode === 'monitor') {
        const bRes = stepBargeInState(this.bargeInState, rms, now, this.bargeInConfig);
        this.bargeInState = bRes.next;
        if (bRes.shouldInterrupt) {
          // Flip straight into capture pre-seeded with the 600ms pre-roll buffer
          this.enterCaptureMode(true);
          this.callbacks.onBargeIn?.();
        }
      }

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private lastAudioProcessAt = 0;
  private lastRafTickAt = 0;

  /** Switches into active utterance capture (optionally seeding with the pre-roll buffer). */
  enterCaptureMode(withPreRoll = false): void {
    const now = Date.now();
    this.mode = 'capture';
    this.utteranceStartedAt = now;
    if (!withPreRoll) {
      this.preRollChunks = [];
      this.preRollSamples = 0;
    }
    this.utteranceChunks = withPreRoll ? [...this.preRollChunks] : [];
    this.vadState = createInitialVadState(now);
    if (withPreRoll) {
      // User is already speaking (triggered via barge-in)
      this.vadState.speechDetected = true;
      this.vadState.speechStartedAt = now - Math.min(this.preRollMs, 200);
      this.vadState.lastSpeechAt = now;
    }
  }

  /** Switches into AEC barge-in monitoring while Webbee thinks/speaks (mic stays live). */
  enterMonitorMode(): void {
    this.mode = 'monitor';
    this.utteranceChunks = [];
    this.bargeInState = createInitialBargeInState(Date.now());
  }

  /** Resumes Web Audio capture context after iOS TTS playback or returning from background / Dynamic Island. */
  async resumeAudioIfSuspended(): Promise<boolean> {
    if (!this.active) return false;
    const tracks = this.stream ? this.stream.getAudioTracks() : [];
    const hasLiveUnmutedTrack = tracks.some((t) => t.readyState === 'live' && !t.muted);
    if (!hasLiveUnmutedTrack) return false;
    if (!this.audioCtx || this.audioCtx.state === 'closed') return false;
    if (this.audioCtx.state === 'suspended' || (this.audioCtx.state as string) === 'interrupted') {
      try {
        await this.audioCtx.resume();
      } catch {
        return false;
      }
    }
    if (this.audioCtx.state !== 'running') return false;
    // Verify the ScriptProcessor audio render callback is actually ticking (iOS AVAudioSession can silently stall it).
    const beforeTick = this.lastAudioProcessAt;
    if (Date.now() - beforeTick > 1_200) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 260));
      if (!this.active || this.lastAudioProcessAt === beforeTick) {
        return false;
      }
    }
    return true;
  }

  /** Keeps mic hardware warm while suppressing VAD & speakerphone echo barge-in. */
  enterPausedMode(): void {
    this.mode = 'paused';
    this.utteranceChunks = [];
    this.preRollChunks = [];
    this.preRollSamples = 0;
    this.vadState = createInitialVadState(Date.now());
    this.bargeInState = createInitialBargeInState(Date.now());
  }

  /** Immediately commits the currently buffered utterance as a 16kHz mono WAV clip (or signals WS end). */
  commitNow(): RecordedAudioClip | null {
    if (!this.active || this.mode !== 'capture') return null;
    const durationMs = Math.max(0, Date.now() - this.utteranceStartedAt);
    const chunks = this.utteranceChunks;
    this.enterPausedMode();
    if (this.callbacks.onUtteranceEnd) {
      this.callbacks.onUtteranceEnd();
      if (!this.callbacks.onUtteranceReady) {
        return null;
      }
    }
    if (chunks.length === 0) return null;
    const wav = encodePcmToWav(chunks, this.sampleRate, 16_000);
    const clip: RecordedAudioClip = {
      base64: arrayBufferToBase64(wav),
      mimeType: 'audio/wav',
      filename: 'voice.wav',
      durationMs,
      byteLength: wav.byteLength,
    };
    this.callbacks.onUtteranceReady?.(clip);
    return clip;
  }

  stop(): void {
    this.active = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.scriptNode) {
      try {
        this.scriptNode.disconnect();
      } catch {
        // ignore
      }
      this.scriptNode = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // ignore
      }
      this.silentGain = null;
    }
    if (this.audioCtx) {
      try {
        void this.audioCtx.close();
      } catch {
        // ignore
      }
      this.audioCtx = null;
    }
    this.analyser = null;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      this.stream = null;
    }
    this.preRollChunks = [];
    this.preRollSamples = 0;
    this.utteranceChunks = [];
  }
}
