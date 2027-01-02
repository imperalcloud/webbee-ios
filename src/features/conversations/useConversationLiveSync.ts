import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { invokeCommand, isTauriEnvironment, listenEvent } from '../../lib/bridge';
import {
  applyChannelAConversationDelta,
  isDraftConversationId,
  localStore,
  mergeMessagesCanonical,
  parseChannelBUserMessage,
  type ConversationStreamFrame,
  type HubConversationEventPayload,
} from '../../lib/localStore';
import {
  finishWebbeeLiveTurn,
  ingestWebbeeTurnEvent,
  updateWebbeeLivePhase,
} from '../../lib/liveActivityStream';
import {
  applyParsedTurnEvent,
  parseTurnStreamEvent,
  resolveChannelBEventName,
  type ActivityGroupEntry,
} from '../../lib/turnActivity';
import { isPreviewRuntime } from '../../lib/ui-helpers';
import { removeConversationFromProjects, type ChatProjectsState } from './chatProjectsStore';
import type { LiveAgentStreamLine } from '../../components/MobileRemoteAgentBar';
import type { ChatSendResponse, ConversationMessage, ConversationSummary } from '../../types';
import type { LiveAgentSession } from '../verification/verificationApi';

export interface UseConversationLiveSyncOptions {
  selectedConv: ConversationSummary | null;
  selectedConvRef: MutableRefObject<ConversationSummary | null>;
  selectedAgentId: string | null;
  currentUserId: string | null;
  clientSurface: string;
  isRu: boolean;
  sendingRef: MutableRefObject<boolean>;
  activeAssistantMsgIdRef: MutableRefObject<string | null>;
  resolveThreadOwnerId: (
    conv?: ConversationSummary | null,
    agent?: LiveAgentSession | null
  ) => string | null;
  updateProjectsState: (updater: (prev: ChatProjectsState) => ChatProjectsState) => void;
  loadMessages: (convId: string, ownerId?: string | null, silent?: boolean) => Promise<void>;
  loadConversations: (selectId?: string) => Promise<void>;
  loadCloudShares: () => Promise<void>;
  setRemoteStreaming: Dispatch<SetStateAction<boolean>>;
  setStreamingText: Dispatch<SetStateAction<string>>;
  setLiveActivityEntries: Dispatch<SetStateAction<ActivityGroupEntry[]>>;
  setTypingPhase: Dispatch<SetStateAction<string | null>>;
  setTurnActivityByMsgId: Dispatch<SetStateAction<Record<string, ActivityGroupEntry[]>>>;
  setAgentLiveStreams: Dispatch<SetStateAction<Record<string, LiveAgentStreamLine[]>>>;
  setConversations: Dispatch<SetStateAction<ConversationSummary[]>>;
  setSelectedConv: Dispatch<SetStateAction<ConversationSummary | null>>;
  setMessages: Dispatch<SetStateAction<ConversationMessage[]>>;
  setSending: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
}

