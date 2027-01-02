import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  DFileUpload,
  DBadge,
} from '@imperal/ui-kit';
import {
  Send as SendIcon,
  Volume2,
  VolumeX,
  X,
  Coins,
  PanelLeftOpen,
  AlertCircle,
  Paperclip,
  Wrench,
} from 'lucide-react';
import { invokeCommand, listenEvent, isTauriEnvironment } from '../../lib/bridge';
import {
  CLIENT_KV_HYDRATED_EVENT,
  getClientKvString,
  setClientKvString,
} from '../../lib/clientKv';
import { api } from '../../lib/api';
import {
  createDraftConversationId,
  isDraftConversationId,
  localStore,
  sortConversationsCanonical,
} from '../../lib/localStore';
import { unlockWebbeeNotificationAudio } from '../../lib/notifications';
import { useI18n, isPreviewRuntime } from '../../lib/ui-helpers';
import {
  mobileAudioPlayer,
} from '../mobile/mobileVoice';
import {
  ChatBubble,
  ChatFeedItemWrapper,
  DEFAULT_VOICE_SPEED,
  HiveHome,
  normalizeVoiceSpeed,
  type Resident,
  type UnifiedSendShortcut,
  type UnifiedTtsReplyMode,
  type VoicePlaybackSpeed,
} from '@imperal/ui-kit/work';
import { VirtualizedChatFeed } from '@imperal/ui-kit/workspace';
import {
  revokeAttachmentPreviewUrl,
} from '../../lib/files';
import { canReleaseOnThisDevice } from '../../lib/deviceRelease';
import { MobileComposerIsland, type MobileComposerMode, type MobileComposerModel } from '../../components/MobileComposerIsland';
import { MobileWorkspaceSidebar } from '../../components/MobileWorkspaceSidebar';
import { MobileRemoteAgentBar, type LiveAgentStreamLine } from '../../components/MobileRemoteAgentBar';
import { MobileHubLiveSection } from '../../components/MobileHubLiveSection';
import {
  buildLiveActivityFeed,
  useLiveActivityStore,
  type LiveActivityFeed,
} from '../../lib/liveActivityStream';
import type { MobileShareAccessTarget } from '../../components/MobileShareAccessSheet';
import {
  formatAccessRoleLabel,
  formatAccessViaLabel,
  hasCapability,
  resolveCrossAccountOwnerId,
  resolveResourceAccess,
} from '../../lib/access';
import { coalesceConversationFeedMessages } from '../../lib/remoteAgentMessages';
import { getClientSurface } from '../mobile/platform';
import { GuideMessageBubble, TurnActivityBlock } from './TurnActivityBlock';
import {
  formatTurnPhaseLabel,
  type ActivityGroupEntry,
} from '../../lib/turnActivity';
import {
  getChannelLabel,
  getMessageChips,
  type NextStepChip,
  type TurnActionItem,
} from './conversationHelpers';
import { ConversationMessageItem } from './ConversationMessageItem';
import { ConversationOverlays, type ShareSheetState } from './ConversationOverlays';
import { useChatAttachments } from './useChatAttachments';
import { useConversationCloudData } from './useConversationCloudData';
import { useConversationCrud } from './useConversationCrud';
import { useConversationLiveSync } from './useConversationLiveSync';
import { useConversationTurnSend } from './useConversationTurnSend';
import { useTelegramConnect } from './useTelegramConnect';
import { useVoiceDictationRecorder } from './useVoiceDictationRecorder';
import {
  loadChatProjectsState,
  saveChatProjectsState,
  type ChatProjectsState,
} from './chatProjectsStore';
import {
  isRealLiveAgent,
  resolveDesktopAgentName,
  type LiveAgentSession,
} from '../verification/verificationApi';
import type {
  CentralShareGrant,
  ChatProject,
  PresenceParticipant,
  ConversationMessage,
  ConversationSummary,
  DesktopSettings,
  NavSection,
  VoiceReplyPref,
  WorkspaceProject,
} from '../../types';

export interface ConversationsViewProps {
  currentUserId?: string | null;
  userName?: string;
  userBalance?: number;
  settings?: DesktopSettings;
  resolvedTheme?: 'dark' | 'light';
  /** Mirrors Low Power Mode / data-effects="off" into VirtualizedChatFeed. */
  disableEffects?: boolean;
  activeProject?: WorkspaceProject | null;
  onSelectProject?: (project: WorkspaceProject | null) => void;
  onUpdateSettings?: (patch: Partial<DesktopSettings>) => void;
  onStatusChange?: (status: { running: boolean; waiting: boolean }) => void;
  onActiveSessionChange?: (sessionId: string | null) => void;
  onNavigate?: (nav: NavSection) => void;
  newChatSignal?: number;
  /** Enable integrated local Webbee Code agent sessions (true on Desktop, false on Mobile). */
  enableLocalCoding?: boolean;
  /** Opens full-screen Live Conversation voice overlay (mobile). */
  onOpenLiveVoice?: () => void;
  /** Hide the secondary chat sub-bar on mobile (MobileUltraShell hosts Threads + Title in its single top bar). */
  hideMobileSubBar?: boolean;
  /** Incrementing signal from MobileUltraShell's top-row Threads button to open the history drawer. */
  openThreadsSignal?: number;
  /** Incrementing signal from MobileUltraShell's Share button to share the active conversation. */
  shareChatSignal?: number;
  /** Reports the active conversation title back to MobileUltraShell's single top row. */
  onActiveTitleChange?: (title: string | null) => void;
  /** Reports whether the currently open thread is a regular chat or a Cloud/Local/MCP agent. */
  onActiveThreadKindChange?: (kind: 'chat' | 'cloud-agent' | 'local-agent' | 'mcp-agent') => void;
  /** Reports whether the active thread allows managing shares (gates MobileUltraShell Share action). */
  onActiveCanShareChange?: (canShare: boolean) => void;
  /** Canonical live agents from GET /v1/agents/live-sessions (strictly in left sidebar per ICNLI 2.1). */
  liveAgents?: LiveAgentSession[];
  /** Unified real-time Live Activity feed shared 1:1 with Dynamic Island. */
  liveActivityFeed?: LiveActivityFeed;
  liveAgentsRefreshing?: boolean;
  pokingAgentId?: string | null;
  onRefreshLiveAgents?: () => void;
  onPokeAgent?: (
    sessionId: string,
    prompt?: string,
    ownerId?: string | null
  ) => Promise<{ ok: boolean; status?: string; attachHint?: string; error?: string }>;
  /** Opens Security Center when tapping an agent waiting on user confirmation. */
  onOpenSecurityCenter?: () => void;
  /** Pending confirmation gates shown in canonical HiveHome. */
  pendingConfirmations?: React.ComponentProps<typeof HiveHome>['gates'];
  pendingGateId?: string | null;
  onDecideConfirmation?: React.ComponentProps<typeof HiveHome>['onDecide'];
  /** Preview overrides for loopback visual verification. */
  initialSidebarOpen?: boolean;
  initialEmptyChat?: boolean;
  /** Deep-link target from OS/push notification tap to select a specific conversation. */
  openConversationTarget?: { conversationId: string; seq: number } | null;
  /** Deep-link target agent id to highlight and expand in the left sidebar. */
  focusAgentId?: string | null;
  onClearFocusAgent?: () => void;
}

