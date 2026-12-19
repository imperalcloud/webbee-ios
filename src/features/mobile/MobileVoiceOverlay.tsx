import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Radio, Square, Volume2, X } from 'lucide-react';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { invokeCommand, isTauriEnvironment, listenEvent, type UnlistenFn } from '../../lib/bridge';
import { api } from '../../lib/api';
import {
  applyParsedTurnEvent,
  formatTurnPhaseLabel,
  parseTurnStreamEvent,
  type ActivityGroupEntry,
} from '../../lib/turnActivity';
import { GuideMessageBubble, TurnActivityBlock } from '../conversations/TurnActivityBlock';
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
import { VoiceEqualizer } from '@imperal/ui-kit/work';
import {
  SentenceStreamChunker,
  StreamingVoiceSpeaker,
  type LiveVoiceTurnHooks,
  type LiveVoiceTurnSignal,
  type SynthesizedAudioChunk,
} from './liveVoicePipeline';
import { LiveVoiceWsClient, type VoiceLiveTicketInfo } from './liveVoiceWs';

export type MobileVoicePhase =
  | 'idle'
  | 'connecting'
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
  /** Active conversation id synced with full-duplex WS `/v1/voice/live`. */
  conversationId?: string | null;
  onConversationIdChange?: (conversationId: string) => void;
}

const COPY: Record<
  ResolvedLocale,
  {
    title: string;
    liveMode: string;
    pushMode: string;
    speedAria: string;
    idle: string;
    connecting: string;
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
    youLive: string;
    guide: string;
    webbee: string;
    noSpeech: string;
    close: string;
    wsBadge: string;
  }
