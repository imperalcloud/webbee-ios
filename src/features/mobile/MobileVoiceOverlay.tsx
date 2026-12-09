import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Radio, Square, Volume2, X } from 'lucide-react';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { api } from '../../lib/api';
import {
  FullDuplexLiveMic,
  MobileVoiceRecorder,
  base64ToArrayBuffer,
  formatVoiceSpeed,
  isLikelyAssistantEcho,
  isValidRecordedClip,
  loadSavedVoiceSpeed,
  mobileAudioPlayer,
  nextVoiceSpeed,
  sanitizeSpeakText,
  saveVoiceSpeed,
  type RecordedAudioClip,
  type VoicePlaybackSpeed,
} from './mobileVoice';
import { VoiceEqualizer } from './VoiceEqualizer';
import {
  SentenceStreamChunker,
  StreamingVoiceSpeaker,
  type LiveVoiceTurnHooks,
  type LiveVoiceTurnSignal,
  type SynthesizedAudioChunk,
} from './liveVoicePipeline';

export type MobileVoicePhase =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'error';

export type MobileVoiceMode = 'live' | 'push';

/** Cooldown after TTS finishes so iOS speakerphone reverb cannot re-trigger VAD. */
export const POST_SPEAK_CAPTURE_COOLDOWN_MS = 380;

export interface MobileVoiceOverlayProps {
  open: boolean;
  onClose: () => void;
  locale?: ResolvedLocale;
  /** Sends transcribed text to the active Webbee conversation and streams/returns the reply. */
  onSendVoiceMessage: (transcript: string, hooks?: LiveVoiceTurnHooks) => Promise<string>;
  /** Preferred voice name/id from user settings (optional). */
  voiceId?: string;
}

const COPY: Record<
  ResolvedLocale,
  {
    title: string;
    liveMode: string;
    pushMode: string;
    speedAria: string;
    idle: string;
    listeningLive: string;
    listeningPush: string;
    transcribing: string;
    thinking: string;
    speaking: string;
    tapToInterrupt: string;
    tapToSend: string;
    tapToSpeak: string;
    endCall: string;
    you: string;
    webbee: string;
    noSpeech: string;
    close: string;
  }
> = {
  en: {
    title: 'Live Conversation',
    liveMode: 'Live',
    pushMode: 'Tap',
    speedAria: 'Voice playback speed',
    idle: 'Tap to speak with Webbee',
    listeningLive: 'Listening… speak naturally',
    listeningPush: 'Listening… tap to send',
    transcribing: 'Recognizing speech…',
    thinking: 'Webbee is thinking…',
    speaking: 'Webbee is speaking…',
    tapToInterrupt: 'Tap orb to interrupt',
    tapToSend: 'Tap orb to send now',
    tapToSpeak: 'Tap orb to speak',
    endCall: 'End',
    you: 'You',
    webbee: 'Webbee',
    noSpeech: 'Could not hear speech. Try again.',
    close: 'Close',
  },
  ru: {
    title: 'Живой разговор',
    liveMode: 'Live',
    pushMode: 'Нажатие',
    speedAria: 'Скорость речи',
    idle: 'Нажмите, чтобы поговорить с Webbee',
    listeningLive: 'Слушаю… говорите естественно',
    listeningPush: 'Слушаю… нажмите, чтобы отправить',
    transcribing: 'Распознаю речь…',
    thinking: 'Webbee думает…',
    speaking: 'Webbee отвечает…',
    tapToInterrupt: 'Нажмите на сферу, чтобы перебить',
    tapToSend: 'Нажмите, чтобы отправить сейчас',
    tapToSpeak: 'Нажмите, чтобы говорить',
    endCall: 'Завершить',
    you: 'Вы',
    webbee: 'Webbee',
    noSpeech: 'Речь не распознана. Попробуйте снова.',
    close: 'Закрыть',
  },
};

/**
 * Full-screen Live Conversation overlay for Webbee Mobile (iOS / Android).
 *
 * Echo-safe, single-turn-per-utterance architecture:
 * - Pauses mic capture while transcribing/thinking/speaking so iPhone speakerphone TTS
 *   output can never feed back into VAD and trigger phantom duplicate turns.
 * - Uses a 380ms post-TTS acoustic cooldown + pre-roll flush before re-arming capture,
 *   plus echo-transcript filtering and a monotonic turnEpoch guard.
 * - Tap-to-interrupt on the orb aborts any in-flight SSE/TTS turn immediately.
 * - Pitch-preserving playback speed control (default 1.2x, steps up to 2.5x).
 */
