import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  DButton,
  DFileUpload,
  DBadge,
  type UIAction,
} from '@imperal/ui-kit';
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
  MoreVertical,
  Zap,
  ChevronRight,
  Radio,
  Copy,
  Bot,
  Smartphone,
  Clock,
  AudioLines,
  ArrowDown,
  Pin,
  FolderPlus,
  Folder,
  FolderInput,
  Share2,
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
import { UnifiedPromptComposer } from '../../components/UnifiedPromptComposer';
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

interface ActiveConnectedSession {
  id: string;
  slot_id: string;
  repo_key: string;
  title: string;
}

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

  // Rename / edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  // Local Chat Projects (Groups), Pinning & Share state
  const [projectsState, setProjectsState] = useState<ChatProjectsState>(() => loadChatProjectsState());
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [renameProjectName, setRenameProjectName] = useState('');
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
  const [transcribing, setTranscribing] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [voicePref, setVoicePref] = useState<VoiceReplyPref>({ reply_mode: 'off' });

  // Attachments state (#7 File Reader + /v1/chat/send attachments)
  const [attachOpen, setAttachOpen] = useState(false);
  const [uploadRevision, setUploadRevision] = useState(0);
  const [uploadStatuses, setUploadStatuses] = useState<UploadStatusMap>({});
  const [uploadedAttachments, setUploadedAttachments] = useState<UploadedAttachmentEntry[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);

  // Panel Hub Composer state & Connected Sessions
  const [draftText, setDraftText] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const clientSurface = useMemo(() => getClientSurface(), []);
  const isMobileSurface = clientSurface === 'ios' || clientSurface === 'android-phone';
  const [voiceBands, setVoiceBands] = useState<number[]>(() => new Array(12).fill(0.08));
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
  const [composerMenuOpen, setComposerMenuOpen] = useState(false);
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const [telegramLinked, setTelegramLinked] = useState<boolean | null>(null);
  const [telegramDeepLink, setTelegramDeepLink] = useState<string | null>(null);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [telegramCopied, setTelegramCopied] = useState(false);
  const [sessionsPopoverOpen, setSessionsPopoverOpen] = useState(false);
  const [connectedSessions, setConnectedSessions] = useState<ActiveConnectedSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [activityExpanded, setActivityExpanded] = useState(false);

  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerMenuRef = useRef<HTMLDivElement | null>(null);
  const sessionsPopoverRef = useRef<HTMLDivElement | null>(null);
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

  const loadConnectedSessions = useCallback(async () => {
    if (isPreviewRuntime()) {
      setConnectedSessions([]);
      return;
    }
    setLoadingSessions(true);
    try {
      const list = await api.getActiveSessions();
      setConnectedSessions(Array.isArray(list) ? list : []);
    } catch {
      setConnectedSessions([]);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    loadConversations();
    loadConnectedSessions();
    if (!isPreviewRuntime()) {
      invokeCommand<VoiceReplyPref>('voice_get_reply_pref')
        .then((pref) => {
          if (pref && typeof pref === 'object' && pref.reply_mode) {
            setVoicePref(pref);
          }
        })
        .catch(() => {});
    }
  }, [loadConversations, loadConnectedSessions]);

  useEffect(() => {
    if (!composerMenuOpen && !sessionsPopoverOpen) return;
    const handleDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (composerMenuOpen && composerMenuRef.current && !composerMenuRef.current.contains(target)) {
        setComposerMenuOpen(false);
      }
      if (sessionsPopoverOpen && sessionsPopoverRef.current && !sessionsPopoverRef.current.contains(target)) {
        setSessionsPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', handleDocMouseDown);
    return () => document.removeEventListener('mousedown', handleDocMouseDown);
  }, [composerMenuOpen, sessionsPopoverOpen]);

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
    async (initialTitle?: string): Promise<ConversationSummary | null> => {
      const brandTitle = isMobileSurface ? 'Webbee Mobile' : 'Webbee Desktop';
      const title = (initialTitle || '').trim() || `${brandTitle} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const activeProjectId = selectedProjectId || undefined;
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

  const handleDeleteConversation = async (convId: string) => {
    if (typeof window !== 'undefined' && !window.confirm(t('chat.delete_confirm'))) {
      return;
    }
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

  const handleCreateProject = useCallback(() => {
    const trimmed = newProjectName.trim();
    if (!trimmed) {
      setCreatingProject(false);
      return;
    }
    setNewProjectName('');
    setCreatingProject(false);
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
  }, [newProjectName, updateProjectsState]);

  const handleRenameProjectSubmit = useCallback(
    (projectId: string) => {
      const trimmed = renameProjectName.trim();
      setRenamingProjectId(null);
      setRenameProjectName('');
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
    [renameProjectName, updateProjectsState]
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

  useEffect(() => {
    if (shareChatSignal > 0) {
      void handleShareConversation();
    }
  }, [shareChatSignal, handleShareConversation]);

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
      const readyAttachments: ChatAttachmentRef[] = uploadedAttachments.map((a) => ({
        file_id: a.file_id,
        name: a.name,
        mime_type: a.mime_type,
        size: a.size,
      }));
      if (uploadingFiles) {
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
      uploadingFiles,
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
    setComposerMenuOpen(false);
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

  const handleToggleVoiceRecord = async () => {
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
          if (voiceAutoSend) {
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
    const projectFiltered = selectedProjectId
      ? channelList.filter((c) => projectsState.convProjectMap[c.id] === selectedProjectId)
      : channelList;
    const q = search.trim().toLowerCase();
    const matched = !q
      ? projectFiltered
      : projectFiltered.filter(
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
    selectedProjectId,
    projectsState.convProjectMap,
    projectsState.pinnedIds,
    search,
    isRu,
  ]);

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
      const remainingSlots = Math.max(0, 20 - uploadedAttachments.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const acceptedBatch = batch.slice(0, remainingSlots);
      if (batch.length > remainingSlots) {
        setError(t('chat.attach_limit_20'));
      }

      setUploadingFiles(true);
      for (const file of acceptedBatch) {
        setUploadStatuses((prev) => ({
          ...prev,
          [file.client_id]: { status: 'uploading' },
        }));
        try {
          const res = isTauriEnvironment()
            ? await invokeCommand<ChatFileUploadResult>('chat_upload_file', {
                name: file.name,
                mime_type: file.mime_type,
                size: file.size,
                data_base64: file.data_base64,
              })
            : await api.uploadChatFile({
                name: file.name,
                mime_type: file.mime_type,
                size: file.size,
                data_base64: file.data_base64,
              });

          if (res.payment_required || res.status === 402) {
            const msg = res.error || t('chat.attach_402');
            setUploadStatuses((prev) => ({
              ...prev,
              [file.client_id]: { status: 'error', error: t('chat.attach_402') },
            }));
            setError(msg);
            continue;
          }

          if (res.ok && Array.isArray(res.items) && res.items.length > 0) {
            const uploaded = res.items[0];
            setUploadStatuses((prev) => ({
              ...prev,
              [file.client_id]: { status: 'ready' },
            }));
            setUploadedAttachments((prev) => {
              if (prev.length >= 20) return prev;
              if (prev.some((x) => x.file_id === uploaded.file_id)) return prev;
              return [
                ...prev,
                {
                  client_id: file.client_id,
                  file_id: uploaded.file_id,
                  name: uploaded.name || file.name,
                  mime_type: uploaded.mime_type || file.mime_type,
                  size: uploaded.size ?? file.size,
                },
              ];
            });
          } else {
            const reason =
              res.error ||
              res.rejected?.[0]?.reason ||
              res.rejected?.[0]?.message ||
              t('chat.attach_failed');
            setUploadStatuses((prev) => ({
              ...prev,
              [file.client_id]: { status: 'error', error: reason },
            }));
            setError(reason);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'error', error: msg },
          }));
          setError(msg);
        }
      }
      setUploadingFiles(false);
    },
    [uploadedAttachments.length, t]
  );

  const handleRemoveUploadedAttachment = useCallback((fileId: string) => {
    setUploadedAttachments((prev) => prev.filter((item) => item.file_id !== fileId));
  }, []);

  const handleUploadBrowserFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      const MAX_BROWSER_UPLOAD_BYTES = 29 * 1024 * 1024;
      const encoded: PendingUploadFileParam[] = [];
      const rejectedNames: string[] = [];
      for (const f of files.slice(0, 10)) {
        if (f.size > MAX_BROWSER_UPLOAD_BYTES) {
          rejectedNames.push(f.name || 'file');
          continue;
        }
        try {
          const b64 = await blobToBase64(f);
          encoded.push({
            client_id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            name: f.name || 'attachment',
            size: f.size,
            mime_type: f.type || 'application/octet-stream',
            data_base64: b64,
          });
        } catch {
          rejectedNames.push(f.name || 'file');
        }
      }
      if (rejectedNames.length > 0) {
        setError(
          isRu
            ? `Файл превышает лимит 29 МБ или не удалось прочитать: ${rejectedNames.join(', ')}`
            : `File exceeds 29 MB limit or could not be read: ${rejectedNames.join(', ')}`
        );
      }
      if (encoded.length === 0) return;
      await handleFileUploadAction({
        action: 'call',
        function: 'chat_upload_file',
        params: { files: encoded },
      });
    },
    [handleFileUploadAction, isRu]
  );

  const handleUploadLocalPaths = useCallback(
    async (paths: string[]) => {
      const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
      if (cleanPaths.length === 0) return;
      if (cleanPaths.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const remainingSlots = Math.max(0, 20 - uploadedAttachments.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const batch = cleanPaths.slice(0, Math.min(10, remainingSlots));
      setUploadingFiles(true);
      for (const filePath of batch) {
        const clientId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        setUploadStatuses((prev) => ({
          ...prev,
          [clientId]: { status: 'uploading' },
        }));
        try {
          const res = await invokeCommand<ChatFileUploadResult>('chat_upload_local_file', {
            path: filePath,
          });
          if (res.payment_required || res.status === 402) {
            const msg = res.error || t('chat.attach_402');
            setUploadStatuses((prev) => ({
              ...prev,
              [clientId]: { status: 'error', error: t('chat.attach_402') },
            }));
            setError(msg);
            continue;
          }
          if (res.ok && Array.isArray(res.items) && res.items.length > 0) {
            const uploaded = res.items[0];
            setUploadStatuses((prev) => ({
              ...prev,
              [clientId]: { status: 'ready' },
            }));
            setUploadedAttachments((prev) => {
              if (prev.length >= 20 || prev.some((x) => x.file_id === uploaded.file_id)) return prev;
              return [
                ...prev,
                {
                  client_id: clientId,
                  file_id: uploaded.file_id,
                  name: uploaded.name || filePath.split(/[/\\]/).pop() || 'file',
                  mime_type: uploaded.mime_type,
                  size: uploaded.size,
                },
              ];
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
            setError(reason);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: msg },
          }));
          setError(msg);
        }
      }
      setUploadingFiles(false);
    },
    [uploadedAttachments.length, t]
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
      if (!trimmed && uploadedAttachments.length === 0) return;
      if (transcribing || uploadingFiles) return;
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
    [draftText, uploadedAttachments.length, sending, transcribing, uploadingFiles, handleSendText]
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

  const connectedSessionsPopover = (
    <div className="relative" ref={sessionsPopoverRef}>
      <button
        type="button"
        data-testid="connected-sessions-trigger"
        onClick={() => {
          const next = !sessionsPopoverOpen;
          setSessionsPopoverOpen(next);
          if (next) void loadConnectedSessions();
        }}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] transition-colors ${
          connectedSessions.length > 0
            ? 'bg-emerald-500/12 border-emerald-500/35 text-body hover:border-emerald-400/60'
            : 'bg-app border-hair text-muted hover:text-body hover:border-[var(--imp-color-primary)]'
        }`}
        title={isRu ? 'Подключённые сессии' : 'Connected sessions'}
      >
        <Radio
          className={`h-3 w-3 shrink-0 ${
            connectedSessions.length > 0 ? 'text-emerald-400' : 'text-muted'
          }`}
        />
        <span className="hidden sm:inline">{isRu ? 'Сессии' : 'Sessions'}</span>
        <span className="font-mono text-[10px] font-semibold">
          {connectedSessions.length}
        </span>
      </button>

      {sessionsPopoverOpen && (
        <div
          data-testid="connected-sessions-popover"
          className="absolute right-0 top-full mt-1.5 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-hair bg-panel shadow-2xl p-2.5 flex flex-col gap-2"
        >
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
              <Radio className="h-3.5 w-3.5 text-primary" />
              <span>{isRu ? 'Подключённые сессии' : 'Connected Sessions'}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadConnectedSessions()}
              disabled={loadingSessions}
              className="p-1 rounded-md text-muted hover:text-body hover:bg-card"
              title={t('chat.refresh')}
            >
              <RefreshCw className={`h-3 w-3 ${loadingSessions ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {connectedSessions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-hair bg-app/70 px-3 py-4 text-center text-[11px] text-muted">
              {loadingSessions
                ? '...'
                : isRu
                  ? 'Нет активных удалённых или CLI-сессий'
                  : 'No active remote or CLI sessions'}
            </div>
          ) : (
            <div className="flex flex-col gap-1 max-h-60 overflow-y-auto">
              {connectedSessions.map((sess) => (
                <div
                  key={sess.id}
                  className="rounded-lg border border-hair bg-app px-2.5 py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-body truncate flex items-center gap-1.5">
                      <span className="status-dot status-dot-work" />
                      <span className="truncate">{sess.title || sess.repo_key || sess.id}</span>
                    </div>
                    <div className="text-[10px] font-mono text-muted truncate mt-0.5">
                      {sess.repo_key ? `${sess.repo_key} · ` : ''}
                      {sess.slot_id || sess.id.slice(0, 12)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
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
      {/* Left Conversation History Rail (always accessible on desktop, safe-area slide-over on mobile) */}
      <aside
        data-testid="conversations-sidebar-drawer"
        className={`${
          drawerOpen
            ? 'fixed inset-y-0 left-0 z-40 flex w-[min(84vw,18.5rem)] max-w-full shadow-2xl imp-mobile-drawer'
            : 'hidden lg:flex lg:w-64'
        } shrink-0 flex-col border-r border-hair bg-panel min-h-0 overflow-x-hidden`}
        aria-label={t('nav.conversation')}
      >
        <div className="p-3 border-b border-hair flex items-center justify-between gap-1.5">
          <div className="flex-1 min-w-0">
            <DButton
              node={{
                id: 'conversations-new-chat-btn',
                type: 'Button',
                props: {
                  label: t('chat.new'),
                  variant: 'primary',
                  size: 'sm',
                  icon: 'Plus',
                  full_width: true,
                  on_click: { action: 'call', function: 'new_chat' },
                },
              }}
              onAction={() => {
                setSelectedConv(null);
                setMessages([]);
                setDrawerOpen(false);
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => loadConversations()}
            disabled={loadingList}
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-hair bg-app text-muted hover:text-body transition-colors shrink-0"
            title={t('chat.refresh')}
            aria-label={t('chat.refresh')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
          </button>
          {drawerOpen && (
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="lg:hidden min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-hair bg-app text-muted hover:text-body shrink-0"
              aria-label="Close"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="px-3 py-2 border-b border-hair flex flex-col gap-2">
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-app border border-hair focus-within:border-[var(--imp-color-primary)]">
            <Search className="h-3.5 w-3.5 text-muted shrink-0" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('chat.search')}
              className="w-full bg-transparent text-xs text-body placeholder:text-subtle focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1" aria-label={t('chat.rooms')} data-testid="channels-filter-bar">
            <div className="flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-wider text-subtle">
              <span>{t('chat.rooms')}</span>
              <span className="font-mono">
                {effectiveRooms.length}
              </span>
            </div>
            <div className="flex flex-wrap gap-1">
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
          </div>

          {/* Local Chat Groups / Projects with Drag & Drop + Touch Assignment */}
          <div className="flex flex-col gap-1.5 pt-1 border-t border-hair/60" data-testid="chat-projects-bar">
            <div className="flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-wider text-subtle">
              <span className="inline-flex items-center gap-1">
                <Folder className="h-3 w-3 text-primary" />
                <span>{isRu ? 'Группы' : 'Groups'}</span>
              </span>
              <button
                type="button"
                data-testid="create-project-btn"
                onClick={() => {
                  setCreatingProject((v) => !v);
                  setNewProjectName('');
                }}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-hair bg-app text-[10px] font-medium text-muted hover:text-body hover:border-[var(--imp-color-primary)] transition-colors"
                title={isRu ? 'Создать группу' : 'Create group'}
              >
                <FolderPlus className="h-3 w-3 text-primary" />
                <span>{isRu ? 'Новая' : 'New'}</span>
              </button>
            </div>

            {creatingProject && (
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  data-testid="new-project-input"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreateProject();
                    if (e.key === 'Escape') {
                      setCreatingProject(false);
                      setNewProjectName('');
                    }
                  }}
                  placeholder={isRu ? 'Название группы…' : 'Group name…'}
                  autoFocus
                  className="flex-1 min-w-0 bg-app border border-[var(--imp-color-primary)]/50 rounded-lg px-2 py-1 text-xs text-body placeholder:text-subtle focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="confirm-create-project-btn"
                  onClick={handleCreateProject}
                  className="p-1.5 rounded-lg bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] shrink-0"
                  aria-label={isRu ? 'Создать' : 'Create'}
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingProject(false);
                    setNewProjectName('');
                  }}
                  className="p-1.5 rounded-lg border border-hair bg-app text-muted shrink-0"
                  aria-label={isRu ? 'Отмена' : 'Cancel'}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {projectsState.projects.length > 0 && (
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  data-testid="project-chip-all"
                  onClick={() => setSelectedProjectId(null)}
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
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] border transition-colors ${
                    dragTargetProjectId === '__none__'
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/20 text-body font-semibold'
                      : selectedProjectId === null
                        ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border-[var(--imp-color-primary)]/35'
                        : 'bg-app text-muted border-hair hover:text-body'
                  }`}
                >
                  <span>{isRu ? 'Все' : 'All'}</span>
                </button>

                {projectsState.projects.map((proj) => {
                  const isActive = selectedProjectId === proj.id;
                  const isDropTarget = dragTargetProjectId === proj.id;
                  const count = conversations.filter(
                    (c) => projectsState.convProjectMap[c.id] === proj.id
                  ).length;

                  if (renamingProjectId === proj.id) {
                    return (
                      <div key={proj.id} className="inline-flex items-center gap-1 max-w-full">
                        <input
                          type="text"
                          value={renameProjectName}
                          onChange={(e) => setRenameProjectName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleRenameProjectSubmit(proj.id);
                            if (e.key === 'Escape') setRenamingProjectId(null);
                          }}
                          autoFocus
                          className="w-28 bg-app border border-[var(--imp-color-primary)] rounded-md px-1.5 py-0.5 text-[11px] text-body focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleRenameProjectSubmit(proj.id)}
                          className="p-0.5 rounded text-primary"
                          aria-label="Save"
                        >
                          <Check className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={proj.id}
                      data-testid={`project-chip-${proj.id}`}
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
                        if (cid) handleAssignConversationProject(cid, proj.id);
                        setDraggingConvId(null);
                        setDragTargetProjectId(null);
                      }}
                      className={`inline-flex items-center gap-1 pl-2 pr-1 py-1 rounded-lg text-[11px] border transition-colors max-w-full ${
                        isDropTarget
                          ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/22 text-body font-semibold ring-1 ring-[var(--imp-color-primary)]/40'
                          : isActive
                            ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border-[var(--imp-color-primary)]/35'
                            : 'bg-app text-muted border-hair hover:text-body'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedProjectId(isActive ? null : proj.id)}
                        className="inline-flex items-center gap-1 min-w-0"
                      >
                        <span
                          className="h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: proj.color || 'var(--imp-color-primary)' }}
                        />
                        <span className="truncate max-w-[92px]">{proj.name}</span>
                        <span className="text-[10px] font-mono opacity-80">{count}</span>
                      </button>
                      {isActive && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingProjectId(proj.id);
                              setRenameProjectName(proj.name);
                            }}
                            className="p-0.5 rounded text-muted hover:text-body"
                            title={isRu ? 'Переименовать группу' : 'Rename group'}
                          >
                            <Pencil className="h-2.5 w-2.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteProject(proj.id)}
                            className="p-0.5 rounded text-muted hover:text-[var(--imp-color-danger)]"
                            title={isRu ? 'Удалить группу' : 'Delete group'}
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-2">
          {/* Cloud & Channel Conversations */}
          <div className="flex flex-col gap-1">
              <div className="px-1.5 pb-0.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-subtle">
                <span>{t('chat.history')}</span>
                <span className="font-mono">{filteredConversations.length}</span>
              </div>
              {filteredConversations.length === 0 ? (
                <div className="px-3 py-6 text-center flex flex-col items-center gap-1.5">
                  <div className="text-xs font-medium text-muted">
                    {loadingList ? '...' : t('chat.no_conversations')}
                  </div>
                  {!loadingList && (
                    <div className="text-[11px] text-subtle leading-relaxed">
                      {t('chat.no_conversations_desc')}
                    </div>
                  )}
                </div>
              ) : (
                filteredConversations.map((conv) => {
                  const active = selectedConv?.id === conv.id;
                  const isEditing = editingId === conv.id;
                  const isPinned = Boolean(conv.pinned) || projectsState.pinnedIds.includes(conv.id);
                  const assignedProjectId = projectsState.convProjectMap[conv.id];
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
                      draggable={!isEditing}
                      onDragStart={(e) => {
                        setDraggingConvId(conv.id);
                        e.dataTransfer.setData('text/plain', conv.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragEnd={() => {
                        setDraggingConvId(null);
                        setDragTargetProjectId(null);
                      }}
                      className={`group rounded-xl border px-2.5 py-2 transition-colors ${
                        draggingConvId === conv.id ? 'opacity-60' : ''
                      } ${
                        active
                          ? 'bg-[var(--imp-color-primary)]/12 border-[var(--imp-color-primary)]/35'
                          : 'border-transparent hover:bg-card/70'
                      }`}
                    >
                      {isEditing ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleRenameConversation(conv.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            autoFocus
                            className="flex-1 min-w-0 bg-app border border-hair rounded px-1.5 py-1 text-xs text-body"
                          />
                          <button
                            type="button"
                            onClick={() => handleRenameConversation(conv.id)}
                            className="p-1 text-primary hover:bg-card rounded"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedConv(conv);
                                setDrawerOpen(false);
                              }}
                              className="flex-1 min-w-0 text-left"
                            >
                              <div className="flex items-center gap-1.5">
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
                                {assignedProject && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-md bg-app border border-hair text-[9.5px] text-body">
                                    <span
                                      className="h-1.5 w-1.5 rounded-full shrink-0"
                                      style={{
                                        backgroundColor:
                                          assignedProject.color || 'var(--imp-color-primary)',
                                      }}
                                    />
                                    <span className="truncate max-w-[72px]">{assignedProject.name}</span>
                                  </span>
                                )}
                              </div>
                            </button>
                            <div
                              className={`${
                                active || isMoving ? 'flex' : 'hidden group-hover:flex'
                              } items-center gap-0.5 shrink-0`}
                            >
                              <button
                                type="button"
                                onClick={() => void handleTogglePinConversation(conv)}
                                className={`p-1 rounded hover:bg-card ${
                                  isPinned ? 'text-primary' : 'text-muted hover:text-body'
                                }`}
                                title={
                                  isPinned
                                    ? isRu
                                      ? 'Открепить'
                                      : 'Unpin'
                                    : isRu
                                      ? 'Закрепить'
                                      : 'Pin'
                                }
                              >
                                <Pin className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                data-testid={`conv-move-btn-${conv.id}`}
                                onClick={() => setMovingConvId(isMoving ? null : conv.id)}
                                className={`p-1 rounded hover:bg-card ${
                                  isMoving ? 'text-primary' : 'text-muted hover:text-body'
                                }`}
                                title={isRu ? 'Переместить в группу' : 'Move to group'}
                              >
                                <FolderInput className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleShareConversation(conv)}
                                className="p-1 rounded text-muted hover:text-body hover:bg-card"
                                title={isRu ? 'Поделиться чатом' : 'Share chat'}
                              >
                                <Share2 className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(conv.id);
                                  setEditTitle(conv.title);
                                }}
                                className="p-1 rounded text-muted hover:text-body hover:bg-card"
                                title={t('chat.rename')}
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteConversation(conv.id)}
                                className="p-1 rounded text-muted hover:text-[var(--imp-color-danger)] hover:bg-card"
                                title={t('chat.delete')}
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          {isMoving && (
                            <div
                              data-testid={`conv-move-picker-${conv.id}`}
                              className="mt-2 pt-2 border-t border-hair/70 flex flex-wrap gap-1"
                            >
                              {assignedProject && (
                                <button
                                  type="button"
                                  onClick={() => handleAssignConversationProject(conv.id, null)}
                                  className="px-2 py-0.5 rounded-md border border-hair bg-app text-[10px] text-muted hover:text-body"
                                >
                                  {isRu ? 'Убрать из группы' : 'Remove from group'}
                                </button>
                              )}
                              {projectsState.projects.map((p) => (
                                <button
                                  key={p.id}
                                  type="button"
                                  onClick={() => handleAssignConversationProject(conv.id, p.id)}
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
                                  <span>{isRu ? 'Создать первую группу' : 'Create first group'}</span>
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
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
            {connectedSessionsPopover}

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
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-500"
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
                        className="rounded-full border border-hair bg-panel px-3 py-1 text-xs text-body transition-colors hover:border-blue-500 hover:text-primary"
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
                              ? 'bg-blue-600 text-white shadow-sm'
                              : 'bg-panel border border-hair text-body'
                          }`}
                        >
                          {isAssistant && (
                            <div className="opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity absolute -top-3 right-2 flex items-center gap-0.5 rounded-lg border border-hair bg-panel px-1 py-0.5 shadow-md">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard?.writeText(m.content || '').catch(() => {});
                                  setCopiedMsgId(m.id);
                                  setTimeout(() => setCopiedMsgId(null), 1500);
                                }}
                                className="p-1 rounded text-muted hover:text-body"
                                title={isRu ? 'Копировать' : 'Copy'}
                              >
                                {copiedMsgId === m.id ? (
                                  <Check className="h-3 w-3 text-emerald-400" />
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
                                    <Zap className="h-3 w-3 text-amber-400" />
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
                                className="inline-flex items-center gap-1.5 rounded-full border border-hair bg-panel px-3 py-1 text-xs text-body transition-all hover:border-blue-500/70 hover:bg-card active:scale-95"
                              >
                                {chip.n !== null && (
                                  <span
                                    data-step-badge
                                    aria-hidden="true"
                                    className="inline-flex items-center justify-center w-[18px] h-[18px] rounded-full text-[11px] font-semibold bg-blue-500/15 text-blue-400 border border-blue-500/30"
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
          value={draftText}
          onChange={setDraftText}
          onSubmit={() => void submitDraft()}
          placeholder={isRu ? 'Спроси о чём угодно...' : 'Ask anything...'}
          running={sending}
          onStop={() => void handleStopTurn()}
          textareaRef={composerTextareaRef}
          attachments={uploadedAttachments.map((att) => ({
            id: att.file_id,
            name: att.name,
            size: att.size,
          }))}
          onRemoveAttachment={handleRemoveUploadedAttachment}
          onAttachFiles={(files) => void handleUploadBrowserFiles(files)}
          attachActive={uploadedAttachments.length > 0 || attachOpen}
          attachDisabled={sending || uploadingFiles}
          attachTitle={t('chat.attach_file')}
          removeAttachmentTitle={t('chat.attach_remove')}
          queue={chatQueue}
          onRemoveQueued={(id) => setChatQueue((prev) => prev.filter((item) => item.id !== id))}
          onClearQueue={() => setChatQueue([])}
          voice={{
            recording,
            transcribing,
            bands: voiceBands,
            autoSend: voiceAutoSend,
            onToggleRecord: handleToggleVoiceRecord,
            onCancelRecord: handleCancelVoiceRecord,
            onToggleAutoSend: toggleVoiceAutoSend,
            recordTitle: t('chat.voice_record'),
            stopTitle: t('chat.voice_stop'),
            transcribingTitle: t('chat.voice_transcribing'),
          }}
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
          inlineActionsSlot={
            <div className="relative shrink-0" ref={composerMenuRef}>
              <button
                type="button"
                data-testid="composer-menu-trigger"
                onClick={() => setComposerMenuOpen((v) => !v)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:text-body hover:bg-card transition-colors"
                title={isRu ? 'Дополнительно' : 'More options'}
                aria-label={isRu ? 'Дополнительно' : 'More options'}
                aria-expanded={composerMenuOpen}
              >
                <MoreVertical className="h-4 w-4" />
              </button>
              {composerMenuOpen && (
                <div
                  data-testid="composer-overflow-menu"
                  className="absolute right-0 bottom-full mb-2 z-40 w-56 max-w-[calc(100vw-2rem)] rounded-xl border border-hair bg-panel shadow-2xl p-1.5 flex flex-col gap-0.5 text-xs"
                >
                  <button
                    type="button"
                    data-testid="composer-menu-telegram"
                    onClick={() => void handleOpenTelegramModal()}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-body hover:bg-card transition-colors"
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
                  <button
                    type="button"
                    onClick={() => {
                      setComposerMenuOpen(false);
                      setSessionsPopoverOpen(true);
                      void loadConnectedSessions();
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-body hover:bg-card transition-colors"
                  >
                    <Radio className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="truncate">
                      {isRu
                        ? `Подключённые сессии (${connectedSessions.length})`
                        : `Connected sessions (${connectedSessions.length})`}
                    </span>
                  </button>
                </div>
              )}
            </div>
          }
          rightOutsideSlot={
            onOpenLiveVoice ? (
              <button
                type="button"
                data-testid="composer-live-voice"
                onClick={() => {
                  mobileAudioPlayer.unlock();
                  onOpenLiveVoice();
                }}
                aria-label={isRu ? 'Живой разговор' : 'Live Voice'}
                title={isRu ? 'Живой разговор' : 'Live Voice'}
                className="shrink-0 h-12 w-12 rounded-full flex items-center justify-center bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] shadow-sm active:scale-95 transition-transform"
              >
                <AudioLines className="h-5 w-5" />
              </button>
            ) : undefined
          }
          hideSendWhenEmpty={Boolean(onOpenLiveVoice)}
          isRu={isRu}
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
