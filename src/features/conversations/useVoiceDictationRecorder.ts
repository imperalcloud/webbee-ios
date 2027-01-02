import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { resolveCrossAccountOwnerId } from '../../lib/access';
import {
  MobileVoiceRecorder,
  mobileAudioPlayer,
  isValidRecordedClip,
} from '../mobile/mobileVoice';
import type { LiveAgentSession } from '../verification/verificationApi';
import type { ConversationMessage } from '../../types';

export interface UseVoiceDictationRecorderOptions {
  isRu: boolean;
  clientSurface: string;
  currentUserId: string | null;
  voiceAutoSend: boolean;
  draftText: string;
  setDraftText: (next: string) => void;
  setError: (next: string | null) => void;
  setMessages: React.Dispatch<React.SetStateAction<ConversationMessage[]>>;
  observedAgentRef: React.MutableRefObject<LiveAgentSession | null>;
  handlePokeSidebarAgentRef: React.MutableRefObject<
    ((agentId: string, prompt?: string, explicitOwnerId?: string | null) => Promise<void>) | null
  >;
  handleSendText: (
    text: string,
    attachments?: Array<{ name: string; size?: number; type?: string }>,
    spokenByVoice?: boolean
  ) => Promise<void>;
  resizeComposer: () => void;
  composerTextareaRef: React.MutableRefObject<HTMLTextAreaElement | null>;
}