export function useConversationLiveSync({
  selectedConv,
  selectedConvRef,
  selectedAgentId,
  currentUserId,
  clientSurface,
  isRu,
  sendingRef,
  activeAssistantMsgIdRef,
  resolveThreadOwnerId,
  updateProjectsState,
  loadMessages,
  loadConversations,
  loadCloudShares,
  setRemoteStreaming,
  setStreamingText,
  setLiveActivityEntries,
  setTypingPhase,
  setTurnActivityByMsgId,
  setAgentLiveStreams,
  setConversations,
  setSelectedConv,
  setMessages,
  setSending,
  setError,
}: UseConversationLiveSyncOptions): void {
  const outboxDrainingRef = useRef(false);
  const remoteStreamAccumRef = useRef<string>('');
  const remoteActivityRef = useRef<ActivityGroupEntry[]>([]);

  // Channel B — Active Thread Live SSE: GET /v1/conversations/{id}/events
  // + Live coding-remote mirror stream (`hub_coding_remote_mirror`) for active coding/terminal/cloud agents
  useEffect(() => {
    if (isPreviewRuntime() || !isTauriEnvironment()) return;
    const convId = selectedConv?.id?.trim();
    if (!convId || isDraftConversationId(convId)) return;
    const cleanOwner = resolveThreadOwnerId(selectedConv);

    let disposed = false;
    let sawDisconnect = false;
    const offs: Array<() => void> = [];
    remoteStreamAccumRef.current = '';

    void (async () => {
      const offFrame = await listenEvent<ConversationStreamFrame>(
        'conversation_events_frame',
        (frame) => {
          if (disposed || !frame || frame.conversation_id !== convId) return;
          const data = (
            frame.data && typeof frame.data === 'object' ? frame.data : {}
          ) as Record<string, unknown>;
          const ev = resolveChannelBEventName(frame.event, data);

          if (ev === 'session_revoked' || ev === 'stream_revoked') {
            void localStore.stopConversationEventsStream(convId);
            setRemoteStreaming(false);
            setStreamingText('');
            setLiveActivityEntries([]);
            setTypingPhase(null);
            return;
          }

          if (ev === 'access_revoked') {
            void localStore.purgeRevoked('conversation', convId, cleanOwner);
            void localStore.stopConversationEventsStream(convId);
            setConversations((prev) => prev.filter((c) => c.id !== convId));
            updateProjectsState((prev) => removeConversationFromProjects(prev, convId));
            setSelectedConv((prev) => (prev?.id === convId ? null : prev));
            setMessages([]);
            setStreamingText('');
            setSending(false);
            const reason = typeof data.reason === 'string' ? data.reason : 'access_revoked';
            setError(
              reason === 'conversation_deleted'
                ? isRu
                  ? 'Чат был удалён'
                  : 'Conversation was deleted'
                : isRu
                  ? 'Доступ к чату отозван'
                  : 'Access to this conversation was revoked'
            );
            return;
          }

          if (ev === 'user_message' || ev === 'user') {
            const parsed = parseChannelBUserMessage(data);
            if (parsed) {
              setMessages((prev) => mergeMessagesCanonical(prev, [parsed]));
              void localStore.upsertMessages(convId, [parsed], cleanOwner);
            }
            return;
          }

          const frameAsstId =
            typeof data.assistant_message_id === 'string'
              ? data.assistant_message_id
              : typeof data.turn_id === 'string'
                ? data.turn_id
                : null;
          const ownedLocally =
            sendingRef.current &&
            (!frameAsstId ||
              !activeAssistantMsgIdRef.current ||
              frameAsstId === activeAssistantMsgIdRef.current);
          if (ownedLocally) return;

          if (ev === 'token' || ev === 'text_delta' || ev === 'delta' || ev === 'assistant_delta') {
            const delta = String(data.delta ?? data.text ?? '');
            if (delta) {
              const wasEmpty = remoteStreamAccumRef.current.length === 0;
              setRemoteStreaming(true);
              remoteStreamAccumRef.current += delta;
              setStreamingText(remoteStreamAccumRef.current);
              if (wasEmpty) {
                updateWebbeeLivePhase(
                  'drafting',
                  isRu ? 'Пишет ответ…' : 'Drafting reply…',
                  { conversationId: convId, isRu }
                );
              }
            }
          } else if (
            ev === 'status' ||
            ev === 'thinking' ||
            ev === 'thinking_delta' ||
            ev === 'guide' ||
            ev === 'progress' ||
            ev === 'tool_call' ||
            ev === 'tool_use' ||
            ev === 'tool_result' ||
            ev === 'step' ||
            ev === 'step_started' ||
            ev === 'step_finished'
          ) {
            setRemoteStreaming(true);
            ingestWebbeeTurnEvent(ev, data, { conversationId: convId, isRu });
            const parsedAct = parseTurnStreamEvent(ev, data);
            if (parsedAct.phase) {
              setTypingPhase(parsedAct.phase);
            } else if (ev === 'status' || ev === 'thinking' || ev === 'thinking_delta') {
              setTypingPhase(
                typeof data.phase === 'string'
                  ? data.phase
                  : ev === 'thinking_delta'
                    ? 'thinking'
                    : ev
              );
            }
            const { next: nextEntries } = applyParsedTurnEvent(
              remoteActivityRef.current,
              parsedAct
            );
            if (nextEntries !== remoteActivityRef.current) {
              remoteActivityRef.current = nextEntries;
              setLiveActivityEntries(nextEntries);
            }
          } else if (ev === 'done' || ev === 'turn_done' || ev === 'error') {
            if (ev === 'error') {
              finishWebbeeLiveTurn({
                error: typeof data.error === 'string' ? data.error : undefined,
                isRu,
              });
            } else {
              finishWebbeeLiveTurn();
            }
            const finalText = (
              typeof data.content === 'string'
                ? data.content
                : typeof data.text === 'string'
                  ? data.text
                  : remoteStreamAccumRef.current
            ).trim();
            const finalAsstId =
              frameAsstId ||
              (typeof data.message_id === 'string' ? data.message_id : null) ||
              (typeof data.id === 'string' ? data.id : null) ||
              (frame.id ? `turn_${frame.id}` : null);
            const completedSteps = remoteActivityRef.current;
            const isSuccessDone = ev === 'done' || ev === 'turn_done';
            if (isSuccessDone && finalAsstId && completedSteps.length > 0) {
              setTurnActivityByMsgId((prev) => ({ ...prev, [finalAsstId]: completedSteps }));
            }
            if (isSuccessDone && finalText) {
              const msgId = finalAsstId || `turn_${Date.now()}`;
              const doneMsg: ConversationMessage = {
                id: msgId,
                role: 'assistant',
                content: finalText,
                created_at:
                  typeof data.ts === 'string' && data.ts.trim()
                    ? data.ts
                    : new Date().toISOString(),
                surface: typeof data.surface === 'string' ? data.surface : undefined,
                seq:
                  typeof data.seq === 'number'
                    ? data.seq
                    : typeof data.assistant_seq === 'number'
                      ? data.assistant_seq
                      : null,
                optimistic_state: 'sent',
              };
              setMessages((prev) => mergeMessagesCanonical(prev, [doneMsg]));
              void localStore.upsertMessages(convId, [doneMsg], cleanOwner);
            }
            remoteStreamAccumRef.current = '';
            remoteActivityRef.current = [];
            setRemoteStreaming(false);
            setStreamingText('');
            setLiveActivityEntries([]);
            setTypingPhase(null);
            void loadMessages(convId, cleanOwner, true);
          }
        }
      );
      if (disposed) {
        offFrame();
        return;
      }
      offs.push(offFrame);

      // Live coding-remote mirror stream (terminal/desktop/cloud coding agent real-time full thread + guide & steps)
      const offMirror = await listenEvent<{ session_id?: string | null; data?: Record<string, unknown> }>(
        'hub_coding_remote_mirror',
        (payload) => {
          if (disposed || !payload) return;
          const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
          const sid =
            (typeof payload.session_id === 'string' && payload.session_id.trim()) ||
            (typeof data.session_id === 'string' && data.session_id.trim()) ||
            (typeof data.conversation_id === 'string' && data.conversation_id.trim()) ||
            '';
          const matchesActive =
            Boolean(sid) &&
            (sid === convId || (selectedAgentId && sid === selectedAgentId));
          if (!matchesActive) return;

          const rawKind = String(data.kind ?? data.event ?? data.type ?? '').trim().toLowerCase();

          // Mirror user message injected from another surface / owner terminal
          if (rawKind === 'user' || rawKind === 'user_message') {
            const parsedUser = parseChannelBUserMessage(data);
            if (parsedUser) {
              setMessages((prev) => mergeMessagesCanonical(prev, [parsedUser]));
              void localStore.upsertMessages(convId, [parsedUser], cleanOwner);
            }
            return;
          }

          // Mirror streaming assistant token deltas directly into the main ChatFeed
          if (rawKind === 'token' || rawKind === 'delta' || rawKind === 'assistant_delta') {
            const delta = String(data.delta ?? data.text ?? '');
            if (delta) {
              setRemoteStreaming(true);
              remoteStreamAccumRef.current += delta;
              setStreamingText(remoteStreamAccumRef.current);
            }
            return;
          }

          // Mirror completed assistant turn: finalize bubble + attach steps + refresh full thread
          if (
            rawKind === 'done' ||
            rawKind === 'assistant' ||
            rawKind === 'assistant_message' ||
            rawKind === 'final' ||
            rawKind === 'error'
          ) {
            const finalText = (
              typeof data.content === 'string'
                ? data.content
                : typeof data.text === 'string'
                  ? data.text
                  : remoteStreamAccumRef.current
            ).trim();
            const finalMsgId =
              (typeof data.assistant_message_id === 'string' && data.assistant_message_id.trim()) ||
              (typeof data.message_id === 'string' && data.message_id.trim()) ||
              (typeof data.id === 'string' && data.id.trim()) ||
              `mirror_${Date.now()}`;
            const completedSteps = remoteActivityRef.current;
            if (rawKind !== 'error' && completedSteps.length > 0) {
              setTurnActivityByMsgId((prev) => ({ ...prev, [finalMsgId]: completedSteps }));
            }
            if (rawKind !== 'error' && finalText) {
              const doneMsg: ConversationMessage = {
                id: finalMsgId,
                role: 'assistant',
                content: finalText,
                created_at:
                  typeof data.ts === 'string' && data.ts.trim() ? data.ts : new Date().toISOString(),
                surface: typeof data.surface === 'string' ? data.surface : 'agent',
                seq: typeof data.seq === 'number' ? data.seq : null,
                optimistic_state: 'sent',
              };
              setMessages((prev) => mergeMessagesCanonical(prev, [doneMsg]));
              void localStore.upsertMessages(convId, [doneMsg], cleanOwner);
            }
            remoteStreamAccumRef.current = '';
            remoteActivityRef.current = [];
            setRemoteStreaming(false);
            setStreamingText('');
            setLiveActivityEntries([]);
            setTypingPhase(null);
            void loadMessages(convId, cleanOwner, true);
            return;
          }

          const text =
            (typeof data.text === 'string' && data.text.trim()) ||
            (typeof data.line === 'string' && data.line.trim()) ||
            (typeof data.summary === 'string' && data.summary.trim()) ||
            (typeof data.message === 'string' && data.message.trim()) ||
            '';
          if (!text) return;

          const isGuide = data.guide === true || rawKind === 'guide';
          const mirrorEventName = isGuide
            ? 'guide'
            : rawKind === 'tool' || rawKind === 'tool_call'
              ? 'tool_call'
              : rawKind === 'tool_result'
                ? 'tool_result'
                : rawKind === 'thinking'
                  ? 'thinking'
                  : 'progress';

          setRemoteStreaming(true);
          const parsedMirror = parseTurnStreamEvent(mirrorEventName, {
            ...data,
            text,
            summary: text,
            phase: typeof data.phase === 'string' ? data.phase : isGuide ? 'guide' : 'tools',
          });
          if (parsedMirror.phase) setTypingPhase(parsedMirror.phase);
          const { next: nextEntries } = applyParsedTurnEvent(remoteActivityRef.current, parsedMirror);
          if (nextEntries !== remoteActivityRef.current) {
            remoteActivityRef.current = nextEntries;
            setLiveActivityEntries(nextEntries);
          }
        }
      );
      if (disposed) {
        offMirror();
        return;
      }
      offs.push(offMirror);

      const offStatus = await listenEvent<{ conversation_id?: string; connected?: boolean }>(
        'conversation_events_status',
        (st) => {
          if (disposed || st?.conversation_id !== convId) return;
          if (st.connected === false) {
            sawDisconnect = true;
          } else if (st.connected === true && sawDisconnect) {
            sawDisconnect = false;
            void loadMessages(convId, cleanOwner, true);
          }
        }
      );
      if (disposed) {
        offStatus();
        return;
      }
      offs.push(offStatus);

      await localStore.startConversationEventsStream(convId, { ownerId: cleanOwner });
    })();

    return () => {
      disposed = true;
      remoteStreamAccumRef.current = '';
      remoteActivityRef.current = [];
      setRemoteStreaming(false);
      offs.forEach((u) => u());
      void localStore.stopConversationEventsStream(convId);
    };
  }, [
    selectedConv?.id,
    selectedConv?.owner_id,
    selectedConv?.project_id,
    selectedAgentId,
    isRu,
    loadMessages,
    resolveThreadOwnerId,
    updateProjectsState,
    setRemoteStreaming,
    setStreamingText,
    setLiveActivityEntries,
    setTypingPhase,
    setTurnActivityByMsgId,
    setConversations,
    setSelectedConv,
    setMessages,
    setSending,
    setError,
  ]);

  useEffect(() => {
    if (isPreviewRuntime() || typeof window === 'undefined') return;
    let lastRefreshAt = 0;
    let hubWasDisconnected = false;

    const drainPendingOutbox = async () => {
      if (!isTauriEnvironment() || outboxDrainingRef.current) return;
      outboxDrainingRef.current = true;
      try {
        const pending = await localStore.listOutbox();
        for (const item of pending) {
          if (!item?.client_msg_id || !item.text?.trim()) continue;
          if (item.status === 'sent' || item.status === 'sending') continue;
          if (!item.conversation_id || isDraftConversationId(item.conversation_id)) continue;
          await localStore.updateOutboxStatus(item.client_msg_id, 'sending', null, true);
          try {
            const res = await invokeCommand<ChatSendResponse>('chat_send_message', {
              text: item.text,
              conversation_id: item.conversation_id,
              client_msg_id: item.client_msg_id,
              attachments: item.attachments ?? undefined,
              ...(item.owner_id ? { owner_id: item.owner_id } : {}),
            });
            if (res.ok) {
              await localStore.removeOutbox(item.client_msg_id);
              const active = selectedConvRef.current;
              if (active?.id === item.conversation_id) {
                const serverUserId = res.user_message_id || res.message_id || item.client_msg_id;
                setMessages((prev) =>
                  mergeMessagesCanonical(prev, [
                    {
                      id: serverUserId,
                      role: 'user',
                      content: item.text,
                      created_at: new Date().toISOString(),
                      surface: clientSurface,
                      client_msg_id: item.client_msg_id,
                      seq: typeof res.user_seq === 'number' ? res.user_seq : null,
                      optimistic_state: 'sent',
                    },
                  ])
                );
              }
            } else {
              await localStore.updateOutboxStatus(item.client_msg_id, 'failed', res.error || 'Retry failed', false);
            }
          } catch (err) {
            await localStore.updateOutboxStatus(
              item.client_msg_id,
              'failed',
              err instanceof Error ? err.message : String(err),
              false
            );
          }
        }
      } finally {
        outboxDrainingRef.current = false;
      }
    };

    const runForegroundCatchUp = (force = false) => {
      if (!force && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (!force && now - lastRefreshAt < 2500) return;
      lastRefreshAt = now;
      void loadConversations();
      void loadCloudShares();
      void drainPendingOutbox();
      const active = selectedConvRef.current;
      if (active?.id && !isDraftConversationId(active.id)) {
        void loadMessages(active.id, resolveThreadOwnerId(active), true);
      }
    };

    const onFocus = () => {
      runForegroundCatchUp(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') runForegroundCatchUp(false);
    };
    const onForegroundResume = () => {
      runForegroundCatchUp(true);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('webbee-foreground-resume', onForegroundResume);
    document.addEventListener('visibilitychange', onVisibility);

    let gone = false;
    const offs: Array<() => void> = [];
    if (isTauriEnvironment()) {
      // Channel A — Real-time conversation O(1) delta events from /v1/events/stream
      void listenEvent<HubConversationEventPayload>('hub_conversation_event', (evt) => {
        if (gone || !evt?.action) return;
        const data = (evt.data && typeof evt.data === 'object' ? evt.data : {}) as Record<string, unknown>;
        const activeId = selectedConvRef.current?.id ?? null;
        let deletedId: string | null = null;
        setConversations((prev) => {
          const applied = applyChannelAConversationDelta(prev, evt.action, data, activeId, currentUserId);
          deletedId = applied.deletedId ?? null;
          return applied.next;
        });

        const cid = String(data.conversation_id ?? evt.id ?? '').trim();
        if (evt.action === 'deleted' || (deletedId && deletedId === activeId)) {
          if (cid && cid === activeId) {
            void localStore.stopConversationEventsStream(cid);
            setSelectedConv(null);
            setMessages([]);
            setStreamingText('');
          }
          if (cid) {
            updateProjectsState((prev) => removeConversationFromProjects(prev, cid));
          }
          return;
        }

        if (evt.action === 'updated' && cid && cid === activeId) {
          const patch =
            data.patch && typeof data.patch === 'object' && !Array.isArray(data.patch)
              ? (data.patch as Record<string, unknown>)
              : data;
          setSelectedConv((prev) => {
            if (!prev || prev.id !== cid) return prev;
            return {
              ...prev,
              ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim() } : {}),
              ...(typeof patch.pinned === 'boolean' ? { pinned: patch.pinned } : {}),
              ...(typeof patch.archived === 'boolean' ? { archived: patch.archived } : {}),
              ...(Object.prototype.hasOwnProperty.call(patch, 'project_id')
                ? {
                    project_id:
                      typeof patch.project_id === 'string' && patch.project_id.trim()
                        ? patch.project_id.trim()
                        : null,
                  }
                : {}),
            };
          });
        }

        if (
          (evt.action === 'message_created' || evt.action === 'message_delivered') &&
          cid &&
          cid === activeId &&
          !sendingRef.current
        ) {
          void loadMessages(cid, resolveThreadOwnerId(selectedConvRef.current), true);
        }
      }).then((unlisten) => {
        if (gone) unlisten();
        else offs.push(unlisten);
      });

      // Channel A reconnect catch-up
      void listenEvent<{ connected?: boolean }>('hub_events_status', (st) => {
        if (gone) return;
        if (st?.connected === false) {
          hubWasDisconnected = true;
        } else if (st?.connected === true && hubWasDisconnected) {
          hubWasDisconnected = false;
          runForegroundCatchUp(true);
        }
      }).then((unlisten) => {
        if (gone) unlisten();
        else offs.push(unlisten);
      });

      // Zero-Trust revocation on collab share events
      void listenEvent<{ action?: string; data?: Record<string, unknown> }>('hub_collab_share', (evt) => {
        if (gone) return;
        const action = (evt?.action || '').toLowerCase();
        const data = (evt?.data && typeof evt.data === 'object' ? evt.data : {}) as Record<string, unknown>;
        if (action === 'revoked' || action === 'deleted' || action === 'access_revoked') {
          const rType = String(data.resource_type ?? '').trim();
          const rId = String(data.resource_id ?? data.conversation_id ?? '').trim();
          if (rType === 'conversation' && rId) {
            setConversations((prev) => prev.filter((c) => c.id !== rId));
            updateProjectsState((prev) => removeConversationFromProjects(prev, rId));
            if (selectedConvRef.current?.id === rId) {
              void localStore.stopConversationEventsStream(rId);
              setSelectedConv(null);
              setMessages([]);
            }
          }
        }
        void loadConversations();
        void loadCloudShares();
      }).then((unlisten) => {
        if (gone) unlisten();
        else offs.push(unlisten);
      });

      // Channel A already carries O(1) conversation deltas; avoid full list reload storms on presence heartbeats.
      void listenEvent('hub_presence_updated', () => {
        // Presence updates are handled by useVerificationCenter without reloading all conversations
      }).then((unlisten) => {
        if (gone) unlisten();
        else offs.push(unlisten);
      });

      // Global live agent stream collector for Home (Hub) live agent cards & active agent bar
      const pushAgentStreamLine = (sid: string, line: LiveAgentStreamLine) => {
        if (!sid || !line.text.trim()) return;
        setAgentLiveStreams((prev) => {
          const cur = prev[sid] ?? [];
          if (cur.length > 0 && cur[cur.length - 1].text === line.text) return prev;
          const next = [...cur, line].slice(-8);
          return { ...prev, [sid]: next };
        });
      };

      void listenEvent<{ session_id?: string | null; data?: Record<string, unknown> }>(
        'hub_coding_remote_mirror',
        (payload) => {
          if (gone || !payload) return;
          const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
          const sid =
            (typeof payload.session_id === 'string' && payload.session_id.trim()) ||
            (typeof data.session_id === 'string' && data.session_id.trim()) ||
            (typeof data.conversation_id === 'string' && data.conversation_id.trim()) ||
            '';
          if (!sid) return;
          const rawKind = String(data.kind ?? data.event ?? data.type ?? '').trim().toLowerCase();
          if (rawKind === 'token' || rawKind === 'delta') return;
          const text =
            (typeof data.text === 'string' && data.text.trim()) ||
            (typeof data.line === 'string' && data.line.trim()) ||
            (typeof data.summary === 'string' && data.summary.trim()) ||
            (typeof data.message === 'string' && data.message.trim()) ||
            (typeof data.tool === 'string' && data.tool.trim()) ||
            '';
          if (!text) return;
          const lineKind: LiveAgentStreamLine['kind'] =
            data.guide === true || rawKind === 'guide'
              ? 'guide'
              : rawKind === 'tool' || rawKind === 'tool_call' || rawKind === 'tool_result'
                ? 'tool'
                : 'step';
          const okVal = typeof data.ok === 'boolean' ? data.ok : rawKind === 'error' ? false : undefined;
          pushAgentStreamLine(sid, {
            id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: lineKind,
            text: text.slice(0, 140),
            ok: okVal,
          });
        }
      ).then((unlisten) => {
        if (gone) unlisten();
        else offs.push(unlisten);
      });

      void listenEvent<{ action?: string; data?: Record<string, unknown> }>(
        'hub_agents_poke',
        (evt) => {
          if (gone || !evt) return;
          const data = (evt.data && typeof evt.data === 'object' ? evt.data : {}) as Record<string, unknown>;
          const sid = String(data.session_id ?? data.agent_id ?? data.id ?? '').trim();
          const text =
            (typeof data.current_action === 'string' && data.current_action.trim()) ||
            (typeof data.step === 'string' && data.step.trim()) ||
            (typeof data.summary === 'string' && data.summary.trim()) ||
            (typeof data.task === 'string' && data.task.trim()) ||
            '';
          if (!sid || !text) return;
          pushAgentStreamLine(sid, {
            id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: 'step',
            text: text.slice(0, 140),
          });
        }
      ).then((unlisten) => {
        if (gone) unlisten();
        else offs.push(unlisten);
      });
    }
    return () => {
      gone = true;
      offs.forEach((u) => u());
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('webbee-foreground-resume', onForegroundResume);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    clientSurface,
    currentUserId,
    loadConversations,
    loadCloudShares,
    loadMessages,
    resolveThreadOwnerId,
    selectedConvRef,
    sendingRef,
    setAgentLiveStreams,
    setConversations,
    setMessages,
    setSelectedConv,
    setStreamingText,
    updateProjectsState,
  ]);
}
