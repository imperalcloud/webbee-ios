import { useCallback, useEffect, useRef, useState } from 'react';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import {
  CLIENT_KV_CHANGED_EVENT,
  CLIENT_KV_HYDRATED_EVENT,
  getClientKvString,
  setClientKvString,
} from '../lib/clientKv';
import { api } from '../lib/api';
import {
  MobileVoiceRecorder,
  mobileAudioPlayer,
  isValidRecordedClip,
  loadSavedVoiceSpeed,
  normalizeVoiceSpeed,
  VOICE_SPEED_STORAGE_KEY,
  type VoicePlaybackSpeed,
} from '../features/mobile/mobileVoice';

export type ComposerSendShortcut = 'enter' | 'mod_enter';

const SEND_SHORTCUT_KEY = 'webbee_composer_send_shortcut';
const VOICE_AUTOSEND_KEY = 'webbee_voice_autosend';

export function loadComposerSendShortcut(): ComposerSendShortcut {
  return getClientKvString(SEND_SHORTCUT_KEY) === 'mod_enter' ? 'mod_enter' : 'enter';
}

export function saveComposerSendShortcut(mode: ComposerSendShortcut): void {
  setClientKvString(SEND_SHORTCUT_KEY, mode);
}

export function loadVoiceAutoSendPref(): boolean {
  return getClientKvString(VOICE_AUTOSEND_KEY) === '1';
}

export function saveVoiceAutoSendPref(next: boolean): void {
  setClientKvString(VOICE_AUTOSEND_KEY, next ? '1' : '0');
}

export interface UseVoiceDictationOptions {
  isRu: boolean;
  /** Called when speech is recognized and user chose auto-send (or tapped Send while recording). */
  onAutoSend: (text: string) => void | Promise<void>;
  /** Called when speech is recognized and should be inserted into the prompt input. */
  onInsertText: (text: string) => void;
  /** Optional error callback. */
  onError?: (message: string) => void;
}

export interface UseVoiceDictationResult {
  recording: boolean;
  transcribing: boolean;
  elapsedSec: number;
  bands: number[];
  autoSend: boolean;
  sendShortcut: ComposerSendShortcut;
  ttsSpeed: VoicePlaybackSpeed;
  toggleRecord: () => Promise<void>;
  finishAndSend: () => Promise<void>;
  cancelRecord: () => void;
  toggleAutoSend: () => void;
  setSendShortcut: (mode: ComposerSendShortcut) => void;
  setTtsSpeed: (speed: VoicePlaybackSpeed) => void;
}

const IDLE_BANDS = new Array<number>(14).fill(0.08);

/**
 * Shared Telegram-grade voice dictation & composer preference controller.
 * Keeps WebAudio recording, live timer, spectrum bands, STT transcription,
 * Enter vs Cmd/Ctrl+Enter preference, and TTS speed synchronized 1-to-1 with Desktop.
 */