export function useVoiceDictationRecorder({
  isRu,
  clientSurface,
  currentUserId,
  voiceAutoSend,
  draftText,
  setDraftText,
  setError,
  setMessages,
  observedAgentRef,
  handlePokeSidebarAgentRef,
  handleSendText,
  resizeComposer,
  composerTextareaRef,
}: UseVoiceDictationRecorderOptions) {
  const [recording, setRecording] = useState(false);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceBands, setVoiceBands] = useState<number[]>(() => new Array(12).fill(0.08));
  const [liveDictationTranscript, setLiveDictationTranscript] = useState('');

  const voiceRecorderRef = useRef<MobileVoiceRecorder | null>(null);
  const dictationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const dictationBusyRef = useRef(false);
  const dictationBaseDraftRef = useRef('');
  const dictationLastChunkCountRef = useRef(0);
  const voiceAutoSendRef = useRef(voiceAutoSend);
  voiceAutoSendRef.current = voiceAutoSend;

  const stopLiveDictationPolling = useCallback(() => {
    if (dictationTimerRef.current) {
      window.clearInterval(dictationTimerRef.current);
      dictationTimerRef.current = null;
    }
    dictationBusyRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      stopLiveDictationPolling();
    };
  }, [stopLiveDictationPolling]);

  const transcribeClipAudio = useCallback(
    async (clip: { base64: string; mimeType: string; filename: string }): Promise<string> => {
      let stt: { text?: string; transcript?: string };
      if (isTauriEnvironment()) {
        stt = await invokeCommand<{ text?: string; transcript?: string }>(
          'voice_transcribe_audio',
          {
            audio_base64: clip.base64,
            mime_type: clip.mimeType,
            filename: clip.filename,
          }
        );
      } else {
        const bin = atob(clip.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: clip.mimeType });
        stt = await api.transcribeAudio(blob, clip.filename);
      }
      return (stt?.text || stt?.transcript || '').trim();
    },
    []
  );

  const handleCancelVoiceRecord = useCallback(() => {
    stopLiveDictationPolling();
    const rec = voiceRecorderRef.current;
    voiceRecorderRef.current = null;
    if (rec) {
      rec.cancel();
    }
    setRecording(false);
    setLiveDictationTranscript('');
    if (!voiceAutoSendRef.current) {
      setDraftText(dictationBaseDraftRef.current);
    }
    setVoiceBands(new Array(12).fill(0.08));
    if (isTauriEnvironment()) {
      void invokeCommand('end_live_activity').catch(() => {});
    }
  }, [setDraftText, stopLiveDictationPolling]);

  useEffect(() => {
    if (!recording) {
      setRecordingElapsedSec(0);
      return;
    }
    setRecordingElapsedSec(0);
    const id = window.setInterval(() => {
      setRecordingElapsedSec((sec) => sec + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  const handleToggleVoiceRecord = useCallback(
    async (forceAutoSend = false) => {
      // Unlock audio context synchronously on tap so auto-TTS replies play reliably on iOS
      mobileAudioPlayer.unlock();
      if (recording && voiceRecorderRef.current) {
        stopLiveDictationPolling();
        const rec = voiceRecorderRef.current;
        voiceRecorderRef.current = null;
        setRecording(false);
        setVoiceBands(new Array(12).fill(0.08));
        setTranscribing(true);
        if (isTauriEnvironment()) {
          void invokeCommand('update_live_activity', {
            phase: 'transcribing',
            mode: 'push',
            subtitle: isRu ? 'Распознаю голос…' : 'Transcribing…',
            transcript: liveDictationTranscript,
            reply: '',
          }).catch(() => {});
        }
        try {
          const clip = await rec.stop();
          if (!isValidRecordedClip(clip)) {
            if (!voiceAutoSendRef.current) {
              setDraftText(dictationBaseDraftRef.current);
            }
            setError(
              isRu
                ? 'Слишком короткая или пустая запись - удерживайте микрофон чуть дольше.'
                : 'Recording too short or empty - please speak a bit longer.'
            );
            return;
          }
          const spoken = await transcribeClipAudio(clip);
          const finalSpoken = spoken || liveDictationTranscript.trim();
          if (finalSpoken) {
            if (forceAutoSend || voiceAutoSend) {
              setDraftText(dictationBaseDraftRef.current);
              const activeAgent = observedAgentRef.current;
              if (activeAgent && handlePokeSidebarAgentRef.current) {
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `local_steer_${Date.now()}`,
                    role: 'user',
                    content: finalSpoken,
                    created_at: new Date().toISOString(),
                    surface: clientSurface,
                  },
                ]);
                await handlePokeSidebarAgentRef.current(
                  activeAgent.id,
                  finalSpoken,
                  resolveCrossAccountOwnerId(activeAgent, currentUserId)
                );
              } else {
                await handleSendText(finalSpoken, undefined, true);
              }
            } else {
              const base = dictationBaseDraftRef.current.trim();
              setDraftText(base ? `${base} ${finalSpoken}` : finalSpoken);
              window.requestAnimationFrame(() => {
                resizeComposer();
                composerTextareaRef.current?.focus();
              });
            }
          } else {
            if (!voiceAutoSendRef.current) {
              setDraftText(dictationBaseDraftRef.current);
            }
            setError(
              isRu
                ? 'Не удалось распознать речь - попробуйте говорить чуть ближе к микрофону.'
                : 'No speech detected - please try speaking a bit closer to the microphone.'
            );
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setLiveDictationTranscript('');
          setTranscribing(false);
          if (isTauriEnvironment()) {
            void invokeCommand('end_live_activity').catch(() => {});
          }
        }
        return;
      }

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setError(
          isRu
            ? 'Запись с микрофона недоступна в этой среде.'
            : 'Microphone recording is unavailable in this runtime.'
        );
        return;
      }
      try {
        stopLiveDictationPolling();
        dictationBaseDraftRef.current = draftText;
        dictationLastChunkCountRef.current = 0;
        setLiveDictationTranscript('');
        const rec = new MobileVoiceRecorder();
        voiceRecorderRef.current = rec;
        setVoiceBands(new Array(12).fill(0.12));
        await rec.start({
          vadEnabled: false,
          callbacks: {
            onBands: (nextBands) => setVoiceBands(nextBands),
          },
        });
        setRecording(true);
        // Progressive live transcription every 2.2s while speaking into the prompt field
        dictationTimerRef.current = setInterval(() => {
          if (dictationBusyRef.current || voiceRecorderRef.current !== rec) return;
          const count = rec.getCapturedChunkCount();
          if (count <= dictationLastChunkCountRef.current) return;
          const snap = rec.snapshotWav();
          if (!snap || !isValidRecordedClip(snap)) return;
          dictationBusyRef.current = true;
          dictationLastChunkCountRef.current = count;
          void transcribeClipAudio(snap)
            .then((partial) => {
              if (voiceRecorderRef.current !== rec || !partial) return;
              setLiveDictationTranscript(partial);
              if (!voiceAutoSendRef.current) {
                const base = dictationBaseDraftRef.current.trim();
                setDraftText(base ? `${base} ${partial}` : partial);
                window.requestAnimationFrame(() => {
                  resizeComposer();
                });
              }
              if (isTauriEnvironment()) {
                void invokeCommand('update_live_activity', {
                  phase: 'listening',
                  mode: 'push',
                  subtitle: isRu ? 'Диктовка голосом…' : 'Voice dictation…',
                  transcript: partial,
                  reply: '',
                }).catch(() => {});
              }
            })
            .catch(() => {
              // Keep recording smoothly if intermediate partial STT fails
            })
            .finally(() => {
              dictationBusyRef.current = false;
            });
        }, 2200);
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
        stopLiveDictationPolling();
        voiceRecorderRef.current = null;
        setRecording(false);
        setLiveDictationTranscript('');
        if (isTauriEnvironment()) {
          void invokeCommand('end_live_activity').catch(() => {});
        }
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [
      clientSurface,
      composerTextareaRef,
      currentUserId,
      draftText,
      handlePokeSidebarAgentRef,
      handleSendText,
      isRu,
      liveDictationTranscript,
      observedAgentRef,
      recording,
      resizeComposer,
      setDraftText,
      setError,
      setMessages,
      stopLiveDictationPolling,
      transcribeClipAudio,
      voiceAutoSend,
    ]
  );

  return {
    recording,
    recordingElapsedSec,
    transcribing,
    voiceBands,
    liveDictationTranscript,
    handleCancelVoiceRecord,
    handleToggleVoiceRecord,
  };
}