export const MobileVoiceOverlay: React.FC<MobileVoiceOverlayProps> = ({
  open,
  onClose,
  locale = 'en',
  onSendVoiceMessage,
  voiceId,
}) => {
  const c = COPY[locale] ?? COPY.en;
  const [mode, setMode] = useState<MobileVoiceMode>('live');
  const [phase, setPhase] = useState<MobileVoicePhase>('idle');
  const [speed, setSpeed] = useState<VoicePlaybackSpeed>(() => loadSavedVoiceSpeed());
  const [level, setLevel] = useState(0);
  const [bands, setBands] = useState<number[]>(() => new Array(12).fill(0.08));
  const [lastUserText, setLastUserText] = useState('');
  const [lastReplyText, setLastReplyText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const recorderRef = useRef<MobileVoiceRecorder | null>(null);
  const fullDuplexMicRef = useRef<FullDuplexLiveMic | null>(null);
  const speakerRef = useRef<StreamingVoiceSpeaker | null>(null);
  const turnSignalRef = useRef<LiveVoiceTurnSignal | null>(null);
  const turnIdRef = useRef<string | null>(null);
  const turnEpochRef = useRef(0);
  const resumeTimerRef = useRef<number | null>(null);
  const lastSpokenReplyRef = useRef('');
  const lastSpokenEndedAtRef = useRef(0);
  const speedRef = useRef<VoicePlaybackSpeed>(speed);
  const openRef = useRef(open);
  const modeRef = useRef<MobileVoiceMode>(mode);
  const processingRef = useRef(false);

  openRef.current = open;
  modeRef.current = mode;
  speedRef.current = speed;

  useEffect(() => {
    mobileAudioPlayer.setPlaybackRate(speed);
  }, [speed]);

  const clearResumeTimer = useCallback(() => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
  }, []);

  const endLiveActivity = useCallback(() => {
    if (!isTauriEnvironment()) return;
    void invokeCommand('end_live_activity').catch(() => {});
  }, []);

  const stopAll = useCallback(() => {
    turnEpochRef.current += 1;
    clearResumeTimer();
    processingRef.current = false;
    if (turnSignalRef.current) {
      turnSignalRef.current.aborted = true;
      turnSignalRef.current = null;
    }
    fullDuplexMicRef.current?.stop();
    fullDuplexMicRef.current = null;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    speakerRef.current?.interrupt();
    speakerRef.current = null;
    mobileAudioPlayer.stop();
    setLevel(0);
    setBands(new Array(12).fill(0.08));
    setPhase('idle');
    endLiveActivity();
  }, [clearResumeTimer, endLiveActivity]);

  // Sync Live Conversation state to iOS Dynamic Island (ActivityKit) via native Tauri bridge
  useEffect(() => {
    if (!open || !isTauriEnvironment()) return;
    const subtitleMap: Record<MobileVoicePhase, string> = {
      idle: c.idle,
      listening: mode === 'live' ? c.listeningLive : c.listeningPush,
      transcribing: c.transcribing,
      thinking: c.thinking,
      speaking: c.speaking,
      error: errorMsg || c.noSpeech,
    };
    void invokeCommand('update_live_activity', {
      phase,
      mode,
      subtitle: (subtitleMap[phase] || c.title).slice(0, 120),
      transcript: lastUserText ? lastUserText.slice(0, 180) : '',
      reply: lastReplyText ? lastReplyText.slice(0, 180) : '',
    }).catch(() => {});
  }, [
    c.idle,
    c.listeningLive,
    c.listeningPush,
    c.noSpeech,
    c.speaking,
    c.thinking,
    c.title,
    c.transcribing,
    errorMsg,
    lastReplyText,
    lastUserText,
    mode,
    open,
    phase,
  ]);

  const startListeningRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    if (!open) {
      stopAll();
      setErrorMsg(null);
      return;
    }
    mobileAudioPlayer.setPlaybackRate(speedRef.current);
    // Auto-start Live Conversation when overlay opens in live mode
    if (modeRef.current === 'live') {
      const timer = window.setTimeout(() => {
        if (openRef.current && !processingRef.current && !recorderRef.current) {
          void startListeningRef.current();
        }
      }, 120);
      return () => {
        window.clearTimeout(timer);
      };
    }
    return undefined;
  }, [open, stopAll]);

  useEffect(() => {
    return () => {
      stopAll();
    };
  }, [stopAll]);

  const transcribeClip = useCallback(async (clip: RecordedAudioClip): Promise<string> => {
    if (!isValidRecordedClip(clip)) return '';
    if (isTauriEnvironment()) {
      const res = await invokeCommand<{ text?: string; transcript?: string }>(
        'voice_transcribe_audio',
        {
          audio_base64: clip.base64,
          mime_type: clip.mimeType,
          filename: clip.filename,
        }
      );
      return (res?.text || res?.transcript || '').trim();
    }
    const blob = new Blob([base64ToArrayBuffer(clip.base64)], { type: clip.mimeType });
    const res = await api.transcribeAudio(blob, clip.filename);
    return (res?.text || res?.transcript || '').trim();
  }, []);

  const synthesizeChunk = useCallback(
    async (text: string): Promise<SynthesizedAudioChunk | null> => {
      const clean = sanitizeSpeakText(text);
      if (!clean) return null;
      if (isTauriEnvironment()) {
        const res = await invokeCommand<{ audio_base64?: string; content_type?: string }>(
          'voice_speak',
          {
            text: clean,
            voice: voiceId,
            mode: 'live',
            stream: true,
            turn_id: turnIdRef.current || undefined,
          }
        );
        if (!res?.audio_base64) return null;
        return {
          base64: res.audio_base64,
          contentType: res.content_type || 'audio/mpeg',
        };
      }
      const res = await api.speakText({
        text: clean,
        voice: voiceId,
        mode: 'live',
        stream: true,
        turn_id: turnIdRef.current || undefined,
      });
      const buf = await res.audio_blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
      }
      return {
        base64: btoa(bin),
        contentType: res.content_type || 'audio/mpeg',
      };
    },
    [voiceId]
  );

  const resumeLiveCapture = useCallback(
    (delayMs = 0) => {
      clearResumeTimer();
      const resume = () => {
        resumeTimerRef.current = null;
        if (!openRef.current || modeRef.current !== 'live' || processingRef.current) return;
        const duplex = fullDuplexMicRef.current;
        if (duplex && duplex.isRunning) {
          duplex.enterCaptureMode(false);
          setPhase('listening');
        } else {
          void startListeningRef.current();
        }
      };
      if (delayMs > 0) {
        resumeTimerRef.current = window.setTimeout(resume, delayMs);
      } else {
        resume();
      }
    },
    [clearResumeTimer]
  );

  const processRecordedClip = useCallback(
    async (clip: RecordedAudioClip) => {
      if (processingRef.current || !openRef.current) return;
      processingRef.current = true;
      clearResumeTimer();

      // Immediately pause mic so iPhone speakerphone TTS can NEVER leak into VAD
      fullDuplexMicRef.current?.enterPausedMode();

      const myEpoch = ++turnEpochRef.current;
      const isStale = () => !openRef.current || turnEpochRef.current !== myEpoch;

      setLevel(0);
      setBands(new Array(12).fill(0.08));
      setPhase('transcribing');
      setErrorMsg(null);

      // Abort any lingering previous turn/speaker before starting a fresh one
      if (turnSignalRef.current) {
        turnSignalRef.current.aborted = true;
      }
      speakerRef.current?.interrupt();
      mobileAudioPlayer.stop();

      const signal: LiveVoiceTurnSignal = { aborted: false };
      turnSignalRef.current = signal;
      turnIdRef.current = null;

      try {
        const transcript = await transcribeClip(clip);
        if (isStale() || signal.aborted) return;

        if (!transcript) {
          setErrorMsg(c.noSpeech);
          processingRef.current = false;
          if (modeRef.current === 'live' && openRef.current && !signal.aborted) {
            resumeLiveCapture(350);
          } else {
            setPhase('idle');
          }
          return;
        }

        // Guard against residual speakerphone echo shortly after TTS finished
        if (
          Date.now() - lastSpokenEndedAtRef.current < 4_500 &&
          isLikelyAssistantEcho(transcript, lastSpokenReplyRef.current)
        ) {
          processingRef.current = false;
          if (modeRef.current === 'live' && openRef.current && !signal.aborted) {
            resumeLiveCapture(250);
          } else {
            setPhase('idle');
          }
          return;
        }

        setLastUserText(transcript);
        setLastReplyText('');
        setPhase('thinking');

        const chunker = new SentenceStreamChunker();
        const speaker = new StreamingVoiceSpeaker(
          {
            synthesize: synthesizeChunk,
            decode: (audio) =>
              speedRef.current === 1
                ? mobileAudioPlayer.decodeBase64(audio.base64)
                : Promise.resolve(null),
            play: async (audio) => {
              if (isStale() || signal.aborted) return;
              const rate = speedRef.current;
              mobileAudioPlayer.setPlaybackRate(rate);
              if (rate === 1 && audio.decoded) {
                await mobileAudioPlayer.playDecodedBuffer(audio.decoded);
              } else {
                await mobileAudioPlayer.playBase64(audio.base64, audio.contentType);
              }
            },
            stopPlayback: () => mobileAudioPlayer.stop(),
            onSpeakingStart: () => {
              if (!isStale() && !signal.aborted) {
                setPhase('speaking');
              }
            },
            onError: (ttsErr) => {
              if (!isStale() && !signal.aborted) {
                setErrorMsg(ttsErr.message);
              }
            },
          },
          2
        );
        speakerRef.current?.interrupt();
        speakerRef.current = speaker;

        let sawStreamDelta = false;
        const reply = await onSendVoiceMessage(transcript, {
          signal,
          onTurnId: (id) => {
            turnIdRef.current = id;
          },
          onDelta: (delta, accumulated) => {
            if (isStale() || signal.aborted) return;
            sawStreamDelta = true;
            setLastReplyText(accumulated);
            const ready = chunker.push(delta);
            for (const sentence of ready) {
              speaker.enqueue(sentence);
            }
          },
        });
        if (isStale() || signal.aborted) {
          speaker.interrupt();
          return;
        }

        const finalText = typeof reply === 'string' ? reply.trim() : '';
        if (finalText) {
          setLastReplyText(finalText);
          lastSpokenReplyRef.current = finalText;
          if (!sawStreamDelta) {
            for (const sentence of chunker.push(finalText)) {
              speaker.enqueue(sentence);
            }
          }
          for (const tail of chunker.flush()) {
            speaker.enqueue(tail);
          }
          await speaker.waitForIdle();
          lastSpokenEndedAtRef.current = Date.now();
        }

        if (isStale() || signal.aborted) return;
        processingRef.current = false;
        if (openRef.current && modeRef.current === 'live') {
          resumeLiveCapture(POST_SPEAK_CAPTURE_COOLDOWN_MS);
        } else {
          setPhase('idle');
        }
      } catch (err) {
        if (isStale() || signal.aborted) return;
        processingRef.current = false;
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setPhase('error');
      } finally {
        if (turnSignalRef.current === signal) {
          turnSignalRef.current = null;
        }
      }
    },
    [c.noSpeech, clearResumeTimer, onSendVoiceMessage, resumeLiveCapture, synthesizeChunk, transcribeClip]
  );

  const commitRecording = useCallback(async () => {
    if (processingRef.current) return;
    if (modeRef.current === 'live' && fullDuplexMicRef.current?.isRunning) {
      const clip = fullDuplexMicRef.current.commitNow();
      if (!clip) {
        setPhase('idle');
      }
      return;
    }
    if (!recorderRef.current) return;
    const rec = recorderRef.current;
    recorderRef.current = null;
    try {
      const clip = await rec.stop();
      await processRecordedClip(clip);
    } catch (err) {
      processingRef.current = false;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  }, [processRecordedClip]);

  const startListening = useCallback(async () => {
    if (!openRef.current) return;
    clearResumeTimer();
    // Unlock iOS AudioContext & persistent HTMLAudioElement synchronously on user tap
    mobileAudioPlayer.unlock();
    speakerRef.current?.interrupt();
    mobileAudioPlayer.stop();
    setErrorMsg(null);

    if (modeRef.current === 'live') {
      const existing = fullDuplexMicRef.current;
      if (existing && existing.isRunning) {
        existing.enterCaptureMode(false);
        setPhase('listening');
        return;
      }
      recorderRef.current?.cancel();
      recorderRef.current = null;

      try {
        const duplex = new FullDuplexLiveMic();
        fullDuplexMicRef.current = duplex;
        setPhase('listening');
        await duplex.start({
          callbacks: {
            onLevel: (rms) => {
              if (duplex.currentMode === 'capture') {
                setLevel(Math.min(1, rms * 8));
              }
            },
            onBands: (nextBands) => {
              if (duplex.currentMode === 'capture') {
                setBands(nextBands);
              }
            },
            onUtteranceReady: (clip) => {
              void processRecordedClip(clip);
            },
          },
        });
      } catch (err) {
        fullDuplexMicRef.current = null;
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setPhase('error');
      }
      return;
    }

    // Push-to-talk mode: single-shot MobileVoiceRecorder
    fullDuplexMicRef.current?.stop();
    fullDuplexMicRef.current = null;

    try {
      const rec = new MobileVoiceRecorder();
      recorderRef.current = rec;
      setPhase('listening');
      await rec.start({
        vadEnabled: false,
        callbacks: {
          onLevel: (rms) => setLevel(Math.min(1, rms * 8)),
          onBands: (nextBands) => setBands(nextBands),
        },
      });
    } catch (err) {
      recorderRef.current = null;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  }, [clearResumeTimer, processRecordedClip]);

  startListeningRef.current = startListening;

  const handleCycleSpeed = useCallback(() => {
    mobileAudioPlayer.unlock();
    setSpeed((prev) => {
      const next = nextVoiceSpeed(prev);
      saveVoiceSpeed(next);
      mobileAudioPlayer.setPlaybackRate(next);
      return next;
    });
  }, []);

  const handleOrbPress = useCallback(() => {
    mobileAudioPlayer.unlock();
    if (phase === 'speaking' || phase === 'thinking' || phase === 'transcribing') {
      // Instant tap barge-in: abort active SSE/TTS turn and immediately listen again
      turnEpochRef.current += 1;
      clearResumeTimer();
      if (turnSignalRef.current) {
        turnSignalRef.current.aborted = true;
        turnSignalRef.current = null;
      }
      speakerRef.current?.interrupt();
      speakerRef.current = null;
      mobileAudioPlayer.stop();
      processingRef.current = false;
      void startListening();
      return;
    }
    if (phase === 'listening') {
      void commitRecording();
      return;
    }
    if (phase === 'idle' || phase === 'error') {
      void startListening();
    }
  }, [clearResumeTimer, commitRecording, phase, startListening]);

  if (!open) return null;

  const statusLabel =
    phase === 'listening'
      ? mode === 'live'
        ? c.listeningLive
        : c.listeningPush
      : phase === 'transcribing'
      ? c.transcribing
      : phase === 'thinking'
      ? c.thinking
      : phase === 'speaking'
      ? c.speaking
      : c.idle;

  const orbScale =
    phase === 'listening'
      ? 1 + level * 0.24
      : phase === 'speaking'
      ? 1.08
      : 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={c.title}
      data-testid="mobile-voice-overlay"
      className="imp-voice-overlay"
    >
      {/* Minimalist Top Row: Mode Switcher + Speed Pill + Close */}
      <div className="imp-voice-header">
        <div className="inline-flex items-center rounded-full border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-0.5">
          <button
            type="button"
            data-testid="voice-mode-live"
            onClick={() => {
              mobileAudioPlayer.unlock();
              setMode('live');
              modeRef.current = 'live';
              if (phase === 'idle' || phase === 'error') {
                void startListening();
              }
            }}
            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors ${
              mode === 'live'
                ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                : 'text-[var(--imp-color-text-muted)]'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            <span>{c.liveMode}</span>
          </button>
          <button
            type="button"
            data-testid="voice-mode-push"
            onClick={() => {
              mobileAudioPlayer.unlock();
              setMode('push');
              modeRef.current = 'push';
              stopAll();
            }}
            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors ${
              mode === 'push'
                ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                : 'text-[var(--imp-color-text-muted)]'
            }`}
          >
            <Mic className="h-3.5 w-3.5" />
            <span>{c.pushMode}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCycleSpeed}
            aria-label={`${c.speedAria}: ${formatVoiceSpeed(speed)}`}
            title={c.speedAria}
            data-testid="voice-speed-btn"
            className="inline-flex min-h-[38px] min-w-[52px] items-center justify-center rounded-full border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] px-3 text-xs font-semibold tabular-nums text-[var(--imp-color-text)] transition-colors active:opacity-80"
          >
            {formatVoiceSpeed(speed)}
          </button>

          <button
            type="button"
            onClick={() => {
              stopAll();
              onClose();
            }}
            aria-label={c.close}
            data-testid="voice-overlay-close"
            className="imp-mobile-icon-btn"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Center Animated Voice Orb */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <button
          type="button"
          onClick={handleOrbPress}
          data-testid="voice-orb-btn"
          className={`imp-voice-orb ${
            phase === 'listening'
              ? 'imp-voice-orb--listening'
              : phase === 'speaking'
              ? 'imp-voice-orb--speaking'
              : phase === 'thinking' || phase === 'transcribing'
              ? 'imp-voice-orb--working'
              : ''
          }`}
          style={{ transform: `scale(${orbScale.toFixed(3)})` }}
        >
          <img
            src="/icons/webbee.png"
            alt="Webbee"
            className="h-20 w-20 rounded-full object-cover shadow-md"
          />
          <span className="imp-voice-orb-badge">
            {phase === 'listening' ? (
              <Square className="h-4 w-4 fill-current" />
            ) : phase === 'speaking' ? (
              <Volume2 className="h-4 w-4" />
            ) : phase === 'error' ? (
              <MicOff className="h-4 w-4" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </span>
        </button>

        {(phase === 'listening' || phase === 'speaking') && (
          <VoiceEqualizer
            bands={bands}
            mode={phase === 'listening' ? 'recording' : 'speaking'}
            variant="overlay"
            className="mt-6"
          />
        )}

        <p
          className={`${
            phase === 'listening' || phase === 'speaking' ? 'mt-4' : 'mt-8'
          } text-base font-medium text-[var(--imp-color-text)]`}
        >
          {statusLabel}
        </p>

        <p className="mt-1 text-xs text-[var(--imp-color-text-muted)]">
          {phase === 'speaking' || phase === 'thinking' || phase === 'transcribing'
            ? c.tapToInterrupt
            : phase === 'listening'
            ? c.tapToSend
            : c.tapToSpeak}
        </p>

        {errorMsg && (
          <div className="mt-4 max-w-xs rounded-xl border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-[var(--imp-color-danger)]">
            {errorMsg}
          </div>
        )}

        {/* Minimalist live transcript preview */}
        {(lastUserText || lastReplyText) && (
          <div className="mt-6 w-full max-w-sm space-y-2 text-left">
            {lastUserText && (
              <div className="rounded-2xl border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)]/80 px-3.5 py-2.5 text-xs">
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-[var(--imp-color-text-muted)]">
                  {c.you}
                </span>
                <p className="mt-0.5 line-clamp-2 text-[var(--imp-color-text)]">{lastUserText}</p>
              </div>
            )}
            {lastReplyText && (
              <div className="rounded-2xl border border-[var(--imp-color-primary)]/25 bg-[var(--imp-color-primary)]/10 px-3.5 py-2.5 text-xs">
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-[var(--imp-color-primary)]">
                  {c.webbee}
                </span>
                <p className="mt-0.5 line-clamp-3 text-[var(--imp-color-text)]">{lastReplyText}</p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom End Button */}
      <div className="imp-voice-footer">
        <button
          type="button"
          onClick={() => {
            stopAll();
            onClose();
          }}
          data-testid="voice-end-btn"
          className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-full bg-[var(--imp-color-danger)] px-7 text-sm font-semibold text-white shadow-sm transition-opacity active:opacity-85"
        >
          <PhoneOff className="h-4 w-4" />
          <span>{c.endCall}</span>
        </button>
      </div>
    </div>
  );
};