export function useVoiceDictation({
  isRu,
  onAutoSend,
  onInsertText,
  onError,
}: UseVoiceDictationOptions): UseVoiceDictationResult {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [bands, setBands] = useState<number[]>(IDLE_BANDS);
  const [autoSend, setAutoSend] = useState<boolean>(() => loadVoiceAutoSendPref());
  const [sendShortcut, setSendShortcutState] = useState<ComposerSendShortcut>(() =>
    loadComposerSendShortcut()
  );
  const [ttsSpeed, setTtsSpeedState] = useState<VoicePlaybackSpeed>(() => loadSavedVoiceSpeed());

  const recorderRef = useRef<MobileVoiceRecorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoSendRef = useRef(autoSend);
  autoSendRef.current = autoSend;

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSpeedChanged = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      setTtsSpeedState(normalizeVoiceSpeed(detail ?? loadSavedVoiceSpeed()));
    };
    const onKvHydrated = () => {
      setTtsSpeedState(loadSavedVoiceSpeed());
      setSendShortcutState(loadComposerSendShortcut());
      setAutoSend(loadVoiceAutoSendPref());
    };
    const onKvChanged = (e: Event) => {
      const key = (e as CustomEvent<{ key?: string }>).detail?.key;
      if (key === VOICE_SPEED_STORAGE_KEY) {
        setTtsSpeedState(loadSavedVoiceSpeed());
      } else if (key === SEND_SHORTCUT_KEY) {
        setSendShortcutState(loadComposerSendShortcut());
      } else if (key === VOICE_AUTOSEND_KEY) {
        setAutoSend(loadVoiceAutoSendPref());
      }
    };
    window.addEventListener('webbee-voice-speed-changed', onSpeedChanged);
    window.addEventListener(CLIENT_KV_HYDRATED_EVENT, onKvHydrated);
    window.addEventListener(CLIENT_KV_CHANGED_EVENT, onKvChanged);
    return () => {
      window.removeEventListener('webbee-voice-speed-changed', onSpeedChanged);
      window.removeEventListener(CLIENT_KV_HYDRATED_EVENT, onKvHydrated);
      window.removeEventListener(CLIENT_KV_CHANGED_EVENT, onKvChanged);
    };
  }, []);

  useEffect(() => {
    return () => {
      stopTimer();
      recorderRef.current?.cancel();
      recorderRef.current = null;
    };
  }, [stopTimer]);

  const setSendShortcut = useCallback((mode: ComposerSendShortcut) => {
    setSendShortcutState(mode);
    saveComposerSendShortcut(mode);
  }, []);

  const setTtsSpeed = useCallback((speed: VoicePlaybackSpeed) => {
    const applied = mobileAudioPlayer.setPlaybackRate(speed);
    setTtsSpeedState(applied);
  }, []);

  const toggleAutoSend = useCallback(() => {
    setAutoSend((prev) => {
      const next = !prev;
      saveVoiceAutoSendPref(next);
      return next;
    });
  }, []);

  const cancelRecord = useCallback(() => {
    stopTimer();
    const rec = recorderRef.current;
    recorderRef.current = null;
    rec?.cancel();
    setRecording(false);
    setElapsedSec(0);
    setBands(IDLE_BANDS);
    if (isTauriEnvironment()) {
      void invokeCommand('end_live_activity').catch(() => {});
    }
  }, [stopTimer]);

  const stopAndTranscribe = useCallback(
    async (forceAutoSend: boolean) => {
      const rec = recorderRef.current;
      if (!rec) return;
      recorderRef.current = null;
      stopTimer();
      setRecording(false);
      setElapsedSec(0);
      setBands(IDLE_BANDS);
      setTranscribing(true);

      if (isTauriEnvironment()) {
        void invokeCommand('update_live_activity', {
          phase: 'transcribing',
          mode: 'push',
          subtitle: isRu ? 'Распознаю речь…' : 'Transcribing speech…',
          transcript: '',
          reply: '',
        }).catch(() => {});
      }

      try {
        const clip = await rec.stop();
        if (!isValidRecordedClip(clip)) {
          onError?.(
            isRu
              ? 'Запись слишком короткая или тихая — попробуйте ещё раз'
              : 'Recording too short or quiet — please try again'
          );
          return;
        }
        let text = '';
        if (isTauriEnvironment()) {
          const res = await invokeCommand<{ text?: string }>('voice_transcribe_audio', {
            audio_base64: clip.base64,
            filename: clip.filename,
            mime_type: clip.mimeType,
          });
          text = (res?.text || '').trim();
        } else {
          const binary = atob(clip.base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
          }
          const blob = new Blob([bytes], { type: clip.mimeType || 'audio/mp4' });
          const res = await api.transcribeAudio(blob, clip.filename);
          text = (res?.text || res?.transcript || '').trim();
        }
        if (!text) {
          onError?.(
            isRu
              ? 'Речь не распознана — попробуйте говорить чуть ближе к микрофону'
              : 'No speech detected — please try speaking a bit closer'
          );
          return;
        }
        if (forceAutoSend || autoSendRef.current) {
          await onAutoSend(text);
        } else {
          onInsertText(text);
        }
      } catch (err) {
        onError?.(err instanceof Error ? err.message : String(err));
      } finally {
        setTranscribing(false);
        if (isTauriEnvironment()) {
          void invokeCommand('end_live_activity').catch(() => {});
        }
      }
    },
    [isRu, onAutoSend, onError, onInsertText, stopTimer]
  );

  const toggleRecord = useCallback(async () => {
    if (recording) {
      await stopAndTranscribe(false);
      return;
    }

    mobileAudioPlayer.unlock();
    const rec = new MobileVoiceRecorder();
    recorderRef.current = rec;
    try {
      await rec.start({
        callbacks: {
          onBands: (nextBands: number[]) => setBands(nextBands),
        },
      });
      setRecording(true);
      setElapsedSec(0);
      stopTimer();
      timerRef.current = setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
      if (isTauriEnvironment()) {
        void invokeCommand('update_live_activity', {
          phase: 'listening',
          mode: 'push',
          subtitle: isRu ? 'Диктовка голосом…' : 'Voice dictation…',
          transcript: '',
          reply: '',
        }).catch(() => {});
      }
    } catch (err) {
      recorderRef.current = null;
      stopTimer();
      setRecording(false);
      setElapsedSec(0);
      setBands(IDLE_BANDS);
      onError?.(err instanceof Error ? err.message : String(err));
    }
  }, [isRu, onError, recording, stopAndTranscribe, stopTimer]);

  const finishAndSend = useCallback(async () => {
    if (recording && recorderRef.current) {
      await stopAndTranscribe(true);
    }
  }, [recording, stopAndTranscribe]);

  return {
    recording,
    transcribing,
    elapsedSec,
    bands,
    autoSend,
    sendShortcut,
    ttsSpeed,
    toggleRecord,
    finishAndSend,
    cancelRecord,
    toggleAutoSend,
    setSendShortcut,
    setTtsSpeed,
  };
}
