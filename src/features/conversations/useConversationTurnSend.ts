import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { invokeCommand, isTauriEnvironment, listenEvent } from '../../lib/bridge';
import { api } from '../../lib/api';
import {
  createClientMsgId,
  isDraftConversationId,
  localStore,
  mergeMessagesCanonical,
} from '../../lib/localStore';
import { notifyWebbeeAttention } from '../../lib/notifications';
import { mobileAudioPlayer, sanitizeSpeakText } from '../mobile/mobileVoice';
import {
  finishWebbeeLiveTurn,
  ingestWebbeeTurnEvent,
  startWebbeeLiveTurn,
  updateWebbeeLivePhase,
} from '../../lib/liveActivityStream';
import { hasCapability, resolveResourceAccess } from '../../lib/access';
import {
  applyParsedTurnEvent,
  extractPersistedMessageActivity,
  mergeActivityEntries,
  parseTurnStreamEvent,
  type ActivityGroupEntry,
} from '../../lib/turnActivity';
import {
  blobToBase64,
  normalizeStructuredChips,
  type NextStepChip,
  type SseStreamEventPayload,
  type TurnActionItem,
} from './conversationHelpers';
import type { LiveAgentSession } from '../verification/verificationApi';
import type {
  ChatAttachmentRef,
  ChatSendResponse,
  ConversationMessage,
  ConversationSummary,
  VoiceReplyPref,
} from '../../types';

export interface UploadedAttachmentLike {
  file_id: string;
  name: string;
  mime_type?: string;
  size?: number;
  status: string;
}

export interface UseConversationTurnSendOptions {
  currentUserId: string | null;
  clientSurface: string;
  isMobileSurface: boolean;
  isRu: boolean;
  t: (key: string) => string;
  selectedConv: ConversationSummary | null;
  sending: boolean;
  setSending: Dispatch<SetStateAction<boolean>>;
  hasPendingUploads: boolean;
  uploadedAttachments: UploadedAttachmentLike[];
  onClearSentAttachments: () => void;
  voicePref: VoiceReplyPref;
  setVoicePref: Dispatch<SetStateAction<VoiceReplyPref>>;
  speakingMsgId: string | null;
  setSpeakingMsgId: Dispatch<SetStateAction<string | null>>;
  audioElRef: MutableRefObject<HTMLAudioElement | null>;
  streamAbortRef: MutableRefObject<AbortController | null>;
  pollTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  notificationSettingsRef: MutableRefObject<{
    notifications_desktop: boolean;
    notifications_sound: boolean;
    language: string;
  }>;
  activeAssistantMsgId: string | null;
  setActiveAssistantMsgId: Dispatch<SetStateAction<string | null>>;
  activeWorkflowId: string | null;
  setActiveWorkflowId: Dispatch<SetStateAction<string | null>>;
  setMessages: Dispatch<SetStateAction<ConversationMessage[]>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setTypingPhase: Dispatch<SetStateAction<string | null>>;
  setStreamingText: Dispatch<SetStateAction<string>>;
  setLiveActions: Dispatch<SetStateAction<TurnActionItem[]>>;
  setLiveActivityEntries: Dispatch<SetStateAction<ActivityGroupEntry[]>>;
  setTurnActivityByMsgId: Dispatch<SetStateAction<Record<string, ActivityGroupEntry[]>>>;
  setLastTurnActions: Dispatch<SetStateAction<TurnActionItem[]>>;
  setLastTurnChips: Dispatch<SetStateAction<NextStepChip[]>>;
  setTurnCreditsUsed: Dispatch<SetStateAction<number | null>>;
  handleCreateNewChat: (
    initialTitle?: string,
    projectIdOverride?: string | null,
    skipInitialMessagesLoad?: boolean,
    draftIdToPromote?: string | null
  ) => Promise<ConversationSummary | null>;
  resolveThreadOwnerId: (
    conv?: ConversationSummary | null,
    agent?: LiveAgentSession | null
  ) => string | null;
  loadMessages: (convId: string, ownerId?: string | null, silent?: boolean) => Promise<void>;
}

