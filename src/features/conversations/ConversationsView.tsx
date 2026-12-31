import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  DFileUpload,
  DBadge,
  type UIAction,
} from '@imperal/ui-kit';
import {
  Send as SendIcon,
  Volume2,
  VolumeX,
  Check,
  X,
  Coins,
  PanelLeftOpen,
  AlertCircle,
  Paperclip,
  Copy,
  Share2,
  Zap,
  ChevronRight,
  Wrench,
} from 'lucide-react';
import { invokeCommand, listenEvent, isTauriEnvironment, openExternalUrl } from '../../lib/bridge';
import { api } from '../../lib/api';
import {
  applyChannelAConversationDelta,
  createClientMsgId,
  createDraftConversationId,
  isDraftConversationId,
  localStore,
  mergeMessagesCanonical,
  parseChannelBUserMessage,
  sortConversationsCanonical,
  type ConversationStreamFrame,
  type HubConversationEventPayload,
} from '../../lib/localStore';
import { notifyWebbeeAttention, unlockWebbeeNotificationAudio } from '../../lib/notifications';
import { useI18n, formatIsoShort, isPreviewRuntime, UiMarkdown } from '../../lib/ui-helpers';
import { classifyConversationChannel } from '../../lib/channelGroups';

function getChannelLabel(
  conv: Partial<ConversationSummary> & Record<string, unknown>,
  isRu: boolean
): string {
  const ch = classifyConversationChannel(conv);
  return isRu ? ch.nameRu : ch.nameEn;
}
import {
  MobileVoiceRecorder,
  mobileAudioPlayer,
  isValidRecordedClip,
  sanitizeSpeakText,
} from '../mobile/mobileVoice';
import {
  AgentMessageCard,
  ChatAttachmentChips,
  ChatBubble,
  ChatFeedItemWrapper,
  DEFAULT_VOICE_SPEED,
  HiveHome,
  isAgentMessage,
  normalizeVoiceSpeed,
  splitLocalFolderNote,
  type ChatAttachmentChipItem,
  type ChatMessageSurface,
  type FileAttachmentStatus,
  type Resident,
  type UnifiedSendShortcut,
  type UnifiedTtsReplyMode,
  type VoicePlaybackSpeed,
} from '@imperal/ui-kit/work';
import { VirtualizedChatFeed } from '@imperal/ui-kit/workspace';
import {
  MAX_UNIFIED_FILE_UPLOAD_BYTES,
  createAttachmentPreviewUrl,
  deleteFile,
  revokeAttachmentPreviewUrl,
  uploadFile,
} from '../../lib/files';
import { canReleaseOnThisDevice } from '../../lib/deviceRelease';
import { MobileComposerIsland, type MobileComposerMode, type MobileComposerModel } from '../../components/MobileComposerIsland';
import { MobileWorkspaceSidebar } from '../../components/MobileWorkspaceSidebar';
import { MobileRemoteAgentBar, type LiveAgentStreamLine } from '../../components/MobileRemoteAgentBar';
import { MobileHubLiveSection } from '../../components/MobileHubLiveSection';
import {
  buildLiveActivityFeed,
  finishWebbeeLiveTurn,
  ingestWebbeeTurnEvent,
  startWebbeeLiveTurn,
  updateWebbeeLivePhase,
  useLiveActivityStore,
  type LiveActivityFeed,
} from '../../lib/liveActivityStream';
import { MobileShareAccessSheet, type MobileShareAccessTarget } from '../../components/MobileShareAccessSheet';
import { MobileSharedWithMeSheet } from '../../components/MobileSharedWithMeSheet';
import { MobileProjectFilesSheet } from '../../components/MobileProjectFilesSheet';
import { NewProjectDialog } from '../../components/NewProjectDialog';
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
import { chargedLineOf } from '../../lib/turnUsage';
import {
  applyParsedTurnEvent,
  extractPersistedMessageActivity,
  formatTurnPhaseLabel,
  mergeActivityEntries,
  parseTurnStreamEvent,
  resolveChannelBEventName,
  type ActivityGroupEntry,
} from '../../lib/turnActivity';
import {
  assignCloudConversationProject,
  assignConversationToProject,
  createCloudChatProject,
  createProject,
  deleteCloudChatProject,
  deleteProject,
  loadChatProjectsState,
  mergeServerPinnedIds,
  removeConversationFromProjects,
  renameCloudChatProject,
  renameProject,
  saveChatProjectsState,
  setConversationPinnedLocal,
  syncCloudChatProjects,
  type ChatProjectsState,
} from './chatProjectsStore';
import { formatConversationForShare, shareTextContent, type ShareResult } from '../../lib/shareChat';
import { ShareChatSheet } from './ShareChatSheet';
import {
  isRealLiveAgent,
  resolveDesktopAgentName,
  type LiveAgentSession,
} from '../verification/verificationApi';
import type {
  CentralShareGrant,
  ChatAttachmentRef,
  ChatFileUploadResult,
  ChatProject,
  ChatSendResponse,
  PresenceParticipant,
  ConversationMessage,
  ConversationSummary,
  DesktopSettings,
  NavSection,
  RoomGroup,
  RoomsSnapshot,
  SharedWithMeItem,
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

interface TurnActionItem {
  id: string;
  tool: string;
  ok?: boolean;
  summary?: string;
}

interface SseStreamEventPayload {
  assistant_message_id?: string;
  id?: string;
  event?: string;
  data?: Record<string, unknown>;
}

interface PendingUploadFileParam {
  client_id: string;
  name: string;
  size: number;
  mime_type?: string;
  data_base64: string;
}

interface UploadedAttachmentEntry extends ChatAttachmentRef {
  client_id: string;
  status: FileAttachmentStatus;
  progress?: number;
  previewUrl?: string;
  error?: string;
  file?: File;
  dataBase64?: string;
  localPath?: string;
}

type UploadStatusMap = Record<string, { status: 'uploading' | 'ready' | 'error'; error?: string }>;

function getBubbleRadius(role: string, pos: 'first' | 'middle' | 'last' | 'single'): string {
  if (pos === 'single') {
    return role === 'user' ? 'rounded-2xl rounded-br-sm' : 'rounded-2xl rounded-bl-sm';
  }
  if (role === 'user') {
    switch (pos) {
      case 'first':
        return 'rounded-2xl rounded-br-sm';
      case 'middle':
        return 'rounded-2xl rounded-r-sm';
      case 'last':
        return 'rounded-2xl rounded-tr-sm';
    }
  } else {
    switch (pos) {
      case 'first':
        return 'rounded-2xl rounded-bl-sm';
      case 'middle':
        return 'rounded-2xl rounded-l-sm';
      case 'last':
        return 'rounded-2xl rounded-tl-sm';
    }
  }
  return 'rounded-2xl';
}

function getGroupPosition(
  list: ConversationMessage[],
  index: number
): 'first' | 'middle' | 'last' | 'single' {
  const cur = list[index];
  const prev = index > 0 ? list[index - 1] : null;
  const next = index < list.length - 1 ? list[index + 1] : null;
  const samePrev = prev && prev.role === cur.role;
  const sameNext = next && next.role === cur.role;
  if (!samePrev && !sameNext) return 'single';
  if (!samePrev && sameNext) return 'first';
  if (samePrev && sameNext) return 'middle';
  return 'last';
}

interface NextStepChip {
  n: number | null;
  label: string;
  send: string;
}

function normalizeStructuredChips(raw: unknown): NextStepChip[] {
  if (!Array.isArray(raw)) return [];
  const chips: NextStepChip[] = [];
  for (const item of raw) {
    if (chips.length >= 4) break;
    if (typeof item === 'string') {
      const label = item.trim();
      if (label) {
        chips.push({ n: null, label: label.slice(0, 64), send: label });
      }
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const rawLabel =
        (typeof obj.label === 'string' && obj.label.trim()) ||
        (typeof obj.title === 'string' && obj.title.trim()) ||
        (typeof obj.text === 'string' && obj.text.trim()) ||
        (typeof obj.send === 'string' && obj.send.trim()) ||
        '';
      if (!rawLabel) continue;
      const rawSend =
        (typeof obj.send === 'string' && obj.send.trim()) ||
        (typeof obj.text === 'string' && obj.text.trim()) ||
        rawLabel;
      const nVal = typeof obj.n === 'number' && Number.isFinite(obj.n) ? obj.n : null;
      chips.push({ n: nVal, label: rawLabel.slice(0, 64), send: rawSend });
    }
  }
  return chips;
}

function getMessageChips(msg?: ConversationMessage | null, fallbackChips?: NextStepChip[]): NextStepChip[] {
  if (!msg) return [];
  const meta = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : null;
  const candidates: unknown[] = [
    msg.next_steps,
    msg.suggestions,
    meta?.next_steps,
    meta?.suggestions,
    meta?.chips,
  ];
  for (const candidate of candidates) {
    const parsed = normalizeStructuredChips(candidate);
    if (parsed.length > 0) return parsed;
  }
  return fallbackChips && fallbackChips.length > 0 ? fallbackChips : [];
}

function resolveMessageAuthorLabel(msg: ConversationMessage): string | undefined {
  const meta = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : null;
  if (!meta) return undefined;
  for (const key of ['author_label', 'sender_label', 'user_label', 'author_name', 'sender_name', 'author']) {
    const val = meta[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function buildPreviewConversations(isRu: boolean): ConversationSummary[] {
  const now = Date.now();
  return [
    {
      id: 'preview_desktop_1',
      title: isRu ? 'Архитектура Webbee Desktop' : 'Webbee Desktop Architecture',
      room_id: '',
      room_name: '',
      surface: 'desktop',
      updated_at: new Date(now - 2 * 60_000).toISOString(),
      message_count: 14,
      last_message_preview: isRu ? 'Обновили Conversations и START-меню' : 'Unified Conversations & START launcher',
    },
    {
      id: 'preview_terminal_1',
      title: 'imperal-gateway deploy',
      room_id: '',
      room_name: '',
      surface: 'terminal',
      updated_at: new Date(now - 18 * 60_000).toISOString(),
      message_count: 8,
    },
    {
      id: 'preview_panel_1',
      title: isRu ? 'Аналитика биллинга' : 'Billing Analytics',
      room_id: '',
      room_name: '',
      surface: 'web-panel',
      updated_at: new Date(now - 45 * 60_000).toISOString(),
      message_count: 6,
    },
    {
      id: 'preview_tg_1',
      title: isRu ? 'Быстрый статус из Telegram' : 'Quick Telegram Status',
      room_id: '',
      room_name: '',
      surface: 'telegram',
      updated_at: new Date(now - 90 * 60_000).toISOString(),
      message_count: 4,
    },
    {
      id: 'preview_ios_1',
      title: isRu ? 'Голосовая заметка с iPhone' : 'iPhone Voice Note',
      room_id: '',
      room_name: '',
      surface: 'ios',
      updated_at: new Date(now - 140 * 60_000).toISOString(),
      message_count: 3,
    },
    {
      id: 'preview_auto_1',
      title: isRu ? 'Ночной аудит серверов' : 'Nightly Server Audit',
      room_id: '',
      room_name: '',
      surface: 'background',
      updated_at: new Date(now - 300 * 60_000).toISOString(),
      message_count: 2,
      status: 'automation',
    },
  ];
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read audio blob'));
    reader.readAsDataURL(blob);
  });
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
  const outboxDrainingRef = useRef(false);
  const remoteStreamAccumRef = useRef<string>('');
  const remoteActivityRef = useRef<ActivityGroupEntry[]>([]);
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
  const [liveDictationTranscript, setLiveDictationTranscript] = useState('');
  const dictationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const dictationBusyRef = useRef(false);
  const dictationBaseDraftRef = useRef('');
  const dictationLastChunkCountRef = useRef(0);
  const [shareSheetState, setShareSheetState] = useState<{
    open: boolean;
    title: string;
    messages: ConversationMessage[];
    loading: boolean;
  }>({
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

  // Voice state
  const [recording, setRecording] = useState(false);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [voicePref, setVoicePref] = useState<VoiceReplyPref>({ reply_mode: 'off' });

  // Attachments state (Unified File Bus /v1/files + immediate optimistic cards)
  const [attachOpen, setAttachOpen] = useState(false);
  const [uploadRevision, setUploadRevision] = useState(0);
  const [uploadStatuses, setUploadStatuses] = useState<UploadStatusMap>({});
  const [uploadedAttachments, setUploadedAttachments] = useState<UploadedAttachmentEntry[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const cancelledUploadsRef = useRef<Set<string>>(new Set());
  const uploadedAttachmentsRef = useRef<UploadedAttachmentEntry[]>([]);
  uploadedAttachmentsRef.current = uploadedAttachments;
  const hasPendingUploads = useMemo(
    () => uploadingFiles || uploadedAttachments.some((a) => a.status === 'uploading' || a.status === 'queued'),
    [uploadingFiles, uploadedAttachments]
  );

  // Panel Hub Composer state & Connected Sessions
  const [draftText, setDraftText] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const clientSurface = useMemo(() => getClientSurface(), []);
  const isMobileSurface = clientSurface === 'ios' || clientSurface === 'android-phone';
  const [voiceBands, setVoiceBands] = useState<number[]>(() => new Array(12).fill(0.08));
  const [sendShortcut, setSendShortcut] = useState<UnifiedSendShortcut>(() => {
    try {
      const saved = typeof window !== 'undefined' ? window.localStorage.getItem('webbee.sendShortcut') : null;
      return saved === 'mod_enter' ? 'mod_enter' : 'enter';
    } catch {
      return 'enter';
    }
  });
  const handleChangeSendShortcut = useCallback((mode: UnifiedSendShortcut) => {
    setSendShortcut(mode);
    try {
      window.localStorage.setItem('webbee.sendShortcut', mode);
    } catch {
      // ignore storage restrictions
    }
  }, []);
  const [ttsSpeed, setTtsSpeed] = useState<VoicePlaybackSpeed>(() => {
    try {
      const saved = typeof window !== 'undefined' ? window.localStorage.getItem('webbee.ttsSpeed') : null;
      return saved ? normalizeVoiceSpeed(Number(saved)) : DEFAULT_VOICE_SPEED;
    } catch {
      return DEFAULT_VOICE_SPEED;
    }
  });
  const handleChangeTtsSpeed = useCallback((speed: VoicePlaybackSpeed) => {
    const normalized = normalizeVoiceSpeed(speed);
    setTtsSpeed(normalized);
    try {
      window.localStorage.setItem('webbee.ttsSpeed', String(normalized));
    } catch {
      // ignore storage restrictions
    }
  }, []);
  const [voiceAutoSend, setVoiceAutoSend] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('webbee.voiceDictationAutoSend') === '1';
    } catch {
      return false;
    }
  });
  const toggleVoiceAutoSend = useCallback(() => {
    setVoiceAutoSend((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('webbee.voiceDictationAutoSend', next ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const [telegramLinked, setTelegramLinked] = useState<boolean | null>(null);
  const [telegramDeepLink, setTelegramDeepLink] = useState<string | null>(null);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [telegramCopied, setTelegramCopied] = useState(false);
  const [activityExpanded, setActivityExpanded] = useState(false);

  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const voiceRecorderRef = useRef<MobileVoiceRecorder | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onStatusChange?.({ running: sending, waiting: false });
  }, [sending, onStatusChange]);

  useEffect(() => {
    if (!onActiveSessionChange) return;
    onActiveSessionChange(selectedConv?.id || null);
  }, [selectedConv?.id, onActiveSessionChange]);

  const loadConversations = useCallback(async (selectId?: string) => {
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
        const preferredKind = clientSurface === 'ios' ? 'ios' : clientSurface === 'android-phone' ? 'mobile' : 'desktop';
        return sorted.find((c) => classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>).kind === preferredKind) || sorted[0] || null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingList(false);
    }
  }, [clientSurface, initialEmptyChat, isRu, updateProjectsState]);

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
  }, [updateProjectsState]);

  const handleAssignAgentProject = useCallback(
    async (agent: LiveAgentSession, projectId: string | null) => {
      const targetProj = projectId
        ? projectsStateRef.current.projects.find((p) => p.id === projectId) || null
        : null;
      const agentIds = new Set([agent.id, agent.conversation_id].filter((x): x is string => Boolean(x)));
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
            setError(created.error || (isRu ? 'Не удалось назначить агента в проект' : 'Failed to assign agent'));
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
    [cloudShares, isRu, loadCloudShares, showShareToast]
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

  const loadProjectMemberCounts = useCallback(async (projects: ChatProjectsState['projects']) => {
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
  }, []);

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
            (typeof matchingShare.access?.owner_id === 'string' && matchingShare.access.owner_id.trim()) ||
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
    [cloudShares, currentUserId]
  );

  const loadMessages = useCallback(async (convId: string, ownerId?: string | null, silent = false) => {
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
        setMessages((prev) => (selectedConvRef.current?.id === convId && prev.length > 0 ? mergeMessagesCanonical(prev, cached) : cached));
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
          const pendingLocal = prev.filter((m) => m.optimistic_state === 'pending' || m.optimistic_state === 'failed');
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
  }, [isRu, resolveThreadOwnerId]);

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
            clientSurface === 'ios' ? 'ios' : clientSurface === 'android-phone' ? 'mobile' : 'desktop';
          return (
            cachedConvs.find(
              (c) => classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>).kind === preferredKind
            ) ||
            cachedConvs[0] ||
            null
          );
        });
      }
      if (cachedProjects.length > 0) {
        updateProjectsState((prev) => (prev.projects.length > 0 ? prev : { ...prev, projects: cachedProjects }));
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
  }, [clientSurface, initialEmptyChat, updateProjectsState]);

  useEffect(() => {
    loadConversations();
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
  }, [loadConversations, loadCloudShares]);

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
    if (!recording) {
      setRecordingElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setRecordingElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [recording]);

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
      voiceRecorderRef.current?.cancel();
      voiceRecorderRef.current = null;
      for (const att of uploadedAttachmentsRef.current) {
        revokeAttachmentPreviewUrl(att.previewUrl);
      }
    };
  }, []);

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
      const offFrame = await listenEvent<ConversationStreamFrame>('conversation_events_frame', (frame) => {
        if (disposed || !frame || frame.conversation_id !== convId) return;
        const data = (frame.data && typeof frame.data === 'object' ? frame.data : {}) as Record<string, unknown>;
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

        // Cross-device / co-author live assistant turn streaming when this device is not owning the active turn
        const frameAsstId =
          typeof data.assistant_message_id === 'string'
            ? data.assistant_message_id
            : typeof data.turn_id === 'string'
              ? data.turn_id
              : null;
        const ownedLocally =
          sendingRef.current &&
          (!frameAsstId || !activeAssistantMsgIdRef.current || frameAsstId === activeAssistantMsgIdRef.current);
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
            setTypingPhase(typeof data.phase === 'string' ? data.phase : ev === 'thinking_delta' ? 'thinking' : ev);
          }
          const { next: nextEntries } = applyParsedTurnEvent(remoteActivityRef.current, parsedAct);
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
                typeof data.ts === 'string' && data.ts.trim() ? data.ts : new Date().toISOString(),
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
      });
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
            (sid === convId ||
              (selectedAgentId && sid === selectedAgentId));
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
          if (rawKind === 'done' || rawKind === 'assistant' || rawKind === 'assistant_message' || rawKind === 'final' || rawKind === 'error') {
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
  }, [selectedConv?.id, selectedConv?.owner_id, selectedConv?.project_id, selectedAgentId, isRu, loadMessages, resolveThreadOwnerId, updateProjectsState]);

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
  }, [clientSurface, loadConversations, loadCloudShares, loadMessages, updateProjectsState]);

  const handleCreateNewChat = useCallback(
    async (
      initialTitle?: string,
      projectIdOverride?: string | null,
      skipInitialMessagesLoad = false,
      draftIdToPromote?: string | null
    ): Promise<ConversationSummary | null> => {
      const brandTitle = isMobileSurface ? 'Webbee Mobile' : 'Webbee Desktop';
      const title = (initialTitle || '').trim() || `${brandTitle} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const activeProjectId =
        projectIdOverride !== undefined ? (projectIdOverride || undefined) : (selectedProjectId || undefined);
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
    [clientSurface, isMobileSurface, selectedProjectId, updateProjectsState]
  );

  const handleRenameConversation = async (convId: string, nextTitleInput: string) => {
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
  };

  const handleDeleteConversation = async (convId: string, skipConfirm = false) => {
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
  };

  const handleTogglePinConversation = useCallback(
    async (conv: ConversationSummary) => {
      const currentlyPinned = Boolean(conv.pinned) || projectsState.pinnedIds.includes(conv.id);
      const nextPinned = !currentlyPinned;
      updateProjectsState((prev) => setConversationPinnedLocal(prev, conv.id, nextPinned));
      setConversations((prev) =>
        sortConversationsCanonical(prev.map((c) => (c.id === conv.id ? { ...c, pinned: nextPinned } : c)))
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
          sortConversationsCanonical(prev.map((c) => (c.id === conv.id ? { ...c, pinned: currentlyPinned } : c)))
        );
        void localStore.patchConversation(conv.id, { pinned: currentlyPinned }, conv.owner_id ?? null);
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [projectsState.pinnedIds, selectedConv?.id, updateProjectsState]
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
    [updateProjectsState]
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
    [updateProjectsState]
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
    [selectedProjectId, updateProjectsState]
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
    [selectedConv?.id, updateProjectsState]
  );

  const handleShareConversation = useCallback(
    async (convOverride?: ConversationSummary | null) => {
      const targetConv = convOverride ?? selectedConv;
      const title = targetConv?.title || (isRu ? 'Чат с Webbee' : 'Webbee Chat');
      const needsFetch = Boolean(convOverride && convOverride.id !== selectedConv?.id && !isPreviewRuntime());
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
          setShareSheetState((prev) => (prev.open ? { ...prev, messages: [], loading: false } : prev));
        }
      }
    },
    [isRu, messages, selectedConv]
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
  }, [shareChatSignal, isRu]);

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
    [speakingMsgId, voicePref.voice]
  );

  const handleCycleVoicePref = async () => {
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
  };

  const handleSendText = useCallback(
    async (rawText: string, attachments?: Array<{ name: string; size?: number; type?: string }>, usedVoiceInput = false) => {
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
      if (!text && readyAttachments.length === 0 && (!attachments || attachments.length === 0)) return;
      if (sending) return;

      setError(null);
      setSending(true);
      setTypingPhase('context');
      setStreamingText('');
      setLiveActions([]);
      setLiveActivityEntries([]);
      setLastTurnChips([]);
      setTurnCreditsUsed(null);

      const fallbackAttachNames = readyAttachments.length > 0
        ? readyAttachments.map((a) => a.name).join(', ')
        : attachments?.map((a) => a.name).join(', ') ?? '';
      const outboundText = `${text || (readyAttachments.length > 0 ? `[Attached: ${fallbackAttachNames}]` : '')}`.trim();

      const displayAttachments = readyAttachments.length > 0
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
            text.slice(0, 48) || fallbackAttachNames.slice(0, 48) || (isMobileSurface ? 'Webbee Mobile Chat' : 'Webbee Desktop Chat'),
            conv?.project_id ?? undefined,
            true,
            draftId
          );
        }
        if (!conv?.id) {
          throw new Error('Could not resolve active conversation');
        }
        resolvedConvId = conv.id;

        const sendAttachments = readyAttachments.length > 0 ? readyAttachments.slice(0, 20) : undefined;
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
          for (const att of uploadedAttachments) {
            revokeAttachmentPreviewUrl(att.previewUrl);
          }
          setUploadedAttachments([]);
          setUploadStatuses({});
          setAttachOpen(false);
          setUploadRevision((r) => r + 1);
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
            const existingIdx = turnTools.findIndex((a) => a.tool === parsed.toolUpdate!.tool && a.ok === undefined);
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
                const name = typeof fn === 'string' ? fn : String((fn as { name?: string })?.name || 'action');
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
              finalizeTurn(content, credits);
            } else if (evName === 'error') {
              setError(String(data.error || 'Stream error'));
              finalizeTurn(accumulated);
            } else if (evName === 'stream_closed' && !resolved) {
              // Fallback poll if stream closed without done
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
                  const name = typeof fn === 'string' ? fn : String((fn as { name?: string })?.name || 'action');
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
                finalizeTurn(content, null);
              } else if (evName === 'error') {
                setError(String(data.error || 'Stream error'));
                finalizeTurn(accumulated);
              } else if (evName) {
                recordStreamEvent(evName, data);
              }
            },
            onError: (err) => {
              setError(err.message);
              finalizeTurn(accumulated);
            },
            onDone: () => {
              if (!resolved) finalizeTurn(accumulated);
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
      sending,
      hasPendingUploads,
      uploadedAttachments,
      selectedConv,
      handleCreateNewChat,
      loadMessages,
      voicePref.reply_mode,
      handleSpeakMessage,
      isRu,
      t,
    ]
  );

  const handleStopTurn = async () => {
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
  };

  const loadTelegramStatus = useCallback(async () => {
    setTelegramError(null);
    if (isPreviewRuntime()) {
      setTelegramLinked(false);
      return;
    }
    try {
      const res = isTauriEnvironment()
        ? await invokeCommand<{ linked?: boolean }>('telegram_connector_status')
        : await api.getTelegramStatus();
      setTelegramLinked(Boolean(res?.linked));
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleOpenTelegramModal = useCallback(async () => {
    setTelegramModalOpen(true);
    setTelegramError(null);
    setTelegramDeepLink(null);
    setTelegramCopied(false);
    await loadTelegramStatus();
  }, [loadTelegramStatus]);

  const handleConnectTelegram = useCallback(async () => {
    setTelegramBusy(true);
    setTelegramError(null);
    try {
      const res = isTauriEnvironment()
        ? await invokeCommand<{ deep_link?: string; url?: string }>('telegram_connector_link')
        : await api.linkTelegram();
      const link = res?.deep_link || res?.url || '';
      if (!link) {
        throw new Error(isRu ? 'Шлюз не вернул ссылку Telegram' : 'Gateway did not return Telegram link');
      }
      setTelegramDeepLink(link);
      await openExternalUrl(link);
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    } finally {
      setTelegramBusy(false);
    }
  }, [isRu]);

  const handleUnlinkTelegram = useCallback(async () => {
    setTelegramBusy(true);
    setTelegramError(null);
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('telegram_connector_unlink');
      } else {
        await api.unlinkTelegram();
      }
      setTelegramLinked(false);
      setTelegramDeepLink(null);
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    } finally {
      setTelegramBusy(false);
    }
  }, []);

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
  }, [stopLiveDictationPolling]);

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

  const handleToggleVoiceRecord = async (forceAutoSend = false) => {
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
              ? 'Слишком короткая или пустая запись — удерживайте микрофон чуть дольше.'
              : 'Recording too short or empty — please speak a bit longer.'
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
              ? 'Не удалось распознать речь — попробуйте говорить чуть ближе к микрофону.'
              : 'No speech detected — please try speaking a bit closer to the microphone.'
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
  };


  useEffect(() => {
    return () => {
      for (const att of uploadedAttachmentsRef.current) {
        revokeAttachmentPreviewUrl(att.previewUrl);
      }
    };
  }, []);

  const upsertAttachmentEntry = useCallback(
    (clientId: string, patch: Partial<UploadedAttachmentEntry>) => {
      setUploadedAttachments((prev) =>
        prev.map((item) => (item.client_id === clientId ? { ...item, ...patch } : item))
      );
    },
    []
  );

  const droppedAfterCancel = useCallback((clientId: string, uploadedFileId?: string | null): boolean => {
    if (!cancelledUploadsRef.current.has(clientId)) return false;
    cancelledUploadsRef.current.delete(clientId);
    if (uploadedFileId) {
      void deleteFile(uploadedFileId).catch(() => {});
    }
    return true;
  }, []);

  const uploadSingleBrowserFile = useCallback(
    async (clientId: string, file: File) => {
      setUploadStatuses((prev) => ({
        ...prev,
        [clientId]: { status: 'uploading' },
      }));
      upsertAttachmentEntry(clientId, {
        status: 'uploading',
        progress: 10,
        error: undefined,
      });
      try {
        const res = await uploadFile(
          {
            file,
            name: file.name || 'attachment',
            mime_type: file.type || 'application/octet-stream',
            size: file.size,
            purpose: 'chat',
            conversation_id: selectedConv?.id,
          },
          {
            onProgress: (pct) => {
              upsertAttachmentEntry(clientId, { status: 'uploading', progress: pct });
            },
          }
        );
        if (droppedAfterCancel(clientId, res.file?.file_id)) return;
        if (res.payment_required || res.status === 402) {
          const msg = res.error || t('chat.attach_402');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: t('chat.attach_402') },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: t('chat.attach_402'),
          });
          setError(msg);
          return;
        }
        if (res.ok && res.file) {
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'ready' },
          }));
          upsertAttachmentEntry(clientId, {
            file_id: res.file.file_id,
            name: res.file.filename || file.name || 'attachment',
            mime_type: res.file.mime_type || file.type || 'application/octet-stream',
            size: res.file.size_bytes ?? file.size,
            status: 'ready',
            progress: 100,
            error: undefined,
          });
        } else {
          const reason = res.error || t('chat.attach_failed');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: reason },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: reason,
          });
          setError(reason);
        }
      } catch (err) {
        if (droppedAfterCancel(clientId, null)) return;
        const msg = err instanceof Error ? err.message : String(err);
        setUploadStatuses((prev) => ({
          ...prev,
          [clientId]: { status: 'error', error: msg },
        }));
        upsertAttachmentEntry(clientId, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [droppedAfterCancel, selectedConv?.id, t, upsertAttachmentEntry]
  );

  const uploadSingleBase64Attachment = useCallback(
    async (file: PendingUploadFileParam) => {
      setUploadStatuses((prev) => ({
        ...prev,
        [file.client_id]: { status: 'uploading' },
      }));
      upsertAttachmentEntry(file.client_id, {
        status: 'uploading',
        progress: 10,
        error: undefined,
      });
      try {
        const res = await uploadFile(
          {
            name: file.name,
            mime_type: file.mime_type,
            size: file.size,
            data_base64: file.data_base64,
            purpose: 'chat',
            conversation_id: selectedConv?.id,
          },
          {
            onProgress: (pct) => {
              upsertAttachmentEntry(file.client_id, { status: 'uploading', progress: pct });
            },
          }
        );
        if (droppedAfterCancel(file.client_id, res.file?.file_id)) return;
        if (res.payment_required || res.status === 402) {
          const msg = res.error || t('chat.attach_402');
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'error', error: t('chat.attach_402') },
          }));
          upsertAttachmentEntry(file.client_id, {
            status: 'error',
            progress: undefined,
            error: t('chat.attach_402'),
          });
          setError(msg);
          return;
        }
        if (res.ok && res.file) {
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'ready' },
          }));
          upsertAttachmentEntry(file.client_id, {
            file_id: res.file.file_id,
            name: res.file.filename || file.name,
            mime_type: res.file.mime_type || file.mime_type,
            size: res.file.size_bytes ?? file.size,
            status: 'ready',
            progress: 100,
            error: undefined,
          });
        } else {
          const reason = res.error || t('chat.attach_failed');
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'error', error: reason },
          }));
          upsertAttachmentEntry(file.client_id, {
            status: 'error',
            progress: undefined,
            error: reason,
          });
          setError(reason);
        }
      } catch (err) {
        if (droppedAfterCancel(file.client_id, null)) return;
        const msg = err instanceof Error ? err.message : String(err);
        setUploadStatuses((prev) => ({
          ...prev,
          [file.client_id]: { status: 'error', error: msg },
        }));
        upsertAttachmentEntry(file.client_id, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [droppedAfterCancel, selectedConv?.id, t, upsertAttachmentEntry]
  );

  const uploadSingleLocalPath = useCallback(
    async (clientId: string, filePath: string) => {
      setUploadStatuses((prev) => ({
        ...prev,
        [clientId]: { status: 'uploading' },
      }));
      upsertAttachmentEntry(clientId, {
        status: 'uploading',
        progress: 20,
        error: undefined,
      });
      try {
        const res = await invokeCommand<ChatFileUploadResult>('chat_upload_local_file', {
          path: filePath,
        });
        const uploaded = res.ok && Array.isArray(res.items) ? res.items[0] : undefined;
        if (droppedAfterCancel(clientId, uploaded?.file_id)) return;
        if (res.payment_required || res.status === 402) {
          const msg = res.error || t('chat.attach_402');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: t('chat.attach_402') },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: t('chat.attach_402'),
          });
          setError(msg);
          return;
        }
        if (uploaded) {
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'ready' },
          }));
          upsertAttachmentEntry(clientId, {
            file_id: uploaded.file_id,
            name: uploaded.name || filePath.split(/[/\\]/).pop() || 'file',
            mime_type: uploaded.mime_type,
            size: uploaded.size,
            status: 'ready',
            progress: 100,
            error: undefined,
          });
        } else {
          const reason =
            res.error ||
            res.rejected?.[0]?.reason ||
            res.rejected?.[0]?.message ||
            t('chat.attach_failed');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: reason },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: reason,
          });
          setError(reason);
        }
      } catch (err) {
        if (droppedAfterCancel(clientId, null)) return;
        const msg = err instanceof Error ? err.message : String(err);
        setUploadStatuses((prev) => ({
          ...prev,
          [clientId]: { status: 'error', error: msg },
        }));
        upsertAttachmentEntry(clientId, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [droppedAfterCancel, t, upsertAttachmentEntry]
  );

  const handleFileUploadAction = useCallback(
    async (action: UIAction) => {
      const rawFiles = Array.isArray(action.params?.files)
        ? (action.params.files as PendingUploadFileParam[])
        : [];
      if (rawFiles.length === 0) return;

      if (rawFiles.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const batch = rawFiles.slice(0, 10);
      const remainingSlots = Math.max(0, 20 - uploadedAttachmentsRef.current.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const acceptedBatch = batch.slice(0, remainingSlots);
      if (batch.length > remainingSlots) {
        setError(t('chat.attach_limit_20'));
      }

      const optimistic: UploadedAttachmentEntry[] = acceptedBatch.map((file) => ({
        client_id: file.client_id,
        file_id: '',
        name: file.name,
        mime_type: file.mime_type,
        size: file.size,
        status: 'queued',
        progress: 5,
        dataBase64: file.data_base64,
      }));
      setUploadedAttachments((prev) => [...prev, ...optimistic].slice(0, 20));
      setUploadingFiles(true);
      try {
        for (const file of acceptedBatch) {
          if (cancelledUploadsRef.current.has(file.client_id)) {
            cancelledUploadsRef.current.delete(file.client_id);
            continue;
          }
          await uploadSingleBase64Attachment(file);
        }
      } finally {
        setUploadingFiles(false);
      }
    },
    [t, uploadSingleBase64Attachment]
  );

  const handleRemoveUploadedAttachment = useCallback((idOrFileId: string) => {
    setUploadedAttachments((prev) => {
      const next: UploadedAttachmentEntry[] = [];
      for (const item of prev) {
        if (item.client_id !== idOrFileId && item.file_id !== idOrFileId) {
          next.push(item);
          continue;
        }
        if (item.status === 'uploading' || item.status === 'queued') {
          cancelledUploadsRef.current.add(item.client_id);
        } else if (item.file_id) {
          void deleteFile(item.file_id).catch(() => {});
        }
        revokeAttachmentPreviewUrl(item.previewUrl);
      }
      return next;
    });
  }, []);

  const handleRetryUploadedAttachment = useCallback(
    (idOrClientId: string) => {
      const target = uploadedAttachmentsRef.current.find(
        (item) => item.client_id === idOrClientId || item.file_id === idOrClientId
      );
      if (!target) return;
      cancelledUploadsRef.current.delete(target.client_id);
      setUploadingFiles(true);
      const task = target.file
        ? uploadSingleBrowserFile(target.client_id, target.file)
        : target.dataBase64
          ? uploadSingleBase64Attachment({
              client_id: target.client_id,
              name: target.name,
              size: target.size ?? 0,
              mime_type: target.mime_type,
              data_base64: target.dataBase64,
            })
          : target.localPath
            ? uploadSingleLocalPath(target.client_id, target.localPath)
            : Promise.resolve();
      void task.finally(() => setUploadingFiles(false));
    },
    [uploadSingleBase64Attachment, uploadSingleBrowserFile, uploadSingleLocalPath]
  );

  const handleUploadBrowserFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      if (files.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const remainingSlots = Math.max(0, 20 - uploadedAttachmentsRef.current.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }

      const accepted: Array<{ clientId: string; file: File; previewUrl?: string }> = [];
      const rejectedNames: string[] = [];
      for (const f of files.slice(0, Math.min(10, remainingSlots))) {
        if (f.size > MAX_UNIFIED_FILE_UPLOAD_BYTES) {
          rejectedNames.push(f.name || 'file');
          continue;
        }
        accepted.push({
          clientId: `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          file: f,
          previewUrl: createAttachmentPreviewUrl(f),
        });
      }
      if (rejectedNames.length > 0) {
        setError(
          isRu
            ? `Файл превышает лимит 100 МБ: ${rejectedNames.join(', ')}`
            : `File exceeds 100 MB limit: ${rejectedNames.join(', ')}`
        );
      }
      if (accepted.length === 0) return;

      // Immediately render optimistic cards with thumbnails & progress bar before upload I/O starts
      const optimisticEntries: UploadedAttachmentEntry[] = accepted.map(({ clientId, file, previewUrl }) => ({
        client_id: clientId,
        file_id: '',
        name: file.name || 'attachment',
        mime_type: file.type || 'application/octet-stream',
        size: file.size,
        status: 'queued',
        progress: 5,
        previewUrl,
        file,
      }));
      setUploadedAttachments((prev) => [...prev, ...optimisticEntries].slice(0, 20));
      setUploadingFiles(true);
      try {
        for (const item of accepted) {
          if (cancelledUploadsRef.current.has(item.clientId)) {
            cancelledUploadsRef.current.delete(item.clientId);
            continue;
          }
          await uploadSingleBrowserFile(item.clientId, item.file);
        }
      } finally {
        setUploadingFiles(false);
      }
    },
    [isRu, t, uploadSingleBrowserFile]
  );

  const handleUploadLocalPaths = useCallback(
    async (paths: string[]) => {
      const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
      if (cleanPaths.length === 0) return;
      if (cleanPaths.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const remainingSlots = Math.max(0, 20 - uploadedAttachmentsRef.current.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const batch = cleanPaths.slice(0, Math.min(10, remainingSlots)).map((filePath) => ({
        clientId: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        filePath,
        name: filePath.split(/[/\\]/).pop() || 'file',
      }));
      const optimisticEntries: UploadedAttachmentEntry[] = batch.map(({ clientId, filePath, name }) => ({
        client_id: clientId,
        file_id: '',
        name,
        status: 'queued',
        progress: 5,
        localPath: filePath,
      }));
      setUploadedAttachments((prev) => [...prev, ...optimisticEntries].slice(0, 20));
      setUploadingFiles(true);
      try {
        for (const item of batch) {
          if (cancelledUploadsRef.current.has(item.clientId)) {
            cancelledUploadsRef.current.delete(item.clientId);
            continue;
          }
          await uploadSingleLocalPath(item.clientId, item.filePath);
        }
      } finally {
        setUploadingFiles(false);
      }
    },
    [t, uploadSingleLocalPath]
  );

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let disposed = false;
    let unlistenDrop: (() => void) | null = null;
    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type === 'enter' || payload.type === 'over') {
            setDragOver(true);
          } else if (payload.type === 'leave') {
            setDragOver(false);
          } else if (payload.type === 'drop') {
            setDragOver(false);
            if (Array.isArray(payload.paths) && payload.paths.length > 0) {
              void handleUploadLocalPaths(payload.paths);
            }
          }
        })
      )
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenDrop = unlisten;
      })
      .catch(() => {
        // Fallback to HTML5 drop events when native drag-drop API is unavailable
      });

    return () => {
      disposed = true;
      unlistenDrop?.();
    };
  }, [handleUploadLocalPaths]);

  const resizeComposer = useCallback(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = parseFloat(getComputedStyle(el).maxHeight);
    const cap = Number.isFinite(max) ? max : 144;
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
  }, []);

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
              renderItem={(coalesced, idx) => {
                const m = coalesced.message;
                const isUser = m.role === 'user';
                const isAssistant = !isUser;
                const pos = getGroupPosition(coalescedMessages, idx);
                const showAvatar = isAssistant && (pos === 'last' || pos === 'single');
                const showTimestamp = pos === 'last' || pos === 'single';
                const radius = getBubbleRadius(isUser ? 'user' : 'assistant', pos);
                const gap = pos === 'first' || pos === 'single' ? 'mt-2' : 'mt-0.5';
                const time = m.created_at ? formatIsoShort(m.created_at) : '';
                const isLastMessage = m.id === lastUserOrAsstId && isAssistant && !sending;

                if (isAgentMessage(m.content, m.surface)) {
                  return (
                    <ChatFeedItemWrapper key={m.id || `msg_${idx}`}>
                      <AgentMessageCard content={m.content || ''} time={time} />
                    </ChatFeedItemWrapper>
                  );
                }

                const persistedEntries = isAssistant ? extractPersistedMessageActivity(m) : [];
                const savedEntries = isAssistant
                  ? mergeActivityEntries(
                      m.id ? turnActivityByMsgId[m.id] : undefined,
                      persistedEntries
                    )
                  : [];
                const displayContent = isAssistant ? coalesced.cleanText : m.content || '';
                const guideEntries = savedEntries.filter((e) => e.kind === 'guide' && e.text?.trim());
                const baseSteps = savedEntries.filter((e) => e.kind !== 'guide');
                const stepEntries =
                  isAssistant && coalesced.steps.length > 0
                    ? mergeActivityEntries(baseSteps, coalesced.steps)
                    : baseSteps;
                if (coalesced.technicalOnly && stepEntries.length === 0 && guideEntries.length === 0) {
                  return null;
                }
                if (
                  isAssistant &&
                  !displayContent.trim() &&
                  stepEntries.length === 0 &&
                  guideEntries.length === 0 &&
                  !(Array.isArray(m.attachments) && m.attachments.length > 0)
                ) {
                  return null;
                }

                const attachmentItems: ChatAttachmentChipItem[] = Array.isArray(m.attachments)
                  ? m.attachments.map((att, aIdx) => ({
                      id: `${att.file_id || att.name}_${aIdx}`,
                      name: att.name,
                      icon: <Paperclip className="h-3 w-3 shrink-0" />,
                    }))
                  : [];

                const userSplit = isUser ? splitLocalFolderNote(m.content || '') : null;
                const userCustomContent =
                  isUser && userSplit?.folder ? (
                    <div className="flex flex-col gap-1.5 min-w-0">
                      <div className="imp-user-folder-chip">📁 {userSplit.folder}</div>
                      {userSplit.text.trim().length > 0 && (
                        <div className="imp-user-markdown">
                          <UiMarkdown content={userSplit.text} />
                        </div>
                      )}
                    </div>
                  ) : undefined;

                const hasMergedActivity =
                  isAssistant &&
                  ((m.id && (turnActivityByMsgId[m.id]?.length ?? 0) > 0) ||
                    persistedEntries.length > 0);
                const showLegacyActions =
                  isAssistant && !hasMergedActivity && isLastMessage && lastTurnActions.length > 0;

                const extraNode =
                  attachmentItems.length > 0 || showLegacyActions ? (
                    <>
                      {attachmentItems.length > 0 && (
                        <ChatAttachmentChips
                          items={attachmentItems}
                          align={isUser ? 'end' : 'start'}
                        />
                      )}
                      {showLegacyActions && (
                        <div className="mt-1.5 pt-1 border-t border-hair">
                          <button
                            type="button"
                            onClick={() => setActivityExpanded((v) => !v)}
                            className="inline-flex items-center gap-1 text-xs text-muted hover:text-body transition-colors"
                          >
                            <Zap className="h-3 w-3 text-warning" />
                            <span>
                              {lastTurnActions.length}{' '}
                              {isRu
                                ? lastTurnActions.length === 1
                                  ? 'действие'
                                  : 'действия'
                                : lastTurnActions.length === 1
                                  ? 'action'
                                  : 'actions'}
                            </span>
                            <ChevronRight
                              className={`h-3 w-3 transition-transform ${
                                activityExpanded ? 'rotate-90' : ''
                              }`}
                            />
                          </button>
                          {activityExpanded && (
                            <div className="mt-1.5 pl-2 border-l border-hair flex flex-wrap gap-1.5">
                              {lastTurnActions.map((act) => (
                                <span
                                  key={act.id}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 text-2xs font-mono text-muted imp-cowork-pill"
                                >
                                  <Wrench className="h-2.5 w-2.5 text-primary" />
                                  <span>{act.tool}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  ) : undefined;

                const usageLine = isAssistant
                  ? chargedLineOf(m as unknown as Parameters<typeof chargedLineOf>[0], isRu)
                  : null;
                const authorLabel = isSharedThread ? resolveMessageAuthorLabel(m) : undefined;
                const surfaceBadge = m.surface
                  ? (m.surface as ChatMessageSurface)
                  : undefined;

                const footerNode =
                  showTimestamp || usageLine || isAssistant || (isLastMessage && latestChips.length > 0) ? (
                    <div className="flex flex-col gap-1.5 min-w-0">
                      {(showTimestamp || usageLine || isAssistant) && (
                        <div
                          className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-subtle ${
                            isUser ? 'justify-end' : 'justify-start'
                          }`}
                        >
                          {showTimestamp && m.surface && (
                            <span>{getChannelLabel({ surface: m.surface }, isRu)}</span>
                          )}
                          {showTimestamp && m.surface && time && <span>·</span>}
                          {showTimestamp && time && <span className="tabular-nums">{time}</span>}
                          {usageLine && (
                            <span
                              data-testid="turn-charged-usage"
                              className="tabular-nums text-subtle"
                              title={isRu ? 'Ход по записям списания' : 'This turn as charged'}
                            >
                              · {usageLine}
                            </span>
                          )}
                          {isAssistant && (
                            <button
                              type="button"
                              onClick={() => void handleShareMessage(m)}
                              className="inline-flex items-center gap-1 text-muted hover:text-body transition-colors"
                              title={isRu ? 'Поделиться' : 'Share'}
                              aria-label={isRu ? 'Поделиться' : 'Share'}
                            >
                              <Share2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}
                      {isLastMessage && latestChips.length > 0 && (
                        <div
                          data-testid="hub-suggested-chips"
                          className="flex flex-wrap gap-1.5"
                          role="group"
                          aria-label={isRu ? 'Быстрые ответы' : 'Suggested replies'}
                        >
                          {latestChips.map((chip, cIdx) => (
                            <button
                              key={`${chip.label}-${cIdx}`}
                              type="button"
                              onClick={() => void handleSendText(chip.send)}
                              className="chip inline-flex items-center gap-1.5 px-3 py-1 text-xs text-body transition-all active:scale-95"
                            >
                              {chip.n !== null && (
                                <span
                                  data-step-badge
                                  aria-hidden="true"
                                  className="badge badge-primary inline-flex items-center justify-center w-4 h-4 p-0 text-2xs font-semibold"
                                >
                                  {chip.n}
                                </span>
                              )}
                              <span>{chip.label}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : undefined;

                return (
                  <ChatFeedItemWrapper key={m.id || `msg_${idx}`}>
                    {isAssistant && guideEntries.length > 0 && (
                      <div className="flex flex-col gap-1.5 mb-1.5" data-testid="hub-guide-stream">
                        {guideEntries.map((g) => (
                          <GuideMessageBubble
                            key={g.id}
                            text={g.text || ''}
                            isRu={isRu}
                            phase={g.phase || g.guideKind}
                          />
                        ))}
                      </div>
                    )}
                    <ChatBubble
                      role={isUser ? 'user' : 'assistant'}
                      content={isUser ? userSplit?.text || m.content || '' : displayContent}
                      userContent={userCustomContent}
                      radiusClass={radius}
                      showAvatar={showAvatar}
                      gapClass={isAssistant && guideEntries.length > 0 ? 'mt-1' : gap}
                      speaking={isAssistant && speakingMsgId === m.id}
                      onSpeak={
                        isAssistant
                          ? () => void handleSpeakMessage(m.id, displayContent || m.content || '')
                          : undefined
                      }
                      speakLabel={t('chat.voice_speak')}
                      authorLabel={authorLabel}
                      surfaceBadge={isSharedThread ? surfaceBadge : undefined}
                      above={
                        isAssistant && stepEntries.length > 0 ? (
                          <TurnActivityBlock
                            entries={stepEntries}
                            isRu={isRu}
                            live={false}
                          />
                        ) : undefined
                      }
                      extra={extraNode}
                      footer={footerNode}
                      isLast={isLastMessage}
                    />
                  </ChatFeedItemWrapper>
                );
              }}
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

      {/* Unified Shared With Me Sheet (GET /v1/shared-with-me + accept/decline/open) */}
      <MobileSharedWithMeSheet
        open={sharedWithMeOpen}
        isRu={isRu}
        onClose={() => setSharedWithMeOpen(false)}
        onChanged={() => {
          void loadCloudShares();
          void loadConversations();
          _onRefreshLiveAgents?.();
        }}
        onOpenResource={(item: SharedWithMeItem) => {
          setSharedWithMeOpen(false);
          if (item.resource_type === 'conversation') {
            const existing = conversations.find((c) => c.id === item.resource_id);
            if (existing) {
              setSelectedAgentId(null);
              setSelectedConv(existing);
            } else {
              void loadConversations(item.resource_id);
            }
          } else if (item.resource_type === 'project') {
            const proj = projectsState.projects.find((p) => p.id === item.resource_id);
            if (proj) {
              setSelectedProjectId(proj.id);
              setProjectFilesTarget(proj);
            } else {
              setSelectedProjectId(item.resource_id);
              setDrawerOpen(true);
            }
          } else if (item.resource_type === 'agent') {
            const ag = realLiveAgents.find(
              (a) => a.id === item.resource_id || a.conversation_id === item.resource_id
            );
            if (ag) {
              handleSelectSidebarAgent(ag);
            } else {
              _onRefreshLiveAgents?.();
            }
          } else if (item.resource_type === 'file') {
            void (async () => {
              try {
                const { fetchFileContent } = await import('../../lib/files');
                const dl = await fetchFileContent(item.resource_id, {
                  ownerId: item.owner_id,
                });
                if (!dl.ok || !dl.blob) {
                  setError(dl.error || (isRu ? 'Не удалось открыть файл' : 'Failed to open file'));
                  return;
                }
                const url = URL.createObjectURL(dl.blob);
                window.open(url, '_blank', 'noopener,noreferrer');
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            })();
          }
        }}
      />

      {/* Mobile Project Files Sheet (GET /v1/files + /v1/projects/{pid}/sources* with owner_id) */}
      <MobileProjectFilesSheet
        open={Boolean(projectFilesTarget)}
        project={projectFilesTarget}
        isRu={isRu}
        onClose={() => setProjectFilesTarget(null)}
        onShareFile={(file) => {
          setProjectFilesTarget(null);
          setShareAccessTarget({
            resourceType: 'file',
            resourceId: file.file_id,
            title: file.filename || file.name || file.file_id,
            access: file.access ?? null,
            ownerId: file.owner_id ?? projectFilesTarget?.owner_id ?? null,
            ownerLabel: file.owner_label ?? projectFilesTarget?.owner_label ?? null,
            shared: Boolean(file.access && file.access.kind !== 'own'),
          });
        }}
      />

      {/* Centralized Sharing & Access Sheet (view who has access, grant/update/revoke, create share link) */}
      <MobileShareAccessSheet
        open={Boolean(shareAccessTarget)}
        target={shareAccessTarget}
        isRu={isRu}
        liveAgents={realLiveAgents}
        onClose={() => setShareAccessTarget(null)}
        onChanged={() => {
          void loadCloudShares();
          void loadProjectMemberCounts(projectsStateRef.current.projects);
          void loadConversations();
        }}
        onExportTranscript={
          shareAccessTarget?.resourceType === 'conversation'
            ? () => {
                setShareAccessTarget(null);
                void handleShareConversation();
              }
            : undefined
        }
      />

      {/* Full-width Share Chat Transcript Export Sheet */}
      <ShareChatSheet
        open={shareSheetState.open}
        title={shareSheetState.title}
        messages={shareSheetState.messages}
        loading={shareSheetState.loading}
        isRu={isRu}
        onClose={() => setShareSheetState((prev) => ({ ...prev, open: false }))}
        onShared={handleShareSheetComplete}
      />

      {/* Canonical New Project Dialog (1:1 with Webbee Desktop) */}
      <NewProjectDialog
        open={creatingProject}
        needsFolder={false}
        onClose={() => setCreatingProject(false)}
        onCreate={(name) => handleCreateProjectByName(name)}
      />

      {/* Share Feedback Toast */}
      {shareToast && (
        <div
          data-testid="chat-share-toast"
          role="status"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 rounded-full border border-[var(--imp-color-primary)]/40 bg-panel px-4 py-1.5 text-xs font-medium text-body shadow-xl"
        >
          {shareToast}
        </div>
      )}

      {/* Telegram Quick Connect Modal (1-to-1 with Panel /v1/connectors/telegram/*) */}
      {telegramModalOpen && (
        <div
          data-testid="telegram-connect-modal"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center imp-modal-scrim p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Telegram"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTelegramModalOpen(false);
          }}
        >
          <div className="w-full max-w-sm rounded-2xl border border-hair bg-panel p-4 shadow-2xl space-y-3.5 overflow-x-hidden">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--imp-color-primary)]/14 text-primary">
                  <SendIcon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-body truncate">Telegram</h3>
                  <p className="text-[11px] text-muted truncate">
                    {telegramLinked
                      ? (isRu ? 'Бот Webbee привязан к аккаунту' : 'Webbee bot linked to your account')
                      : (isRu ? 'Быстрый доступ к чату из Telegram' : 'Chat with Webbee from Telegram')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTelegramModalOpen(false)}
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-muted hover:text-body hover:bg-card"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {telegramError && (
              <div className="rounded-xl border border-[var(--imp-color-danger)]/30 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-[var(--imp-color-danger)] break-words">
                {telegramError}
              </div>
            )}

            <div className="flex flex-col gap-2">
              {telegramLinked ? (
                <>
                  <div className="flex items-center gap-2 rounded-xl border border-hair bg-app px-3 py-2.5 text-xs text-body">
                    <span className="h-2 w-2 rounded-full bg-[var(--imp-color-success)] shrink-0" />
                    <span>{isRu ? 'Telegram активно подключён' : 'Telegram is connected'}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openExternalUrl('https://t.me/webbee_tg_bot')}
                    className="w-full min-h-[42px] rounded-xl fill-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity"
                  >
                    <SendIcon className="h-3.5 w-3.5" />
                    <span>{isRu ? 'Открыть @webbee_tg_bot' : 'Open @webbee_tg_bot'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={telegramBusy}
                    onClick={() => void handleUnlinkTelegram()}
                    className="w-full min-h-[40px] rounded-xl border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/8 text-[var(--imp-color-danger)] text-xs font-medium hover:bg-[var(--imp-color-danger)]/15 transition-colors disabled:opacity-50"
                  >
                    {isRu ? 'Отвязать Telegram' : 'Disconnect Telegram'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={telegramBusy}
                    onClick={() => void handleConnectTelegram()}
                    className="w-full min-h-[42px] rounded-xl fill-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity disabled:opacity-50"
                  >
                    <SendIcon className="h-3.5 w-3.5" />
                    <span>
                      {telegramBusy
                        ? (isRu ? 'Создаём ссылку…' : 'Creating link…')
                        : (isRu ? 'Открыть в Telegram' : 'Open in Telegram')}
                    </span>
                  </button>
                  {telegramDeepLink && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(telegramDeepLink).catch(() => {});
                        setTelegramCopied(true);
                      }}
                      className="w-full min-h-[38px] rounded-xl border border-hair bg-app text-xs text-body flex items-center justify-center gap-1.5 hover:bg-card transition-colors"
                    >
                      {telegramCopied ? <Check className="h-3.5 w-3.5 text-primary" /> : <Copy className="h-3.5 w-3.5 text-muted" />}
                      <span>{telegramCopied ? (isRu ? 'Ссылка скопирована' : 'Link copied') : (isRu ? 'Скопировать ссылку привязки' : 'Copy link URL')}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