export const ConversationsView: React.FC<ConversationsViewProps> = ({
  currentUserId = null,
  userName = '',
  userBalance,
  settings: propSettings,
  resolvedTheme: _propResolvedTheme,
  disableEffects = false,
  activeProject: _activeProject,
  onSelectProject: _onSelectProject,
  onUpdateSettings: _propOnUpdateSettings,
  onStatusChange,
  onActiveSessionChange,
  onNavigate: _onNavigate,
  newChatSignal = 0,
  enableLocalCoding: _enableLocalCoding = false,
  onOpenLiveVoice,
  hideMobileSubBar = false,
  openThreadsSignal = 0,
  shareChatSignal = 0,
  onActiveTitleChange,
  onActiveThreadKindChange,
  onActiveCanShareChange,
  liveAgents = [],
  liveActivityFeed: propLiveActivityFeed,
  liveAgentsRefreshing: _liveAgentsRefreshing = false,
  pokingAgentId = null,
  onRefreshLiveAgents: _onRefreshLiveAgents,
  onPokeAgent,
  onOpenSecurityCenter,
  pendingConfirmations = [],
  pendingGateId = null,
  onDecideConfirmation,
  initialSidebarOpen = false,
  initialEmptyChat = false,
  openConversationTarget = null,
  focusAgentId = null,
  onClearFocusAgent: _onClearFocusAgent,
}) => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';
  const notificationSettingsRef = useRef({
    notifications_desktop: propSettings?.notifications_desktop ?? true,
    notifications_sound: propSettings?.notifications_sound ?? true,
    language: propSettings?.language ?? (isRu ? 'ru' : 'en'),
  });
  notificationSettingsRef.current = {
    notifications_desktop: propSettings?.notifications_desktop ?? true,
    notifications_sound: propSettings?.notifications_sound ?? true,
    language: propSettings?.language ?? (isRu ? 'ru' : 'en'),
  };

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);

  const handlePauseDataPlane = useCallback((paused: boolean) => {
    void localStore.mediaCacheSetPaused(paused);
  }, []);

  const estimateFeedItemSize = useCallback(
    (item: { cleanText?: string; message: ConversationMessage; steps?: unknown[] }) => {
      const textLen = (item.cleanText || item.message.content || '').length;
      const stepCount = Array.isArray(item.steps) ? item.steps.length : 0;
      const attachmentCount = Array.isArray(item.message.attachments)
        ? item.message.attachments.length
        : 0;
      return 78 + Math.min(360, Math.ceil(textLen / 40) * 20) + (stepCount > 0 ? 54 : 0) + (attachmentCount > 0 ? 42 : 0);
    },
    []
  );
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const selectedConvRef = useRef<ConversationSummary | null>(null);
  selectedConvRef.current = selectedConv;
  const observedAgentRef = useRef<LiveAgentSession | null>(null);
  const handlePokeSidebarAgentRef = useRef<
    ((agentId: string, prompt?: string, explicitOwnerId?: string | null) => Promise<void>) | null
  >(null);
  const messagesRef = useRef<ConversationMessage[]>([]);
  messagesRef.current = messages;
  const sendingRef = useRef(false);
  const activeAssistantMsgIdRef = useRef<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(initialSidebarOpen);
  const [composerMode, setComposerMode] = useState<MobileComposerMode>('default');
  const [composerModel, setComposerModel] = useState<MobileComposerModel>('auto');

  const [_loadingList, setLoadingList] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live streaming turn state (local sending + cross-device/remote Channel B live stream)
  const [sending, setSending] = useState(false);
  sendingRef.current = sending;
  const [remoteStreaming, setRemoteStreaming] = useState(false);
  const [chatQueue, setChatQueue] = useState<Array<{ id: string; text: string; createdAt: number }>>([]);
  const drainingChatQueueRef = useRef(false);
  const [typingPhase, setTypingPhase] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState<string>('');
  const [activeAssistantMsgId, setActiveAssistantMsgId] = useState<string | null>(null);
  activeAssistantMsgIdRef.current = activeAssistantMsgId;
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [liveActions, setLiveActions] = useState<TurnActionItem[]>([]);
  const [liveActivityEntries, setLiveActivityEntries] = useState<ActivityGroupEntry[]>([]);
  const [turnActivityByMsgId, setTurnActivityByMsgId] = useState<Record<string, ActivityGroupEntry[]>>({});
  const [agentLiveStreams, setAgentLiveStreams] = useState<Record<string, LiveAgentStreamLine[]>>({});
  const [lastTurnActions, setLastTurnActions] = useState<TurnActionItem[]>([]);
  const [lastTurnChips, setLastTurnChips] = useState<NextStepChip[]>([]);
  const [turnCreditsUsed, setTurnCreditsUsed] = useState<number | null>(null);

  // Cloud-first Chat Projects (Desktop 1:1 tree), Pinning, Remote Agents & Share state
  const [projectsState, setProjectsState] = useState<ChatProjectsState>(() => loadChatProjectsState());
  const [cloudShares, setCloudShares] = useState<CentralShareGrant[]>([]);
  const [projectMemberCounts, setProjectMemberCounts] = useState<Record<string, number>>({});
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const skipNextLoadForConvIdRef = useRef<string | null>(null);
  const didInitialAutoSelectRef = useRef(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [shareToast, setShareToast] = useState<string | null>(null);
  const [shareAccessTarget, setShareAccessTarget] = useState<MobileShareAccessTarget | null>(null);
  const [sharedWithMeOpen, setSharedWithMeOpen] = useState(false);
  const [sharedWithMeCount, setSharedWithMeCount] = useState(0);
  const [projectFilesTarget, setProjectFilesTarget] = useState<ChatProject | null>(null);
  const [shareSheetState, setShareSheetState] = useState<ShareSheetState>({
    open: false,
    title: '',
    messages: [],
    loading: false,
  });

  const projectsStateRef = useRef<ChatProjectsState>(projectsState);
  projectsStateRef.current = projectsState;

  const updateProjectsState = useCallback((updater: (prev: ChatProjectsState) => ChatProjectsState) => {
    setProjectsState((prev) => {
      const next = updater(prev);
      projectsStateRef.current = next;
      saveChatProjectsState(next);
      return next;
    });
  }, []);

  const showShareToast = useCallback((msg: string) => {
    setShareToast(msg);
    window.setTimeout(() => {
      setShareToast((curr) => (curr === msg ? null : curr));
    }, 2400);
  }, []);

  // Voice playback state
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [voicePref, setVoicePref] = useState<VoiceReplyPref>({ reply_mode: 'off' });

  // Attachments hook (Unified File Bus /v1/files + immediate optimistic cards + Tauri drag-drop)
  const {
    attachOpen,
    setAttachOpen,
    uploadRevision,
    setUploadRevision,
    uploadStatuses,
    setUploadStatuses,
    uploadedAttachments,
    setUploadedAttachments,
    hasPendingUploads,
    dragOver,
    setDragOver,
    handleFileUploadAction,
    handleRemoveUploadedAttachment,
    handleRetryUploadedAttachment,
    handleUploadBrowserFiles,
  } = useChatAttachments({
    conversationId: selectedConv?.id,
    isRu,
    t,
    setError,
  });

  // Panel Hub Composer state & Connected Sessions
  const [draftText, setDraftText] = useState('');
  const clientSurface = useMemo(() => getClientSurface(), []);
  const isMobileSurface = clientSurface === 'ios' || clientSurface === 'android-phone';
  const [sendShortcut, setSendShortcut] = useState<UnifiedSendShortcut>(() => {
    const saved = getClientKvString('webbee.sendShortcut');
    return saved === 'mod_enter' ? 'mod_enter' : 'enter';
  });
  const handleChangeSendShortcut = useCallback((mode: UnifiedSendShortcut) => {
    setSendShortcut(mode);
    setClientKvString('webbee.sendShortcut', mode);
  }, []);
  const [ttsSpeed, setTtsSpeed] = useState<VoicePlaybackSpeed>(() => {
    const saved = getClientKvString('webbee.ttsSpeed');
    return saved ? normalizeVoiceSpeed(Number(saved)) : DEFAULT_VOICE_SPEED;
  });
  const handleChangeTtsSpeed = useCallback((speed: VoicePlaybackSpeed) => {
    const normalized = normalizeVoiceSpeed(speed);
    setTtsSpeed(normalized);
    setClientKvString('webbee.ttsSpeed', String(normalized));
  }, []);
  const [voiceAutoSend, setVoiceAutoSend] = useState<boolean>(() => {
    return getClientKvString('webbee.voiceDictationAutoSend') === '1';
  });
  const toggleVoiceAutoSend = useCallback(() => {
    setVoiceAutoSend((prev) => {
      const next = !prev;
      setClientKvString('webbee.voiceDictationAutoSend', next ? '1' : '0');
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncFromKv = () => {
      const savedShortcut = getClientKvString('webbee.sendShortcut');
      if (savedShortcut === 'mod_enter' || savedShortcut === 'enter') {
        setSendShortcut(savedShortcut);
      }
      const savedSpeed = getClientKvString('webbee.ttsSpeed');
      if (savedSpeed) {
        setTtsSpeed(normalizeVoiceSpeed(Number(savedSpeed)));
      }
      const savedAuto = getClientKvString('webbee.voiceDictationAutoSend');
      if (savedAuto === '1' || savedAuto === '0') {
        setVoiceAutoSend(savedAuto === '1');
      }
    };
    window.addEventListener(CLIENT_KV_HYDRATED_EVENT, syncFromKv);
    return () => window.removeEventListener(CLIENT_KV_HYDRATED_EVENT, syncFromKv);
  }, []);

  const {
    telegramModalOpen,
    setTelegramModalOpen,
    telegramLinked,
    telegramDeepLink,
    telegramBusy,
    telegramError,
    telegramCopied,
    handleOpenTelegramModal,
    handleConnectTelegram,
    handleUnlinkTelegram,
    handleCopyTelegramLink,
  } = useTelegramConnect(isRu);
  const [activityExpanded, setActivityExpanded] = useState(false);

  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedScrollRef = useRef<HTMLDivElement | null>(null);

  const resizeComposer = useCallback(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = parseFloat(getComputedStyle(el).maxHeight);
    const cap = Number.isFinite(max) ? max : 144;
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
  }, []);

  useEffect(() => {
    onStatusChange?.({ running: sending, waiting: false });
  }, [sending, onStatusChange]);

  useEffect(() => {
    if (!onActiveSessionChange) return;
    onActiveSessionChange(selectedConv?.id || null);
  }, [selectedConv?.id, onActiveSessionChange]);

  const {
    loadConversations,
    loadCloudShares,
    handleAssignAgentProject,
    agentProjectMap,
    loadProjectMemberCounts,
    projectShareCounts,
    resolveThreadOwnerId,
    loadMessages,
  } = useConversationCloudData({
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
  });

  // Deep-link from OS/push notification tap -> jump straight to the conversation
  const lastHandledOpenConvSeqRef = useRef(0);
  useEffect(() => {
    if (!openConversationTarget || openConversationTarget.seq === lastHandledOpenConvSeqRef.current) return;
    lastHandledOpenConvSeqRef.current = openConversationTarget.seq;
    const targetId = openConversationTarget.conversationId;
    const existing = conversations.find((c) => c.id === targetId);
    if (existing) {
      setSelectedConv(existing);
      setDrawerOpen(false);
    } else {
      void loadConversations(targetId);
      setDrawerOpen(false);
    }
  }, [openConversationTarget, conversations, loadConversations]);

  // Deep-link from OS/push notification tap -> open left sidebar for target agent
  useEffect(() => {
    if (!focusAgentId) return;
    setDrawerOpen(true);
  }, [focusAgentId]);

  useEffect(() => {
    if (selectedConv?.id) {
      if (skipNextLoadForConvIdRef.current === selectedConv.id) {
        skipNextLoadForConvIdRef.current = null;
        return;
      }
      const effectiveOwner = resolveThreadOwnerId(selectedConv);
      void loadMessages(selectedConv.id, effectiveOwner);
    } else {
      setMessages([]);
      setError(null);
    }
  }, [selectedConv?.id, selectedConv?.owner_id, selectedConv?.project_id, loadMessages, resolveThreadOwnerId]);

  useEffect(() => {
    if (newChatSignal > 0) {
      didInitialAutoSelectRef.current = true;
      setSelectedAgentId(null);
      setStreamingText('');
      setLiveActions([]);
      setLiveActivityEntries([]);
      setTurnActivityByMsgId({});
      setLastTurnActions([]);
      setLastTurnChips([]);
      setError(null);
      setMessages([]);

      if (isPreviewRuntime()) {
        setSelectedConv(null);
        return;
      }

      // 0 ms Instant local draft conversation (`draft-<uuid>`) — promoted to server conv_id on first send
      const current = selectedConvRef.current;
      if (current && isDraftConversationId(current.id) && messagesRef.current.length === 0) {
        return;
      }
      const draftId = createDraftConversationId();
      const nowIso = new Date().toISOString();
      const draftConv: ConversationSummary = {
        id: draftId,
        title: isRu ? 'Новый чат' : 'New chat',
        room_id: '',
        room_name: '',
        surface: clientSurface,
        kind: 'chat',
        updated_at: nowIso,
        message_count: 0,
        last_message_preview: null,
        pinned: false,
        archived: false,
        project_id: selectedProjectId ?? null,
        is_draft: true,
        last_seq: 0,
        local_read_seq: 0,
        unread_count: 0,
      };
      skipNextLoadForConvIdRef.current = draftId;
      setConversations((prev) => {
        const withoutOldEmptyDrafts = prev.filter((c) => !isDraftConversationId(c.id) || (c.message_count ?? 0) > 0);
        return sortConversationsCanonical([draftConv, ...withoutOldEmptyDrafts]);
      });
      setSelectedConv(draftConv);
      void localStore.upsertConversations([draftConv]);
    }
  }, [newChatSignal, clientSurface, isRu, selectedProjectId]);

  useEffect(() => {
    if (openThreadsSignal > 0) {
      setDrawerOpen(true);
    }
  }, [openThreadsSignal]);

  // Active title & thread kind (chat vs cloud/local/mcp agent) are synced below once observedAgent is resolved.
  // Scroll-to-bottom pinning and resize tracking are handled canonically by ChatFeed (@imperal/ui-kit v0.19.0).

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      audioElRef.current?.pause();
      mobileAudioPlayer.stop();
    };
  }, []);

  useConversationLiveSync({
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
  });

  const {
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
  } = useConversationCrud({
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
    setShareSheetState,
    setShareAccessTarget,
    skipNextLoadForConvIdRef,
    shareChatSignal,
    showShareToast,
  });

  const onClearSentAttachments = useCallback(() => {
    for (const att of uploadedAttachments) {
      revokeAttachmentPreviewUrl(att.previewUrl);
    }
    setUploadedAttachments([]);
    setUploadStatuses({});
    setAttachOpen(false);
    setUploadRevision((r) => r + 1);
  }, [uploadedAttachments, setUploadedAttachments, setUploadStatuses, setAttachOpen, setUploadRevision]);

  const {
    handleSpeakMessage,
    handleCycleVoicePref,
    handleSendText,
    handleStopTurn,
  } = useConversationTurnSend({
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
  });

  const {
    recording,
    recordingElapsedSec,
    transcribing,
    voiceBands,
    liveDictationTranscript,
    handleCancelVoiceRecord,
    handleToggleVoiceRecord,
  } = useVoiceDictationRecorder({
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
  });

  const submitDraft = useCallback(
    async (overrideText?: string) => {
      const raw = overrideText !== undefined ? overrideText : draftText;
      const trimmed = raw.trim();
      const hasReadyAttachments = uploadedAttachments.some((a) => a.status === 'ready' && Boolean(a.file_id));
      if (!trimmed && !hasReadyAttachments) {
        if (hasPendingUploads) setError(t('chat.attach_waiting'));
        return;
      }
      if (transcribing || hasPendingUploads) {
        if (hasPendingUploads) setError(t('chat.attach_waiting'));
        return;
      }
      if (notificationSettingsRef.current.notifications_sound) {
        unlockWebbeeNotificationAudio();
      }
      if (overrideText === undefined) {
        setDraftText('');
        if (composerTextareaRef.current) {
          composerTextareaRef.current.value = '';
          composerTextareaRef.current.style.height = 'auto';
        }
      }
      if (sending) {
        if (trimmed) {
          setChatQueue((prev) => [
            ...prev,
            {
              id: `cq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              text: trimmed,
              createdAt: Date.now(),
            },
          ]);
        }
        return;
      }
      await handleSendText(trimmed, undefined, false);
    },
    [draftText, uploadedAttachments, hasPendingUploads, sending, transcribing, handleSendText, t]
  );

  // Auto-dispatch queued cloud chat messages FIFO as soon as the current turn completes
  useEffect(() => {
    if (sending || chatQueue.length === 0 || drainingChatQueueRef.current) return;
    const [nextItem, ...rest] = chatQueue;
    drainingChatQueueRef.current = true;
    setChatQueue(rest);
    void handleSendText(nextItem.text, undefined, false).finally(() => {
      drainingChatQueueRef.current = false;
    });
  }, [sending, chatQueue, handleSendText]);

  const voiceModeLabel =
    voicePref.reply_mode === 'always'
      ? t('chat.voice_always')
      : voicePref.reply_mode === 'when_spoken'
        ? t('chat.voice_only')
        : t('chat.voice_off');

  const lastAssistantMsg = [...messages].reverse().find((m) => m.role !== 'user' && m.content?.trim());
  const lastUserOrAsstId = messages.length > 0 ? messages[messages.length - 1].id : null;
  const latestChips = useMemo(() => {
    if (sending || !lastAssistantMsg) return [];
    return getMessageChips(lastAssistantMsg, lastTurnChips);
  }, [sending, lastAssistantMsg, lastTurnChips]);

  const realLiveAgents = useMemo<LiveAgentSession[]>(
    () => liveAgents.filter((a) => isRealLiveAgent(a)),
    [liveAgents]
  );

  const handlePokeSidebarAgent = useCallback(
    async (agentId: string, prompt?: string, explicitOwnerId?: string | null) => {
      if (!onPokeAgent) return;
      const matched = realLiveAgents.find((a) => a.id === agentId || a.conversation_id === agentId);
      if (
        matched &&
        !hasCapability(matched, 'poke', currentUserId) &&
        !hasCapability(matched, 'steer', currentUserId)
      ) {
        setError(
          isRu
            ? 'Нет права на управление этим агентом (только просмотр).'
            : 'View-only access: you do not have permission to poke or steer this agent.'
        );
        return;
      }
      const resolvedOwner =
        (typeof explicitOwnerId === 'string' && explicitOwnerId.trim()
          ? explicitOwnerId.trim()
          : null) ??
        (matched ? resolveCrossAccountOwnerId(matched, currentUserId) : null);
      const res = await onPokeAgent(agentId, prompt, resolvedOwner);
      if (res?.ok) {
        showShareToast(
          prompt
            ? isRu
              ? 'Команда отправлена агенту'
              : 'Instruction sent to agent'
            : isRu
              ? 'Сигнал агенту отправлен'
              : 'Agent poked'
        );
        _onRefreshLiveAgents?.();
        const curConv = selectedConvRef.current;
        if (curConv?.id && !isDraftConversationId(curConv.id)) {
          void loadMessages(curConv.id, resolveThreadOwnerId(curConv, matched), true);
        }
      } else if (res?.error) {
        setError(res.error);
      }
    },
    [onPokeAgent, realLiveAgents, showShareToast, isRu, _onRefreshLiveAgents, loadMessages]
  );

  handlePokeSidebarAgentRef.current = handlePokeSidebarAgent;

  const handleSelectSidebarAgent = useCallback(
    (agent: LiveAgentSession) => {
      setSelectedAgentId(agent.id);
      setDrawerOpen(false);
      const targetConvId = agent.conversation_id || agent.id;
      const existing = conversations.find(
        (c) => c.id === targetConvId || (agent.conversation_id && c.id === agent.conversation_id)
      );
      if (existing) {
        setSelectedConv({
          ...existing,
          owner_id: existing.owner_id || agent.owner_id || null,
          owner_label: existing.owner_label || agent.owner_label || null,
          access: existing.access ?? agent.resource_access ?? null,
          shared: Boolean(existing.shared || agent.shared),
          project_id: existing.project_id || agent.project_id || null,
        });
      } else if (agent.conversation_id) {
        const agentIso = agent.updatedAt
          ? new Date(agent.updatedAt * 1000).toISOString()
          : new Date().toISOString();
        setSelectedConv({
          id: agent.conversation_id,
          room_id: agent.roomName || '',
          room_name: agent.roomName || agent.project || 'Agent',
          title: resolveDesktopAgentName(agent),
          surface: agent.surface || 'terminal',
          updated_at: agentIso,
          message_count: 0,
          owner_id: agent.owner_id ?? null,
          owner_label: agent.owner_label ?? null,
          access: agent.resource_access ?? null,
          shared: Boolean(agent.shared),
          project_id: agent.project_id ?? null,
        });
        void loadConversations(agent.conversation_id);
      } else {
        const agentIso = agent.updatedAt
          ? new Date(agent.updatedAt * 1000).toISOString()
          : new Date().toISOString();
        setSelectedConv({
          id: agent.id,
          room_id: 'agent',
          room_name: agent.roomName || agent.project || 'Agent',
          title: resolveDesktopAgentName(agent),
          surface: 'agent',
          updated_at: agentIso,
          message_count: 0,
          owner_id: agent.owner_id ?? null,
          owner_label: agent.owner_label ?? null,
          access: agent.resource_access ?? null,
          shared: Boolean(agent.shared),
          project_id: agent.project_id ?? null,
        });
      }
    },
    [conversations, loadConversations]
  );

  const observedAgent = useMemo<LiveAgentSession | null>(() => {
    if (selectedAgentId) {
      const explicit = realLiveAgents.find((a) => a.id === selectedAgentId);
      if (explicit) return explicit;
    }
    if (selectedConv?.id) {
      const byConv = realLiveAgents.find(
        (a) =>
          a.id === selectedConv.id ||
          (a.conversation_id && a.conversation_id === selectedConv.id)
      );
      if (byConv) return byConv;
    }
    return null;
  }, [selectedAgentId, selectedConv?.id, realLiveAgents]);

  observedAgentRef.current = observedAgent;

  useEffect(() => {
    const title = observedAgent
      ? resolveDesktopAgentName(observedAgent)
      : selectedConv?.title?.trim() || null;
    onActiveTitleChange?.(title);

    const activeCanShare = observedAgent
      ? hasCapability(observedAgent, 'manage_shares')
      : selectedConv
        ? hasCapability(selectedConv, 'manage_shares')
        : false;
    onActiveCanShareChange?.(activeCanShare);

    if (!onActiveThreadKindChange) return;
    if (!observedAgent) {
      onActiveThreadKindChange('chat');
      return;
    }
    const surf = (observedAgent.surface || '').toLowerCase();
    if (observedAgent.category === 'mcp' || surf.includes('mcp') || observedAgent.id.startsWith('mcp-')) {
      onActiveThreadKindChange('mcp-agent');
    } else if (observedAgent.locality === 'cloud' || observedAgent.is_local_device === false) {
      onActiveThreadKindChange('cloud-agent');
    } else if (
      observedAgent.is_local_device === true ||
      observedAgent.locality === 'local' ||
      observedAgent.category === 'desktop' ||
      observedAgent.category === 'terminal'
    ) {
      onActiveThreadKindChange('local-agent');
    } else {
      onActiveThreadKindChange('cloud-agent');
    }
  }, [observedAgent, selectedConv, onActiveTitleChange, onActiveThreadKindChange, onActiveCanShareChange]);

  const activeConvProject = useMemo<ChatProject | null>(() => {
    const pid =
      selectedConv?.project_id ||
      (selectedConv?.id ? projectsState.convProjectMap[selectedConv.id] : undefined) ||
      selectedProjectId ||
      null;
    if (!pid) return null;
    return projectsState.projects.find((p) => p.id === pid) ?? null;
  }, [selectedConv, projectsState.convProjectMap, projectsState.projects, selectedProjectId]);

  const activeThreadAccess = useMemo(() => {
    if (observedAgent) return resolveResourceAccess(observedAgent);
    if (selectedConv) return resolveResourceAccess(selectedConv);
    if (activeConvProject) return resolveResourceAccess(activeConvProject);
    return null;
  }, [observedAgent, selectedConv, activeConvProject]);

  const canWriteActiveThread = useMemo(() => {
    if (observedAgent) {
      return (
        hasCapability(observedAgent, 'poke', currentUserId) ||
        hasCapability(observedAgent, 'steer', currentUserId)
      );
    }
    if (selectedConv) {
      return hasCapability(selectedConv, 'write', currentUserId);
    }
    return true;
  }, [observedAgent, selectedConv, currentUserId]);

  const [activePresence, setActivePresence] = useState<PresenceParticipant[]>([]);

  useEffect(() => {
    const resourceType = observedAgent ? 'agent' : selectedConv ? 'conversation' : null;
    const resourceId = observedAgent ? observedAgent.id : selectedConv ? selectedConv.id : null;
    const accessKind = activeThreadAccess?.kind;
    const isCollaborative = accessKind === 'shared_in' || accessKind === 'shared_out';
    if (!resourceType || !resourceId || !isCollaborative || isPreviewRuntime()) {
      setActivePresence([]);
      return;
    }
    const ownerId = observedAgent
      ? resolveCrossAccountOwnerId(observedAgent)
      : resolveCrossAccountOwnerId(selectedConv);
    let cancelled = false;

    const refreshPresence = async () => {
      const snap = await api.getResourcePresence(resourceType, resourceId, ownerId);
      if (!cancelled && snap.ok) {
        setActivePresence(snap.participants);
      }
    };

    const beat = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      await api.sendPresenceHeartbeat({
        resource_type: resourceType,
        resource_id: resourceId,
        owner_id: ownerId,
        surface: getClientSurface(),
        status: 'active',
      });
    };

    void beat().then(() => refreshPresence());
    const timer = window.setInterval(() => {
      void beat();
      void refreshPresence();
    }, 25_000);

    let unlisten: (() => void) | null = null;
    if (isTauriEnvironment()) {
      void listenEvent('hub_presence_updated', () => {
        void refreshPresence();
      }).then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    }

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      unlisten?.();
    };
  }, [observedAgent, selectedConv, activeThreadAccess?.kind]);

  const findGateForAgent = useCallback(
    (agent: LiveAgentSession | null) => {
      if (!agent || !pendingConfirmations.length) return null;
      const aid = agent.id;
      const cid = agent.conversation_id || '';
      return (
        pendingConfirmations.find((g) => {
          const p = (g.params || {}) as Record<string, unknown>;
          const vals = [p.session_id, p.conversation_id, p.agent_id, p.agent_session_id, p.run_id];
          return vals.some((v) => typeof v === 'string' && (v === aid || (cid && v === cid)));
        }) ?? null
      );
    },
    [pendingConfirmations]
  );

  const observedAgentGate = useMemo(
    () => findGateForAgent(observedAgent),
    [observedAgent, findGateForAgent]
  );

  const liveActivitySnapshot = useLiveActivityStore();
  const effectiveLiveFeed = useMemo(
    () =>
      propLiveActivityFeed ??
      buildLiveActivityFeed({
        snapshot: liveActivitySnapshot,
        agents: realLiveAgents,
        confirmations: pendingConfirmations,
        isRu,
      }),
    [propLiveActivityFeed, liveActivitySnapshot, realLiveAgents, pendingConfirmations, isRu]
  );

  const coalescedFeed = useMemo(
    () => coalesceConversationFeedMessages(messages),
    [messages]
  );

  const coalescedMessages = useMemo(
    () => coalescedFeed.map((item) => item.message),
    [coalescedFeed]
  );

  const getAgentStreamLines = useCallback(
    (agent: LiveAgentSession | null): LiveAgentStreamLine[] => {
      if (!agent) return [];
      const fromId = agentLiveStreams[agent.id];
      if (fromId && fromId.length > 0) return fromId;
      if (agent.conversation_id && agentLiveStreams[agent.conversation_id]?.length) {
        return agentLiveStreams[agent.conversation_id];
      }
      if (isPreviewRuntime() && (agent.state === 'work' || agent.state === 'wait')) {
        return [
          {
            id: `prev_l1_${agent.id}`,
            kind: 'guide',
            text: isRu
              ? 'Проверяю единый контракт и синхронизирую live-события'
              : 'Verifying unified contract and syncing live events',
          },
          {
            id: `prev_l2_${agent.id}`,
            kind: 'tool',
            text: 'pnpm typecheck && pnpm test',
            ok: true,
          },
        ];
      }
      return [];
    },
    [agentLiveStreams, isRu]
  );

  const hiveResidents = useMemo<Resident[]>(
    () =>
      realLiveAgents
        .filter((agent) => agent.state === 'work' || agent.state === 'wait' || agent.state === 'fail')
        .map((agent) => ({
          id: agent.id,
          name: resolveDesktopAgentName(agent),
          fullName: resolveDesktopAgentName(agent),
          kind: 'agent',
          state:
            agent.state === 'fail'
              ? 'fail'
              : agent.state === 'wait'
                ? 'wait'
                : 'work',
          line: agent.need || agent.summary || agent.task || agent.device || undefined,
          sessionId: agent.id,
          where:
            agent.category === 'mcp'
              ? 'mcp'
              : agent.category === 'desktop' || agent.category === 'terminal'
                ? 'local'
                : 'cloud',
          onOpen: () => {
            handleSelectSidebarAgent(agent);
          },
        })),
    [realLiveAgents, handleSelectSidebarAgent]
  );

  return (
    <div
      className="flex h-full min-h-0 w-full bg-app overflow-hidden relative"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer?.files?.length) {
          e.preventDefault();
          setDragOver(false);
          void handleUploadBrowserFiles(e.dataTransfer.files);
        }
      }}
    >
      {dragOver && (
        <div
          data-testid="chat-drop-overlay"
          className="pointer-events-none absolute inset-3 z-50 rounded-2xl border-2 border-dashed border-[var(--imp-color-primary)] bg-app/88 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-center shadow-2xl"
        >
          <div className="h-12 w-12 rounded-2xl bg-[var(--imp-color-primary)]/15 border border-[var(--imp-color-primary)]/40 flex items-center justify-center text-primary">
            <Paperclip className="h-6 w-6" />
          </div>
          <div className="text-sm font-semibold text-body">{t('chat.attach_drop_title')}</div>
          <div className="text-xs text-muted">{t('chat.attach_drop_hint')}</div>
        </div>
      )}
      {/* Canonical Mobile Workspace Sidebar (1:1 Desktop Vlad v4 via @imperal/ui-kit/workspace) */}
      <MobileWorkspaceSidebar
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        isRu={isRu}
        conversations={conversations}
        selectedConversationId={selectedConv?.id ?? null}
        projects={projectsState.projects}
        convProjectMap={projectsState.convProjectMap}
        pinnedIds={projectsState.pinnedIds}
        liveAgents={realLiveAgents}
        agentProjectMap={agentProjectMap}
        projectShareCounts={projectShareCounts}
        selectedAgentId={observedAgent?.id ?? null}
        pokingAgentId={pokingAgentId}
        focusAgentId={focusAgentId}
        onSelectConversation={(conv) => {
          setSelectedAgentId(null);
          setSelectedConv(conv);
          setDrawerOpen(false);
        }}
        onNewChat={(projectId) => {
          setSelectedAgentId(null);
          if (projectId) {
            setSelectedProjectId(projectId);
            void handleCreateNewChat(undefined, projectId);
          } else {
            setSelectedProjectId(null);
            setSelectedConv(null);
            setMessages([]);
          }
        }}
        onRenameConversation={(convId, nextTitle) => handleRenameConversation(convId, nextTitle)}
        onDeleteConversation={(convId) => handleDeleteConversation(convId, true)}
        onTogglePinConversation={(convId) => {
          const found = conversations.find((c) => c.id === convId);
          if (found) void handleTogglePinConversation(found);
        }}
        onAssignConversationProject={handleAssignConversationProject}
        onAssignAgentProject={handleAssignAgentProject}
        onCreateProject={() => setCreatingProject(true)}
        onRenameProject={handleRenameProjectSubmit}
        onDeleteProject={handleDeleteProject}
        onSelectAgent={handleSelectSidebarAgent}
        onOpenAgentConversation={(conversationId) => {
          const existing = conversations.find((c) => c.id === conversationId);
          if (existing) setSelectedConv(existing);
          else void loadConversations(conversationId);
        }}
        onPokeAgent={(aid) => {
          const ag = realLiveAgents.find((a) => a.id === aid);
          void handlePokeSidebarAgent(aid, undefined, ag ? resolveCrossAccountOwnerId(ag) : null);
        }}
        onShareConversation={(conv) =>
          setShareAccessTarget({
            resourceType: 'conversation',
            resourceId: conv.id,
            title: conv.title || (isRu ? 'Чат с Webbee' : 'Webbee Chat'),
            access: conv.access ?? null,
            ownerId: conv.owner_id ?? null,
            ownerLabel: conv.owner_label ?? null,
            myRole: conv.my_role ?? null,
            myRight: conv.my_right ?? null,
            shared: Boolean(conv.shared),
          })
        }
        onShareProject={(proj) =>
          setShareAccessTarget({
            resourceType: 'project',
            resourceId: proj.id,
            title: proj.name,
            access: proj.access ?? null,
            ownerId: proj.owner_id ?? null,
            ownerLabel: proj.owner_label ?? null,
            myRole: proj.my_role ?? null,
            myRight: proj.my_right ?? null,
            shared: Boolean(proj.shared),
          })
        }
        onShareAgent={(ag) =>
          setShareAccessTarget({
            resourceType: 'agent',
            resourceId: ag.id,
            title: resolveDesktopAgentName(ag),
            access: ag.resource_access ?? null,
            ownerId: ag.owner_id ?? null,
            ownerLabel: ag.owner_label ?? null,
            myRight: ag.access_right ?? null,
            shared: Boolean(ag.shared),
          })
        }
        onOpenProjectFiles={(proj) => {
          setDrawerOpen(false);
          setProjectFilesTarget(proj);
        }}
        onOpenSharedWithMe={() => {
          setDrawerOpen(false);
          setSharedWithMeOpen(true);
        }}
        sharedWithMeCount={sharedWithMeCount}
        onOpenSecurityCenter={onOpenSecurityCenter}
      />

      {/* Center Canvas: Panel Hub Cloud Chat */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-app">
        {/* Compact Chat Sub-bar with Connected Sessions (hidden on mobile where MobileUltraShell provides a single ultra-minimal top row) */}
        {!hideMobileSubBar && (
        <div className="px-4 py-2 border-b border-hair bg-panel/60 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="lg:hidden p-1.5 rounded-lg border border-hair bg-app text-muted hover:text-body"
              aria-label={t('nav.conversation')}
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <span className="text-xs font-semibold text-body truncate max-w-[160px] sm:max-w-[240px]">
              {selectedConv?.title || t('chat.title')}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5">
              <DBadge
                node={{
                  id: 'chat-surface-badge',
                  type: 'Badge',
                  props: {
                    label: selectedConv
                      ? getChannelLabel(
                          selectedConv as Partial<ConversationSummary> & Record<string, unknown>,
                          isRu
                        )
                      : t('chat.surface_cloud'),
                    color: 'green',
                    size: 'sm',
                    dot: true,
                  },
                }}
              />
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={handleCycleVoicePref}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-[11px] text-muted hover:text-body transition-colors"
              title={voiceModeLabel}
            >
              {voicePref.reply_mode === 'off' ? (
                <VolumeX className="h-3 w-3" />
              ) : (
                <Volume2 className="h-3 w-3 text-primary" />
              )}
              <span className="hidden sm:inline">{voiceModeLabel}</span>
            </button>

            {typeof userBalance === 'number' && turnCreditsUsed !== null && (
              <span
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-app border border-hair text-[11px] font-mono text-muted"
                title={t('app.tokens_balance')}
              >
                <Coins className="h-3 w-3 text-primary" />
                <span>{userBalance.toLocaleString()}</span>
                <span className="text-[10px] text-primary">(-{turnCreditsUsed})</span>
              </span>
            )}
          </div>
        </div>
        )}

        {error && (
          <div className="mx-4 mt-2 rounded-xl border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-body flex items-center justify-between gap-2 shrink-0">
            <span className="flex items-center gap-2 min-w-0">
              <AlertCircle className="h-4 w-4 text-[var(--imp-color-danger)] shrink-0" />
              <span className="truncate">{error}</span>
            </span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="p-1 text-muted hover:text-body"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {activeThreadAccess &&
          (activeThreadAccess.kind === 'shared_in' || activeThreadAccess.kind === 'shared_out' || activeConvProject) && (
            <div
              data-testid="chat-access-context-bar"
              className="mx-3 mt-1.5 flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 shrink-0 imp-cowork-bar"
            >
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                {activeConvProject && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 font-medium text-body truncate imp-cowork-pill imp-cowork-pill--proj">
                    {activeConvProject.name}
                  </span>
                )}
                {activeThreadAccess.kind === 'shared_in' && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 font-medium text-primary imp-cowork-pill--accent">
                    {isRu ? 'Расшарено' : 'Shared'}
                    {activeThreadAccess.owner_label ? ` · ${activeThreadAccess.owner_label}` : ''}
                  </span>
                )}
                {activeThreadAccess.kind === 'shared_out' && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 font-medium text-primary imp-cowork-pill--accent">
                    {isRu ? 'Общий доступ' : 'Shared out'}
                  </span>
                )}
                <span className="px-1.5 py-0.5 text-muted imp-cowork-pill">
                  {formatAccessRoleLabel(activeThreadAccess.role || activeThreadAccess.right, isRu)}
                </span>
                {formatAccessViaLabel(activeThreadAccess.via, isRu) && (
                  <span className="text-muted imp-cowork-meta">
                    {formatAccessViaLabel(activeThreadAccess.via, isRu)}
                  </span>
                )}
                {activePresence.length > 0 && (
                  <span
                    data-testid="chat-presence-pill"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-body imp-cowork-pill"
                  >
                    <span>●</span>
                    <span>
                      {activePresence.length}{' '}
                      {isRu ? 'онлайн' : 'online'}
                    </span>
                  </span>
                )}
              </div>
              {activeConvProject && (
                <button
                  type="button"
                  data-testid="chat-open-project-files"
                  onClick={() => setProjectFilesTarget(activeConvProject)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 font-medium text-body transition-colors shrink-0 imp-cowork-pill--btn"
                >
                  <Paperclip className="h-3 w-3 text-primary" />
                  <span>{isRu ? 'Файлы' : 'Files'}</span>
                </button>
              )}
            </div>
          )}

        {/* Canonical Virtualized Chat Feed (@imperal/ui-kit v0.24.0) — 60/120 FPS dynamic height + Data Plane pause */}
        {(() => {
          const isLiveStreaming = sending || remoteStreaming;
          const liveGuideEntries = isLiveStreaming
            ? liveActivityEntries.filter((e) => e.kind === 'guide' && e.text?.trim())
            : [];
          const liveStepEntries = isLiveStreaming
            ? liveActivityEntries.filter((e) => e.kind !== 'guide')
            : [];
          const isSharedThread =
            activeThreadAccess?.kind === 'shared_in' || activeThreadAccess?.kind === 'shared_out';
          const showStreamingPill =
            isLiveStreaming && !streamingText.trim() && liveStepEntries.length === 0;
          const showStreamingBubble =
            isLiveStreaming &&
            (Boolean(streamingText.trim()) || liveStepEntries.length > 0 || liveActions.length > 0);
          const feedResetKey =
            selectedConv?.id || (observedAgent ? `agent:${observedAgent.id}` : 'new');

          const liveFooterNode =
            isLiveStreaming && (liveGuideEntries.length > 0 || showStreamingBubble || showStreamingPill) ? (
              <div className="flex flex-col gap-1.5 pb-2">
                {liveGuideEntries.length > 0 && (
                  <ChatFeedItemWrapper testId="hub-live-guide-stream">
                    <div className="flex flex-col gap-1.5">
                      {liveGuideEntries.map((g, gIdx) => (
                        <GuideMessageBubble
                          key={g.id}
                          text={g.text || ''}
                          isRu={isRu}
                          phase={g.phase || g.guideKind}
                          live={gIdx === liveGuideEntries.length - 1 && !streamingText.trim()}
                        />
                      ))}
                    </div>
                  </ChatFeedItemWrapper>
                )}

                {showStreamingBubble && (
                  <ChatFeedItemWrapper>
                    <ChatBubble
                      role="assistant"
                      content={streamingText.trim()}
                      showAvatar
                      isLast
                      above={
                        liveStepEntries.length > 0 ? (
                          <TurnActivityBlock
                            entries={liveStepEntries}
                            isRu={isRu}
                            live
                            phase={typingPhase}
                            defaultOpen
                          />
                        ) : undefined
                      }
                      extra={
                        liveStepEntries.length === 0 && liveActions.length > 0 ? (
                          <div className="mt-2 pt-1.5 border-t border-hair flex flex-wrap gap-1.5">
                            {liveActions.map((act) => (
                              <span
                                key={act.id}
                                className="inline-flex items-center gap-1 px-2 py-0.5 text-2xs font-mono text-muted imp-cowork-pill"
                              >
                                <Wrench className="h-2.5 w-2.5 text-primary" />
                                <span>{act.tool}</span>
                              </span>
                            ))}
                          </div>
                        ) : undefined
                      }
                    />
                  </ChatFeedItemWrapper>
                )}

                {showStreamingPill && (
                  <ChatFeedItemWrapper testId="hub-streaming-pill">
                    <div className="inline-flex items-center gap-2 px-3 py-1.5 text-xs text-muted imp-cowork-pill">
                      <span className="inline-flex items-center gap-1" aria-hidden="true">
                        <span className="typing-dot" />
                        <span className="typing-dot" />
                        <span className="typing-dot" />
                      </span>
                      <span>{formatTurnPhaseLabel(typingPhase, isRu)}</span>
                    </div>
                  </ChatFeedItemWrapper>
                )}
              </div>
            ) : undefined;

          const feedEmptyState =
            loadingMessages && messages.length === 0 && !sending ? (
              <div
                data-testid="hub-feed-loading"
                className="w-full flex-1 flex items-center justify-center py-12 text-xs text-muted"
              >
                {isRu ? 'Загружаем переписку…' : 'Loading conversation…'}
              </div>
            ) : (
              <div
                data-testid="hub-chat-welcome"
                className="w-full flex-1 flex flex-col justify-center py-4 sm:py-8 px-3 sm:px-5"
              >
                <HiveHome
                  canReleaseHere={canReleaseOnThisDevice()}
                  userName={userName}
                  greetingName={userName}
                  residents={hiveResidents}
                  gates={pendingConfirmations}
                  busyGateId={pendingGateId}
                  onDecide={onDecideConfirmation}
                />
                <MobileHubLiveSection
                  feed={effectiveLiveFeed}
                  agents={realLiveAgents}
                  isRu={isRu}
                  hideApprovalAlerts={pendingConfirmations.length > 0}
                  pokingAgentId={pokingAgentId}
                  pendingGateId={pendingGateId}
                  findGateForAgent={findGateForAgent}
                  getAgentStreamLines={getAgentStreamLines}
                  onOpenWebbeeThread={(convId) => {
                    if (!convId) return;
                    const match = conversations.find((c) => c.id === convId);
                    if (match) {
                      setSelectedAgentId(null);
                      setSelectedConv(match);
                    }
                  }}
                  onOpenAgentThread={handleSelectSidebarAgent}
                  onWakeAgent={async (sessionId, ownerId) => {
                    await handlePokeSidebarAgent(sessionId, undefined, ownerId);
                  }}
                  onShareAgent={(ag) =>
                    setShareAccessTarget({
                      resourceType: 'agent',
                      resourceId: ag.id,
                      title: resolveDesktopAgentName(ag),
                      access: ag.resource_access ?? null,
                      ownerId: ag.owner_id ?? null,
                      ownerLabel: ag.owner_label ?? null,
                      myRight: ag.access_right ?? null,
                      shared: Boolean(ag.shared),
                    })
                  }
                  onDecideGate={
                    onDecideConfirmation
                      ? async (confirmationId, decision, answerText) => {
                          await onDecideConfirmation(
                            confirmationId,
                            decision,
                            answerText ? { answer: answerText } : undefined
                          );
                        }
                      : undefined
                  }
                  onOpenSecurityCenter={onOpenSecurityCenter}
                  onOpenVoice={onOpenLiveVoice}
                />
              </div>
            );

          return (
            <VirtualizedChatFeed
              key={feedResetKey}
              data-testid="hub-message-feed"
              className="flex-1 min-h-0"
              items={coalescedFeed}
              getItemKey={(coalesced, idx) =>
                coalesced.message.client_msg_id || coalesced.message.id || `msg_${idx}`
              }
              estimateItemSize={estimateFeedItemSize}
              scrollContainerRef={feedScrollRef}
              stickToBottom
              showJumpToLatest={coalescedFeed.length > 0 || isLiveStreaming}
              jumpToLatestLabel={isRu ? 'В самый низ' : 'Jump to latest'}
              onPauseDataPlane={handlePauseDataPlane}
              disableEffects={disableEffects}
              elasticScroll={!disableEffects}
              overscan={6}
              emptyState={feedEmptyState}
              footer={liveFooterNode}
              renderItem={(coalesced, idx) => (
                <ConversationMessageItem
                  coalesced={coalesced}
                  idx={idx}
                  coalescedMessages={coalescedMessages}
                  lastUserOrAsstId={lastUserOrAsstId}
                  sending={sending}
                  isRu={isRu}
                  isSharedThread={isSharedThread}
                  speakingMsgId={speakingMsgId}
                  turnActivityByMsgId={turnActivityByMsgId}
                  lastTurnActions={lastTurnActions}
                  activityExpanded={activityExpanded}
                  onToggleActivityExpanded={() => setActivityExpanded((v) => !v)}
                  latestChips={latestChips}
                  speakLabel={t('chat.voice_speak')}
                  onSpeakMessage={(msgId, content) => void handleSpeakMessage(msgId, content)}
                  onShareMessage={(msg) => void handleShareMessage(msg)}
                  onSendChip={(sendText) => void handleSendText(sendText)}
                />
              )}
            />
          );
        })()}

        {/* Compact Remote Agent Status Banner (only when explicitly inspecting an agent — never duplicates the prompt input) */}
        {observedAgent && (
          <MobileRemoteAgentBar
            agent={observedAgent}
            liveItem={effectiveLiveFeed.items.find((i) => i.id === observedAgent.id) ?? null}
            isRu={isRu}
            liveLines={getAgentStreamLines(observedAgent)}
            pendingGate={observedAgentGate}
            poking={pokingAgentId === observedAgent.id}
            decidingGate={Boolean(observedAgentGate && pendingGateId === observedAgentGate.confirmation_id)}
            onWake={(sessionId) =>
              handlePokeSidebarAgent(
                sessionId,
                undefined,
                resolveCrossAccountOwnerId(observedAgent)
              )
            }
            onRefresh={_onRefreshLiveAgents}
            onShareAgent={(ag) =>
              setShareAccessTarget({
                resourceType: 'agent',
                resourceId: ag.id,
                title: resolveDesktopAgentName(ag),
                access: ag.resource_access ?? null,
                ownerId: ag.owner_id ?? null,
                ownerLabel: ag.owner_label ?? null,
                myRight: ag.access_right ?? null,
                shared: Boolean(ag.shared),
              })
            }
            onClose={() => setSelectedAgentId(null)}
            onDecideGate={
              onDecideConfirmation
                ? async (confirmationId, decision, answerText) => {
                    await onDecideConfirmation(
                      confirmationId,
                      decision,
                      answerText ? { answer: answerText } : undefined
                    );
                  }
                : undefined
            }
            onOpenSecurityCenter={onOpenSecurityCenter}
          />
        )}

        {/* Canonical Floating Composer Island — strictly gated by access.capabilities (write / poke) */}
        {!canWriteActiveThread ? (
          <div
            data-testid="chat-readonly-banner"
            className="mx-3 mb-3 px-4 py-3 text-center imp-cowork-readonly"
          >
            <div className="text-xs font-semibold text-body">
              {isRu ? 'Только просмотр' : 'View only'}
              {activeThreadAccess?.owner_label ? ` · ${activeThreadAccess.owner_label}` : ''}
            </div>
            <div className="text-muted mt-0.5 imp-cowork-submeta">
              {isRu
                ? 'У вас права просмотра этого ресурса. Отправка сообщений и управление отключены.'
                : 'You have view-only access to this resource. Messaging and steering are disabled.'}
            </div>
          </div>
        ) : (
        <MobileComposerIsland
          value={draftText}
          onChange={setDraftText}
          onSubmit={() => {
            if (observedAgent) {
              const trimmed = draftText.trim();
              if (!trimmed) return;
              setDraftText('');
              if (composerTextareaRef.current) {
                composerTextareaRef.current.value = '';
                composerTextareaRef.current.style.height = 'auto';
              }
              setMessages((prev) => [
                ...prev,
                {
                  id: `local_steer_${Date.now()}`,
                  role: 'user',
                  content: trimmed,
                  created_at: new Date().toISOString(),
                  surface: clientSurface,
                },
              ]);
              void handlePokeSidebarAgent(
                observedAgent.id,
                trimmed,
                resolveCrossAccountOwnerId(observedAgent, currentUserId)
              );
              return;
            }
            void submitDraft();
          }}
          onStop={() => void handleStopTurn()}
          running={sending}
          placeholder={
            observedAgent
              ? isRu
                ? `Направить ${resolveDesktopAgentName(observedAgent)}…`
                : `Send instruction to ${resolveDesktopAgentName(observedAgent)}…`
              : isRu
                ? 'Спроси о чём угодно...'
                : 'Ask anything...'
          }
          textareaRef={composerTextareaRef}
          composerMode={composerMode}
          onComposerModeChange={setComposerMode}
          composerModel={composerModel}
          onComposerModelChange={setComposerModel}
          attachments={uploadedAttachments.map((att) => ({
            id: att.client_id,
            fileId: att.file_id || undefined,
            name: att.name,
            size: att.size,
            mimeType: att.mime_type,
            status: att.status,
            progress: att.progress,
            previewUrl: att.previewUrl,
            error: att.error,
          }))}
          onRemoveAttachment={handleRemoveUploadedAttachment}
          onRetryAttachment={handleRetryUploadedAttachment}
          onAttachFiles={(files) => void handleUploadBrowserFiles(files)}
          attachDisabled={sending}
          attachTitle={t('chat.attach_file')}
          removeAttachmentTitle={t('chat.attach_remove')}
          queue={chatQueue}
          onRemoveQueued={(id) => setChatQueue((prev) => prev.filter((item) => item.id !== id))}
          onClearQueue={() => setChatQueue([])}
          voice={{
            recording,
            transcribing,
            elapsedSec: recordingElapsedSec,
            bands: voiceBands,
            liveTranscript: liveDictationTranscript,
            autoSend: voiceAutoSend,
            onToggleRecord: () => void handleToggleVoiceRecord(false),
            onFinishAndSend: () => void handleToggleVoiceRecord(true),
            onCancelRecord: handleCancelVoiceRecord,
            onToggleAutoSend: toggleVoiceAutoSend,
            recordTitle: t('chat.voice_record'),
            stopTitle: t('chat.voice_stop'),
            transcribingTitle: t('chat.voice_transcribing'),
          }}
          preferences={{
            sendShortcut,
            onChangeSendShortcut: handleChangeSendShortcut,
            ttsMode: (voicePref.reply_mode as UnifiedTtsReplyMode) || 'off',
            onChangeTtsMode: (mode) => {
              setVoicePref((prev) => ({ ...prev, reply_mode: mode }));
              void invokeCommand('voice_set_reply_pref', {
                reply_mode: mode,
                voice: voicePref.voice,
              }).catch(() => {});
            },
            ttsSpeed,
            onChangeTtsSpeed: handleChangeTtsSpeed,
          }}
          settingsExtraSlot={
            <div className="flex flex-col gap-0.5 pt-1.5 border-t border-hair">
              <button
                type="button"
                data-testid="composer-menu-telegram"
                onClick={() => void handleOpenTelegramModal()}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs text-body hover:bg-card transition-colors"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <SendIcon className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="truncate">
                    {telegramLinked
                      ? isRu
                        ? 'Telegram подключён'
                        : 'Telegram connected'
                      : isRu
                        ? 'Подключить Telegram'
                        : 'Connect Telegram'}
                  </span>
                </span>
                {telegramLinked && (
                  <span className="h-2 w-2 rounded-full bg-[var(--imp-color-success)] shrink-0" />
                )}
              </button>
            </div>
          }
          aboveSlot={
            attachOpen ? (
              <div className="mb-2.5 rounded-2xl border border-hair bg-panel p-2.5">
                <DFileUpload
                  node={{
                    id: 'desktop-chat-file-upload',
                    type: 'file_upload',
                    revision: uploadRevision,
                    props: {
                      accept: '*',
                      multiple: true,
                      max_size_mb: 29,
                      max_files: 10,
                      variant: 'compact',
                      show_previews: true,
                      title: t('chat.attach_drop_title'),
                      hint: t('chat.attach_drop_hint'),
                      statuses: uploadStatuses,
                      param_name: 'files',
                      on_upload: {
                        action: 'upload',
                        function: 'chat_upload_file',
                        params: {},
                      },
                    },
                  }}
                  onAction={handleFileUploadAction}
                />
              </div>
            ) : undefined
          }
          onOpenLiveVoice={
            onOpenLiveVoice
              ? () => {
                  mobileAudioPlayer.unlock();
                  onOpenLiveVoice();
                }
              : undefined
          }
          liveVoiceLabel={isRu ? 'Голосовой чат' : 'Live Voice'}
          sendLabel={t('chat.send')}
          stopLabel={t('chat.stop')}
          testId="ws-composer-island"
        />
        )}
      </div>

      <ConversationOverlays
        isRu={isRu}
        conversations={conversations}
        projects={projectsState.projects}
        realLiveAgents={realLiveAgents}
        sharedWithMeOpen={sharedWithMeOpen}
        setSharedWithMeOpen={setSharedWithMeOpen}
        projectFilesTarget={projectFilesTarget}
        setProjectFilesTarget={setProjectFilesTarget}
        shareAccessTarget={shareAccessTarget}
        setShareAccessTarget={setShareAccessTarget}
        shareSheetState={shareSheetState}
        onCloseShareSheet={() => setShareSheetState((prev) => ({ ...prev, open: false }))}
        onShareSheetComplete={handleShareSheetComplete}
        creatingProject={creatingProject}
        setCreatingProject={setCreatingProject}
        onCreateProjectByName={handleCreateProjectByName}
        shareToast={shareToast}
        telegramModalOpen={telegramModalOpen}
        setTelegramModalOpen={setTelegramModalOpen}
        telegramLinked={Boolean(telegramLinked)}
        telegramBusy={telegramBusy}
        telegramError={telegramError}
        telegramDeepLink={telegramDeepLink}
        telegramCopied={telegramCopied}
        onConnectTelegram={() => void handleConnectTelegram()}
        onUnlinkTelegram={() => void handleUnlinkTelegram()}
        onCopyTelegramLink={handleCopyTelegramLink}
        setSelectedAgentId={setSelectedAgentId}
        setSelectedConv={setSelectedConv}
        setSelectedProjectId={setSelectedProjectId}
        setDrawerOpen={setDrawerOpen}
        setError={setError}
        loadConversations={loadConversations}
        loadCloudShares={loadCloudShares}
        loadProjectMemberCounts={loadProjectMemberCounts}
        onRefreshLiveAgents={_onRefreshLiveAgents}
        onSelectSidebarAgent={handleSelectSidebarAgent}
        onExportConversationTranscript={() => void handleShareConversation()}
      />
    </div>
  );
};
