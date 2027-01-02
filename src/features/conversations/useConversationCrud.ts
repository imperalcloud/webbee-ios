import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { api } from '../../lib/api';
import {
  isDraftConversationId,
  localStore,
  sortConversationsCanonical,
} from '../../lib/localStore';
import { isPreviewRuntime } from '../../lib/ui-helpers';
import {
  assignCloudConversationProject,
  assignConversationToProject,
  createCloudChatProject,
  createProject,
  deleteCloudChatProject,
  deleteProject,
  removeConversationFromProjects,
  renameCloudChatProject,
  renameProject,
  setConversationPinnedLocal,
  type ChatProjectsState,
} from './chatProjectsStore';
import { formatConversationForShare, shareTextContent, type ShareResult } from '../../lib/shareChat';
import type { MobileShareAccessTarget } from '../../components/MobileShareAccessSheet';
import type { ShareSheetState } from './ConversationOverlays';
import type { ConversationMessage, ConversationSummary } from '../../types';

export interface UseConversationCrudOptions {
  isRu: boolean;
  t: (key: string) => string;
  clientSurface: string;
  isMobileSurface: boolean;
  selectedConv: ConversationSummary | null;
  selectedConvRef: MutableRefObject<ConversationSummary | null>;
  selectedProjectId: string | null;
  setSelectedProjectId: Dispatch<SetStateAction<string | null>>;
  messages: ConversationMessage[];
  projectsState: ChatProjectsState;
  projectsStateRef: MutableRefObject<ChatProjectsState>;
  setProjectsState: Dispatch<SetStateAction<ChatProjectsState>>;
  updateProjectsState: (updater: (prev: ChatProjectsState) => ChatProjectsState) => void;
  setConversations: Dispatch<SetStateAction<ConversationSummary[]>>;
  setSelectedConv: Dispatch<SetStateAction<ConversationSummary | null>>;
  setMessages: Dispatch<SetStateAction<ConversationMessage[]>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setCreatingProject: Dispatch<SetStateAction<boolean>>;
  setShareAccessTarget: Dispatch<SetStateAction<MobileShareAccessTarget | null>>;
  setShareSheetState: Dispatch<SetStateAction<ShareSheetState>>;
  skipNextLoadForConvIdRef: MutableRefObject<string | null>;
  showShareToast: (msg: string) => void;
  shareChatSignal: number;
}