> = {
  en: {
    title: 'Live Conversation',
    liveMode: 'Live',
    pushMode: 'Tap',
    speedAria: 'Voice playback speed',
    idle: 'Tap to speak with Webbee',
    connecting: 'Connecting to Webbee…',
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
    youLive: 'You · live',
    guide: 'Guide',
    webbee: 'Webbee',
    noSpeech: 'Could not hear speech. Try again.',
    close: 'Close',
    wsBadge: 'HD Live',
  },
  ru: {
    title: 'Живой разговор',
    liveMode: 'Live',
    pushMode: 'Нажатие',
    speedAria: 'Скорость речи',
    idle: 'Нажмите, чтобы поговорить с Webbee',
    connecting: 'Подключаюсь к серверу…',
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
    youLive: 'Вы · в реальном времени',
    guide: 'Гид',
    webbee: 'Webbee',
    noSpeech: 'Речь не распознана. Попробуйте снова.',
    close: 'Закрыть',
    wsBadge: 'Live WS',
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
  conversationId,
  onConversationIdChange,
}) => {
  const c = COPY[locale] ?? COPY.en;
  const isRu = locale === 'ru';
  const [mode, setMode] = useState<MobileVoiceMode>('live');
  const [phase, setPhase] = useState<MobileVoicePhase>('idle');
  const [speed, setSpeed] = useState<VoicePlaybackSpeed>(() => loadSavedVoiceSpeed());
  const [level, setLevel] = useState(0);
  const [bands, setBands] = useState<number[]>(() => new Array(12).fill(0.08));
  const [livePartialUserText, setLivePartialUserText] = useState('');
  const [lastUserText, setLastUserText] = useState('');
  const [lastReplyText, setLastReplyText] = useState('');
  const [liveGuideText, setLiveGuideText] = useState('');
  const [liveTurnPhase, setLiveTurnPhase] = useState<string | null>(null);
  const [liveActivities, setLiveActivities] = useState<ActivityGroupEntry[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const recorderRef = useRef<MobileVoiceRecorder | null>(null);
  const fullDuplexMicRef = useRef<FullDuplexLiveMic | null>(null);
  const wsClientRef = useRef<LiveVoiceWsClient | null>(null);
  const wsAudioQueueRef = useRef<Promise<void>>(Promise.resolve());
  const wsTurnSeqRef = useRef<number>(0);
  const wsTurnTtsStartedRef = useRef<boolean>(false);
  const sseCleanupRef = useRef<(() => void) | null>(null);
  const spokenGuidesRef = useRef<Set<string>>(new Set());
  const speakerRef = useRef<StreamingVoiceSpeaker | null>(null);
  const guideSpeakerRef = useRef<StreamingVoiceSpeaker | null>(null);
  const turnSignalRef = useRef<LiveVoiceTurnSignal | null>(null);
  const turnIdRef = useRef<string | null>(null);
  const turnEpochRef = useRef(0);
  const resumeTimerRef = useRef<number | null>(null);
  const lastSpokenReplyRef = useRef('');
  const lastSpokenEndedAtRef = useRef(0);
  const speedRef = useRef<VoicePlaybackSpeed>(speed);
  const openRef = useRef(open);
  const modeRef = useRef<MobileVoiceMode>(mode);
  const conversationIdRef = useRef<string | null>(conversationId ?? null);
  const onConversationIdChangeRef = useRef(onConversationIdChange);
  const processingRef = useRef(false);

  openRef.current = open;
  modeRef.current = mode;
  speedRef.current = speed;
  conversationIdRef.current = conversationId ?? null;
  onConversationIdChangeRef.current = onConversationIdChange;

  useEffect(() => {
    mobileAudioPlayer.setPlaybackRate(speed);
  }, [speed]);

  const clearResumeTimer = useCallback(() => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
  }, []);

  const stopParallelSse = useCallback(() => {
    const cleanup = sseCleanupRef.current;
    sseCleanupRef.current = null;
    if (cleanup) {
      try {
        cleanup();
      } catch {
        // ignore cleanup errors
      }
    }
  }, []);

  const endLiveActivity = useCallback(() => {
    if (!isTauriEnvironment()) return;
    void invokeCommand('end_live_activity').catch(() => {});
  }, []);

  const stopAll = useCallback(() => {
    turnEpochRef.current += 1;
    clearResumeTimer();
    stopParallelSse();
    processingRef.current = false;
    wsTurnTtsStartedRef.current = false;
    spokenGuidesRef.current.clear();
    if (turnSignalRef.current) {
      turnSignalRef.current.aborted = true;
      turnSignalRef.current = null;
    }
    wsClientRef.current?.close();
    wsClientRef.current = null;
    setWsConnected(false);
    fullDuplexMicRef.current?.stop();
    fullDuplexMicRef.current = null;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    guideSpeakerRef.current?.interrupt();
    guideSpeakerRef.current = null;
    speakerRef.current?.interrupt();
    speakerRef.current = null;
    mobileAudioPlayer.stop();
    mobileAudioPlayer.endNativeVoiceSession();
    setLevel(0);
    setBands(new Array(12).fill(0.08));
    setLivePartialUserText('');
    setLiveTurnPhase(null);
    setPhase('idle');
    endLiveActivity();
  }, [clearResumeTimer, endLiveActivity, stopParallelSse]);

  // Sync Live Conversation state (including Guide commentary & action phase) to iOS Dynamic Island
  useEffect(() => {
    if (!open || !isTauriEnvironment()) return;
    const activePhaseSubtitle =
      phase === 'thinking' && liveTurnPhase
        ? formatTurnPhaseLabel(liveTurnPhase, isRu)
        : undefined;
    const subtitleMap: Record<MobileVoicePhase, string> = {
      idle: c.idle,
      connecting: c.connecting,
      listening: mode === 'live' ? c.listeningLive : c.listeningPush,
      transcribing: c.transcribing,
      thinking: activePhaseSubtitle || c.thinking,
      speaking: c.speaking,
      error: errorMsg || c.noSpeech,
    };
    const transcriptPreview = (livePartialUserText || lastUserText || '').slice(0, 180);
    const replyPreview = (lastReplyText || liveGuideText || '').slice(0, 180);
    void invokeCommand('update_live_activity', {
      phase,
      mode,
      subtitle: (subtitleMap[phase] || c.title).slice(0, 120),
      transcript: transcriptPreview,
      reply: replyPreview,
    }).catch(() => {});
  }, [
    c.idle,
    c.connecting,
    c.listeningLive,
    c.listeningPush,
    c.noSpeech,
    c.speaking,
    c.thinking,
    c.title,
    c.transcribing,
    errorMsg,
    isRu,
    lastReplyText,
    lastUserText,
    liveGuideText,
    livePartialUserText,
    liveTurnPhase,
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
    mobileAudioPlayer.startNativeVoiceSession();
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

  const fetchLiveVoiceTicket = useCallback(async (): Promise<VoiceLiveTicketInfo> => {
    if (isTauriEnvironment()) {
      return await invokeCommand<VoiceLiveTicketInfo>('voice_live_ticket');
    }
    return await api.createVoiceLiveTicket();
  }, []);

  const speakGuideLine = useCallback(
    (guideText: string, myEpoch: number) => {
      const clean = sanitizeSpeakText(guideText, 420);
      if (!clean) return;
      if (spokenGuidesRef.current.has(clean)) return;
      spokenGuidesRef.current.add(clean);
      // Never talk over the main assistant reply once main TTS has started
      if (wsTurnTtsStartedRef.current || speakerRef.current?.hasSpoken) return;
      if (!openRef.current || turnEpochRef.current !== myEpoch) return;

      if (!guideSpeakerRef.current) {
        guideSpeakerRef.current = new StreamingVoiceSpeaker(
          {
            synthesize: synthesizeChunk,
            decode: (audio) =>
              speedRef.current === 1
                ? mobileAudioPlayer.decodeBase64(audio.base64)
                : Promise.resolve(null),
            play: async (audio) => {
              if (
                !openRef.current ||
                turnEpochRef.current !== myEpoch ||
                wsTurnTtsStartedRef.current ||
                speakerRef.current?.hasSpoken
              ) {
                return;
              }
              const rate = speedRef.current;
              mobileAudioPlayer.setPlaybackRate(rate);
              await mobileAudioPlayer.playChunk(audio);
            },
            stopPlayback: () => {
              if (!wsTurnTtsStartedRef.current && !speakerRef.current?.hasSpoken) {
                mobileAudioPlayer.stop();
              }
            },
          },
          1
        );
      }
      guideSpeakerRef.current.enqueue(clean);
    },
    [synthesizeChunk]
  );

  const handleLiveActivityEvent = useCallback(
    (
      eventName: string,
      data: Record<string, unknown>,
      myEpoch: number,
      options?: { speakGuide?: boolean }
    ) => {
      if (!openRef.current || turnEpochRef.current !== myEpoch) return;
      const parsed = parseTurnStreamEvent(eventName, data);
      if (parsed.phase) {
        setLiveTurnPhase(parsed.phase);
      }
      let newlyAddedGuide: string | undefined;
      setLiveActivities((prev) => {
        const applied = applyParsedTurnEvent(prev, parsed);
        newlyAddedGuide = applied.newGuideText;
        return applied.next;
      });
      const guideText = newlyAddedGuide || parsed.guideText;
      if (guideText) {
        setLiveGuideText(guideText);
        // When full-duplex WS /v1/voice/live is active, the gateway already speaks Guide
        // opening/going beats over WS binary TTS — never fire duplicate client /v1/voice/speak.
        if (options?.speakGuide !== false) {
          speakGuideLine(guideText, myEpoch);
        }
      }
    },
    [speakGuideLine]
  );

  const attachParallelTurnSse = useCallback(
    (assistantMessageId: string, myEpoch: number) => {
      stopParallelSse();
      if (!assistantMessageId) return;

      if (isTauriEnvironment()) {
        let disposed = false;
        let unlisten: UnlistenFn | null = null;
        sseCleanupRef.current = () => {
          disposed = true;
          if (unlisten) {
            unlisten();
            unlisten = null;
          }
          void invokeCommand('chat_stop_turn_stream', {
            assistant_message_id: assistantMessageId,
          }).catch(() => {});
        };

        void (async () => {
          try {
            const off = await listenEvent<{
              assistant_message_id?: string;
              event?: string;
              data?: Record<string, unknown>;
            }>('chat_stream_event', (payload) => {
              if (disposed || !payload) return;
              if (payload.assistant_message_id && payload.assistant_message_id !== assistantMessageId) {
                return;
              }
              const evName = String(payload.event || '').toLowerCase();
              const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<
                string,
                unknown
              >;
              if (evName === 'done' || evName === 'error') {
                stopParallelSse();
                return;
              }
              // UI-only in WS mode: WS /v1/voice/live already streams Guide TTS audio.
              handleLiveActivityEvent(evName, data, myEpoch, { speakGuide: false });
            });
            if (disposed) {
              off();
              return;
            }
            unlisten = off;
            await invokeCommand('chat_start_turn_stream', {
              assistant_message_id: assistantMessageId,
              after: '0-0',
            });
          } catch {
            // Parallel Guide SSE is additive; never disrupt primary WS voice turn
          }
        })();
        return;
      }

      const controller = new AbortController();
      sseCleanupRef.current = () => controller.abort();
      void api
        .streamChatTurn(assistantMessageId, {
          after: '0-0',
          signal: controller.signal,
          onEvent: (evt) => {
            if (controller.signal.aborted) return;
            const evName = String(evt.event || '').toLowerCase();
            if (evName === 'done' || evName === 'error') {
              controller.abort();
              return;
            }
            // UI-only in WS mode: WS /v1/voice/live already streams Guide TTS audio.
            handleLiveActivityEvent(evName, evt.data || {}, myEpoch, { speakGuide: false });
          },
        })
        .catch(() => {
          // Best-effort parallel SSE for Guide & steps
        });
    },
    [handleLiveActivityEvent, stopParallelSse]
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
        setLivePartialUserText('');
        setLastReplyText('');
        setLiveGuideText('');
        setLiveTurnPhase('guide');
        setLiveActivities([]);
        spokenGuidesRef.current.clear();
        wsTurnTtsStartedRef.current = false;
        guideSpeakerRef.current?.interrupt();
        guideSpeakerRef.current = null;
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
              await mobileAudioPlayer.playChunk(audio);
            },
            stopPlayback: () => mobileAudioPlayer.stop(),
            onSpeakingStart: () => {
              if (!isStale() && !signal.aborted) {
                guideSpeakerRef.current?.interrupt();
                guideSpeakerRef.current = null;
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
          onPhase: (p) => {
            if (!isStale() && !signal.aborted) {
              setLiveTurnPhase(p);
            }
          },
          onGuide: (guideText, guidePhase) => {
            if (isStale() || signal.aborted) return;
            handleLiveActivityEvent(
              'guide',
              { text: guideText, phase: guidePhase || 'guide' },
              myEpoch
            );
          },
          onSay: (sayText) => {
            if (isStale() || signal.aborted) return;
            const clean = sayText.trim();
            if (!clean || spokenGuidesRef.current.has(clean)) return;
            spokenGuidesRef.current.add(clean);
            setLiveGuideText(clean);
            speaker.enqueue(clean);
          },
          onActivityEvent: (evtName, data) => {
            if (isStale() || signal.aborted) return;
            handleLiveActivityEvent(evtName, data, myEpoch);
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

  const ensureLiveWsConnected = useCallback(
    async (myEpoch: number): Promise<LiveVoiceWsClient | null> => {
      const existing = wsClientRef.current;
      if (existing && existing.isConnected) {
        return existing;
      }

      const client = new LiveVoiceWsClient();
      wsClientRef.current = client;
      try {
        await client.connect({
          fetchTicket: fetchLiveVoiceTicket,
          conversationId: conversationIdRef.current,
          voice: voiceId,
          surface: 'ios-phone',
          connectTimeoutMs: 5_000,
          callbacks: {
            onReady: (evt) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              setWsConnected(true);
              if (evt.conversationId) {
                conversationIdRef.current = evt.conversationId;
                onConversationIdChangeRef.current?.(evt.conversationId);
              }
            },
            onSttPartial: (text) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              setLivePartialUserText(text);
            },
            onSttFinal: (text) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              setLivePartialUserText('');
              if (text) {
                setLastUserText(text);
                setPhase('thinking');
              } else {
                processingRef.current = false;
                if (modeRef.current === 'live') {
                  resumeLiveCapture(220);
                } else {
                  setPhase('idle');
                }
              }
            },
            onTurnStart: (evt) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              const activeEpoch = turnEpochRef.current;
              wsTurnSeqRef.current = evt.turnSeq;
              wsTurnTtsStartedRef.current = false;
              wsAudioQueueRef.current = Promise.resolve();
              turnIdRef.current = evt.assistantMessageId || null;
              spokenGuidesRef.current.clear();
              guideSpeakerRef.current?.interrupt();
              guideSpeakerRef.current = null;
              setLastReplyText('');
              setLiveGuideText('');
              setLiveActivities([]);
              setLiveTurnPhase(evt.phase || 'guide');
              setPhase('thinking');
              if (evt.conversationId) {
                conversationIdRef.current = evt.conversationId;
                onConversationIdChangeRef.current?.(evt.conversationId);
              }
              if (evt.assistantMessageId) {
                attachParallelTurnSse(evt.assistantMessageId, activeEpoch);
              }
            },
            onPhase: (p, turnSeq) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              if (turnSeq && wsTurnSeqRef.current && turnSeq !== wsTurnSeqRef.current) return;
              setLiveTurnPhase(p);
              if (p === 'speaking') {
                setPhase('speaking');
              }
            },
            onSay: (sayText, turnSeq) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              if (turnSeq && wsTurnSeqRef.current && turnSeq !== wsTurnSeqRef.current) return;
              if (sayText.trim()) {
                setLiveGuideText(sayText.trim());
              }
            },
            onTextDelta: (delta, turnSeq) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              if (turnSeq && wsTurnSeqRef.current && turnSeq !== wsTurnSeqRef.current) return;
              setLastReplyText((prev) => prev + delta);
            },
            onTtsStart: (evt) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              if (evt.turnSeq && wsTurnSeqRef.current && evt.turnSeq !== wsTurnSeqRef.current) return;
              const isFirstTtsOfTurn = !wsTurnTtsStartedRef.current;
              wsTurnTtsStartedRef.current = true;
              if (isFirstTtsOfTurn) {
                guideSpeakerRef.current?.interrupt();
                guideSpeakerRef.current = null;
                mobileAudioPlayer.stop();
              }
              setPhase('speaking');
            },
            onAudioFrame: (frame) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              if (frame.turnSeq && wsTurnSeqRef.current && frame.turnSeq !== wsTurnSeqRef.current) {
                return;
              }
              wsTurnTtsStartedRef.current = true;
              const payloadCopy = new Uint8Array(frame.payload.byteLength);
              payloadCopy.set(frame.payload);
              const codec = frame.codec.toLowerCase();
              const sr = frame.sampleRate || 24_000;
              const expectedTurnSeq = frame.turnSeq;

              wsAudioQueueRef.current = wsAudioQueueRef.current.then(async () => {
                if (
                  !openRef.current ||
                  wsClientRef.current !== client ||
                  (expectedTurnSeq && wsTurnSeqRef.current !== expectedTurnSeq)
                ) {
                  return;
                }
                mobileAudioPlayer.setPlaybackRate(speedRef.current);
                if (codec.includes('pcm')) {
                  await mobileAudioPlayer.playPcm16Chunk(payloadCopy, sr);
                } else {
                  let bin = '';
                  const chunk = 0x8000;
                  for (let i = 0; i < payloadCopy.length; i += chunk) {
                    bin += String.fromCharCode(...payloadCopy.subarray(i, i + chunk));
                  }
                  const b64 = btoa(bin);
                  const decoded =
                    speedRef.current === 1 ? await mobileAudioPlayer.decodeBase64(b64) : null;
                  if (
                    !openRef.current ||
                    wsClientRef.current !== client ||
                    (expectedTurnSeq && wsTurnSeqRef.current !== expectedTurnSeq)
                  ) {
                    return;
                  }
                  await mobileAudioPlayer.playChunk({
                    base64: b64,
                    contentType: 'audio/mpeg',
                    decoded,
                  });
                }
              });
            },
            onTurnDone: (evt) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              if (evt.turnSeq && wsTurnSeqRef.current && evt.turnSeq !== wsTurnSeqRef.current) {
                return;
              }
              stopParallelSse();
              if (evt.finalText && !evt.cancelled) {
                setLastReplyText(evt.finalText);
                lastSpokenReplyRef.current = evt.finalText;
              }
              const expectedTurnSeq = evt.turnSeq;
              void wsAudioQueueRef.current
                .then(() => mobileAudioPlayer.waitForScheduledIdle())
                .then(() => {
                  if (
                    !openRef.current ||
                    wsClientRef.current !== client ||
                    (expectedTurnSeq && wsTurnSeqRef.current !== expectedTurnSeq)
                  ) {
                    return;
                  }
                  wsTurnTtsStartedRef.current = false;
                  processingRef.current = false;
                  if (evt.cancelled) {
                    return;
                  }
                  lastSpokenEndedAtRef.current = Date.now();
                  if (evt.error) {
                    setErrorMsg(evt.error);
                    setPhase('error');
                    return;
                  }
                  if (modeRef.current === 'live') {
                    resumeLiveCapture(POST_SPEAK_CAPTURE_COOLDOWN_MS);
                  } else {
                    setPhase('idle');
                  }
                });
            },
            onError: (_code, message) => {
              if (!openRef.current || wsClientRef.current !== client) return;
              if (processingRef.current) {
                stopParallelSse();
                processingRef.current = false;
                setErrorMsg(message);
                setPhase('error');
              }
            },
            onClose: () => {
              if (wsClientRef.current === client) {
                wsClientRef.current = null;
                setWsConnected(false);
                if (openRef.current && modeRef.current === 'live') {
                  stopParallelSse();
                  if (processingRef.current) {
                    processingRef.current = false;
                    wsTurnTtsStartedRef.current = false;
                  }
                  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
                    resumeLiveCapture(320);
                  }
                }
              }
            },
          },
        });
        if (!openRef.current || turnEpochRef.current !== myEpoch) {
          client.close();
          if (wsClientRef.current === client) wsClientRef.current = null;
          setWsConnected(false);
          return null;
        }
        return client;
      } catch {
        client.close();
        if (wsClientRef.current === client) {
          wsClientRef.current = null;
        }
        setWsConnected(false);
        return null;
      }
    },
    [attachParallelTurnSse, fetchLiveVoiceTicket, resumeLiveCapture, stopParallelSse, voiceId]
  );

  const commitRecording = useCallback(async () => {
    if (processingRef.current) return;
    if (modeRef.current === 'live' && fullDuplexMicRef.current?.isRunning) {
      const clip = fullDuplexMicRef.current.commitNow();
      if (!clip && !wsClientRef.current?.isConnected) {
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
    guideSpeakerRef.current?.interrupt();
    guideSpeakerRef.current = null;
    speakerRef.current?.interrupt();
    mobileAudioPlayer.stop();
    setErrorMsg(null);
    setLivePartialUserText('');

    if (modeRef.current === 'live') {
      const myEpoch = turnEpochRef.current;
      mobileAudioPlayer.startNativeVoiceSession();
      // Establish full-duplex WS `/v1/voice/live` BEFORE opening the mic so the user sees an
      // explicit "Connecting..." phase and never speaks into an unconnected socket.
      if (!wsClientRef.current?.isConnected) {
        setPhase('connecting');
        await ensureLiveWsConnected(myEpoch);
        if (!openRef.current || turnEpochRef.current !== myEpoch || modeRef.current !== 'live') {
          return;
        }
      }

      const existing = fullDuplexMicRef.current;
      if (existing && existing.isRunning) {
        const alive = await existing.resumeAudioIfSuspended();
        if (alive) {
          existing.enterCaptureMode(false);
          setPhase('listening');
          return;
        }
        existing.stop();
        fullDuplexMicRef.current = null;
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
            onPcm16Frame: (pcm16) => {
              if (wsClientRef.current?.isConnected) {
                wsClientRef.current.sendPcm16(pcm16);
              }
            },
            onUtteranceEnd: () => {
              if (wsClientRef.current?.isConnected && !processingRef.current) {
                processingRef.current = true;
                setPhase('transcribing');
                wsClientRef.current.sendUtteranceEnd();
              }
            },
            onUtteranceReady: (clip) => {
              // If full-duplex WS already took the utterance, skip HTTP fallback;
              // otherwise process seamlessly via HTTP STT + SSE with zero lost words.
              if (wsClientRef.current?.isConnected || processingRef.current) return;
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
    wsClientRef.current?.close();
    wsClientRef.current = null;
    setWsConnected(false);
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
  }, [clearResumeTimer, ensureLiveWsConnected, processRecordedClip]);

  startListeningRef.current = startListening;

  // Seamlessly recover audio context, microphone capture and WS after returning from Dynamic Island / background
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const handleResumeForeground = () => {
      if (document.visibilityState === 'hidden' || !openRef.current) return;
      mobileAudioPlayer.unlock();
      if (modeRef.current !== 'live') return;

      const myEpoch = turnEpochRef.current;
      const wsDisconnected = !wsClientRef.current?.isConnected;
      if (wsDisconnected && processingRef.current) {
        // Turn dropped while suspended in background — clear stale lock so mic & WS recover cleanly
        processingRef.current = false;
        wsTurnTtsStartedRef.current = false;
        stopParallelSse();
      }
      if (wsDisconnected) {
        void startListeningRef.current();
        return;
      }

      const duplex = fullDuplexMicRef.current;
      if (duplex && duplex.isRunning) {
        void duplex.resumeAudioIfSuspended().then((alive) => {
          if (!openRef.current || turnEpochRef.current !== myEpoch) return;
          if (!alive && !processingRef.current) {
            fullDuplexMicRef.current?.stop();
            fullDuplexMicRef.current = null;
            void startListeningRef.current();
          } else if (alive && !processingRef.current && duplex.currentMode !== 'capture') {
            duplex.enterCaptureMode(false);
            setPhase('listening');
          }
        });
      } else if (!processingRef.current) {
        void startListeningRef.current();
      }
    };

    document.addEventListener('visibilitychange', handleResumeForeground);
    window.addEventListener('pageshow', handleResumeForeground);
    window.addEventListener('focus', handleResumeForeground);
    return () => {
      document.removeEventListener('visibilitychange', handleResumeForeground);
      window.removeEventListener('pageshow', handleResumeForeground);
      window.removeEventListener('focus', handleResumeForeground);
    };
  }, [open, stopParallelSse]);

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
    if (
      phase === 'connecting' ||
      phase === 'speaking' ||
      phase === 'thinking' ||
      phase === 'transcribing'
    ) {
      // Instant tap barge-in: abort active WS/SSE/TTS turn + Guide speech and listen immediately
      turnEpochRef.current += 1;
      wsTurnSeqRef.current += 1;
      wsTurnTtsStartedRef.current = false;
      clearResumeTimer();
      stopParallelSse();
      if (turnSignalRef.current) {
        turnSignalRef.current.aborted = true;
        turnSignalRef.current = null;
      }
      wsClientRef.current?.sendBargeIn();
      guideSpeakerRef.current?.interrupt();
      guideSpeakerRef.current = null;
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
  }, [clearResumeTimer, commitRecording, phase, startListening, stopParallelSse]);

  if (!open) return null;

  const activeThinkingLabel =
    phase === 'thinking' && liveTurnPhase
      ? formatTurnPhaseLabel(liveTurnPhase, isRu)
      : c.thinking;

    const statusLabel =
    phase === 'connecting'
      ? c.connecting
      : phase === 'listening'
      ? mode === 'live'
        ? c.listeningLive
        : c.listeningPush
      : phase === 'transcribing'
      ? c.transcribing
      : phase === 'thinking'
      ? activeThinkingLabel
      : phase === 'speaking'
      ? c.speaking
      : c.idle;

  const displayedUserText = livePartialUserText || lastUserText;
  const hasLiveActivity = liveActivities.length > 0 || Boolean(liveGuideText);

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
      {/* Minimalist Top Row: Mode Switcher + Live WS indicator + Speed Pill + Close */}
      <div className="imp-voice-header">
        <div className="flex items-center gap-1.5">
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
          {mode === 'live' && wsConnected && (
            <span
              data-testid="voice-ws-badge"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--imp-color-success)]/35 bg-[var(--imp-color-success)]/12 px-2 py-0.5 text-[10px] font-semibold text-[var(--imp-color-success)]"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--imp-color-success)] animate-pulse" />
              {c.wsBadge}
            </span>
          )}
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

      {/* Center Animated Voice Orb + Scrollable Live Transcript, Guide & Action Timeline */}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-5 py-3 text-center">
        <button
          type="button"
          onClick={handleOrbPress}
          data-testid="voice-orb-btn"
          className={`imp-voice-orb shrink-0 ${
            phase === 'listening'
              ? 'imp-voice-orb--listening'
              : phase === 'speaking'
              ? 'imp-voice-orb--speaking'
              : phase === 'connecting' || phase === 'thinking' || phase === 'transcribing'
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
            className="mt-5 shrink-0"
          />
        )}

        <p
          data-testid="voice-status-label"
          className={`${
            phase === 'listening' || phase === 'speaking' ? 'mt-3' : 'mt-6'
          } text-base font-medium text-[var(--imp-color-text)]`}
        >
          {statusLabel}
        </p>

        <p className="mt-1 text-xs text-[var(--imp-color-text-muted)]">
          {phase === 'connecting'
            ? c.connecting
            : phase === 'speaking' || phase === 'thinking' || phase === 'transcribing'
            ? c.tapToInterrupt
            : phase === 'listening'
            ? c.tapToSend
            : c.tapToSpeak}
        </p>

        {errorMsg && (
          <div className="mt-3 max-w-xs rounded-xl border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-[var(--imp-color-danger)]">
            {errorMsg}
          </div>
        )}

        {/* Live Transcript + Guide Commentary + Action Steps + Streaming Reply */}
        {(displayedUserText || hasLiveActivity || lastReplyText) && (
          <div className="mt-4 w-full max-w-sm space-y-2 text-left">
            {displayedUserText && (
              <div
                data-testid="voice-user-transcript"
                className="rounded-2xl border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)]/80 px-3.5 py-2.5 text-xs"
              >
                <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--imp-color-text-muted)]">
                  {livePartialUserText && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--imp-color-primary)] animate-pulse" />
                  )}
                  <span>{livePartialUserText ? c.youLive : c.you}</span>
                </span>
                <p className="mt-0.5 line-clamp-2 text-[var(--imp-color-text)]">
                  {displayedUserText}
                </p>
              </div>
            )}

            {hasLiveActivity && (() => {
              const voiceGuideEntries = liveActivities.filter(
                (e) => e.kind === 'guide' && e.text?.trim()
              );
              const voiceStepEntries = liveActivities.filter((e) => e.kind !== 'guide');
              const latestVoiceGuide =
                voiceGuideEntries[voiceGuideEntries.length - 1]?.text || liveGuideText;
              const latestVoiceGuidePhase =
                voiceGuideEntries[voiceGuideEntries.length - 1]?.phase ||
                voiceGuideEntries[voiceGuideEntries.length - 1]?.guideKind ||
                liveTurnPhase;
              return (
                <div data-testid="voice-live-guide-block" className="flex flex-col gap-2">
                  {latestVoiceGuide && (
                    <GuideMessageBubble
                      text={latestVoiceGuide}
                      isRu={isRu}
                      phase={latestVoiceGuidePhase}
                      live={phase === 'thinking'}
                    />
                  )}
                  {voiceStepEntries.length > 0 && (
                    <TurnActivityBlock
                      entries={voiceStepEntries}
                      isRu={isRu}
                      live={phase === 'thinking'}
                      phase={liveTurnPhase}
                      defaultOpen={phase === 'thinking'}
                    />
                  )}
                </div>
              );
            })()}

            {lastReplyText && (
              <div
                data-testid="voice-reply-preview"
                className="rounded-2xl border border-[var(--imp-color-primary)]/25 bg-[var(--imp-color-primary)]/10 px-3.5 py-2.5 text-xs"
              >
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-[var(--imp-color-primary)]">
                  {c.webbee}
                </span>
                <p className="mt-0.5 line-clamp-4 text-[var(--imp-color-text)]">{lastReplyText}</p>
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
