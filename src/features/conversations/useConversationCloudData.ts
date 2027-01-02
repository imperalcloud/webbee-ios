import {
  useCallback,
  useEffect,
  useMemo,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { api } from '../../lib/api';
import {
  isDraftConversationId,
  localStore,
  mergeMessagesCanonical,
  sortConversationsCanonical,
} from '../../lib/localStore';
import { isPreviewRuntime } from '../../lib/ui-helpers';
import { classifyConversationChannel } from '../../lib/channelGroups';
import { resolveCrossAccountOwnerId } from '../../lib/access';
import { buildPreviewConversations } from './conversationHelpers';
import {
  mergeServerPinnedIds,
  syncCloudChatProjects,
  type ChatProjectsState,
} from './chatProjectsStore';
import { resolveDesktopAgentName, type LiveAgentSession } from '../verification/verificationApi';
import type {
  CentralShareGrant,
  ChatProject,
  ConversationMessage,
  ConversationSummary,
  RoomGroup,
  RoomsSnapshot,
  SharedWithMeItem,
  VoiceReplyPref,
} from '../../types';

export interface UseConversationCloudDataOptions {
  currentUserId: string | null;
  clientSurface: string;
  initialEmptyChat: boolean;
  isRu: boolean;
  selectedConvRef: MutableRefObject<ConversationSummary | null>;
  didInitialAutoSelectRef: MutableRefObject<boolean>;
  projectsState: ChatProjectsState;
  projectsStateRef: MutableRefObject<ChatProjectsState>;
  setProjectsState: Dispatch<SetStateAction<ChatProjectsState>>;
  updateProjectsState: (updater: (prev: ChatProjectsState) => ChatProjectsState) => void;
  cloudShares: CentralShareGrant[];
  setCloudShares: Dispatch<SetStateAction<CentralShareGrant[]>>;
  projectMemberCounts: Record<string, number>;
  setProjectMemberCounts: Dispatch<SetStateAction<Record<string, number>>>;
  setSharedWithMeCount: Dispatch<SetStateAction<number>>;
  setConversations: Dispatch<SetStateAction<ConversationSummary[]>>;
  setSelectedConv: Dispatch<SetStateAction<ConversationSummary | null>>;
  setMessages: Dispatch<SetStateAction<ConversationMessage[]>>;
  setLoadingList: Dispatch<SetStateAction<boolean>>;
  setLoadingMessages: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setVoicePref: Dispatch<SetStateAction<VoiceReplyPref>>;
  showShareToast: (msg: string) => void;
}

export function useConversationCloudData({
  currentUserId,
  clientSurface,
  initialEmptyChat,
  isRu,
  selectedConvRef,
  didInitialAutoSelectRef,
  projectsState,
  projectsStateRef,
  setProjectsState,
  updateProjectsState,
  cloudShares,
  setCloudShares,
  projectMemberCounts,
  setProjectMemberCounts,
  setSharedWithMeCount,
  setConversations,
  setSelectedConv,
  setMessages,
  setLoadingList,
  setLoadingMessages,
  setError,
  setVoicePref,
  showShareToast,
}: UseConversationCloudDataOptions) {
  const loadConversations = useCallback(
    async (selectId?: string) => {
      if (isPreviewRuntime()) {
        const previewList = buildPreviewConversations(isRu);
        setConversations(previewList);
        setSelectedConv((prev) => {
          if (initialEmptyChat && !selectId) return null;
          return prev || previewList[0] || null;
        });
        setError(null);
        setLoadingList(false);
        return;
      }
      setError(null);
      try {
        const raw = await invokeCommand<RoomGroup[] | RoomsSnapshot>('list_rooms_and_conversations');
        const ownList = Array.isArray(raw)
          ? raw.flatMap((r) => r.conversations || [])
          : raw?.conversations || [];
        // In Tauri, Rust list_rooms_and_conversations already fetches /v1/conversations and /v1/conversations/shared in parallel.
        const sharedList = isTauriEnvironment()
          ? []
          : await api.listSharedConversations(100).catch(() => []);
        const list = [...ownList, ...sharedList];

        const dedup = new Map<string, ConversationSummary>();
        for (const item of list) {
          if (!item?.id) continue;
          const prev = dedup.get(item.id);
          if (!prev) {
            dedup.set(item.id, item);
          } else {
            dedup.set(item.id, {
              ...prev,
              ...item,
              owner_id: item.owner_id || prev.owner_id || null,
              owner_label: item.owner_label || prev.owner_label || null,
              access: item.access ?? prev.access ?? null,
              my_role: item.my_role || prev.my_role || null,
              my_right: item.my_right || prev.my_right || null,
              direction: item.direction || prev.direction || null,
              via: item.via || prev.via || null,
              share_id: item.share_id || prev.share_id || null,
              project_id: item.project_id || prev.project_id || null,
              shared: Boolean(item.shared || prev.shared),
            });
          }
        }
        const sorted = sortConversationsCanonical(Array.from(dedup.values()));
        setConversations((prev) => {
          const localDrafts = prev.filter((c) => c.is_draft || isDraftConversationId(c.id));
          const merged = localDrafts.length > 0 ? [...localDrafts, ...sorted] : sorted;
          return sortConversationsCanonical(merged);
        });
        void localStore.upsertConversations(sorted);
        updateProjectsState((prev) => mergeServerPinnedIds(prev, sorted));
        void syncCloudChatProjects(projectsStateRef.current, sorted)
          .then((synced) => {
            projectsStateRef.current = synced;
            setProjectsState(synced);
            void localStore.replaceEntityCache('projects', synced.projects);
          })
          .catch(() => {});
        setSelectedConv((prev) => {
          if (selectId) {
            didInitialAutoSelectRef.current = true;
            return sorted.find((c) => c.id === selectId) || prev;
          }
          if (prev) {
            if (prev.room_id === 'agent' && prev.surface === 'agent') {
              return prev;
            }
            return sorted.find((c) => c.id === prev.id) || prev;
          }
          if (didInitialAutoSelectRef.current || initialEmptyChat) {
            return null;
          }
          didInitialAutoSelectRef.current = true;
          const preferredKind =
            clientSurface === 'ios' ? 'ios' : clientSurface === 'android-phone' ? 'mobile' : 'desktop';
          return (
            sorted.find(
              (c) =>
                classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>)
                  .kind === preferredKind
            ) ||
            sorted[0] ||
            null
          );
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingList(false);
      }
    },
    [
      clientSurface,
      didInitialAutoSelectRef,
      initialEmptyChat,
      isRu,
      projectsStateRef,
      setConversations,
      setError,
      setLoadingList,
      setProjectsState,
      setSelectedConv,
      updateProjectsState,
    ]
  );

  const loadCloudShares = useCallback(async () => {
    if (isPreviewRuntime()) {
      setSharedWithMeCount(2);
      setCloudShares([
        {
          id: 'shr_preview_proj_ag_1',
          resource_type: 'project',
          resource_id: 'proj_preview_core',
          resource_label: 'Imperal Core',
          grantee_kind: 'agent',
          grantee_id: 'marathon-master-sa584e1',
          grantee_label: 'Webbee Master',
          right: 'work',
          role: 'work',
          direction: 'outgoing',
          status: 'active',
        },
        {
          id: 'shr_preview_proj_u_1',
          resource_type: 'project',
          resource_id: 'proj_preview_core',
          resource_label: 'Imperal Core',
          grantee_kind: 'user',
          grantee_id: 'alex@imperal.io',
          grantee_label: 'Alex',
          right: 'work',
          role: 'work',
          direction: 'outgoing',
          status: 'active',
        },
      ]);
      updateProjectsState((prev) => {
        if (prev.projects.length > 0) return prev;
        return {
          ...prev,
          projects: [
            {
              id: 'proj_preview_core',
              name: 'Imperal Core',
              shared: true,
              member_count: 1,
            },
          ],
          convProjectMap: {
            ...prev.convProjectMap,
            preview_desktop_1: 'proj_preview_core',
          },
        };
      });
      return;
    }
    try {
      const [res, swm] = await Promise.all([
        api.listCentralShares({ direction: 'all' }),
        api.listSharedWithMe(),
      ]);
      if (res.ok) {
        const activeShares = res.shares.filter(
          (s) => !s.revoked && s.status !== 'revoked' && s.status !== 'expired'
        );
        setCloudShares(activeShares);
        void localStore.replaceEntityCache('cloud_shares', activeShares);
      }
      if (swm.ok) {
        setSharedWithMeCount(swm.items.length);
        void localStore.replaceEntityCache('shared_with_me', swm.items);
      }
    } catch {
      // keep previous shares on transient network failure
    }
  }, [setCloudShares, setSharedWithMeCount, updateProjectsState]);

  const handleAssignAgentProject = useCallback(
    async (agent: LiveAgentSession, projectId: string | null) => {
      const targetProj = projectId
        ? projectsStateRef.current.projects.find((p) => p.id === projectId) || null
        : null;
      const agentIds = new Set(
        [agent.id, agent.conversation_id].filter((x): x is string => Boolean(x))
      );
      const existingShares = cloudShares.filter(
        (s) =>
          s.resource_type === 'project' &&
          s.grantee_kind === 'agent' &&
          typeof s.grantee_id === 'string' &&
          agentIds.has(s.grantee_id) &&
          !s.revoked &&
          s.status !== 'revoked' &&
          s.status !== 'expired'
      );

      if (isPreviewRuntime()) {
        setCloudShares((prev) => {
          const kept = prev.filter(
            (s) =>
              !(
                s.resource_type === 'project' &&
                s.grantee_kind === 'agent' &&
                typeof s.grantee_id === 'string' &&
                agentIds.has(s.grantee_id)
              )
          );
          if (!projectId) return kept;
          return [
            ...kept,
            {
              id: `shr_local_ag_${Date.now()}`,
              resource_type: 'project',
              resource_id: projectId,
              resource_label: targetProj?.name || projectId,
              grantee_kind: 'agent',
              grantee_id: agent.id,
              grantee_label: resolveDesktopAgentName(agent),
              right: 'work',
              role: 'work',
              direction: 'outgoing',
              status: 'active',
            },
          ];
        });
        showShareToast(
          projectId
            ? isRu
              ? `Агент назначен в «${targetProj?.name || 'проект'}»`
              : `Agent assigned to “${targetProj?.name || 'project'}”`
            : isRu
              ? 'Агент перенесён в Чаты'
              : 'Agent moved to Chats'
        );
        return;
      }

      try {
        for (const sh of existingShares) {
          if (sh.resource_id !== projectId) {
            await api.revokeCentralShare(sh.id);
          }
        }
        const alreadyInTarget =
          projectId !== null && existingShares.some((s) => s.resource_id === projectId);
        if (projectId && !alreadyInTarget) {
          const created = await api.createCentralShare({
            resource_type: 'project',
            resource_id: projectId,
            resource_label: targetProj?.name || projectId,
            grantee_kind: 'agent',
            grantee_id: agent.id,
            grantee_label: resolveDesktopAgentName(agent),
            right: 'work',
          });
          if (!created.ok) {
            setError(
              created.error ||
                (isRu ? 'Не удалось назначить агента в проект' : 'Failed to assign agent')
            );
            return;
          }
        }
        await loadCloudShares();
        showShareToast(
          projectId
            ? isRu
              ? `Агент назначен в «${targetProj?.name || 'проект'}»`
              : `Agent assigned to “${targetProj?.name || 'project'}”`
            : isRu
              ? 'Агент перенесён в Чаты'
              : 'Agent moved to Chats'
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [cloudShares, isRu, loadCloudShares, projectsStateRef, setCloudShares, setError, showShareToast]
  );

  const agentProjectMap = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const s of cloudShares) {
      if (
        s.resource_type === 'project' &&
        s.grantee_kind === 'agent' &&
        s.resource_id &&
        s.grantee_id &&
        !s.revoked &&
        s.status !== 'revoked' &&
        s.status !== 'expired'
      ) {
        map[s.grantee_id] = s.resource_id;
      }
    }
    return map;
  }, [cloudShares]);

  const loadProjectMemberCounts = useCallback(
    async (projects: ChatProjectsState['projects']) => {
      if (isPreviewRuntime() || projects.length === 0) return;
      const entries = await Promise.all(
        projects.map(async (proj) => {
          const res = await api.getProjectMembers(proj.id).catch(() => null);
          if (!res?.ok) return null;
          const activeCount = res.members.filter(
            (m) => m.status !== 'revoked' && m.status !== 'expired'
          ).length;
          // Show unified member count (people + agents) for shared projects or projects with >1 member
          if (activeCount > 1 || proj.shared || (res.my_role && res.my_role !== 'owner')) {
            return [proj.id, activeCount] as const;
          }
          return [proj.id, 0] as const;
        })
      );
      const next: Record<string, number> = {};
      for (const pair of entries) {
        if (pair && pair[1] > 0) {
          next[pair[0]] = pair[1];
        }
      }
      setProjectMemberCounts(next);
    },
    [setProjectMemberCounts]
  );

  useEffect(() => {
    void loadProjectMemberCounts(projectsState.projects);
  }, [projectsState.projects, loadProjectMemberCounts]);

  const projectShareCounts = useMemo<Record<string, number>>(() => {
    const sets = new Map<string, Set<string>>();
    for (const s of cloudShares) {
      if (
        s.resource_type === 'project' &&
        (s.grantee_kind === 'user' || s.grantee_kind === 'agent') &&
        s.resource_id &&
        !s.revoked &&
        s.status !== 'revoked' &&
        s.status !== 'expired'
      ) {
        const key = `${s.grantee_kind}:${(s.grantee_id || s.invite_email || s.id).toLowerCase()}`;
        const cur = sets.get(s.resource_id) ?? new Set<string>();
        cur.add(key);
        sets.set(s.resource_id, cur);
      }
    }
    const counts: Record<string, number> = {};
    for (const [pid, set] of sets.entries()) {
      counts[pid] = set.size;
    }
    // Canonical GET /v1/chat/projects/{project_id}/members count (unified people + agents) takes precedence
    for (const [pid, count] of Object.entries(projectMemberCounts)) {
      if (count > 0) {
        counts[pid] = count;
      }
    }
    return counts;
  }, [cloudShares, projectMemberCounts]);

  /**
   * Resolves the canonical cross-account `owner_id` for a conversation or agent,
   * inheriting from its parent shared project or active incoming share when the
   * child conversation row lacks an explicit owner_id.
   */
  const resolveThreadOwnerId = useCallback(
    (conv?: ConversationSummary | null, agent?: LiveAgentSession | null): string | null => {
      const cleanCurrentUid = typeof currentUserId === 'string' ? currentUserId.trim() : '';
      const isForeign = (id: string | null | undefined): string | null => {
        const trimmed = typeof id === 'string' ? id.trim() : '';
        if (!trimmed) return null;
        if (cleanCurrentUid && trimmed === cleanCurrentUid) return null;
        return trimmed;
      };
      const fromConv = isForeign(resolveCrossAccountOwnerId(conv, cleanCurrentUid));
      if (fromConv) return fromConv;
      const fromAgent = isForeign(resolveCrossAccountOwnerId(agent, cleanCurrentUid));
      if (fromAgent) return fromAgent;
      const pid =
        conv?.project_id ||
        (conv?.id ? projectsStateRef.current.convProjectMap[conv.id] : undefined) ||
        agent?.project_id ||
        null;
      if (pid) {
        const proj = projectsStateRef.current.projects.find((p) => p.id === pid);
        const fromProj = isForeign(resolveCrossAccountOwnerId(proj, cleanCurrentUid));
        if (fromProj) return fromProj;
        if (proj?.shared) {
          const projOwner = isForeign(proj.owner_id);
          if (projOwner) return projOwner;
        }
      }
      // Fallback to active incoming share grants (covers chats inside shared projects before backend attaches access.owner_id)
      const matchingShare = cloudShares.find((s) => {
        if (s.revoked || s.status === 'revoked' || s.status === 'expired') return false;
        if (s.direction === 'outgoing') return false;
        if (conv?.id && s.resource_type === 'conversation' && s.resource_id === conv.id) return true;
        if (pid && s.resource_type === 'project' && s.resource_id === pid) return true;
        if (agent?.id && s.resource_type === 'agent' && s.resource_id === agent.id) return true;
        return false;
      });
      if (matchingShare) {
        const shareOwner = isForeign(
          (typeof matchingShare.owner_id === 'string' && matchingShare.owner_id.trim()) ||
            (typeof matchingShare.granted_by === 'string' && matchingShare.granted_by.trim()) ||
            (typeof matchingShare.access?.owner_id === 'string' &&
              matchingShare.access.owner_id.trim()) ||
            ''
        );
        if (shareOwner) return shareOwner;
      }
      if (conv?.shared) {
        const convOwner = isForeign(conv.owner_id);
        if (convOwner) return convOwner;
      }
      if (agent?.shared) {
        const agentOwner = isForeign(agent.owner_id);
        if (agentOwner) return agentOwner;
      }
      return null;
    },
    [cloudShares, currentUserId, projectsStateRef]
  );

  const loadMessages = useCallback(
    async (convId: string, ownerId?: string | null, silent = false) => {
      if (isPreviewRuntime()) {
        const now = Date.now();
        setMessages([
          {
            id: 'prev_msg_1',
            role: 'user',
            content: isRu
              ? 'Проверь статус **cloud-агентов** и покажи короткий список задач:\n- 2-step confirmation без девайсов\n- Логи в Activity Center'
              : 'Check **cloud agents** status and summarize:\n- 2-step confirmation without devices\n- Logs in Activity Center',
            created_at: new Date(now - 5 * 60_000).toISOString(),
            surface: 'ios',
          },
          {
            id: 'prev_msg_2',
            role: 'user',
            surface: 'agent',
            content: isRu
              ? '[MESSAGE FROM ANOTHER AGENT -- Webbee, conversation=marathon-master-sa584e1]\n(about: Контракт Activity Center и статусы сессий)\nВсе 4 префикса Redis ACL обновлены. Простаивающие сессии теперь отдают `busy=false` и `activity_state="idle"`.'
              : '[MESSAGE FROM ANOTHER AGENT -- Webbee, conversation=marathon-master-sa584e1]\n(about: Activity Center contract & session states)\nAll 4 Redis ACL prefixes updated. Idle sessions now report `busy=false` and `activity_state="idle"`.',
            created_at: new Date(now - 3 * 60_000).toISOString(),
          },
          {
            id: 'prev_msg_3',
            role: 'assistant',
            content: isRu
              ? 'Готово! Проверила оба контура:\n\n1. **2-Step Confirmation Gate** теперь отвечает только за подтверждения AI-действий.\n2. **Activity Center** показывает живых агентов (с честным статусом `Простаивает` / `Работает` / `Ждёт ответа`) и журнал решений.'
              : 'Done! Verified both flows:\n\n1. **2-Step Confirmation Gate** now focuses strictly on AI action approvals.\n2. **Activity Center** shows live agents (`Idle` / `Working` / `Waiting`) and the decisions log.',
            created_at: new Date(now - 60_000).toISOString(),
            surface: 'ios',
          },
        ]);
        setError(null);
        setLoadingMessages(false);
        return;
      }
      const cleanOwner = typeof ownerId === 'string' && ownerId.trim() ? ownerId.trim() : null;

      // 1. 0 ms Local-First SQLite hydration before network
      let localMaxSeq = 0;
      let hydratedFromCache = false;
      if (isTauriEnvironment()) {
        const [cached, storedMaxSeq] = await Promise.all([
          localStore.listMessages(convId, cleanOwner, 150),
          localStore.maxSeq(convId, cleanOwner),
        ]);
        localMaxSeq = storedMaxSeq;
        if (cached.length > 0) {
          hydratedFromCache = true;
          setMessages((prev) =>
            selectedConvRef.current?.id === convId && prev.length > 0
              ? mergeMessagesCanonical(prev, cached)
              : cached
          );
          for (const m of cached) {
            if (typeof m.seq === 'number' && m.seq > localMaxSeq) localMaxSeq = m.seq;
          }
        }
      }

      if (isDraftConversationId(convId)) {
        if (!hydratedFromCache) setMessages([]);
        setError(null);
        setLoadingMessages(false);
        return;
      }

      if (!silent && !hydratedFromCache) {
        setLoadingMessages(true);
        setError(null);
      }
      try {
        // 2. Channel C incremental delta catch-up (`after_seq`) ONLY when local SQLite actually hydrated messages
        const afterSeqParam = hydratedFromCache && localMaxSeq > 0 ? localMaxSeq : null;
        const fetchMessagesWithOwner = async (targetOwner: string | null) =>
          isTauriEnvironment()
            ? await invokeCommand<ConversationMessage[]>('get_conversation_messages', {
                conversation_id: convId,
                limit: 100,
                owner_id: targetOwner,
                ...(afterSeqParam ? { after_seq: afterSeqParam } : {}),
              })
            : await api.getConversationMessages(
                convId,
                100,
                targetOwner,
                afterSeqParam ? { after_seq: afterSeqParam } : undefined
              );

        let effectiveOwner = cleanOwner;
        let list: ConversationMessage[];
        try {
          list = await fetchMessagesWithOwner(effectiveOwner);
        } catch (primaryErr) {
          const errText = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
          const isNotFoundOrForbidden = /\b(403|404)\b|not\s*found|forbidden/i.test(errText);
          if (!isNotFoundOrForbidden) throw primaryErr;
          // Fallback for shared-project chats: if owner_id was missing or mismatched, retry with alternate owner scope
          const fallbackOwner = effectiveOwner
            ? null
            : resolveThreadOwnerId(selectedConvRef.current, null);
          if (fallbackOwner === effectiveOwner) throw primaryErr;
          effectiveOwner = fallbackOwner;
          list = await fetchMessagesWithOwner(effectiveOwner);
        }
        const incoming = Array.isArray(list) ? list : [];
        if (incoming.length > 0) {
          void localStore.upsertMessages(convId, incoming, effectiveOwner);
        }
        if (afterSeqParam) {
          if (incoming.length > 0) {
            setMessages((prev) => mergeMessagesCanonical(prev, incoming));
          }
        } else {
          setMessages((prev) => {
            const pendingLocal = prev.filter(
              (m) => m.optimistic_state === 'pending' || m.optimistic_state === 'failed'
            );
            return pendingLocal.length > 0 ? mergeMessagesCanonical(pendingLocal, incoming) : incoming;
          });
        }
        let nextMaxSeq = localMaxSeq;
        for (const m of incoming) {
          if (typeof m.seq === 'number' && m.seq > nextMaxSeq) nextMaxSeq = m.seq;
        }
        if (nextMaxSeq > 0) {
          void localStore.markRead(convId, effectiveOwner, nextMaxSeq);
        }
      } catch (err) {
        if (silent || hydratedFromCache) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/\b404\b|not\s*found/i.test(msg)) {
          setMessages([]);
          setError(null);
        } else {
          setMessages([]);
          setError(msg);
        }
      } finally {
        if (!silent) {
          setLoadingMessages(false);
        }
      }
    },
    [isRu, resolveThreadOwnerId, selectedConvRef, setError, setLoadingMessages, setMessages]
  );

  // 0 ms Cold-Start Hydration from Local-First SQLite before network completes
  useEffect(() => {
    if (isPreviewRuntime() || !isTauriEnvironment()) return;
    let cancelled = false;
    void (async () => {
      const [cachedConvs, cachedProjects, cachedSwm, cachedShares] = await Promise.all([
        localStore.listConversations(false, currentUserId),
        localStore.getEntityCache<ChatProject>('projects'),
        localStore.getEntityCache<SharedWithMeItem>('shared_with_me'),
        localStore.getEntityCache<CentralShareGrant>('cloud_shares'),
      ]);
      if (cancelled) return;
      if (cachedConvs.length > 0) {
        setConversations((prev) => (prev.length > 0 ? prev : cachedConvs));
        setLoadingList(false);
        setSelectedConv((prev) => {
          if (prev || didInitialAutoSelectRef.current || initialEmptyChat) return prev;
          didInitialAutoSelectRef.current = true;
          const preferredKind =
            clientSurface === 'ios'
              ? 'ios'
              : clientSurface === 'android-phone'
                ? 'mobile'
                : 'desktop';
          return (
            cachedConvs.find(
              (c) =>
                classifyConversationChannel(
                  c as Partial<ConversationSummary> & Record<string, unknown>
                ).kind === preferredKind
            ) ||
            cachedConvs[0] ||
            null
          );
        });
      }
      if (cachedProjects.length > 0) {
        updateProjectsState((prev) =>
          prev.projects.length > 0 ? prev : { ...prev, projects: cachedProjects }
        );
      }
      if (cachedSwm.length > 0) {
        setSharedWithMeCount((prev) => (prev > 0 ? prev : cachedSwm.length));
      }
      if (cachedShares.length > 0) {
        setCloudShares((prev) => (prev.length > 0 ? prev : cachedShares));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    clientSurface,
    currentUserId,
    didInitialAutoSelectRef,
    initialEmptyChat,
    setCloudShares,
    setConversations,
    setLoadingList,
    setSelectedConv,
    setSharedWithMeCount,
    updateProjectsState,
  ]);

  useEffect(() => {
    void loadConversations();
    void loadCloudShares();
    if (!isPreviewRuntime()) {
      invokeCommand<VoiceReplyPref>('voice_get_reply_pref')
        .then((pref) => {
          if (pref && typeof pref === 'object') {
            const canonicalMode = pref.voice_reply_mode || pref.reply_mode;
            if (canonicalMode) {
              setVoicePref({ ...pref, reply_mode: canonicalMode });
            }
          }
        })
        .catch(() => {});
    }
  }, [loadConversations, loadCloudShares, setVoicePref]);

  return {
    loadConversations,
    loadCloudShares,
    handleAssignAgentProject,
    agentProjectMap,
    loadProjectMemberCounts,
    projectShareCounts,
    resolveThreadOwnerId,
    loadMessages,
  };
}
