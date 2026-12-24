import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  DFileUpload,
  DBadge,
  type UIAction,
} from '@imperal/ui-kit';
import { Button, CountBadge, IconButton, Input } from '@imperal/ui-kit/controls';
import {
  CloudSyncBadge,
  ProjectRow,
  SidebarSectionHeader,
  SidebarTop,
  sidebarEmptyClass,
  sidebarIconButtonClass,
  sidebarRowClass,
  sidebarSectionClass,
  useSectionOpen,
} from '@imperal/ui-kit/shell';
import {
  RefreshCw,
  Search,
  MessageSquare,
  Terminal,
  Globe,
  Send as SendIcon,
  FolderGit2,
  Volume2,
  VolumeX,
  Trash2,
  Pencil,
  Check,
  X,
  Sparkles,
  Wrench,
  Coins,
  PanelLeftOpen,
  AlertCircle,
  Paperclip,
  Hash,
  Zap,
  ChevronRight,
  Radio,
  Copy,
  Bot,
  Smartphone,
  Clock,
  ArrowDown,
  Pin,
  FolderPlus,
  Folder,
  FolderInput,
  Share2,
  Plus,
  ListFilter,
} from 'lucide-react';
import { invokeCommand, listenEvent, isTauriEnvironment, openExternalUrl } from '../../lib/bridge';
import { api } from '../../lib/api';
import { notifyWebbeeAttention, unlockWebbeeNotificationAudio } from '../../lib/notifications';
import { useI18n, formatIsoShort, isPreviewRuntime, UiMarkdown } from '../../lib/ui-helpers';
import {
  buildChannelGroups,
  classifyConversationChannel,
  formatSurfaceLabel,
} from '../../lib/channelGroups';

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
  DEFAULT_VOICE_SPEED,
  EmptyActions,
  UnifiedPromptComposer,
  normalizeVoiceSpeed,
  type FileAttachmentStatus,
  type UnifiedSendShortcut,
  type UnifiedTtsReplyMode,
  type VoicePlaybackSpeed,
} from '@imperal/ui-kit/work';
import {
  MAX_UNIFIED_FILE_UPLOAD_BYTES,
  createAttachmentPreviewUrl,
  deleteFile,
  revokeAttachmentPreviewUrl,
  uploadFile,
} from '../../lib/files';
import { NewProjectDialog } from '../../components/NewProjectDialog';
import { getClientSurface } from '../mobile/platform';
import { GuideMessageBubble, TurnActivityBlock } from './TurnActivityBlock';
import { chargedLineOf } from '../../lib/turnUsage';
import {
  applyParsedTurnEvent,
  extractPersistedMessageActivity,
  formatTurnPhaseLabel,
  mergeActivityEntries,
  parseTurnStreamEvent,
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
import type { LiveAgentCategory, LiveAgentSession } from '../verification/verificationApi';
import type {
  ChatAttachmentRef,
  ChatFileUploadResult,
  ChatSendResponse,
  ConversationMessage,
  ConversationSummary,
  DesktopSettings,
  NavSection,
  RoomGroup,
  RoomsSnapshot,
  VoiceReplyPref,
  WorkspaceProject,
} from '../../types';

export interface ConversationsViewProps {
  userBalance?: number;
  settings?: DesktopSettings;
  resolvedTheme?: 'dark' | 'light';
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
  /** Canonical live agents from GET /v1/agents/live-sessions (strictly in left sidebar per ICNLI 2.1). */
  liveAgents?: LiveAgentSession[];
  liveAgentsRefreshing?: boolean;
  pokingAgentId?: string | null;
  onRefreshLiveAgents?: () => void;
  onPokeAgent?: (
    sessionId: string,
    prompt?: string
  ) => Promise<{ ok: boolean; status?: string; attachHint?: string; error?: string }>;
  /** Opens Security Center when tapping an agent waiting on user confirmation. */
  onOpenSecurityCenter?: () => void;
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

const WebbeeAvatar: React.FC<{ size?: 'sm' | 'lg'; pulsing?: boolean }> = ({
  size = 'sm',
  pulsing = false,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const dim = size === 'lg' ? 'h-14 w-14' : 'h-7 w-7';
  const iconDim = size === 'lg' ? 'h-7 w-7' : 'h-3.5 w-3.5';
  return (
    <div
      className={`${dim} rounded-full overflow-hidden bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/35 flex items-center justify-center text-primary shrink-0 shadow-xs ${
        pulsing ? 'ring-2 ring-[var(--imp-color-primary)]/40 animate-pulse' : ''
      }`}
    >
      {imgFailed ? (
        <Sparkles className={iconDim} />
      ) : (
        <img
          src="/icons/webbee.png"
          alt="Webbee"
          className="h-full w-full object-cover"
          onError={() => setImgFailed(true)}
        />
      )}
    </div>
  );
};

const SURFACE_ICON: Record<string, React.ReactNode> = {
  agents: <Bot className="h-3.5 w-3.5 text-primary shrink-0" />,
  terminal: <Terminal className="h-3.5 w-3.5 text-primary shrink-0" />,
  panel: <Globe className="h-3.5 w-3.5 text-primary shrink-0" />,
  telegram: <SendIcon className="h-3.5 w-3.5 text-primary shrink-0" />,
  desktop: <FolderGit2 className="h-3.5 w-3.5 text-primary shrink-0" />,
  ios: <Smartphone className="h-3.5 w-3.5 text-primary shrink-0" />,
  android: <Smartphone className="h-3.5 w-3.5 text-primary shrink-0" />,
  mobile: <Smartphone className="h-3.5 w-3.5 text-primary shrink-0" />,
  automation: <Clock className="h-3.5 w-3.5 text-primary shrink-0" />,
  room: <Hash className="h-3.5 w-3.5 text-primary shrink-0" />,
  general: <MessageSquare className="h-3.5 w-3.5 text-muted shrink-0" />,
};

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
  userBalance,
  settings: propSettings,
  resolvedTheme: _propResolvedTheme,
  activeProject: _activeProject,
  onSelectProject: _onSelectProject,
  onUpdateSettings: _propOnUpdateSettings,
  onStatusChange,
  onActiveSessionChange,
  onNavigate,
  newChatSignal = 0,
  enableLocalCoding: _enableLocalCoding = false,
  onOpenLiveVoice,
  hideMobileSubBar = false,
  openThreadsSignal = 0,
  shareChatSignal = 0,
  onActiveTitleChange,
  liveAgents = [],
  liveAgentsRefreshing = false,
  pokingAgentId = null,
  onRefreshLiveAgents,
  onPokeAgent,
  onOpenSecurityCenter,
  openConversationTarget = null,
  focusAgentId = null,
  onClearFocusAgent,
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

  const [rooms, setRooms] = useState<RoomGroup[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string>('all');
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live streaming turn state
  const [sending, setSending] = useState(false);
  const [chatQueue, setChatQueue] = useState<Array<{ id: string; text: string; createdAt: number }>>([]);
  const drainingChatQueueRef = useRef(false);
  const [typingPhase, setTypingPhase] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState<string>('');
  const [activeAssistantMsgId, setActiveAssistantMsgId] = useState<string | null>(null);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [liveActions, setLiveActions] = useState<TurnActionItem[]>([]);
  const [liveActivityEntries, setLiveActivityEntries] = useState<ActivityGroupEntry[]>([]);
  const [turnActivityByMsgId, setTurnActivityByMsgId] = useState<Record<string, ActivityGroupEntry[]>>({});
  const [lastTurnActions, setLastTurnActions] = useState<TurnActionItem[]>([]);
  const [lastTurnChips, setLastTurnChips] = useState<NextStepChip[]>([]);
  const [turnCreditsUsed, setTurnCreditsUsed] = useState<number | null>(null);

  // Rename / edit / delete state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [deletingConvId, setDeletingConvId] = useState<string | null>(null);

  // Cloud-first Chat Projects (Desktop 1:1 tree), Pinning & Share state
  const [projectsState, setProjectsState] = useState<ChatProjectsState>(() => loadChatProjectsState());
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [projectsOpen, toggleProjects] = useSectionOpen('mobile_chat_projects');
  const [chatsOpen, toggleChats] = useSectionOpen('mobile_chat_threads');
  const [channelFilterOpen, setChannelFilterOpen] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [movingConvId, setMovingConvId] = useState<string | null>(null);
  const [draggingConvId, setDraggingConvId] = useState<string | null>(null);
  const [dragTargetProjectId, setDragTargetProjectId] = useState<string | null>(null);
  const [shareToast, setShareToast] = useState<string | null>(null);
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
  const [agentsOpen, toggleAgents] = useSectionOpen('mobile_sidebar_live_agents');
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const [pokeFeedback, setPokeFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [activityExpanded, setActivityExpanded] = useState(false);

  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const voiceRecorderRef = useRef<MobileVoiceRecorder | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedScrollRef = useRef<HTMLDivElement | null>(null);
  const feedContentRef = useRef<HTMLDivElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const pendingInitialScrollRef = useRef(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const scrollFeedToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = feedScrollRef.current;
    if (!el) {
      feedEndRef.current?.scrollIntoView({ behavior });
      return;
    }
    if (behavior === 'smooth') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const handleFeedScroll = useCallback(() => {
    const el = feedScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= 80;
    stickToBottomRef.current = nearBottom;
    setShowScrollToBottom(distanceFromBottom > 180);
  }, []);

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
      setRooms([]);
      setConversations(previewList);
      setSelectedConv((prev) => prev || previewList[0] || null);
      setError(null);
      setLoadingList(false);
      return;
    }
    setLoadingList(true);
    setError(null);
    try {
      const raw = await invokeCommand<RoomGroup[] | RoomsSnapshot>('list_rooms_and_conversations');
      const roomList = Array.isArray(raw) ? raw : raw?.rooms || [];
      setRooms(roomList);
      const list = Array.isArray(raw)
        ? raw.flatMap((r) => r.conversations || [])
        : raw?.conversations || [];

      const dedup = new Map<string, ConversationSummary>();
      for (const item of list) {
        if (item?.id && !dedup.has(item.id)) {
          dedup.set(item.id, item);
        }
      }
      const sorted = Array.from(dedup.values()).sort((a, b) =>
        (b.updated_at || '').localeCompare(a.updated_at || '')
      );
      setConversations(sorted);
      updateProjectsState((prev) => mergeServerPinnedIds(prev, sorted));
      void syncCloudChatProjects(projectsStateRef.current, sorted)
        .then((synced) => {
          projectsStateRef.current = synced;
          setProjectsState(synced);
        })
        .catch(() => {});
      setSelectedConv((prev) => {
        if (selectId) {
          return sorted.find((c) => c.id === selectId) || prev;
        }
        if (prev) {
          return sorted.find((c) => c.id === prev.id) || sorted[0] || null;
        }
        const preferredKind = clientSurface === 'ios' ? 'ios' : clientSurface === 'android-phone' ? 'mobile' : 'desktop';
        return sorted.find((c) => classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>).kind === preferredKind) || sorted[0] || null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingList(false);
    }
  }, [isRu]);

  const loadMessages = useCallback(async (convId: string) => {
    setLoadingMessages(true);
    setError(null);
    try {
      const list = await invokeCommand<ConversationMessage[]>('get_conversation_messages', {
        conversation_id: convId,
        limit: 100,
      });
      setMessages(Array.isArray(list) ? list : []);
    } catch (err) {
      setMessages([]);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  useEffect(() => {
    loadConversations();
    if (!isPreviewRuntime()) {
      invokeCommand<VoiceReplyPref>('voice_get_reply_pref')
        .then((pref) => {
          if (pref && typeof pref === 'object' && pref.reply_mode) {
            setVoicePref(pref);
          }
        })
        .catch(() => {});
    }
  }, [loadConversations]);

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

  // Deep-link from OS/push notification tap -> open left sidebar & expand target agent
  useEffect(() => {
    if (!focusAgentId) return;
    setExpandedAgentId(focusAgentId);
    setDrawerOpen(true);
    if (!agentsOpen) {
      toggleAgents();
    }
  }, [focusAgentId, agentsOpen, toggleAgents]);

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
    stickToBottomRef.current = true;
    pendingInitialScrollRef.current = true;
    setShowScrollToBottom(false);
    if (selectedConv?.id) {
      loadMessages(selectedConv.id);
    } else {
      setMessages([]);
    }
  }, [selectedConv?.id, loadMessages]);

  useEffect(() => {
    if (newChatSignal > 0) {
      setSelectedConv(null);
      setMessages([]);
      setStreamingText('');
      setLiveActions([]);
      setLiveActivityEntries([]);
      setTurnActivityByMsgId({});
      setLastTurnActions([]);
      setLastTurnChips([]);
      setError(null);
    }
  }, [newChatSignal]);

  useEffect(() => {
    if (openThreadsSignal > 0) {
      setDrawerOpen(true);
    }
  }, [openThreadsSignal]);

  useEffect(() => {
    onActiveTitleChange?.(selectedConv?.title?.trim() || null);
  }, [onActiveTitleChange, selectedConv?.title]);

  // Always open a chat at the very bottom (instant snap on load/switch, and keep pinned
  // while streaming/growing unless the user scrolled up to read history).
  useEffect(() => {
    if (loadingMessages) return;
    const hasFeedContent =
      messages.length > 0 || Boolean(streamingText) || sending || liveActivityEntries.length > 0;
    if (!hasFeedContent) return;

    if (pendingInitialScrollRef.current) {
      pendingInitialScrollRef.current = false;
      stickToBottomRef.current = true;
      setShowScrollToBottom(false);
      scrollFeedToBottom('auto');
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        scrollFeedToBottom('auto');
        raf2 = requestAnimationFrame(() => {
          if (stickToBottomRef.current) {
            scrollFeedToBottom('auto');
          }
        });
      });
      const settleTimer = window.setTimeout(() => {
        if (stickToBottomRef.current) {
          scrollFeedToBottom('auto');
        }
      }, 180);
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
        window.clearTimeout(settleTimer);
      };
    }

    if (stickToBottomRef.current) {
      scrollFeedToBottom('auto');
    }
  }, [
    selectedConv?.id,
    loadingMessages,
    messages,
    streamingText,
    sending,
    liveActivityEntries.length,
    scrollFeedToBottom,
  ]);

  // Keep pinned to the very bottom as Markdown blocks, code blocks, or images settle layout
  useEffect(() => {
    const contentEl = feedContentRef.current;
    if (!contentEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        scrollFeedToBottom('auto');
      } else {
        handleFeedScroll();
      }
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [scrollFeedToBottom, handleFeedScroll]);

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

  useEffect(() => {
    if (isPreviewRuntime() || typeof window === 'undefined') return;
    let lastRefreshAt = 0;
    const refreshIfVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastRefreshAt < 4000) return;
      lastRefreshAt = now;
      void loadConversations();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshIfVisible();
    };
    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadConversations]);

  const handleCreateNewChat = useCallback(
    async (initialTitle?: string, projectIdOverride?: string | null): Promise<ConversationSummary | null> => {
      const brandTitle = isMobileSurface ? 'Webbee Mobile' : 'Webbee Desktop';
      const title = (initialTitle || '').trim() || `${brandTitle} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const activeProjectId =
        projectIdOverride !== undefined ? (projectIdOverride || undefined) : (selectedProjectId || undefined);
      if (isTauriEnvironment()) {
        const created = await invokeCommand<ConversationSummary>('create_conversation', {
          title,
          project_id: activeProjectId ?? null,
        });
        if (activeProjectId && created.id) {
          updateProjectsState((prev) => assignConversationToProject(prev, created.id, activeProjectId));
        }
        await loadConversations(created.id);
        setSelectedConv(created);
        return created;
      }
      const raw = await api.createConversation(title, undefined, activeProjectId ?? null);
      const created: ConversationSummary = {
        id: String(raw.id || raw.conversation_id || ''),
        title: String(raw.title || title),
        room_id: '',
        room_name: '',
        surface: String(raw.primary_surface || raw.surface || clientSurface),
        updated_at: new Date().toISOString(),
        message_count: 0,
        project_id: activeProjectId ?? null,
      };
      if (!created.id) throw new Error('Server did not return conversation id');
      if (activeProjectId) {
        updateProjectsState((prev) => assignConversationToProject(prev, created.id, activeProjectId));
      }
      await loadConversations(created.id);
      setSelectedConv(created);
      return created;
    },
    [clientSurface, isMobileSurface, loadConversations, selectedProjectId, updateProjectsState]
  );

  const handleRenameConversation = async (convId: string) => {
    const nextTitle = editTitle.trim();
    if (!nextTitle) {
      setEditingId(null);
      return;
    }
    try {
      await invokeCommand('rename_conversation', {
        conversation_id: convId,
        title: nextTitle,
      });
      setConversations((prev) =>
        prev.map((c) => (c.id === convId ? { ...c, title: nextTitle } : c))
      );
      if (selectedConv?.id === convId) {
        setSelectedConv((prev) => (prev ? { ...prev, title: nextTitle } : null));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setEditingId(null);
    }
  };

  const handleDeleteConversation = async (convId: string, skipConfirm = false) => {
    if (!skipConfirm && typeof window !== 'undefined' && !window.confirm(t('chat.delete_confirm'))) {
      return;
    }
    setDeletingConvId(null);
    try {
      await invokeCommand('delete_conversation', { conversation_id: convId });
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      updateProjectsState((prev) => removeConversationFromProjects(prev, convId));
      if (selectedConv?.id === convId) {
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
        prev.map((c) => (c.id === conv.id ? { ...c, pinned: nextPinned } : c))
      );
      if (selectedConv?.id === conv.id) {
        setSelectedConv((prev) => (prev ? { ...prev, pinned: nextPinned } : null));
      }
      if (isPreviewRuntime()) return;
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
          prev.map((c) => (c.id === conv.id ? { ...c, pinned: currentlyPinned } : c))
        );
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
        updateProjectsState((prev) => {
          const res = createProject(prev, trimmed);
          if (res.project?.id) {
            setExpandedProjects((exp) => ({ ...exp, [res.project!.id]: true }));
          }
          return res.state;
        });
        return;
      }
      void createCloudChatProject(projectsStateRef.current, trimmed)
        .then((res) => {
          projectsStateRef.current = res.state;
          setProjectsState(res.state);
          if (res.project?.id) {
            setExpandedProjects((exp) => ({ ...exp, [res.project!.id]: true }));
          }
        })
        .catch(() => {
          updateProjectsState((prev) => {
            const res = createProject(prev, trimmed);
            if (res.project?.id) {
              setExpandedProjects((exp) => ({ ...exp, [res.project!.id]: true }));
            }
            return res.state;
          });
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
      setMovingConvId(null);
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
      void handleShareConversationRef.current();
    }
  }, [shareChatSignal]);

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
      const optimisticUserMsg: ConversationMessage = {
        id: `local_u_${Date.now()}`,
        role: 'user',
        content: `${text}${displayAttachments}`.trim() || fallbackAttachNames,
        created_at: new Date().toISOString(),
        surface: clientSurface,
      };
      setMessages((prev) => [...prev, optimisticUserMsg]);

      let unlisten: (() => void) | null = null;

      try {
        let conv = selectedConv;
        if (!conv) {
          conv = await handleCreateNewChat(text.slice(0, 48) || fallbackAttachNames.slice(0, 48) || (isMobileSurface ? 'Webbee Mobile Chat' : 'Webbee Desktop Chat'));
        }
        if (!conv?.id) {
          throw new Error('Could not resolve active conversation');
        }

        const sendAttachments = readyAttachments.length > 0 ? readyAttachments.slice(0, 20) : undefined;
        const voiceModeParam = usedVoiceInput ? ('live' as const) : undefined;
        const sendRes = isTauriEnvironment()
          ? await invokeCommand<ChatSendResponse>('chat_send_message', {
              text: outboundText,
              conversation_id: conv.id,
              attachments: sendAttachments,
              ...(voiceModeParam ? { voice_mode: voiceModeParam } : {}),
            })
          : await api.sendChatMessage({
              text: outboundText,
              conversation_id: conv.id,
              attachments: sendAttachments,
              ...(voiceModeParam ? { voice_mode: voiceModeParam } : {}),
            });

        if (!sendRes.ok || !sendRes.assistant_message_id) {
          throw new Error((sendRes as { error?: string }).error || 'Failed to send message');
        }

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

        let accumulated = '';
        let resolved = false;
        const turnTools: TurnActionItem[] = [];
        let turnActivity: ActivityGroupEntry[] = [];

        const recordStreamEvent = (eventName: string, data: Record<string, unknown>) => {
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
            setMessages((prev) => [
              ...prev,
              {
                id: asstId,
                role: 'assistant',
                content: finalText,
                created_at: new Date().toISOString(),
                surface: clientSurface,
                ...(capturedGuideLines.length > 0 ? { guide: capturedGuideLines } : {}),
              },
            ]);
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

          await loadMessages(conv!.id);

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
        setError(err instanceof Error ? err.message : String(err));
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
      t,
    ]
  );

  const handleStopTurn = async () => {
    streamAbortRef.current?.abort();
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

  const handleCancelVoiceRecord = useCallback(() => {
    const rec = voiceRecorderRef.current;
    voiceRecorderRef.current = null;
    if (rec) {
      rec.cancel();
    }
    setRecording(false);
    setVoiceBands(new Array(12).fill(0.08));
    if (isTauriEnvironment()) {
      void invokeCommand('end_live_activity').catch(() => {});
    }
  }, []);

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
          transcript: '',
          reply: '',
        }).catch(() => {});
      }
      try {
        const clip = await rec.stop();
        if (!isValidRecordedClip(clip)) {
          setError(
            isRu
              ? 'Слишком короткая или пустая запись — удерживайте микрофон чуть дольше.'
              : 'Recording too short or empty — please speak a bit longer.'
          );
          return;
        }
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
        const spoken = (stt?.text || stt?.transcript || '').trim();
        if (spoken) {
          if (forceAutoSend || voiceAutoSend) {
            await handleSendText(spoken, undefined, true);
          } else {
            setDraftText((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
            window.requestAnimationFrame(() => {
              resizeComposer();
              composerTextareaRef.current?.focus();
            });
          }
        } else {
          setError(
            isRu
              ? 'Не удалось распознать речь — попробуйте говорить чуть ближе к микрофону.'
              : 'No speech detected — please try speaking a bit closer to the microphone.'
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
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
      voiceRecorderRef.current = null;
      setRecording(false);
      if (isTauriEnvironment()) {
        void invokeCommand('end_live_activity').catch(() => {});
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const effectiveRooms = useMemo<RoomGroup[]>(() => {
    return buildChannelGroups(conversations, rooms, isRu);
  }, [rooms, conversations, isRu]);

  const filteredConversations = useMemo(() => {
    const channelList =
      selectedRoomId === 'all'
        ? conversations
        : effectiveRooms.find((r) => r.id === selectedRoomId)?.conversations ||
          conversations.filter(
            (c) =>
              classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>).id ===
              selectedRoomId
          );
    const q = search.trim().toLowerCase();
    const matched = !q
      ? channelList
      : channelList.filter(
          (c) =>
            (c.title || '').toLowerCase().includes(q) ||
            (c.last_message_preview || '').toLowerCase().includes(q) ||
            getChannelLabel(c as Partial<ConversationSummary> & Record<string, unknown>, isRu)
              .toLowerCase()
              .includes(q) ||
            (c.room_name || '').toLowerCase().includes(q)
        );
    const pinnedSet = new Set(projectsState.pinnedIds);
    return [...matched].sort((a, b) => {
      const aPinned = Boolean(a.pinned) || pinnedSet.has(a.id) ? 1 : 0;
      const bPinned = Boolean(b.pinned) || pinnedSet.has(b.id) ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      return (b.updated_at || '').localeCompare(a.updated_at || '');
    });
  }, [
    conversations,
    effectiveRooms,
    selectedRoomId,
    projectsState.pinnedIds,
    search,
    isRu,
  ]);

  const conversationsByProject = useMemo(() => {
    const map = new Map<string, ConversationSummary[]>();
    const validIds = new Set(projectsState.projects.map((p) => p.id));
    for (const conv of filteredConversations) {
      const pid = projectsState.convProjectMap[conv.id];
      if (pid && validIds.has(pid)) {
        const list = map.get(pid);
        if (list) list.push(conv);
        else map.set(pid, [conv]);
      }
    }
    return map;
  }, [filteredConversations, projectsState.convProjectMap, projectsState.projects]);

  const unassignedConversations = useMemo(() => {
    const validIds = new Set(projectsState.projects.map((p) => p.id));
    return filteredConversations.filter((c) => {
      const pid = projectsState.convProjectMap[c.id];
      return !pid || !validIds.has(pid);
    });
  }, [filteredConversations, projectsState.convProjectMap, projectsState.projects]);

  const projectsSyncMode =
    projectsState.cloudStatus === 'synced'
      ? 'cloud'
      : projectsState.cloudStatus === 'unsupported'
        ? 'fallback'
        : null;

  const renderConversationRow = (conv: ConversationSummary, nestedProjectId: string | null) => {
    const active = selectedConv?.id === conv.id;
    const isEditing = editingId === conv.id;
    const isDeleting = deletingConvId === conv.id;
    const isPinned = Boolean(conv.pinned) || projectsState.pinnedIds.includes(conv.id);
    const assignedProjectId = nestedProjectId ?? projectsState.convProjectMap[conv.id] ?? null;
    const assignedProject = assignedProjectId
      ? projectsState.projects.find((p) => p.id === assignedProjectId)
      : undefined;
    const isMoving = movingConvId === conv.id;
    const chInfo = classifyConversationChannel(
      conv as Partial<ConversationSummary> & Record<string, unknown>
    );

    return (
      <div
        key={conv.id}
        data-testid={`conv-row-${conv.id}`}
        draggable={!isEditing && !isDeleting}
        onDragStart={(e) => {
          setDraggingConvId(conv.id);
          e.dataTransfer.setData('text/plain', conv.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          setDraggingConvId(null);
          setDragTargetProjectId(null);
        }}
        className={`group flex flex-col gap-1 transition-colors ${sidebarRowClass(active)} ${
          draggingConvId === conv.id ? 'opacity-60' : ''
        }`}
      >
        {isEditing ? (
          <div className="flex items-center gap-1 py-0.5">
            <Input
              size="sm"
              bare
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRenameConversation(conv.id);
                if (e.key === 'Escape') setEditingId(null);
              }}
              autoFocus
              aria-label={t('chat.rename')}
              className="flex-1 min-w-0 text-xs"
            />
            <IconButton
              size="xs"
              variant="ghost"
              label={isRu ? 'Сохранить' : 'Save'}
              icon={<Check className="h-3.5 w-3.5 text-primary" />}
              onClick={() => void handleRenameConversation(conv.id)}
            />
            <IconButton
              size="xs"
              variant="ghost"
              label={isRu ? 'Отмена' : 'Cancel'}
              icon={<X className="h-3.5 w-3.5" />}
              onClick={() => setEditingId(null)}
            />
          </div>
        ) : isDeleting ? (
          <div className="flex items-center justify-between gap-1.5 py-0.5">
            <span className="text-[11px] font-medium text-danger truncate">
              {isRu ? 'Удалить чат?' : 'Delete chat?'}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <Button
                size="xs"
                variant="danger"
                onClick={() => void handleDeleteConversation(conv.id, true)}
              >
                {isRu ? 'Да' : 'Delete'}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setDeletingConvId(null)}
              >
                {isRu ? 'Нет' : 'Cancel'}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-0.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setSelectedConv(conv);
                  setDrawerOpen(false);
                }}
                className="w-full min-w-0 text-left py-0.5"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {isPinned && (
                    <Pin className="h-3 w-3 text-primary shrink-0 fill-current" />
                  )}
                  {SURFACE_ICON[chInfo.kind] || (
                    <MessageSquare className="h-3.5 w-3.5 text-muted shrink-0" />
                  )}
                  <span className="text-xs font-medium text-body truncate">
                    {conv.title}
                  </span>
                </div>
                <div className="text-[10px] text-muted mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span>{isRu ? chInfo.nameRu : chInfo.nameEn}</span>
                  {conv.updated_at && <span>· {formatIsoShort(conv.updated_at)}</span>}
                </div>
              </button>
              <div
                className={`${
                  active || isMoving ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'
                } imp-conv-row-actions`}
              >
                <IconButton
                  size="xs"
                  variant="ghost"
                  pressed={isPinned}
                  label={
                    isPinned
                      ? isRu
                        ? 'Открепить'
                        : 'Unpin'
                      : isRu
                        ? 'Закрепить'
                        : 'Pin'
                  }
                  icon={<Pin className={`h-3 w-3 ${isPinned ? 'text-primary' : ''}`} />}
                  onClick={() => void handleTogglePinConversation(conv)}
                />
                <IconButton
                  size="xs"
                  variant="ghost"
                  pressed={isMoving}
                  data-testid={`conv-move-btn-${conv.id}`}
                  label={isRu ? 'Переместить в проект' : 'Move to project'}
                  icon={<FolderInput className={`h-3 w-3 ${isMoving ? 'text-primary' : ''}`} />}
                  onClick={() => setMovingConvId(isMoving ? null : conv.id)}
                />
                <IconButton
                  size="xs"
                  variant="ghost"
                  label={isRu ? 'Поделиться чатом' : 'Share chat'}
                  icon={<Share2 className="h-3 w-3" />}
                  onClick={() => void handleShareConversation(conv)}
                />
                <IconButton
                  size="xs"
                  variant="ghost"
                  label={t('chat.rename')}
                  icon={<Pencil className="h-3 w-3" />}
                  onClick={() => {
                    setEditingId(conv.id);
                    setEditTitle(conv.title);
                  }}
                />
                <IconButton
                  size="xs"
                  variant="ghost-danger"
                  label={t('chat.delete')}
                  icon={<Trash2 className="h-3 w-3" />}
                  onClick={() => setDeletingConvId(conv.id)}
                />
              </div>
            </div>

            {isMoving && (
              <div
                data-testid={`conv-move-picker-${conv.id}`}
                className="mt-1 pt-1.5 border-t border-hair/70 flex flex-wrap gap-1"
              >
                {assignedProject && (
                  <button
                    type="button"
                    onClick={() => handleAssignConversationProject(conv.id, null)}
                    className="px-2 py-0.5 rounded-md border border-hair bg-app text-[10px] text-muted hover:text-body"
                  >
                    {isRu ? 'Убрать из проекта' : 'Remove from project'}
                  </button>
                )}
                {projectsState.projects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      handleAssignConversationProject(conv.id, p.id);
                      setExpandedProjects((prev) => ({ ...prev, [p.id]: true }));
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] transition-colors ${
                      assignedProjectId === p.id
                        ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/15 text-body font-semibold'
                        : 'border-hair bg-app text-muted hover:text-body'
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: p.color || 'var(--imp-color-primary)' }}
                    />
                    <span>{p.name}</span>
                  </button>
                ))}
                {projectsState.projects.length === 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setMovingConvId(null);
                      setCreatingProject(true);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/10 text-[10px] text-primary"
                  >
                    <FolderPlus className="h-3 w-3" />
                    <span>{isRu ? 'Создать первый проект' : 'Create first project'}</span>
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    );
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

  const quickPrompts = useMemo(
    () => [
      t('chat.quick_1'),
      isRu ? 'Покажи статус активных агентов и задач' : 'Show my active agents and tasks',
      t('chat.quick_3'),
      t('chat.quick_4'),
    ],
    [isRu, t]
  );

  const welcomeSteps = useMemo(
    () =>
      isRu
        ? [
            {
              icon: '🗣',
              title: 'Говори, а не кликай',
              body: 'Пиши или говори голосом — я управляю твоим облаком, задачами и агентами.',
            },
            {
              icon: '🧩',
              title: 'Подключай приложения',
              body: 'Устанавливай расширения из Marketplace - почта, задачи, заметки и коннекторы.',
            },
            {
              icon: '✨',
              title: 'Быстрый старт',
              body: 'Напиши запрос внизу или выбери одну из подсказок ниже.',
            },
          ]
        : [
            {
              icon: '🗣',
              title: 'Talk, not click',
              body: 'Type or speak naturally — I act across your cloud, apps, and live agents.',
            },
            {
              icon: '🧩',
              title: 'Add apps',
              body: 'Install apps from the Marketplace to give me new powers - mail, tasks, notes, and more.',
            },
            {
              icon: '✨',
              title: 'Get started',
              body: 'Ask me anything below, or tap a suggestion.',
            },
          ],
    [isRu]
  );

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

  const liveAgentsByCategory = useMemo(() => {
    const order: LiveAgentCategory[] = ['mcp', 'terminal', 'desktop', 'cloud', 'shared'];
    const buckets = new Map<LiveAgentCategory, LiveAgentSession[]>();
    for (const cat of order) buckets.set(cat, []);
    for (const agent of liveAgents) {
      const cat: LiveAgentCategory =
        agent.category && buckets.has(agent.category) ? agent.category : 'cloud';
      buckets.get(cat)!.push(agent);
    }
    return order
      .map((category) => ({ category, items: buckets.get(category) || [] }))
      .filter((group) => group.items.length > 0);
  }, [liveAgents]);

  const activeAgentsCount = useMemo(
    () => liveAgents.filter((a) => a.state === 'work' || a.state === 'wait').length,
    [liveAgents]
  );

  const handlePokeSidebarAgent = useCallback(
    async (agentId: string) => {
      if (!onPokeAgent) return;
      const res = await onPokeAgent(agentId);
      setPokeFeedback((prev) => ({
        ...prev,
        [agentId]: {
          ok: res.ok,
          text: res.ok
            ? res.attachHint || (isRu ? 'Сигнал отправлен' : 'Wake signal sent')
            : res.error || (isRu ? 'Не удалось разбудить' : 'Wake failed'),
        },
      }));
      window.setTimeout(() => {
        setPokeFeedback((prev) => {
          if (!prev[agentId]) return prev;
          const next = { ...prev };
          delete next[agentId];
          return next;
        });
      }, 4500);
    },
    [onPokeAgent, isRu]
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
      {/* Mobile Drawer Backdrop */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/45 backdrop-blur-[2px] lg:hidden"
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}
      {/* Left Conversation History Rail (1:1 Desktop canonical Projects tree + Chats) */}
      <aside
        data-testid="conversations-sidebar-drawer"
        className={`${
          drawerOpen
            ? 'fixed inset-y-0 left-0 z-40 flex w-[min(86vw,19.5rem)] max-w-full shadow-2xl imp-mobile-drawer'
            : 'hidden lg:flex lg:w-64'
        } shrink-0 flex-col border-r border-hair bg-panel min-h-0 overflow-x-hidden`}
        aria-label={t('nav.conversation')}
      >
        <SidebarTop
          primary={{
            label: t('chat.new'),
            icon: <Plus className="h-4 w-4" />,
            title: t('chat.new'),
            testId: 'conversations-new-chat-btn',
            onClick: () => {
              setSelectedProjectId(null);
              setSelectedConv(null);
              setMessages([]);
              setDrawerOpen(false);
            },
          }}
        >
          <button
            type="button"
            onClick={() => void loadConversations()}
            disabled={loadingList}
            className={sidebarIconButtonClass}
            title={t('chat.refresh')}
            aria-label={t('chat.refresh')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            data-testid="toggle-channel-filter-btn"
            onClick={() => setChannelFilterOpen((v) => !v)}
            className={`${sidebarIconButtonClass} ${
              selectedRoomId !== 'all' || channelFilterOpen
                ? 'border-[var(--imp-color-primary)]/40 text-primary'
                : ''
            }`}
            title={t('chat.rooms')}
            aria-label={t('chat.rooms')}
            aria-expanded={channelFilterOpen || selectedRoomId !== 'all'}
          >
            <ListFilter className="h-3.5 w-3.5" />
          </button>
          {drawerOpen && (
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className={`${sidebarIconButtonClass} lg:hidden`}
              aria-label={isRu ? 'Закрыть' : 'Close'}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </SidebarTop>

        <div className="px-3 py-2 border-b border-hair flex flex-col gap-2">
          <Input
            size="sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('chat.search')}
            aria-label={t('chat.search')}
            leading={<Search className="h-3.5 w-3.5" />}
            trailing={
              search ? (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="text-muted hover:text-body p-0.5"
                  aria-label={isRu ? 'Очистить поиск' : 'Clear search'}
                >
                  <X className="h-3 w-3" />
                </button>
              ) : undefined
            }
          />

          {(channelFilterOpen || selectedRoomId !== 'all') && (
            <div className="flex flex-wrap gap-1 pt-0.5" aria-label={t('chat.rooms')} data-testid="channels-filter-bar">
              <button
                type="button"
                onClick={() => setSelectedRoomId('all')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] border transition-colors ${
                  selectedRoomId === 'all'
                    ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border-[var(--imp-color-primary)]/35'
                    : 'bg-app text-muted border-hair hover:text-body'
                }`}
              >
                <Hash className="h-3 w-3 text-primary shrink-0" />
                <span>{t('chat.all_rooms')}</span>
                <span className="text-[10px] font-mono opacity-80">
                  {conversations.length}
                </span>
              </button>
              {effectiveRooms.map((room) => {
                const activeRoom = selectedRoomId === room.id;
                return (
                  <button
                    key={room.id}
                    type="button"
                    data-testid={`channel-chip-${room.kind}`}
                    onClick={() => setSelectedRoomId(room.id)}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] border transition-colors max-w-full ${
                      activeRoom
                        ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border-[var(--imp-color-primary)]/35'
                        : 'bg-app text-muted border-hair hover:text-body'
                    }`}
                  >
                    {SURFACE_ICON[room.kind] || <MessageSquare className="h-3 w-3 text-muted shrink-0" />}
                    <span className="truncate max-w-[96px]">{room.name}</span>
                    <span className="text-[10px] font-mono opacity-80">{room.conversation_count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-1 flex flex-col min-h-0">
          {/* Section 1: Cloud-first Projects Tree (1:1 with Webbee Desktop) */}
          <section className={sidebarSectionClass} data-testid="chat-projects-bar">
            <SidebarSectionHeader
              icon={<Folder className="h-3.5 w-3.5" />}
              title={isRu ? 'Проекты' : 'Projects'}
              open={projectsOpen}
              onToggle={toggleProjects}
              badge={
                projectsSyncMode ? (
                  <CloudSyncBadge
                    mode={projectsSyncMode}
                    compact
                    what={isRu ? 'проекты чатов' : 'chat projects'}
                    onRetry={() => void loadConversations()}
                    testId="projects-cloud-sync"
                  />
                ) : undefined
              }
              action={{
                label: isRu ? 'Новый проект' : 'New project',
                title: isRu ? 'Создать проект' : 'Create project',
                testId: 'create-project-btn',
                onClick: () => setCreatingProject(true),
              }}
            />

            {projectsOpen && (
              projectsState.projects.length === 0 ? (
                <EmptyActions
                  compact
                  hint={
                    isRu
                      ? 'Объединяйте чаты в проекты — они синхронизируются с Desktop и Panel.'
                      : 'Group chats into projects — synced with Desktop and Panel.'
                  }
                  actions={[
                    {
                      label: isRu ? 'Создать проект' : 'New project',
                      icon: <FolderPlus className="h-3.5 w-3.5" />,
                      onClick: () => setCreatingProject(true),
                      testId: 'empty-create-project-btn',
                    },
                  ]}
                />
              ) : (
                <div className="flex flex-col gap-0.5">
                  {projectsState.projects.map((proj) => {
                    const projectConvs = conversationsByProject.get(proj.id) || [];
                    const isExpanded = Boolean(expandedProjects[proj.id] || search.trim());
                    return (
                      <div
                        key={proj.id}
                        data-testid={`project-tree-${proj.id}`}
                        onDragOver={(e) => {
                          if (!draggingConvId) return;
                          e.preventDefault();
                          setDragTargetProjectId(proj.id);
                        }}
                        onDragLeave={() => {
                          if (dragTargetProjectId === proj.id) setDragTargetProjectId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const cid = e.dataTransfer.getData('text/plain') || draggingConvId;
                          if (cid) {
                            handleAssignConversationProject(cid, proj.id);
                            setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                          }
                          setDraggingConvId(null);
                          setDragTargetProjectId(null);
                        }}
                      >
                        <ProjectRow
                          id={proj.id}
                          name={proj.name}
                          active={selectedProjectId === proj.id}
                          expanded={isExpanded}
                          dropTarget={dragTargetProjectId === proj.id}
                          shared={Boolean(proj.shared)}
                          sharedCount={proj.member_count}
                          pendingCloud={projectsState.cloudStatus === 'unsupported'}
                          onToggle={() =>
                            setExpandedProjects((prev) => ({
                              ...prev,
                              [proj.id]: !prev[proj.id],
                            }))
                          }
                          onSelect={() => {
                            setSelectedProjectId((curr) => (curr === proj.id ? null : proj.id));
                            setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                          }}
                          onNewChat={() => {
                            setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                            void handleCreateNewChat(undefined, proj.id).then(() => setDrawerOpen(false));
                          }}
                          onRename={(nextName) => handleRenameProjectSubmit(proj.id, nextName)}
                          onDelete={() => handleDeleteProject(proj.id)}
                        />
                        {isExpanded && (
                          <div className="ps-4 mt-0.5 mb-1 flex flex-col gap-0.5 border-l border-hair/60 ms-2.5">
                            {projectConvs.length === 0 ? (
                              <div className={sidebarEmptyClass}>
                                {search.trim()
                                  ? isRu
                                    ? 'Нет совпадений'
                                    : 'No matches'
                                  : isRu
                                    ? 'Нет чатов в проекте'
                                    : 'No chats yet'}
                              </div>
                            ) : (
                              projectConvs.map((conv) => renderConversationRow(conv, proj.id))
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )
            )}
          </section>

          {/* Section 2: Canonical Live Agents (ICNLI 2.1 — strictly ONLY in left sidebar) */}
          <section className={sidebarSectionClass} data-testid="sidebar-live-agents-section">
            <SidebarSectionHeader
              icon={<Radio className="h-3.5 w-3.5" />}
              title={isRu ? 'Агенты' : 'Agents'}
              open={agentsOpen}
              onToggle={toggleAgents}
              badge={
                liveAgents.length > 0 ? (
                  <CountBadge
                    count={activeAgentsCount > 0 ? activeAgentsCount : liveAgents.length}
                    tone={
                      liveAgents.some((a) => a.state === 'wait' || a.state === 'fail')
                        ? 'warning'
                        : 'primary'
                    }
                    quiet={
                      activeAgentsCount === 0 &&
                      !liveAgents.some((a) => a.state === 'wait' || a.state === 'fail')
                    }
                    data-testid="sidebar-live-agents-badge"
                  />
                ) : undefined
              }
              action={
                onRefreshLiveAgents
                  ? {
                      label: t('chat.refresh'),
                      title: t('chat.refresh'),
                      testId: 'sidebar-live-agents-refresh',
                      onClick: onRefreshLiveAgents,
                    }
                  : undefined
              }
            />

            {agentsOpen && (
              liveAgents.length === 0 ? (
                <div className={sidebarEmptyClass} data-testid="sidebar-live-agents-empty">
                  {liveAgentsRefreshing
                    ? '…'
                    : isRu
                      ? 'Нет активных агентов'
                      : 'No active agents'}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {liveAgentsByCategory.map(({ category, items }) => {
                    const catLabel =
                      category === 'mcp'
                        ? 'MCP'
                        : category === 'terminal'
                          ? isRu ? 'Терминал' : 'Terminal'
                          : category === 'desktop'
                            ? 'Desktop'
                            : category === 'shared'
                              ? isRu ? 'Общие' : 'Shared'
                              : 'Cloud';
                    const catIcon =
                      category === 'mcp' ? (
                        <Wrench className="h-3 w-3 shrink-0 text-primary" />
                      ) : category === 'terminal' ? (
                        <Terminal className="h-3 w-3 shrink-0 text-primary" />
                      ) : category === 'desktop' ? (
                        <Bot className="h-3 w-3 shrink-0 text-primary" />
                      ) : category === 'shared' ? (
                        <Share2 className="h-3 w-3 shrink-0 text-primary" />
                      ) : (
                        <Globe className="h-3 w-3 shrink-0 text-primary" />
                      );
                    return (
                      <div key={category} data-testid={`sidebar-agents-cat-${category}`} className="flex flex-col gap-0.5">
                        <div className="imp-sidebar-agent-cat-label">
                          {catIcon}
                          <span>{catLabel}</span>
                          <span className="font-mono opacity-75">{items.length}</span>
                        </div>
                        {items.map((agent) => {
                          const isExpanded = expandedAgentId === agent.id || focusAgentId === agent.id;
                          const dotClass =
                            agent.state === 'work'
                              ? 'status-dot status-dot-work'
                              : agent.state === 'wait'
                                ? 'status-dot status-dot-wait'
                                : agent.state === 'fail'
                                  ? 'status-dot status-dot-fail'
                                  : 'status-dot status-dot-idle';
                          const title = agent.name || agent.title || agent.project || agent.id;
                          const summary = agent.summary || agent.task || agent.need;
                          const fb = pokeFeedback[agent.id];
                          return (
                            <div
                              key={agent.id}
                              data-testid={`sidebar-agent-row-${agent.id}`}
                              className={`imp-sidebar-agent-item ${
                                isExpanded ? 'imp-sidebar-agent-item--open' : ''
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  const next = isExpanded ? null : agent.id;
                                  setExpandedAgentId(next);
                                  if (!next && focusAgentId === agent.id) onClearFocusAgent?.();
                                }}
                                className={`${sidebarRowClass(isExpanded)} imp-sidebar-agent-btn`}
                              >
                                <span className={`${dotClass} shrink-0`} />
                                <span className="min-w-0 flex-1 text-left">
                                  <span className="block truncate text-xs font-medium text-body">
                                    {title}
                                  </span>
                                  {summary && (
                                    <span className="block truncate text-2xs text-muted">
                                      {summary}
                                    </span>
                                  )}
                                </span>
                                {agent.state === 'wait' && (
                                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-warning" />
                                )}
                              </button>
                              {isExpanded && (
                                <div className="imp-sidebar-agent-detail">
                                  {(agent.device || agent.roomName || agent.project) && (
                                    <div className="imp-sidebar-agent-meta">
                                      {[agent.device, agent.roomName, agent.project]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </div>
                                  )}
                                  {(agent.tandem || agent.current_action) && (
                                    <div className="imp-sidebar-agent-meta">
                                      {[
                                        agent.tandem ? `${isRu ? 'Тандем' : 'Tandem'}: ${agent.tandem}` : null,
                                        agent.current_action && agent.current_action !== summary
                                          ? agent.current_action
                                          : null,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </div>
                                  )}
                                  {(agent.access || agent.limits) && (
                                    <div className="imp-sidebar-agent-meta">
                                      {[
                                        agent.access ? `${isRu ? 'Доступ' : 'Access'}: ${agent.access}` : null,
                                        agent.limits ? `${isRu ? 'Лимит' : 'Limits'}: ${agent.limits}` : null,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </div>
                                  )}
                                  {agent.need && (
                                    <div className="text-2xs text-warning">{agent.need}</div>
                                  )}
                                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                    {agent.can_poke && onPokeAgent && (
                                      <Button
                                        variant="secondary"
                                        size="xs"
                                        data-testid={`sidebar-agent-poke-${agent.id}`}
                                        disabled={pokingAgentId === agent.id}
                                        onClick={() => void handlePokeSidebarAgent(agent.id)}
                                        leading={<Zap className="h-3 w-3" />}
                                      >
                                        {pokingAgentId === agent.id
                                          ? isRu ? 'Бужу…' : 'Waking…'
                                          : isRu ? 'Разбудить' : 'Poke'}
                                      </Button>
                                    )}
                                    {agent.conversation_id && (
                                      <Button
                                        variant="secondary"
                                        size="xs"
                                        data-testid={`sidebar-agent-reply-${agent.id}`}
                                        onClick={() => {
                                          const targetId = agent.conversation_id!;
                                          const existing = conversations.find((c) => c.id === targetId);
                                          if (existing) {
                                            setSelectedConv(existing);
                                          } else {
                                            void loadConversations(targetId);
                                          }
                                          setDrawerOpen(false);
                                        }}
                                        leading={<MessageSquare className="h-3 w-3" />}
                                      >
                                        {isRu ? 'Открыть' : 'Open'}
                                      </Button>
                                    )}
                                    {agent.state === 'wait' && onOpenSecurityCenter && (
                                      <Button
                                        variant="primary"
                                        size="xs"
                                        onClick={() => {
                                          setDrawerOpen(false);
                                          onOpenSecurityCenter();
                                        }}
                                      >
                                        {isRu ? 'Проверить' : 'Review'}
                                      </Button>
                                    )}
                                  </div>
                                  {fb && (
                                    <div
                                      className={`text-2xs ${fb.ok ? 'text-success' : 'text-danger'}`}
                                      role="status"
                                    >
                                      {fb.text}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )
            )}
          </section>

          {/* Section 3: Unassigned Chats (drop target removes chat from a project) */}
          <section
            className={`${sidebarSectionClass} ${
              dragTargetProjectId === '__none__'
                ? 'rounded-xl ring-1 ring-[var(--imp-color-primary)]/45 bg-[var(--imp-color-primary)]/8'
                : ''
            }`}
            data-testid="chat-history-section"
            onDragOver={(e) => {
              if (!draggingConvId) return;
              e.preventDefault();
              setDragTargetProjectId('__none__');
            }}
            onDragLeave={() => {
              if (dragTargetProjectId === '__none__') setDragTargetProjectId(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const cid = e.dataTransfer.getData('text/plain') || draggingConvId;
              if (cid) handleAssignConversationProject(cid, null);
              setDraggingConvId(null);
              setDragTargetProjectId(null);
            }}
          >
            <SidebarSectionHeader
              icon={<MessageSquare className="h-3.5 w-3.5" />}
              title={isRu ? 'Чаты' : 'Chats'}
              open={chatsOpen}
              onToggle={toggleChats}
              action={{
                label: t('chat.new'),
                title: t('chat.new'),
                onClick: () => {
                  setSelectedProjectId(null);
                  setSelectedConv(null);
                  setMessages([]);
                  setDrawerOpen(false);
                },
              }}
            />

            {chatsOpen && (
              unassignedConversations.length === 0 ? (
                loadingList ? (
                  <div className={sidebarEmptyClass}>…</div>
                ) : conversations.length === 0 ? (
                  <EmptyActions
                    compact
                    hint={t('chat.no_conversations_desc')}
                    actions={[
                      {
                        label: t('chat.new'),
                        icon: <Plus className="h-3.5 w-3.5" />,
                        primary: true,
                        onClick: () => {
                          setSelectedProjectId(null);
                          setSelectedConv(null);
                          setMessages([]);
                          setDrawerOpen(false);
                        },
                      },
                    ]}
                  />
                ) : (
                  <div className={sidebarEmptyClass}>
                    {search.trim()
                      ? isRu
                        ? 'Ничего не найдено'
                        : 'No matching chats'
                      : isRu
                        ? 'Все чаты находятся в проектах'
                        : 'All chats are organized in projects'}
                  </div>
                )
              ) : (
                <div className="flex flex-col gap-0.5">
                  {unassignedConversations.map((conv) => renderConversationRow(conv, null))}
                </div>
              )
            )}
          </section>
        </div>
      </aside>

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

        {/* Message Feed Area — Panel Hub Bubbles & Chips */}
        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={feedScrollRef}
            onScroll={handleFeedScroll}
            data-testid="hub-message-feed"
            className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 md:px-6 py-4"
          >
            <div ref={feedContentRef} className="mx-auto max-w-3xl flex flex-col gap-1.5">
            {messages.length === 0 && !sending && !loadingMessages ? (
              <div data-testid="hub-chat-welcome" className="mx-auto max-w-md px-3 sm:px-4 py-4 sm:py-8 w-full">
                <div className="text-center">
                  <div className="mx-auto mb-3 inline-flex items-center justify-center">
                    <WebbeeAvatar size="lg" />
                  </div>
                  <h2 className="text-lg font-semibold text-body">{t('chat.empty_title')}</h2>
                  <p className="mt-1 text-sm text-muted">
                    {isRu
                      ? 'Спрашивай, прикрепляй файлы или общайся голосом — всё синхронизировано с твоим облаком.'
                      : 'Ask anything, attach files, or talk by voice — synced seamlessly with your cloud.'}
                  </p>
                </div>

                <div className="mt-6 flex flex-col gap-2.5">
                  {welcomeSteps.map((s) => (
                    <div
                      key={s.title}
                      className="flex items-start gap-3 rounded-xl border border-hair bg-panel/70 p-3.5 text-left"
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-card text-base leading-none">
                        {s.icon}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-body">{s.title}</div>
                        <p className="mt-0.5 text-xs leading-relaxed text-muted">{s.body}</p>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-5 flex flex-col items-center gap-3">
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate('apps')}
                      className="button-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium transition-colors"
                    >
                      <span>{isRu ? 'Открыть Marketplace' : 'Browse Marketplace'}</span>
                      <span aria-hidden="true">→</span>
                    </button>
                  )}
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {quickPrompts.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void handleSendText(q)}
                        disabled={sending}
                        className="chip px-3 py-1 text-xs text-body transition-colors hover:text-primary"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div data-testid="hub-message-feed" className="flex flex-col gap-2">
                {messages.map((m, idx) => {
                  const isUser = m.role === 'user';
                  const isAssistant = !isUser;
                  const pos = getGroupPosition(messages, idx);
                  const showAvatar = isAssistant && (pos === 'last' || pos === 'single');
                  const showTimestamp = pos === 'last' || pos === 'single';
                  const radius = getBubbleRadius(isUser ? 'user' : 'assistant', pos);
                  const gap = pos === 'first' || pos === 'single' ? 'mt-2' : 'mt-0.5';
                  const time = m.created_at ? formatIsoShort(m.created_at) : '';
                  const isLastMessage = m.id === lastUserOrAsstId && isAssistant && !sending;

                  const persistedEntries = isAssistant ? extractPersistedMessageActivity(m) : [];
                  const savedEntries = isAssistant
                    ? mergeActivityEntries(
                        m.id ? turnActivityByMsgId[m.id] : undefined,
                        persistedEntries
                      )
                    : [];
                  const guideEntries = savedEntries.filter((e) => e.kind === 'guide' && e.text?.trim());
                  const stepEntries = savedEntries.filter((e) => e.kind !== 'guide');

                  return (
                    <React.Fragment key={m.id || `msg_${idx}`}>
                      {isAssistant && guideEntries.length > 0 && (
                        <div className="flex flex-col gap-1.5 mt-2" data-testid="hub-guide-stream">
                          {guideEntries.map((g) => (
                            <div key={g.id} className="flex justify-start">
                              <div className="w-8 shrink-0 hidden sm:flex items-end justify-center mr-1">
                                <div className="mb-0.5">
                                  <WebbeeAvatar size="sm" />
                                </div>
                              </div>
                              <div className="flex flex-col max-w-[90%] sm:max-w-[82%] md:max-w-[75%]">
                                <GuideMessageBubble
                                  text={g.text || ''}
                                  isRu={isRu}
                                  phase={g.phase || g.guideKind}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      <div
                        className={`flex ${isUser ? 'justify-end' : 'justify-start'} ${
                          isAssistant && guideEntries.length > 0 ? 'mt-1' : gap
                        }`}
                      >
                      {isAssistant && (
                        <div className="w-8 shrink-0 hidden sm:flex items-end justify-center mr-1">
                          {showAvatar && (
                            <div className="mb-0.5">
                              <WebbeeAvatar size="sm" />
                            </div>
                          )}
                        </div>
                      )}

                      <div className="flex flex-col max-w-[90%] sm:max-w-[82%] md:max-w-[75%]">
                        <div
                          className={`group relative px-3.5 py-2.5 text-sm leading-relaxed ${radius} ${
                            isUser
                              ? 'fill-primary'
                              : 'surface border text-body'
                          }`}
                        >
                          {isAssistant && (
                            <div className="opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity absolute -top-3 right-2 flex items-center gap-0.5 surface-overlay px-1 py-0.5">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard?.writeText(m.content || '').catch(() => {});
                                  setCopiedMsgId(m.id);
                                  setTimeout(() => setCopiedMsgId(null), 1500);
                                }}
                                className="p-1 text-muted hover:text-body"
                                title={isRu ? 'Копировать' : 'Copy'}
                              >
                                {copiedMsgId === m.id ? (
                                  <Check className="h-3 w-3 text-success" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleShareMessage(m)}
                                className="p-1 rounded text-muted hover:text-body"
                                title={isRu ? 'Поделиться' : 'Share'}
                              >
                                <Share2 className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSpeakMessage(m.id, m.content || '')}
                                className="p-1 rounded text-muted hover:text-body"
                                title={t('chat.voice_speak')}
                              >
                                <Volume2 className="h-3 w-3" />
                              </button>
                            </div>
                          )}

                          {!isUser && stepEntries.length > 0 && (
                            <div className="mb-2 pb-2 border-b border-hair/60">
                              <TurnActivityBlock
                                entries={stepEntries}
                                isRu={isRu}
                                live={false}
                              />
                            </div>
                          )}

                          {isUser ? (
                            <div className="whitespace-pre-wrap break-words text-[13.5px]">
                              {m.content}
                            </div>
                          ) : (
                            <div className="text-[13.5px]">
                              <UiMarkdown content={m.content || ''} />
                            </div>
                          )}

                          {Array.isArray(m.attachments) && m.attachments.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {m.attachments.map((att, aIdx) => (
                                <span
                                  key={`${att.file_id || att.name}_${aIdx}`}
                                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${
                                    isUser
                                      ? 'bg-white/15 text-white'
                                      : 'bg-app border border-hair text-muted'
                                  }`}
                                >
                                  <Paperclip className="h-3 w-3 shrink-0" />
                                  <span className="truncate max-w-[160px]">{att.name}</span>
                                </span>
                              ))}
                            </div>
                          )}

                          {!isUser && (() => {
                            const hasMergedActivity =
                              (m.id && (turnActivityByMsgId[m.id]?.length ?? 0) > 0) ||
                              extractPersistedMessageActivity(m).length > 0;
                            if (!hasMergedActivity && isLastMessage && lastTurnActions.length > 0) {
                              return (
                                <div className="mt-1.5 pt-1 border-t border-hair/60">
                                  <button
                                    type="button"
                                    onClick={() => setActivityExpanded((v) => !v)}
                                    className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-body transition-colors"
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
                                          className="inline-flex items-center gap-1 rounded-md border border-hair bg-app px-2 py-0.5 text-[11px] font-mono text-muted"
                                        >
                                          <Wrench className="h-2.5 w-2.5 text-primary" />
                                          <span>{act.tool}</span>
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              );
                            }
                            return null;
                          })()}
                        </div>

                        {showTimestamp && (time || m.surface) && (
                          <div
                            className={`mt-1 flex items-center gap-1.5 text-[10px] text-subtle ${
                              isUser ? 'justify-end pr-1' : 'justify-start pl-1'
                            }`}
                          >
                            {m.surface && <span>{formatSurfaceLabel({ surface: m.surface }, isRu)}</span>}
                            {m.surface && time && <span>·</span>}
                            {time && <span className="tabular-nums">{time}</span>}
                          </div>
                        )}

                        {!isUser && (() => {
                          const usageLine = chargedLineOf(m as unknown as Parameters<typeof chargedLineOf>[0], isRu);
                          return usageLine ? (
                            <div
                              data-testid="turn-charged-usage"
                              className="mt-0.5 pl-1 text-[10px] tabular-nums text-subtle"
                              title={isRu ? 'Ход по записям списания' : 'This turn as charged'}
                            >
                              {usageLine}
                            </div>
                          ) : null;
                        })()}

                        {isLastMessage && latestChips.length > 0 && (
                          <div
                            data-testid="hub-suggested-chips"
                            className="mt-2 flex flex-wrap gap-1.5"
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
                    </div>
                    </React.Fragment>
                  );
                })}

                {/* Live Guide Dialogue Replies + Streaming Assistant Bubble */}
                {sending && (() => {
                  const liveGuideEntries = liveActivityEntries.filter(
                    (e) => e.kind === 'guide' && e.text?.trim()
                  );
                  const liveStepEntries = liveActivityEntries.filter((e) => e.kind !== 'guide');
                  return (
                    <>
                      {liveGuideEntries.length > 0 && (
                        <div className="flex flex-col gap-1.5 mt-2" data-testid="hub-live-guide-stream">
                          {liveGuideEntries.map((g, gIdx) => (
                            <div key={g.id} className="flex justify-start">
                              <div className="w-8 shrink-0 hidden sm:flex items-end justify-center mr-1">
                                <div className="mb-0.5">
                                  <WebbeeAvatar
                                    size="sm"
                                    pulsing={gIdx === liveGuideEntries.length - 1 && !streamingText.trim()}
                                  />
                                </div>
                              </div>
                              <div className="flex flex-col max-w-[90%] sm:max-w-[82%] md:max-w-[75%]">
                                <GuideMessageBubble
                                  text={g.text || ''}
                                  isRu={isRu}
                                  phase={g.phase || g.guideKind}
                                  live={gIdx === liveGuideEntries.length - 1 && !streamingText.trim()}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex justify-start mt-1.5">
                        <div className="w-8 shrink-0 hidden sm:flex items-end justify-center mr-1">
                          <div className="mb-0.5">
                            <WebbeeAvatar size="sm" pulsing />
                          </div>
                        </div>
                        <div className="flex flex-col max-w-[90%] sm:max-w-[82%] md:max-w-[75%]">
                          <div className="rounded-2xl rounded-bl-sm bg-panel border border-hair px-3.5 py-2.5 text-sm text-body">
                            {(liveStepEntries.length > 0 || !streamingText.trim()) && (
                              <div className={streamingText.trim() ? 'mb-2 pb-2 border-b border-hair/60' : ''}>
                                {liveStepEntries.length > 0 ? (
                                  <TurnActivityBlock
                                    entries={liveStepEntries}
                                    isRu={isRu}
                                    live
                                    phase={typingPhase}
                                    defaultOpen
                                  />
                                ) : (
                                  <div className="flex items-center gap-2 text-xs text-muted py-0.5">
                                    <span className="flex items-center gap-1" aria-hidden="true">
                                      <span className="typing-dot" />
                                      <span className="typing-dot" />
                                      <span className="typing-dot" />
                                    </span>
                                    <span>{formatTurnPhaseLabel(typingPhase, isRu)}</span>
                                  </div>
                                )}
                              </div>
                            )}
                            {streamingText.trim() && (
                              <div className="text-[13.5px]">
                                <UiMarkdown content={streamingText} />
                              </div>
                            )}
                            {liveStepEntries.length === 0 && liveActions.length > 0 && (
                              <div className="mt-2 pt-1.5 border-t border-hair/60 flex flex-wrap gap-1.5">
                                {liveActions.map((act) => (
                                  <span
                                    key={act.id}
                                    className="inline-flex items-center gap-1 rounded-md border border-hair bg-app px-2 py-0.5 text-[10px] font-mono text-muted"
                                  >
                                    <Wrench className="h-2.5 w-2.5 text-primary" />
                                    <span>{act.tool}</span>
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </>
                  );
                })()}
              </div>
            )}

            <div ref={feedEndRef} />
          </div>
        </div>

        {/* Floating Scroll-to-Bottom Button when user scrolled up in history */}
        {showScrollToBottom && (
          <button
            type="button"
            data-testid="chat-scroll-to-bottom"
            onClick={() => {
              stickToBottomRef.current = true;
              setShowScrollToBottom(false);
              scrollFeedToBottom('smooth');
            }}
            aria-label={isRu ? 'В самый низ' : 'Scroll to bottom'}
            title={isRu ? 'В самый низ' : 'Scroll to bottom'}
            className="absolute right-4 bottom-3 z-20 inline-flex h-11 w-11 items-center justify-center rounded-full border border-hair bg-panel/95 text-body shadow-lg backdrop-blur-md transition-all hover:border-[var(--imp-color-primary)] hover:text-primary active:scale-95"
          >
            <ArrowDown className="h-4.5 w-4.5" />
          </button>
        )}
        </div>

        {/* Canonical UnifiedPromptComposer (shared contract across Panel, Desktop & Mobile) */}
        <UnifiedPromptComposer
          mode="chat"
          features={{
            voice: true,
            liveVoice: Boolean(onOpenLiveVoice),
            attachments: true,
            queueWhileRunning: true,
            settingsPopover: true,
          }}
          value={draftText}
          onChange={setDraftText}
          onSubmit={() => void submitDraft()}
          placeholder={isRu ? 'Спроси о чём угодно...' : 'Ask anything...'}
          running={sending}
          onStop={() => void handleStopTurn()}
          textareaRef={composerTextareaRef}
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
          attachActive={uploadedAttachments.length > 0 || attachOpen}
          attachDisabled={sending}
          attachTitle={t('chat.attach_file')}
          removeAttachmentTitle={t('chat.attach_remove')}
          retryAttachmentTitle={isRu ? 'Повторить загрузку' : 'Retry upload'}
          queue={chatQueue}
          onRemoveQueued={(id) => setChatQueue((prev) => prev.filter((item) => item.id !== id))}
          onClearQueue={() => setChatQueue([])}
          voice={{
            recording,
            transcribing,
            elapsedSec: recordingElapsedSec,
            bands: voiceBands,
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
          hideSendWhenEmpty={Boolean(onOpenLiveVoice)}
          sendLabel={t('chat.send')}
          queueLabel={isRu ? 'Добавить в очередь (Enter)' : 'Queue follow-up (Enter)'}
          stopLabel={t('chat.stop')}
          testIdPrefix="composer"
          fieldTestId="hub-composer-field"
          queueTestId="chat-message-queue"
        />
      </div>

      {/* Full-width Share Chat Sheet */}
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
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-3 sm:p-4"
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
                    className="w-full min-h-[42px] rounded-xl bg-[var(--imp-color-primary)] text-white text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity"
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
                    className="w-full min-h-[42px] rounded-xl bg-[var(--imp-color-primary)] text-white text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity disabled:opacity-50"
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