export function useConversationTurnSend({
  currentUserId,
  clientSurface,
  isMobileSurface,
  isRu,
  t,
  selectedConv,
  sending,
  setSending,
  hasPendingUploads,
  uploadedAttachments,
  onClearSentAttachments,
  voicePref,
  setVoicePref,
  speakingMsgId,
  setSpeakingMsgId,
  audioElRef,
  streamAbortRef,
  pollTimerRef,
  notificationSettingsRef,
  activeAssistantMsgId,
  setActiveAssistantMsgId,
  activeWorkflowId,
  setActiveWorkflowId,
  setMessages,
  setError,
  setTypingPhase,
  setStreamingText,
  setLiveActions,
  setLiveActivityEntries,
  setTurnActivityByMsgId,
  setLastTurnActions,
  setLastTurnChips,
  setTurnCreditsUsed,
  handleCreateNewChat,
  resolveThreadOwnerId,
  loadMessages,
}: UseConversationTurnSendOptions) {
  const handleSpeakMessage = useCallback(
    async (msgId: string, text: string) => {
      // Unlock iOS WKWebView AudioContext synchronously on user gesture before awaiting TTS
      mobileAudioPlayer.unlock();
      if (speakingMsgId === msgId) {
        mobileAudioPlayer.stop();
        audioElRef.current?.pause();
        setSpeakingMsgId(null);
        return;
      }
      mobileAudioPlayer.stop();
      audioElRef.current?.pause();
      const speakable = sanitizeSpeakText(text);
      if (!speakable) {
        setSpeakingMsgId(null);
        return;
      }
      try {
        setSpeakingMsgId(msgId);

        if (isTauriEnvironment()) {
          const res = await invokeCommand<{ audio_base64?: string; content_type?: string }>(
            'voice_speak',
            {
              message_id: msgId.startsWith('local_') ? undefined : msgId,
              text: speakable,
              voice: voicePref.voice,
            }
          );
          if (!res?.audio_base64) {
            setSpeakingMsgId(null);
            return;
          }
          const mime = res.content_type || 'audio/mpeg';
          await mobileAudioPlayer.playBase64(res.audio_base64, mime);
          setSpeakingMsgId(null);
          return;
        }

        const res = await api.speakText({
          message_id: msgId.startsWith('local_') ? undefined : msgId,
          text: speakable,
          voice: voicePref.voice,
        });
        const b64 = await blobToBase64(res.audio_blob);
        if (!b64) {
          setSpeakingMsgId(null);
          return;
        }
        await mobileAudioPlayer.playBase64(b64, res.content_type || 'audio/mpeg');
        setSpeakingMsgId(null);
      } catch (err) {
        setSpeakingMsgId(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [audioElRef, setError, setSpeakingMsgId, speakingMsgId, voicePref.voice]
  );

  const handleCycleVoicePref = useCallback(async () => {
    const order: Array<'off' | 'when_spoken' | 'always'> = ['off', 'when_spoken', 'always'];
    const idx = order.indexOf(voicePref.reply_mode as 'off' | 'when_spoken' | 'always');
    const nextMode = order[(idx + 1) % order.length];
    setVoicePref((prev) => ({ ...prev, reply_mode: nextMode }));
    try {
      await invokeCommand('voice_set_reply_pref', {
        reply_mode: nextMode,
        voice: voicePref.voice,
      });
    } catch {
      // Keep local toggle responsive even if offline
    }
  }, [setVoicePref, voicePref.reply_mode, voicePref.voice]);

  const handleSendText = useCallback(
    async (
      rawText: string,
      attachments?: Array<{ name: string; size?: number; type?: string }>,
      usedVoiceInput = false
    ) => {
      const text = rawText.trim();
      const readyAttachments: ChatAttachmentRef[] = uploadedAttachments
        .filter((a) => a.status === 'ready' && Boolean(a.file_id))
        .map((a) => ({
          file_id: a.file_id,
          name: a.name,
          mime_type: a.mime_type,
          size: a.size,
        }));
      if (hasPendingUploads) {
        setError(t('chat.attach_waiting'));
        return;
      }
      if (selectedConv && !hasCapability(selectedConv, 'write', currentUserId)) {
        const owner = resolveResourceAccess(selectedConv, currentUserId).owner_label;
        setError(
          isRu
            ? owner
              ? `Только просмотр · ${owner}`
              : 'Только просмотр: нет права на отправку сообщений'
            : owner
              ? `View only · ${owner}`
              : 'View only: you do not have permission to send messages'
        );
        return;
      }
      if (!text && readyAttachments.length === 0 && (!attachments || attachments.length === 0)) {
        return;
      }
      if (sending) return;

      setError(null);
      setSending(true);
      setTypingPhase('context');
      setStreamingText('');
      setLiveActions([]);
      setLiveActivityEntries([]);
      setLastTurnChips([]);
      setTurnCreditsUsed(null);

      const fallbackAttachNames =
        readyAttachments.length > 0
          ? readyAttachments.map((a) => a.name).join(', ')
          : attachments?.map((a) => a.name).join(', ') ?? '';
      const outboundText = `${
        text || (readyAttachments.length > 0 ? `[Attached: ${fallbackAttachNames}]` : '')
      }`.trim();

      const displayAttachments =
        readyAttachments.length > 0
          ? `\n\n📎 ${readyAttachments.map((a) => a.name).join(', ')}`
          : '';
      const clientMsgId = createClientMsgId();
      const optimisticUserMsg: ConversationMessage = {
        id: `local_${clientMsgId}`,
        client_msg_id: clientMsgId,
        role: 'user',
        content: `${text}${displayAttachments}`.trim() || fallbackAttachNames,
        created_at: new Date().toISOString(),
        surface: clientSurface,
        optimistic_state: 'pending',
      };
      setMessages((prev) => mergeMessagesCanonical(prev, [optimisticUserMsg]));

      let unlisten: (() => void) | null = null;
      let resolvedConvId: string | null = null;
      let resolvedOwnerId: string | null = null;

      try {
        let conv = selectedConv;
        if (!conv || isDraftConversationId(conv.id)) {
          const draftId = conv && isDraftConversationId(conv.id) ? conv.id : null;
          conv = await handleCreateNewChat(
            text.slice(0, 48) ||
              fallbackAttachNames.slice(0, 48) ||
              (isMobileSurface ? 'Webbee Mobile Chat' : 'Webbee Desktop Chat'),
            conv?.project_id ?? undefined,
            true,
            draftId
          );
        }
        if (!conv?.id) {
          throw new Error('Could not resolve active conversation');
        }
        resolvedConvId = conv.id;

        const sendAttachments =
          readyAttachments.length > 0 ? readyAttachments.slice(0, 20) : undefined;
        const voiceModeParam = usedVoiceInput ? ('live' as const) : undefined;
        const crossAccountOwnerId = resolveThreadOwnerId(conv);
        resolvedOwnerId = crossAccountOwnerId ?? null;

        // Write-through optimistic bubble + outbox entry to Local-First SQLite before network send
        void localStore.upsertMessages(conv.id, [optimisticUserMsg], crossAccountOwnerId);
        void localStore.enqueueOutbox({
          client_msg_id: clientMsgId,
          conversation_id: conv.id,
          owner_id: crossAccountOwnerId ?? '',
          text: outboundText,
          attachments: sendAttachments ?? null,
          status: 'sending',
          attempts: 1,
          last_error: null,
        });

        const sendRes = isTauriEnvironment()
          ? await invokeCommand<ChatSendResponse>('chat_send_message', {
              text: outboundText,
              conversation_id: conv.id,
              client_msg_id: clientMsgId,
              attachments: sendAttachments,
              ...(crossAccountOwnerId ? { owner_id: crossAccountOwnerId } : {}),
              ...(voiceModeParam ? { voice_mode: voiceModeParam } : {}),
            })
          : await api.sendChatMessage({
              text: outboundText,
              conversation_id: conv.id,
              client_msg_id: clientMsgId,
              attachments: sendAttachments,
              ...(crossAccountOwnerId ? { owner_id: crossAccountOwnerId } : {}),
              ...(voiceModeParam ? { voice_mode: voiceModeParam } : {}),
            });

        if (!sendRes.ok || !sendRes.assistant_message_id) {
          throw new Error((sendRes as { error?: string }).error || 'Failed to send message');
        }

        // Reconcile optimistic user message with server id + user_seq and remove from outbox
        void localStore.removeOutbox(clientMsgId);
        const serverUserId = sendRes.user_message_id || sendRes.message_id || optimisticUserMsg.id;
        const reconciledUserMsg: ConversationMessage = {
          ...optimisticUserMsg,
          id: serverUserId,
          client_msg_id: sendRes.client_msg_id || clientMsgId,
          seq: typeof sendRes.user_seq === 'number' ? sendRes.user_seq : optimisticUserMsg.seq ?? null,
          optimistic_state: 'sent',
        };
        setMessages((prev) => mergeMessagesCanonical(prev, [reconciledUserMsg]));
        void localStore.upsertMessages(conv.id, [reconciledUserMsg], crossAccountOwnerId);

        if (readyAttachments.length > 0) {
          onClearSentAttachments();
        }

        const asstId = sendRes.assistant_message_id;
        setActiveAssistantMsgId(asstId);
        setActiveWorkflowId(sendRes.workflow_id || null);

        startWebbeeLiveTurn({
          conversationId: conv.id,
          task: outboundText || conv.title || '',
          isRu,
        });

        let accumulated = '';
        let resolved = false;
        let draftingMarked = false;
        const turnTools: TurnActionItem[] = [];
        let turnActivity: ActivityGroupEntry[] = [];

        const recordStreamEvent = (eventName: string, data: Record<string, unknown>) => {
          ingestWebbeeTurnEvent(eventName, data, { conversationId: conv!.id, isRu });
          const parsed = parseTurnStreamEvent(eventName, data);
          if (parsed.phase) {
            setTypingPhase(parsed.phase);
          }
          const { next: nextEntries } = applyParsedTurnEvent(turnActivity, parsed);
          if (nextEntries !== turnActivity) {
            turnActivity = nextEntries;
            setLiveActivityEntries(turnActivity);
          }
          if (parsed.toolUpdate) {
            const existingIdx = turnTools.findIndex(
              (a) => a.tool === parsed.toolUpdate!.tool && a.ok === undefined
            );
            if (existingIdx >= 0) {
              turnTools[existingIdx] = {
                ...turnTools[existingIdx],
                ok: parsed.toolUpdate.ok ?? turnTools[existingIdx].ok,
                summary: parsed.toolUpdate.summary ?? turnTools[existingIdx].summary,
              };
            } else {
              turnTools.push({
                id: parsed.toolUpdate.id || `${Date.now()}_${turnTools.length}`,
                tool: parsed.toolUpdate.tool,
                ok: parsed.toolUpdate.ok,
                summary: parsed.toolUpdate.summary,
              });
            }
            setLiveActions([...turnTools]);
          }
        };

        const finalizeTurn = async (finalContent?: string, credits?: number | null) => {
          if (resolved) return;
          resolved = true;
          finishWebbeeLiveTurn();
          unlisten?.();
          if (pollTimerRef.current) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          const finalText = (finalContent ?? accumulated).trim();
          const capturedGuideLines = turnActivity
            .filter((entry) => entry.kind === 'guide' && entry.text?.trim())
            .map((entry) => entry.text!.trim());
          if (finalText) {
            const assistantMsg: ConversationMessage = {
              id: asstId,
              role: 'assistant',
              content: finalText,
              created_at: new Date().toISOString(),
              surface: clientSurface,
              seq: typeof sendRes.assistant_seq === 'number' ? sendRes.assistant_seq : null,
              optimistic_state: 'sent',
              ...(capturedGuideLines.length > 0 ? { guide: capturedGuideLines } : {}),
            };
            setMessages((prev) => mergeMessagesCanonical(prev, [assistantMsg]));
            void localStore.upsertMessages(conv!.id, [assistantMsg], conv!.owner_id ?? null);
          }
          if (turnTools.length > 0) {
            setLastTurnActions([...turnTools]);
          }
          if (turnActivity.length > 0) {
            const finalizedEntries = turnActivity.map((entry) =>
              entry.kind === 'tool' && entry.ok === undefined ? { ...entry, ok: true } : entry
            );
            setTurnActivityByMsgId((prev) => ({ ...prev, [asstId]: finalizedEntries }));
          }
          if (typeof credits === 'number') {
            setTurnCreditsUsed(credits);
          }
          setStreamingText('');
          setLiveActivityEntries([]);
          setTypingPhase(null);
          setSending(false);
          setActiveAssistantMsgId(null);
          setActiveWorkflowId(null);

          await loadMessages(conv!.id, conv!.owner_id ?? null, true);

          const willAutoSpeak = Boolean(
            finalText &&
              (voicePref.reply_mode === 'always' ||
                (voicePref.reply_mode === 'when_spoken' && usedVoiceInput))
          );
          if (willAutoSpeak) {
            handleSpeakMessage(asstId, finalText).catch(() => {});
          } else if (finalText) {
            void notifyWebbeeAttention({
              kind: 'reply',
              preview: finalText,
              settings: notificationSettingsRef.current,
              isRu,
            });
          }
        };

        if (isTauriEnvironment()) {
          let cursor = '0-0';
          unlisten = await listenEvent<SseStreamEventPayload>('chat_stream_event', (evt) => {
            if (evt.assistant_message_id && evt.assistant_message_id !== asstId) return;
            if (evt.id && /^[0-9]+-[0-9]+$/.test(evt.id)) {
              cursor = evt.id;
            }
            const data = evt.data || {};
            const evName = evt.event || '';
            if (evName === 'token') {
              const delta = String(data.delta || data.text || '');
              if (delta) {
                if (!draftingMarked) {
                  draftingMarked = true;
                  updateWebbeeLivePhase(
                    'drafting',
                    isRu ? 'Пишет ответ…' : 'Drafting reply…',
                    { conversationId: conv!.id, isRu }
                  );
                }
                accumulated += delta;
                setStreamingText(accumulated);
              }
            } else if (evName === 'done') {
              const donePersisted = extractPersistedMessageActivity({
                id: asstId,
                guide: Array.isArray(data.guide)
                  ? (data.guide as string[])
                  : typeof data.guide === 'string'
                    ? [data.guide]
                    : undefined,
                metadata: (data._action_meta as Record<string, unknown>) || undefined,
              });
              if (donePersisted.length > 0) {
                turnActivity = mergeActivityEntries(turnActivity, donePersisted);
              }
              const fnList = Array.isArray(data._functions_called)
                ? (data._functions_called as unknown[])
                : [];
              for (const fn of fnList) {
                const name =
                  typeof fn === 'string' ? fn : String((fn as { name?: string })?.name || 'action');
                if (!turnTools.some((a) => a.tool === name)) {
                  turnTools.push({ id: `fn_${turnTools.length}`, tool: name, ok: true });
                }
                if (!turnActivity.some((e) => e.kind === 'tool' && e.tool === name)) {
                  turnActivity = [
                    ...turnActivity,
                    { id: `fn_act_${turnActivity.length}`, kind: 'tool', tool: name, ok: true },
                  ];
                }
              }
              const meta = (data._action_meta as Record<string, unknown>) || {};
              const credits =
                typeof meta.credits === 'number'
                  ? meta.credits
                  : typeof data.credits === 'number'
                    ? data.credits
                    : null;
              const doneChips = normalizeStructuredChips(
                data.next_steps ?? data.suggestions ?? data.chips ?? meta.next_steps ?? meta.suggestions
              );
              if (doneChips.length > 0) {
                setLastTurnChips(doneChips);
              }
              const content = typeof data.content === 'string' ? data.content : accumulated;
              void finalizeTurn(content, credits);
            } else if (evName === 'error') {
              setError(String(data.error || 'Stream error'));
              void finalizeTurn(accumulated);
            } else if (evName === 'stream_closed' && !resolved) {
              invokeCommand<{ text?: string; content?: string; done?: boolean; guide?: string[] | string }>(
                'chat_poll_turn_live',
                {
                  assistant_message_id: asstId,
                  after: cursor,
                }
              )
                .then((p) => {
                  const pollGuides = extractPersistedMessageActivity({
                    id: asstId,
                    guide: Array.isArray(p?.guide)
                      ? p.guide
                      : typeof p?.guide === 'string'
                        ? [p.guide]
                        : undefined,
                  });
                  if (pollGuides.length > 0) {
                    turnActivity = mergeActivityEntries(turnActivity, pollGuides);
                  }
                  return finalizeTurn(p?.text || p?.content || accumulated);
                })
                .catch(() => finalizeTurn(accumulated));
            } else if (evName) {
              recordStreamEvent(evName, data);
            }
          });

          await invokeCommand('chat_start_turn_stream', {
            assistant_message_id: asstId,
            after: '0-0',
          });
        } else {
          const controller = new AbortController();
          streamAbortRef.current = controller;
          await api.streamChatTurn(asstId, {
            signal: controller.signal,
            onEvent: (evt) => {
              const data = evt.data || {};
              const evName = evt.event || '';
              if (evName === 'token') {
                const delta = String(data.delta || data.text || '');
                if (delta) {
                  if (!draftingMarked) {
                    draftingMarked = true;
                    updateWebbeeLivePhase(
                      'drafting',
                      isRu ? 'Пишет ответ…' : 'Drafting reply…',
                      { conversationId: conv!.id, isRu }
                    );
                  }
                  accumulated += delta;
                  setStreamingText(accumulated);
                }
              } else if (evName === 'done') {
                const donePersisted = extractPersistedMessageActivity({
                  id: asstId,
                  guide: Array.isArray(data.guide)
                    ? (data.guide as string[])
                    : typeof data.guide === 'string'
                      ? [data.guide]
                      : undefined,
                  metadata: (data._action_meta as Record<string, unknown>) || undefined,
                });
                if (donePersisted.length > 0) {
                  turnActivity = mergeActivityEntries(turnActivity, donePersisted);
                }
                const fnList = Array.isArray(data._functions_called)
                  ? (data._functions_called as unknown[])
                  : [];
                for (const fn of fnList) {
                  const name =
                    typeof fn === 'string' ? fn : String((fn as { name?: string })?.name || 'action');
                  if (!turnActivity.some((e) => e.kind === 'tool' && e.tool === name)) {
                    turnActivity = [
                      ...turnActivity,
                      { id: `fn_act_${turnActivity.length}`, kind: 'tool', tool: name, ok: true },
                    ];
                  }
                }
                const doneChips = normalizeStructuredChips(
                  data.next_steps ?? data.suggestions ?? data.chips
                );
                if (doneChips.length > 0) {
                  setLastTurnChips(doneChips);
                }
                const content = typeof data.content === 'string' ? data.content : accumulated;
                void finalizeTurn(content, null);
              } else if (evName === 'error') {
                setError(String(data.error || 'Stream error'));
                void finalizeTurn(accumulated);
              } else if (evName) {
                recordStreamEvent(evName, data);
              }
            },
            onError: (err) => {
              setError(err.message);
              void finalizeTurn(accumulated);
            },
            onDone: () => {
              if (!resolved) void finalizeTurn(accumulated);
            },
          });
        }
      } catch (err) {
        unlisten?.();
        const errMsg = err instanceof Error ? err.message : String(err);
        void localStore.updateOutboxStatus(clientMsgId, 'failed', errMsg, false);
        const failedUserMsg: ConversationMessage = {
          ...optimisticUserMsg,
          optimistic_state: 'failed',
        };
        setMessages((prev) => mergeMessagesCanonical(prev, [failedUserMsg]));
        if (resolvedConvId) {
          void localStore.upsertMessages(resolvedConvId, [failedUserMsg], resolvedOwnerId);
        }
        setError(errMsg);
        finishWebbeeLiveTurn({ error: errMsg, isRu });
        setSending(false);
        setTypingPhase(null);
        setActiveAssistantMsgId(null);
        setActiveWorkflowId(null);
      }
    },
    [
      clientSurface,
      currentUserId,
      handleCreateNewChat,
      handleSpeakMessage,
      hasPendingUploads,
      isMobileSurface,
      isRu,
      loadMessages,
      notificationSettingsRef,
      onClearSentAttachments,
      pollTimerRef,
      resolveThreadOwnerId,
      selectedConv,
      sending,
      setActiveAssistantMsgId,
      setActiveWorkflowId,
      setError,
      setLastTurnActions,
      setLastTurnChips,
      setLiveActions,
      setLiveActivityEntries,
      setMessages,
      setSending,
      setStreamingText,
      setTurnActivityByMsgId,
      setTurnCreditsUsed,
      setTypingPhase,
      streamAbortRef,
      t,
      uploadedAttachments,
      voicePref.reply_mode,
    ]
  );

  const handleStopTurn = useCallback(async () => {
    streamAbortRef.current?.abort();
    finishWebbeeLiveTurn();
    try {
      await invokeCommand('chat_stop_turn_stream', {
        assistant_message_id: activeAssistantMsgId || undefined,
      });
      await invokeCommand('chat_stop_turn', {
        assistant_message_id: activeAssistantMsgId || undefined,
        workflow_id: activeWorkflowId || undefined,
        conversation_id: selectedConv?.id || undefined,
      });
    } catch {
      // ignore stop errors
    } finally {
      setSending(false);
      setTypingPhase(null);
    }
  }, [
    activeAssistantMsgId,
    activeWorkflowId,
    selectedConv?.id,
    setSending,
    setTypingPhase,
    streamAbortRef,
  ]);

  return {
    handleSpeakMessage,
    handleCycleVoicePref,
    handleSendText,
    handleStopTurn,
  };
}