export function useConversationCrud({
  isRu,
  t,
  clientSurface,
  isMobileSurface,
  selectedConv,
  selectedConvRef,
  selectedProjectId,
  setSelectedProjectId,
  messages,
  projectsState,
  projectsStateRef,
  setProjectsState,
  updateProjectsState,
  setConversations,
  setSelectedConv,
  setMessages,
  setError,
  setCreatingProject,
  setShareAccessTarget,
  setShareSheetState,
  skipNextLoadForConvIdRef,
  showShareToast,
  shareChatSignal,
}: UseConversationCrudOptions) {
  const handleCreateNewChat = useCallback(
    async (
      initialTitle?: string,
      projectIdOverride?: string | null,
      skipInitialMessagesLoad = false,
      draftIdToPromote?: string | null
    ): Promise<ConversationSummary | null> => {
      const brandTitle = isMobileSurface ? 'Webbee Mobile' : 'Webbee Desktop';
      const title =
        (initialTitle || '').trim() ||
        `${brandTitle} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const activeProjectId =
        projectIdOverride !== undefined ? projectIdOverride || undefined : selectedProjectId || undefined;
      const cleanDraftId =
        draftIdToPromote && isDraftConversationId(draftIdToPromote) ? draftIdToPromote.trim() : null;

      let created: ConversationSummary;
      if (isTauriEnvironment()) {
        created = await invokeCommand<ConversationSummary>('create_conversation', {
          title,
          project_id: activeProjectId ?? null,
        });
      } else {
        const raw = await api.createConversation(title, undefined, activeProjectId ?? null);
        created = {
          id: String(raw.id || raw.conversation_id || ''),
          title: String(raw.title || title),
          room_id: '',
          room_name: '',
          surface: String(raw.primary_surface || raw.surface || clientSurface),
          updated_at: new Date().toISOString(),
          message_count: 0,
          project_id: activeProjectId ?? null,
        };
      }
      if (!created.id) throw new Error('Server did not return conversation id');
      if (activeProjectId) {
        updateProjectsState((prev) => assignConversationToProject(prev, created.id, activeProjectId));
      }
      if (skipInitialMessagesLoad) {
        skipNextLoadForConvIdRef.current = created.id;
      }
      if (cleanDraftId) {
        void localStore.promoteDraft(cleanDraftId, created);
        setConversations((prev) =>
          sortConversationsCanonical([
            created,
            ...prev.filter((c) => c.id !== cleanDraftId && c.id !== created.id),
          ])
        );
      } else {
        void localStore.upsertConversations([created]);
        setConversations((prev) =>
          sortConversationsCanonical([created, ...prev.filter((c) => c.id !== created.id)])
        );
      }
      setSelectedConv(created);
      return created;
    },
    [
      clientSurface,
      isMobileSurface,
      selectedProjectId,
      skipNextLoadForConvIdRef,
      setConversations,
      setSelectedConv,
      updateProjectsState,
    ]
  );

  const handleRenameConversation = useCallback(
    async (convId: string, nextTitleInput: string) => {
      const nextTitle = nextTitleInput.trim();
      if (!nextTitle) return;
      try {
        if (!isDraftConversationId(convId)) {
          await invokeCommand('rename_conversation', {
            conversation_id: convId,
            title: nextTitle,
          });
        }
        void localStore.patchConversation(convId, { title: nextTitle });
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, title: nextTitle } : c))
        );
        if (selectedConv?.id === convId) {
          setSelectedConv((prev) => (prev ? { ...prev, title: nextTitle } : null));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [selectedConv?.id, setConversations, setError, setSelectedConv]
  );

  const handleDeleteConversation = useCallback(
    async (convId: string, skipConfirm = false) => {
      if (!skipConfirm && typeof window !== 'undefined' && !window.confirm(t('chat.delete_confirm'))) {
        return;
      }
      try {
        if (!isDraftConversationId(convId)) {
          await invokeCommand('delete_conversation', { conversation_id: convId });
        }
        void localStore.deleteConversation(convId);
        setConversations((prev) => prev.filter((c) => c.id !== convId));
        updateProjectsState((prev) => removeConversationFromProjects(prev, convId));
        if (selectedConv?.id === convId) {
          void localStore.stopConversationEventsStream(convId);
          setSelectedConv(null);
          setMessages([]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [selectedConv?.id, setConversations, setError, setMessages, setSelectedConv, t, updateProjectsState]
  );

  const handleTogglePinConversation = useCallback(
    async (conv: ConversationSummary) => {
      const currentlyPinned = Boolean(conv.pinned) || projectsState.pinnedIds.includes(conv.id);
      const nextPinned = !currentlyPinned;
      updateProjectsState((prev) => setConversationPinnedLocal(prev, conv.id, nextPinned));
      setConversations((prev) =>
        sortConversationsCanonical(
          prev.map((c) => (c.id === conv.id ? { ...c, pinned: nextPinned } : c))
        )
      );
      if (selectedConv?.id === conv.id) {
        setSelectedConv((prev) => (prev ? { ...prev, pinned: nextPinned } : null));
      }
      void localStore.patchConversation(conv.id, { pinned: nextPinned }, conv.owner_id ?? null);
      if (isPreviewRuntime() || isDraftConversationId(conv.id)) return;
      try {
        if (isTauriEnvironment()) {
          await invokeCommand('update_conversation', {
            conversation_id: conv.id,
            pinned: nextPinned,
          });
        } else {
          await api.updateConversation(conv.id, { pinned: nextPinned });
        }
      } catch (err) {
        // Revert optimistic pin on server failure
        updateProjectsState((prev) => setConversationPinnedLocal(prev, conv.id, currentlyPinned));
        setConversations((prev) =>
          sortConversationsCanonical(
            prev.map((c) => (c.id === conv.id ? { ...c, pinned: currentlyPinned } : c))
          )
        );
        void localStore.patchConversation(
          conv.id,
          { pinned: currentlyPinned },
          conv.owner_id ?? null
        );
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [projectsState.pinnedIds, selectedConv?.id, setConversations, setError, setSelectedConv, updateProjectsState]
  );

  const handleCreateProjectByName = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      setCreatingProject(false);
      if (!trimmed) return;
      if (isPreviewRuntime()) {
        updateProjectsState((prev) => createProject(prev, trimmed).state);
        return;
      }
      void createCloudChatProject(projectsStateRef.current, trimmed)
        .then((res) => {
          projectsStateRef.current = res.state;
          setProjectsState(res.state);
        })
        .catch(() => {
          updateProjectsState((prev) => createProject(prev, trimmed).state);
        });
    },
    [projectsStateRef, setCreatingProject, setProjectsState, updateProjectsState]
  );

  const handleRenameProjectSubmit = useCallback(
    (projectId: string, nextName: string) => {
      const trimmed = nextName.trim();
      if (!trimmed) return;
      if (isPreviewRuntime()) {
        updateProjectsState((prev) => renameProject(prev, projectId, trimmed));
        return;
      }
      void renameCloudChatProject(projectsStateRef.current, projectId, trimmed)
        .then((res) => {
          projectsStateRef.current = res.state;
          setProjectsState(res.state);
        })
        .catch(() => {
          updateProjectsState((prev) => renameProject(prev, projectId, trimmed));
        });
    },
    [projectsStateRef, setProjectsState, updateProjectsState]
  );

  const handleDeleteProject = useCallback(
    (projectId: string) => {
      if (selectedProjectId === projectId) {
        setSelectedProjectId(null);
      }
      setConversations((prev) =>
        prev.map((c) => (c.project_id === projectId ? { ...c, project_id: null } : c))
      );
      if (isPreviewRuntime()) {
        updateProjectsState((prev) => deleteProject(prev, projectId));
        return;
      }
      void deleteCloudChatProject(projectsStateRef.current, projectId)
        .then((res) => {
          projectsStateRef.current = res.state;
          setProjectsState(res.state);
        })
        .catch(() => {
          updateProjectsState((prev) => deleteProject(prev, projectId));
        });
    },
    [projectsStateRef, selectedProjectId, setConversations, setProjectsState, setSelectedProjectId, updateProjectsState]
  );

  const handleAssignConversationProject = useCallback(
    (convId: string, projectId: string | null) => {
      setConversations((prev) =>
        prev.map((c) => (c.id === convId ? { ...c, project_id: projectId } : c))
      );
      if (selectedConv?.id === convId) {
        setSelectedConv((prev) => (prev ? { ...prev, project_id: projectId } : null));
      }
      if (isPreviewRuntime()) {
        updateProjectsState((prev) => assignConversationToProject(prev, convId, projectId));
        return;
      }
      void assignCloudConversationProject(projectsStateRef.current, convId, projectId)
        .then((res) => {
          projectsStateRef.current = res.state;
          setProjectsState(res.state);
        })
        .catch(() => {
          updateProjectsState((prev) => assignConversationToProject(prev, convId, projectId));
        });
    },
    [projectsStateRef, selectedConv?.id, setConversations, setProjectsState, setSelectedConv, updateProjectsState]
  );

  const handleShareConversation = useCallback(
    async (convOverride?: ConversationSummary | null) => {
      const targetConv = convOverride ?? selectedConv;
      const title = targetConv?.title || (isRu ? 'Чат с Webbee' : 'Webbee Chat');
      const needsFetch = Boolean(
        convOverride && convOverride.id !== selectedConv?.id && !isPreviewRuntime()
      );
      setShareSheetState({
        open: true,
        title,
        messages: needsFetch ? [] : messages,
        loading: needsFetch,
      });
      if (needsFetch && convOverride) {
        try {
          const fetched = await invokeCommand<ConversationMessage[]>('get_conversation_messages', {
            conversation_id: convOverride.id,
            limit: 100,
          });
          setShareSheetState((prev) =>
            prev.open
              ? {
                  ...prev,
                  messages: Array.isArray(fetched) ? fetched : [],
                  loading: false,
                }
              : prev
          );
        } catch {
          setShareSheetState((prev) =>
            prev.open ? { ...prev, messages: [], loading: false } : prev
          );
        }
      }
    },
    [isRu, messages, selectedConv, setShareSheetState]
  );

  const handleShareSheetComplete = useCallback(
    (res: ShareResult) => {
      if (!res.ok) return;
      showShareToast(
        res.method === 'clipboard'
          ? isRu
            ? 'Чат скопирован для отправки'
            : 'Chat copied for sharing'
          : isRu
            ? 'Чат готов к отправке'
            : 'Chat shared'
      );
    },
    [isRu, showShareToast]
  );

  const handleShareMessage = useCallback(
    async (msg: ConversationMessage) => {
      const text = formatConversationForShare({
        title: selectedConv?.title || (isRu ? 'Сообщение Webbee' : 'Webbee message'),
        messages: [msg],
        isRu,
      });
      const res = await shareTextContent({
        title: selectedConv?.title || 'Webbee',
        text,
      });
      if (res.ok) {
        showShareToast(
          res.method === 'clipboard'
            ? isRu
              ? 'Сообщение скопировано'
              : 'Message copied'
            : isRu
              ? 'Сообщение отправлено в Share'
              : 'Message shared'
        );
      }
    },
    [isRu, selectedConv?.title, showShareToast]
  );

  const lastHandledShareSignalRef = useRef(shareChatSignal);
  const handleShareConversationRef = useRef(handleShareConversation);
  handleShareConversationRef.current = handleShareConversation;

  useEffect(() => {
    if (shareChatSignal > 0 && shareChatSignal !== lastHandledShareSignalRef.current) {
      lastHandledShareSignalRef.current = shareChatSignal;
      const cur = selectedConvRef.current;
      if (cur?.id && !isPreviewRuntime()) {
        setShareAccessTarget({
          resourceType: 'conversation',
          resourceId: cur.id,
          title: cur.title || (isRu ? 'Чат с Webbee' : 'Webbee Chat'),
          access: cur.access ?? null,
          ownerId: cur.owner_id ?? null,
          ownerLabel: cur.owner_label ?? null,
          myRole: cur.my_role ?? null,
          myRight: cur.my_right ?? null,
          shared: Boolean(cur.shared),
        });
      } else {
        void handleShareConversationRef.current();
      }
    }
  }, [shareChatSignal, isRu, selectedConvRef, setShareAccessTarget]);

  return {
    handleCreateNewChat,
    handleRenameConversation,
    handleDeleteConversation,
    handleTogglePinConversation,
    handleCreateProjectByName,
    handleRenameProjectSubmit,
    handleDeleteProject,
    handleAssignConversationProject,
    handleShareConversation,
    handleShareSheetComplete,
    handleShareMessage,
  };
}
