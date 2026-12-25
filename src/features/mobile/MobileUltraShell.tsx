import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronRight,
  Cloud,
  Cpu,
  Grid2x2,
  Laptop,
  Lock,
  LogOut,
  Menu,
  Moon,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { NotificationBell } from '@imperal/ui-kit/shell';
import { isLiveConfirmation, UnifiedSecurityCenter } from '@imperal/ui-kit/work';
import { isRealLiveAgent, resolveDesktopAgentName } from '../verification/verificationApi';
import { Button, Checkbox, CountBadge, IconButton, ListRow, Switch } from '@imperal/ui-kit/controls';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { textGroup, tx } from '../../lib/i18n';
import { api, ApiRequestError } from '../../lib/api';
import { invokeCommand, isTauriEnvironment, listenEvent } from '../../lib/bridge';
import { mobileBellSource } from '../../lib/bellSource';
import { lookupDeviceCode } from '../verification/deviceLookup';
import { securitySettingsUrl } from '../../lib/panelLinks';
import { canReleaseOnThisDevice } from '../../lib/deviceRelease';
import {
  SIGN_IN_NOTIFICATION_KIND,
  shortDeviceName,
  useVerificationCenter,
  type UseVerificationCenterResult,
} from '../verification/useVerificationCenter';
import {
  WEBBEE_NOTIFICATION_CLICK_EVENT,
  type NotificationClickTarget,
} from '../../lib/notifications';
import { MobileSheet } from './MobileSheet';
import { MobileVoiceOverlay } from './MobileVoiceOverlay';
import { IncomingSharesPanel } from '../../components/IncomingSharesPanel';
import type { LiveVoiceTurnHooks } from './liveVoicePipeline';
import './mobile.css';

export type MobileSheetKind =
  | null
  | 'security'
  | 'activity'
  | 'twostep'
  | 'menu'
  | 'byollm'
  | 'apps'
  | 'settings';

interface TwoStepGateState {
  enabled: boolean;
  destructive: boolean;
  write: boolean;
  loaded: boolean;
}

const DEFAULT_TWO_STEP_STATE: TwoStepGateState = {
  enabled: true,
  destructive: true,
  write: false,
  loaded: false,
};

function parseTwoStepSettings(raw: unknown): TwoStepGateState {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const settings =
    root.settings && typeof root.settings === 'object'
      ? (root.settings as Record<string, unknown>)
      : root;
  const actions =
    settings.confirmation_actions && typeof settings.confirmation_actions === 'object'
      ? (settings.confirmation_actions as Record<string, unknown>)
      : {};
  return {
    enabled:
      typeof settings.confirmation_enabled === 'boolean' ? settings.confirmation_enabled : true,
    destructive: typeof actions.destructive === 'boolean' ? actions.destructive : true,
    write: typeof actions.write === 'boolean' ? actions.write : false,
    loaded: true,
  };
}

function formatLedgerTime(unixSec?: number): string {
  if (!unixSec || !Number.isFinite(unixSec)) return '';
  const ms = unixSec > 1e12 ? unixSec : unixSec * 1000;
  try {
    return new Intl.DateTimeFormat(undefined, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

export interface MobileUltraShellProps {
  /** Whether the user is signed in (Rust gateway attaches auth headers automatically). */
  signedIn?: boolean;
  /** Signed-in user id for device-key approval signing. */
  userId?: string | null;
  /** Bearer JWT for auth.imperal.io (browser fallback; null in zero-trust Tauri runtime). */
  token?: string | null;
  /** True when user is signed in (legacy alias for signedIn). */
  authenticated?: boolean;
  gatewayUrl?: string;
  panelUrl?: string;
  locale?: ResolvedLocale;
  resolvedTheme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onLogout?: () => void;
  /** Short badge label for the active model/BYOLLM mode (e.g. "Imperal" or "OpenRouter"). */
  activeModelLabel?: string;
  /** User display email or name shown subtly in the menu sheet. */
  userLabel?: string;
  /** Title of the currently open chat thread displayed cleanly in the single top row. */
  activeThreadTitle?: string;
  /** Distinguishes a Cloud/Local/MCP Agent session from a regular chat right in the mobile header. */
  activeThreadKind?: 'chat' | 'cloud-agent' | 'local-agent' | 'mcp-agent';
  /** Opens the Chat Threads drawer directly from the very top row. */
  onOpenThreads?: () => void;
  /** Starts a fresh conversation from the top row. */
  onNewChat?: () => void;
  /** Shares the active conversation via native iOS Share Sheet / Web Share / clipboard. */
  onShareChat?: () => void;
  /** Whether a shareable conversation is currently open. */
  canShareChat?: boolean;
  /** Current notification sound toggle state (webbee-uh-oh-playful-soft.wav). */
  notificationsSound?: boolean;
  /** Toggles the Webbee notification sound on/off directly from the mobile menu. */
  onToggleNotificationSound?: () => void;
  /** Voice turn callback for MobileVoiceOverlay (returns assistant reply text). */
  onVoiceTurn?: (transcript: string, hooks?: LiveVoiceTurnHooks) => Promise<string>;
  /** Optional controlled open state for the Live Voice overlay (triggered from composer). */
  voiceOpen?: boolean;
  onVoiceOpenChange?: (open: boolean) => void;
  /** Optional preferred TTS voice id. */
  voiceName?: string;
  /** Active conversation id synced between chat and full-duplex Live Voice WS. */
  conversationId?: string | null;
  onConversationIdChange?: (conversationId: string) => void;
  /** Optional initial sheet opened on mount (used in loopback preview). */
  initialSheet?: MobileSheetKind;
  /** Deterministic preview snapshot for Security sheet in loopback preview. */
  previewMode?: boolean;
  /** Shared canonical verification/agents state (single polling owner across shell & left sidebar). */
  verificationCenter?: UseVerificationCenterResult;
  /** Incrementing signal to open the Security Center sheet programmatically (e.g. from sidebar). */
  openSecuritySignal?: number;
  /** Deep-link callback for non-security OS/push notification taps (conversation or sidebar agent). */
  onOpenNotificationTarget?: (target: NotificationClickTarget) => void;
  /** Primary full-screen canvas — Conversations (1-to-1 with Panel & Desktop). */
  children: React.ReactNode;
  /** Renderers for compact on-demand sheets (no heavy desktop chrome). */
  renderByollm?: () => React.ReactNode;
  renderApps?: () => React.ReactNode;
  renderSettings?: () => React.ReactNode;
}

interface LedgerEntry {
  id: string;
  kind: 'confirmation' | 'sign_in' | 'device_code' | 'device_key';
  title: string;
  detail?: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'answered' | 'approved' | 'denied';
  ts: number;
}

const LEDGER_STORAGE_KEY = 'webbee_mobile_2step_ledger_v1';

function loadStoredLedger(): LedgerEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LEDGER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is LedgerEntry => Boolean(x && typeof x === 'object' && typeof x.id === 'string' && typeof x.title === 'string'))
      .slice(0, 30);
  } catch {
    return [];
  }
}

function saveStoredLedger(entries: LedgerEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LEDGER_STORAGE_KEY, JSON.stringify(entries.slice(0, 30)));
  } catch {
    // ignore storage quota errors
  }
}

const IOS_EXTRA_COPY = {
  en: {
    shareChat: 'Share chat',
    shareChatSub: 'Export or share via iOS Share Sheet',
    notifSoundOn: 'Notification sound: On',
    notifSoundOff: 'Notification sound: Off',
    notifSoundSub: 'Webbee chime when a reply arrives',
    twoStepSub: 'AI action confirmation policy',
    twoStepAboutTitle: 'Why 2-Step Confirmation exists',
    twoStepAboutBody:
      'Prevents AI agents from executing sensitive or irreversible actions without your explicit approval. Device logins & sessions live in Security Center; decision logs live in Activity Center.',
    twoStepPendingTitle: 'Waiting for your AI approval',
    twoStepPendingEmpty: 'No AI actions are waiting for approval right now.',
    twoStepOpenActivity: 'View decision logs in Activity Center',
    activityTitle: 'Activity Center',
    activitySub: 'Live agents & decision logs',
    activityAgentsTitle: 'Live Agents & Sessions',
    activityAgentsEmpty: 'No active or idle cloud agents right now.',
    activityStateWork: 'Working',
    activityStateWait: 'Waiting for answer',
    activityStateFail: 'Failed',
    activityStateIdle: 'Idle',
    ledgerTitle: 'Decisions & Activity Log',
    ledgerEmpty: 'No approvals or decisions recorded yet.',
    ledgerOpenSecurity: 'Open Security Center',
    ledgerStatusPending: 'Pending',
    ledgerStatusConfirmed: 'Approved',
    ledgerStatusRejected: 'Rejected',
    ledgerStatusAnswered: 'Answered',
    ledgerStatusDenied: 'Denied',
    badgeCloudAgent: 'Cloud Agent',
    badgeLocalAgent: 'Local Agent',
    badgeMcpAgent: 'MCP Agent',
    popupSignInTitle: 'Sign-in approval needed',
    popupGateTitle: '2-Step approval waiting',
    popupKeyTitle: 'Device key approval needed',
    popupOpenBtn: 'Review',
    popupDismissBtn: 'Dismiss',
  },
  ru: {
    shareChat: 'Поделиться чатом',
    shareChatSub: 'Отправить или сохранить через iOS Share Sheet',
    notifSoundOn: 'Звук уведомлений: Вкл',
    notifSoundOff: 'Звук уведомлений: Выкл',
    notifSoundSub: 'Фирменный сигнал, когда отвечает Webbee',
    twoStepSub: 'Подтверждение действий AI без девайсов',
    twoStepAboutTitle: 'Зачем нужен 2-Step Confirmation Gate',
    twoStepAboutBody:
      'Не даёт AI выполнять важные или необратимые действия без твоего явного подтверждения. Девайсы и входы находятся в Центре безопасности, а журнал решений и событий — в Activity Center.',
    twoStepPendingTitle: 'Ожидают твоего подтверждения AI',
    twoStepPendingEmpty: 'Сейчас нет AI-действий, ожидающих подтверждения.',
    twoStepOpenActivity: 'Открыть журнал в Activity Center',
    activityTitle: 'Activity Center',
    activitySub: 'Живые агенты и журнал решений',
    activityAgentsTitle: 'Агенты и сессии',
    activityAgentsEmpty: 'Сейчас нет подключённых облачных агентов.',
    activityStateWork: 'Работает',
    activityStateWait: 'Ждёт ответа',
    activityStateFail: 'Ошибка',
    activityStateIdle: 'Простаивает',
    ledgerTitle: 'Журнал решений и событий',
    ledgerEmpty: 'Пока нет ожидающих или завершённых решений.',
    ledgerOpenSecurity: 'Открыть Центр безопасности',
    ledgerStatusPending: 'Ожидает',
    ledgerStatusConfirmed: 'Одобрено',
    ledgerStatusRejected: 'Отклонено',
    ledgerStatusAnswered: 'Отвечено',
    ledgerStatusDenied: 'Отклонено',
    badgeCloudAgent: 'Cloud Agent',
    badgeLocalAgent: 'Local Agent',
    badgeMcpAgent: 'MCP Agent',
    popupSignInTitle: 'Запрос на вход в аккаунт',
    popupGateTitle: 'Ожидает 2-Step подтверждения',
    popupKeyTitle: 'Запрос ключа устройства',
    popupOpenBtn: 'Открыть',
    popupDismissBtn: 'Скрыть',
  },
} as const;

/**
 * Ultra-minimalist single-row mobile shell for Webbee iOS & Android.
 *
 * Canonical parity with Webbee Desktop & @imperal/ui-kit:
 * - Single top row with canonical @imperal/ui-kit/controls IconButton & NotificationBell:
 *   [Chat Threads]   [Active Thread Title]   [Bell] [Shield] [+ New Chat] [Menu ≡]
 * - Instant Security Center alert banner & auto-open on notification click.
 * - Security Center uses canonical `UnifiedSecurityCenter` from `@imperal/ui-kit/work`.
 * - Activity Center uses canonical `UnifiedSessionsHub` from `@imperal/ui-kit/work`.
 * - 2-Step Gate & Decisions Ledger sheet synced with `/v1/me/settings`.
 * - Menu sheet uses canonical `ListRow`, `CountBadge`, `Switch` from `@imperal/ui-kit/controls`.
 */
export const MobileUltraShell: React.FC<MobileUltraShellProps> = ({
  signedIn,
  userId = null,
  token = null,
  authenticated,
  gatewayUrl,
  panelUrl,
  locale = 'en',
  resolvedTheme,
  onToggleTheme,
  onOpenExternalUrl,
  onLogout,
  activeModelLabel,
  userLabel,
  activeThreadTitle,
  activeThreadKind = 'chat',
  onOpenThreads,
  onNewChat,
  onShareChat,
  canShareChat = false,
  notificationsSound = true,
  onToggleNotificationSound,
  onVoiceTurn,
  voiceOpen: controlledVoiceOpen,
  onVoiceOpenChange,
  voiceName,
  conversationId,
  onConversationIdChange,
  initialSheet = null,
  previewMode = false,
  verificationCenter,
  openSecuritySignal = 0,
  onOpenNotificationTarget,
  children,
  renderByollm,
  renderApps,
  renderSettings,
}) => {
  const c = textGroup<Record<string, string>>(locale, 'mobile.shell.');
  const extra = locale === 'ru' ? IOS_EXTRA_COPY.ru : IOS_EXTRA_COPY.en;
  const [activeSheet, setActiveSheet] = useState<MobileSheetKind>(initialSheet);
  const [bellOpen, setBellOpen] = useState(false);
  const [internalVoiceOpen, setInternalVoiceOpen] = useState(false);
  const voiceOpen = controlledVoiceOpen ?? internalVoiceOpen;
  const setVoiceOpen = onVoiceOpenChange ?? setInternalVoiceOpen;

  const [twoStep, setTwoStep] = useState<TwoStepGateState>(DEFAULT_TWO_STEP_STATE);
  const [twoStepBusy, setTwoStepBusy] = useState(false);
  const [twoStepError, setTwoStepError] = useState<string | null>(null);
  const [ledgerHistory, setLedgerHistory] = useState<LedgerEntry[]>(() => loadStoredLedger());
  const [dismissedAlertDigest, setDismissedAlertDigest] = useState<string>(() => {
    try {
      return window.sessionStorage.getItem('webbee.mobile.dismissed_security_alert') || '';
    } catch {
      return '';
    }
  });
  const lastHandledSecuritySignalRef = useRef<number>(openSecuritySignal);

  const dismissSecurityAlert = useCallback((digest: string) => {
    setDismissedAlertDigest(digest);
    try {
      window.sessionStorage.setItem('webbee.mobile.dismissed_security_alert', digest);
    } catch {
      // ignore storage errors
    }
  }, []);

  const isSignedIn = signedIn ?? authenticated ?? Boolean(token && token.trim());
  const ownVc = useVerificationCenter({
    signedIn: isSignedIn,
    userId,
    token,
    gatewayUrl,
    previewMode,
    enabled: isSignedIn && !verificationCenter,
    pollIntervalMs: 15_000,
  });
  const vc = verificationCenter ?? ownVc;
  const vcRefresh = vc.refresh;

  const pendingKeySessions = useMemo(
    () => vc.sessions.filter((s) => Boolean(s.device_key?.pending_id)),
    [vc.sessions]
  );
  const pendingKeyCount = pendingKeySessions.length;
  const signInCount = vc.signInRequests.length;
  const incomingSharesCount = vc.incomingShares.length;
  const pendingGatesCount = vc.pendingConfirmations.length;
  const securityBadge = pendingGatesCount + signInCount + pendingKeyCount + incomingSharesCount;

  const securityLevel = useMemo<'loading' | 'urgent' | 'attention' | 'ok'>(() => {
    if (
      vc.loading &&
      vc.confirmations.length === 0 &&
      vc.signInRequests.length === 0 &&
      vc.incomingShares.length === 0 &&
      vc.sessions.length === 0
    ) {
      return 'loading';
    }
    const urgentGates = vc.pendingConfirmations.filter(
      (g) => g.requires_panel_release || g.human_only || (typeof g.level === 'number' && g.level >= 3)
    ).length;
    if (pendingKeyCount + signInCount + urgentGates > 0) return 'urgent';
    if (pendingGatesCount + incomingSharesCount > 0) return 'attention';
    return 'ok';
  }, [
    vc.loading,
    vc.confirmations.length,
    vc.pendingConfirmations,
    vc.signInRequests.length,
    vc.incomingShares.length,
    vc.sessions.length,
    pendingKeyCount,
    signInCount,
    incomingSharesCount,
    pendingGatesCount,
  ]);

  const menuBadge = securityBadge;

  const loadTwoStepSettings = useCallback(async () => {
    if (previewMode || !isSignedIn) {
      setTwoStep((prev) => ({ ...prev, loaded: true }));
      return;
    }
    try {
      const raw = isTauriEnvironment()
        ? await invokeCommand<unknown>('get_cloud_user_settings', {
            gateway_url: gatewayUrl || undefined,
          })
        : await api.getMySettings();
      setTwoStep(parseTwoStepSettings(raw));
      setTwoStepError(null);
    } catch (err) {
      setTwoStep((prev) => ({ ...prev, loaded: true }));
      setTwoStepError(err instanceof Error ? err.message : String(err));
    }
  }, [gatewayUrl, isSignedIn, previewMode]);

  const updateTwoStepSettings = useCallback(
    async (next: Partial<Pick<TwoStepGateState, 'enabled' | 'destructive' | 'write'>>) => {
      if (twoStepBusy) return;
      const merged: TwoStepGateState = {
        enabled: next.enabled ?? twoStep.enabled,
        destructive: next.destructive ?? twoStep.destructive,
        write: next.write ?? twoStep.write,
        loaded: true,
      };
      setTwoStep(merged);
      setTwoStepError(null);
      if (previewMode) return;
      setTwoStepBusy(true);
      try {
        const patch = {
          confirmation_enabled: merged.enabled,
          confirmation_actions: {
            destructive: merged.destructive,
            write: merged.write,
          },
        };
        const updated = isTauriEnvironment()
          ? await invokeCommand<unknown>('update_cloud_user_settings', {
              patch,
              gateway_url: gatewayUrl || undefined,
            })
          : await api.updateMySettings(patch);
        const parsed = parseTwoStepSettings(updated);
        setTwoStep(parsed);
        window.dispatchEvent(new CustomEvent('webbee-cloud-settings-updated', { detail: parsed }));
      } catch (err) {
        const isPolicy403 =
          (err instanceof ApiRequestError && err.status === 403) ||
          (err instanceof Error && /\b403\b|enforced|policy/i.test(err.message));
        setTwoStepError(
          isPolicy403
            ? tx('desktopHeaderBar.2_step_gate_is_locked')
            : err instanceof Error
              ? err.message
              : String(err)
        );
        void loadTwoStepSettings();
      } finally {
        setTwoStepBusy(false);
      }
    },
    [
      twoStepBusy,
      twoStep.enabled,
      twoStep.destructive,
      twoStep.write,
      previewMode,
      gatewayUrl,
      loadTwoStepSettings,
    ]
  );

  useEffect(() => {
    if (!isSignedIn) return;
    void loadTwoStepSettings();
    const onExternalSync = (e: Event) => {
      const detail = (e as CustomEvent<Partial<TwoStepGateState>>).detail;
      if (detail && typeof detail.enabled === 'boolean') {
        setTwoStep((prev) => ({
          enabled: detail.enabled ?? prev.enabled,
          destructive: detail.destructive ?? prev.destructive,
          write: detail.write ?? prev.write,
          loaded: true,
        }));
      } else {
        void loadTwoStepSettings();
      }
    };
    window.addEventListener('webbee-cloud-settings-updated', onExternalSync);
    return () => window.removeEventListener('webbee-cloud-settings-updated', onExternalSync);
  }, [isSignedIn, loadTwoStepSettings]);

  const appendLedgerEntry = useCallback((entry: LedgerEntry) => {
    setLedgerHistory((prev) => {
      const next = [entry, ...prev.filter((item) => item.id !== entry.id)].slice(0, 30);
      saveStoredLedger(next);
      return next;
    });
  }, []);

  const handleDecideConfirmation = useCallback(
    async (
      confirmationId: string,
      decision: Parameters<typeof vc.decideConfirmation>[1],
      options?: Parameters<typeof vc.decideConfirmation>[2]
    ) => {
      const gate = vc.confirmations.find((g) => g.confirmation_id === confirmationId);
      const res = await vc.decideConfirmation(confirmationId, decision, options);
      if (res.ok) {
        const nextStatus: LedgerEntry['status'] =
          decision === 'approve' || decision === 'confirm' || decision === 'accept'
            ? 'confirmed'
            : decision === 'answer'
              ? 'answered'
              : 'rejected';
        appendLedgerEntry({
          id: `conf:${confirmationId}`,
          kind: 'confirmation',
          title: gate?.summary || gate?.action || confirmationId,
          detail: gate?.app_id,
          status: nextStatus,
          ts: Math.floor(Date.now() / 1000),
        });
      }
      return res;
    },
    [vc, appendLedgerEntry]
  );

  const handleApproveDeviceCode = useCallback(
    async (rawCode: string) => {
      const res = await vc.approveDeviceCode(rawCode);
      if (res.ok) {
        const codeLabel = res.user_code || rawCode;
        appendLedgerEntry({
          id: `dev:${codeLabel}:${Date.now()}`,
          kind: 'device_code',
          title: res.client_name || codeLabel,
          detail: codeLabel,
          status: 'approved',
          ts: Math.floor(Date.now() / 1000),
        });
      }
      return res;
    },
    [vc, appendLedgerEntry]
  );

  const handleDenyDeviceCode = useCallback(
    async (rawCode: string) => {
      const res = await vc.denyDeviceCode(rawCode);
      if (res.ok) {
        const codeLabel = res.user_code || rawCode;
        appendLedgerEntry({
          id: `dev:${codeLabel}:${Date.now()}`,
          kind: 'device_code',
          title: codeLabel,
          status: 'denied',
          ts: Math.floor(Date.now() / 1000),
        });
      }
      return res;
    },
    [vc, appendLedgerEntry]
  );

  const handleApproveSignInRequest = useCallback(
    async (requestId: string, userCode: string) => {
      const req = vc.signInRequests.find((r) => r.request_id === requestId);
      await vc.approveSignInRequest(requestId, userCode);
      appendLedgerEntry({
        id: `signin:${requestId}`,
        kind: 'sign_in',
        title: shortDeviceName(req?.device_name) || req?.client_kind || 'Device sign-in',
        detail: req?.ip,
        status: 'approved',
        ts: Math.floor(Date.now() / 1000),
      });
    },
    [vc, appendLedgerEntry]
  );

  const handleDenySignInRequest = useCallback(
    async (requestId: string) => {
      const req = vc.signInRequests.find((r) => r.request_id === requestId);
      await vc.denySignInRequest(requestId);
      appendLedgerEntry({
        id: `signin:${requestId}`,
        kind: 'sign_in',
        title: shortDeviceName(req?.device_name) || req?.client_kind || 'Device sign-in',
        detail: req?.ip,
        status: 'denied',
        ts: Math.floor(Date.now() / 1000),
      });
    },
    [vc, appendLedgerEntry]
  );

  const handleDenyPendingDeviceKey = useCallback(
    async (pendingId: string) => {
      const sess = pendingKeySessions.find((s) => s.device_key?.pending_id === pendingId);
      await vc.denyPendingDeviceKey(pendingId);
      appendLedgerEntry({
        id: `key:${pendingId}`,
        kind: 'device_key',
        title: sess?.device_key?.device_name || sess?.device_name || pendingId,
        status: 'denied',
        ts: Math.floor(Date.now() / 1000),
      });
    },
    [vc, pendingKeySessions, appendLedgerEntry]
  );

  const [confirmingRevokeAll, setConfirmingRevokeAll] = useState(false);
  const [revokeAllError, setRevokeAllError] = useState<string | null>(null);

  const handleGlobalRevokeAll = useCallback(async () => {
    setRevokeAllError(null);
    const res = await vc.revokeAllSessions();
    if (!res.ok) {
      setConfirmingRevokeAll(false);
      setRevokeAllError(res.error || (locale === 'ru' ? 'Не удалось отозвать сессии' : 'Failed to revoke all sessions'));
      return;
    }
    setConfirmingRevokeAll(false);
    setActiveSheet(null);
    onLogout?.();
  }, [vc, locale, onLogout]);

  // Programmatic trigger to open Security Center (e.g. explicit tap on a waiting-agent alert)
  // Guard with lastHandledSecuritySignalRef and stable vcRefresh so periodic vc polls never re-open the sheet.
  useEffect(() => {
    if (openSecuritySignal > lastHandledSecuritySignalRef.current) {
      lastHandledSecuritySignalRef.current = openSecuritySignal;
      setBellOpen(false);
      setActiveSheet('security');
      void vcRefresh();
    }
  }, [openSecuritySignal, vcRefresh]);

  // Open Security Center or deep-link target immediately when tapping an OS/push notification
  useEffect(() => {
    const openForTarget = (target: NotificationClickTarget | null | undefined) => {
      if (!target) return;
      if (
        target.kind === SIGN_IN_NOTIFICATION_KIND ||
        target.kind === 'confirmation' ||
        target.kind === 'device_key_pending' ||
        target.kind === 'incoming_share' ||
        target.request_id ||
        target.confirmation_id
      ) {
        setBellOpen(false);
        setActiveSheet('security');
        void vcRefresh();
        return;
      }
      if (target.conversation_id || target.agent_id || target.session_id) {
        setBellOpen(false);
        setActiveSheet(null);
        onOpenNotificationTarget?.(target);
      }
    };

    const onWindowClick = (e: Event) => {
      openForTarget((e as CustomEvent<NotificationClickTarget>).detail);
    };
    window.addEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, onWindowClick);

    let offNative: (() => void) | null = null;
    let disposed = false;
    if (isTauriEnvironment()) {
      void invokeCommand<NotificationClickTarget | null>('consume_pending_notification_click')
        .then((pending) => {
          if (!disposed && pending) openForTarget(pending);
        })
        .catch(() => {});
      void listenEvent<NotificationClickTarget>('webbee-notification-clicked', (payload) => {
        if (!disposed) openForTarget(payload);
      }).then((fn) => {
        if (disposed) fn();
        else offNative = fn;
      });
    }

    return () => {
      disposed = true;
      window.removeEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, onWindowClick);
      offNative?.();
    };
  }, [vcRefresh, onOpenNotificationTarget]);

  // Never auto-open the full Security Center modal sheet unprompted: the header badge + compact dismissible
  // alert banner notify the user without stealing focus from the active chat.
  const activeSecurityAlert = useMemo(() => {
    if (vc.signInRequests.length > 0) {
      const req = vc.signInRequests[0];
      const name = shortDeviceName(req.device_name);
      return {
        digest: `signin:${vc.signInRequests.map((r) => r.request_id).join(',')}`,
        tone: 'danger' as const,
        title: extra.popupSignInTitle,
        subtitle: name
          ? req.ip
            ? `${name} · ${req.ip}`
            : name
          : req.ip || tx('unifiedSecurityCenter.sign_in_request_unnamed'),
      };
    }
    if (vc.incomingShares.length > 0) {
      const share = vc.incomingShares[0];
      const from = share.granted_by_label || share.granted_by || tx('securityShares.someone');
      const label = share.resource_label || share.resource_id;
      return {
        digest: `share:${vc.incomingShares.map((s) => s.id).join(',')}`,
        tone: 'warning' as const,
        title: tx('securityShares.heading'),
        subtitle: `${from} · ${label}`,
      };
    }
    if (pendingKeySessions.length > 0) {
      const s = pendingKeySessions[0];
      return {
        digest: `key:${pendingKeySessions.map((k) => k.device_key?.pending_id).join(',')}`,
        tone: 'danger' as const,
        title: extra.popupKeyTitle,
        subtitle: s.device_key?.device_name || s.device_name || s.platform || 'Device',
      };
    }
    if (vc.pendingConfirmations.length > 0) {
      const g = vc.pendingConfirmations[0];
      const urgent =
        g.requires_panel_release || g.human_only || (typeof g.level === 'number' && g.level >= 3);
      return {
        digest: `gate:${vc.pendingConfirmations.map((x) => x.confirmation_id).join(',')}`,
        tone: urgent ? ('danger' as const) : ('warning' as const),
        title: extra.popupGateTitle,
        subtitle: g.summary || g.action,
      };
    }
    return null;
  }, [vc.signInRequests, vc.incomingShares, vc.pendingConfirmations, pendingKeySessions, extra]);

  const combinedLedgerRows = useMemo<LedgerEntry[]>(() => {
    const liveIds = new Set<string>();
    const liveRows: LedgerEntry[] = [];

    for (const r of vc.signInRequests) {
      const id = `signin:${r.request_id}`;
      liveIds.add(id);
      const parsedTs = r.created_at ? Math.floor(Date.parse(r.created_at) / 1000) : 0;
      liveRows.push({
        id,
        kind: 'sign_in',
        title: shortDeviceName(r.device_name) || r.client_kind || 'Device sign-in',
        detail: r.ip,
        status: 'pending',
        ts: Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : Math.floor(Date.now() / 1000),
      });
    }

    for (const s of pendingKeySessions) {
      const pid = s.device_key?.pending_id;
      if (!pid) continue;
      const id = `key:${pid}`;
      liveIds.add(id);
      liveRows.push({
        id,
        kind: 'device_key',
        title: s.device_key?.device_name || s.device_name || pid,
        detail: s.platform,
        status: 'pending',
        ts: Math.floor(Date.now() / 1000),
      });
    }

    for (const g of vc.confirmations) {
      const id = `conf:${g.confirmation_id}`;
      liveIds.add(id);
      const isPending = isLiveConfirmation(g);
      const createdNum =
        typeof g.created_at === 'number'
          ? g.created_at
          : typeof g.created_at === 'string'
            ? Math.floor(Date.parse(g.created_at) / 1000)
            : 0;
      const status: LedgerEntry['status'] = isPending
        ? 'pending'
        : g.status === 'answered'
          ? 'answered'
          : g.status === 'cancelled' || g.status === 'rejected'
            ? 'rejected'
            : 'confirmed';
      liveRows.push({
        id,
        kind: 'confirmation',
        title: g.summary || g.action || g.confirmation_id,
        detail: g.app_id,
        status,
        ts: Number.isFinite(createdNum) && createdNum > 0 ? createdNum : Math.floor(Date.now() / 1000),
      });
    }

    const pastRows = ledgerHistory.filter((item) => !liveIds.has(item.id));
    return [...liveRows, ...pastRows].slice(0, 30);
  }, [vc.signInRequests, vc.confirmations, pendingKeySessions, ledgerHistory]);

  const securityIconColorClass =
    securityLevel === 'urgent'
      ? 'text-danger'
      : securityLevel === 'attention'
        ? 'text-warning'
        : securityLevel === 'ok'
          ? 'text-success'
          : 'text-muted';

  const securityBadgeClass =
    securityLevel === 'attention'
      ? 'imp-mobile-header-badge imp-mobile-header-badge--warning'
      : 'imp-mobile-header-badge imp-mobile-header-badge--danger';

  return (
    <div className="imp-mobile-shell" data-testid="mobile-ultra-shell">
      {/* Ultra-minimal single top row: Threads | Thread Title | Bell + Security + New Chat + Menu */}
      <header className="imp-mobile-header">
        <div className="imp-mobile-header-inner">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {onOpenThreads && (
              <IconButton
                size="lg"
                onClick={onOpenThreads}
                label={c.threads}
                data-testid="mobile-header-threads-btn"
                className="shrink-0"
                icon={<PanelLeftOpen className="h-4.5 w-4.5" />}
              />
            )}

            <div className="flex min-w-0 items-center gap-1.5">
              <span
                data-testid="mobile-header-title"
                className="truncate text-[15px] font-semibold tracking-tight text-body"
              >
                {(activeThreadTitle || '').trim() || c.defaultTitle}
              </span>
              {activeThreadKind !== 'chat' && (
                <span
                  data-testid="mobile-header-thread-kind"
                  className={`imp-mobile-status-pill shrink-0 inline-flex items-center gap-1 ${
                    activeThreadKind === 'cloud-agent'
                      ? 'imp-mobile-status-pill--primary'
                      : 'imp-mobile-status-pill--muted'
                  }`}
                >
                  {activeThreadKind === 'cloud-agent' ? (
                    <Cloud className="h-2.5 w-2.5 shrink-0" />
                  ) : activeThreadKind === 'mcp-agent' ? (
                    <Cpu className="h-2.5 w-2.5 shrink-0" />
                  ) : (
                    <Laptop className="h-2.5 w-2.5 shrink-0" />
                  )}
                  <span>
                    {activeThreadKind === 'cloud-agent'
                      ? extra.badgeCloudAgent
                      : activeThreadKind === 'mcp-agent'
                        ? extra.badgeMcpAgent
                        : extra.badgeLocalAgent}
                  </span>
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <div className="imp-mobile-header-bell" data-testid="mobile-header-bell-wrap">
              <NotificationBell
                source={mobileBellSource}
                soundOn={notificationsSound}
                onToggleSound={() => {
                  onToggleNotificationSound?.();
                }}
                open={bellOpen}
                onOpenChange={(next) => {
                  setBellOpen(next);
                  if (next) setActiveSheet(null);
                }}
              />
            </div>

            <IconButton
              size="lg"
              onClick={() => {
                setBellOpen(false);
                setActiveSheet('security');
                void vc.refresh();
              }}
              label={c.security}
              data-testid="mobile-header-security-btn"
              className={`relative ${securityIconColorClass}`}
              icon={
                <>
                  <ShieldCheck className="h-4.5 w-4.5" />
                  {securityBadge > 0 && (
                    <span data-testid="mobile-header-security-badge" className={securityBadgeClass}>
                      {securityBadge > 99 ? '99+' : securityBadge}
                    </span>
                  )}
                </>
              }
            />

            {onNewChat && (
              <IconButton
                size="lg"
                onClick={() => {
                  setBellOpen(false);
                  onNewChat();
                }}
                label={c.newChat}
                data-testid="mobile-header-new-chat-btn"
                icon={<Plus className="h-4.5 w-4.5" />}
              />
            )}

            <IconButton
              size="lg"
              onClick={() => {
                setBellOpen(false);
                setActiveSheet('menu');
              }}
              label={c.menu}
              data-testid="mobile-header-menu-btn"
              className="relative"
              icon={
                <>
                  <Menu className="h-4.5 w-4.5" />
                  {menuBadge > 0 && (
                    <span
                      data-testid="mobile-menu-badge"
                      className={securityBadgeClass}
                    >
                      {menuBadge > 99 ? '99+' : menuBadge}
                    </span>
                  )}
                </>
              }
            />
          </div>
        </div>
      </header>

      {/* Instant In-App Security Center Alert Popup when an approval / sign-in request awaits */}
      {activeSecurityAlert &&
        dismissedAlertDigest !== activeSecurityAlert.digest &&
        activeSheet !== 'security' && (
          <div
            role="status"
            data-testid="mobile-security-popup"
            className={`imp-mobile-security-popup ${
              activeSecurityAlert.tone === 'warning' ? 'imp-mobile-security-popup--warning' : ''
            }`}
          >
            <button
              type="button"
              onClick={() => {
                setBellOpen(false);
                setActiveSheet('security');
                void vc.refresh();
              }}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
            >
              <span className="imp-mobile-security-popup-icon">
                <ShieldAlert className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-body">
                  {activeSecurityAlert.title}
                </span>
                <span className="block truncate text-2xs text-muted">
                  {activeSecurityAlert.subtitle}
                </span>
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant={activeSecurityAlert.tone === 'warning' ? 'secondary' : 'danger'}
                size="xs"
                data-testid="mobile-security-popup-open"
                onClick={() => {
                  setBellOpen(false);
                  setActiveSheet('security');
                  void vc.refresh();
                }}
              >
                {extra.popupOpenBtn}
              </Button>
              <IconButton
                size="lg"
                label={extra.popupDismissBtn}
                data-testid="mobile-security-popup-dismiss"
                onClick={() => dismissSecurityAlert(activeSecurityAlert.digest)}
                icon={<X className="h-3.5 w-3.5" />}
              />
            </div>
          </div>
        )}

      {/* Primary full-bleed Conversations canvas (no second sub-bar row on mobile) */}
      <main className="imp-mobile-main imp-mobile-main--chat">{children}</main>

      {/* Security Center Sheet (Canonical UnifiedSecurityCenter from @imperal/ui-kit/work) */}
      <MobileSheet
        open={activeSheet === 'security'}
        title={c.security}
        subtitle={c.securitySub}
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-security"
        headerAction={
          <IconButton
            size="lg"
            onClick={() => void vc.refresh()}
            disabled={vc.refreshing}
            label={c.refresh}
            icon={<RefreshCw className={`h-4 w-4 ${vc.refreshing ? 'animate-spin' : ''}`} />}
          />
        }
      >
        <div className="p-3">
          {vc.incomingShares.length > 0 && (
            <IncomingSharesPanel
              shares={vc.incomingShares}
              busyShareId={vc.pendingShareId}
              compact
              onAccept={vc.acceptIncomingShare}
              onDecline={vc.declineIncomingShare}
            />
          )}
          <UnifiedSecurityCenter
            onLookupDeviceCode={lookupDeviceCode}
            canReleaseHere={canReleaseOnThisDevice()}
            confirmations={vc.confirmations}
            sessions={vc.sessions}
            locale={locale}
            variant="sheet"
            panelUrl={panelUrl}
            pendingGateId={vc.pendingGateId}
            pendingSessionId={vc.pendingSessionId}
            revokingOthers={vc.revokingOthers}
            approvingDevice={vc.approvingDevice}
            denyingDevice={vc.denyingDevice}
            refreshing={vc.refreshing}
            errors={vc.snapshot.errors}
            onRefresh={vc.refresh}
            onDecideConfirmation={handleDecideConfirmation}
            onApproveDeviceCode={handleApproveDeviceCode}
            onDenyDeviceCode={handleDenyDeviceCode}
            onRevokeSession={vc.revokeSession}
            onRevokeOtherSessions={vc.revokeOtherSessions}
            onOpenExternalUrl={onOpenExternalUrl}
            onApproveDeviceKey={vc.approvePendingDeviceKey}
            onDenyDeviceKey={handleDenyPendingDeviceKey}
            approveDeviceKeyHref={securitySettingsUrl(panelUrl)}
            signInRequests={vc.signInRequests}
            onApproveSignInRequest={handleApproveSignInRequest}
            onDenySignInRequest={handleDenySignInRequest}
          />

          <div
            data-testid="security-center-revoke-all-card"
            className="mt-3 notice notice-danger p-3.5 flex flex-col gap-2.5"
          >
            <div>
              <div className="text-xs font-semibold text-body">
                {locale === 'ru'
                  ? 'Экстренный выход со всех устройств'
                  : 'Revoke all sessions everywhere'}
              </div>
              <p className="text-2xs text-muted mt-0.5 leading-relaxed">
                {locale === 'ru'
                  ? 'Завершает все активные сессии (включая это устройство) и очищает ключи согласно настройкам Zero-Trust.'
                  : 'Signs out every active session (including this device) and clears keys per your Zero-Trust settings.'}
              </p>
            </div>
            {revokeAllError && (
              <div className="text-2xs text-danger">{revokeAllError}</div>
            )}
            <div className="flex items-center justify-end gap-2">
              {confirmingRevokeAll ? (
                <>
                  <Button
                    size="xs"
                    disabled={vc.revokingAll}
                    onClick={() => setConfirmingRevokeAll(false)}
                  >
                    {locale === 'ru' ? 'Отмена' : 'Cancel'}
                  </Button>
                  <Button
                    variant="danger"
                    size="xs"
                    data-testid="security-confirm-revoke-all-btn"
                    disabled={vc.revokingAll}
                    onClick={() => void handleGlobalRevokeAll()}
                  >
                    {locale === 'ru' ? 'Подтвердить сброс' : 'Confirm revoke all'}
                  </Button>
                </>
              ) : (
                <Button
                  variant="danger"
                  size="xs"
                  data-testid="security-revoke-all-btn"
                  onClick={() => setConfirmingRevokeAll(true)}
                  leading={<LogOut className="h-3.5 w-3.5" />}
                >
                  {locale === 'ru' ? 'Отозвать все сессии' : 'Revoke all sessions'}
                </Button>
              )}
            </div>
          </div>
        </div>
      </MobileSheet>

      {/* 2-Step Confirmation Gate Sheet (STRICTLY AI action policy & pending AI approvals — zero devices, zero logs) */}
      <MobileSheet
        open={activeSheet === 'twostep'}
        title={tx('desktopHeaderBar.2_step_confirmation_gate')}
        subtitle={
          twoStep.enabled
            ? tx('desktopHeaderBar.webbee_asks_your_approval_before')
            : tx('desktopHeaderBar.auto_mode_webbee_executes_without')
        }
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-twostep"
        headerAction={
          <IconButton
            size="lg"
            onClick={() => {
              void loadTwoStepSettings();
              void vc.refresh();
            }}
            disabled={twoStepBusy || vc.refreshing}
            label={c.refresh}
            icon={
              <RefreshCw
                className={`h-4 w-4 ${twoStepBusy || vc.refreshing ? 'animate-spin' : ''}`}
              />
            }
          />
        }
      >
        <div className="space-y-3 p-3">
          <div className="imp-mobile-twostep-card space-y-2.5">
            <div className="flex items-center gap-2.5">
              <div
                className={`imp-mobile-twostep-icon ${
                  twoStep.enabled ? 'imp-mobile-twostep-icon--on' : 'imp-mobile-twostep-icon--off'
                }`}
              >
                {twoStep.enabled ? <Lock className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-body">
                  {twoStep.enabled
                    ? tx('desktopHeaderBar.2_step_confirmation_gate_on')
                    : tx('desktopHeaderBar.2_step_confirmation_gate_off')}
                </div>
                <div className="text-xs text-muted">
                  {tx('desktopHeaderBar.synced_across_imperal_cloud')}
                </div>
              </div>
            </div>

            <div className="imp-mobile-twostep-toggle-bar">
              <Button
                variant={twoStep.enabled ? 'primary' : 'ghost'}
                fullWidth
                data-testid="mobile-twostep-on-btn"
                aria-pressed={twoStep.enabled}
                disabled={twoStepBusy}
                onClick={() => void updateTwoStepSettings({ enabled: true })}
                leading={<Lock className="h-3.5 w-3.5 shrink-0" />}
              >
                {tx('desktopHeaderBar.2_step_on')}
              </Button>
              <Button
                variant={!twoStep.enabled ? 'secondary' : 'ghost'}
                fullWidth
                data-testid="mobile-twostep-off-btn"
                aria-pressed={!twoStep.enabled}
                disabled={twoStepBusy}
                onClick={() => void updateTwoStepSettings({ enabled: false })}
                leading={<Zap className="h-3.5 w-3.5 shrink-0" />}
                className={!twoStep.enabled ? 'text-warning' : ''}
              >
                {tx('desktopHeaderBar.auto_mode')}
              </Button>
            </div>

            <label
              className={`imp-mobile-twostep-check-row ${
                !twoStep.enabled ? 'imp-mobile-twostep-check-row--disabled' : ''
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-body">
                  {tx('desktopHeaderBar.destructive_actions')}
                </div>
                <div className="text-2xs text-muted">
                  {tx('desktopHeaderBar.deletes_purges_irreversible_actions')}
                </div>
              </div>
              <Checkbox
                data-testid="mobile-twostep-destructive-toggle"
                disabled={twoStepBusy || !twoStep.enabled}
                checked={twoStep.destructive}
                onChange={(e) => void updateTwoStepSettings({ destructive: e.target.checked })}
                className="h-4 w-4 shrink-0"
              />
            </label>

            <label
              className={`imp-mobile-twostep-check-row ${
                !twoStep.enabled ? 'imp-mobile-twostep-check-row--disabled' : ''
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-body">
                  {tx('desktopHeaderBar.write_state_changes')}
                </div>
                <div className="text-2xs text-muted">
                  {tx('desktopHeaderBar.sending_messages_edits_updates')}
                </div>
              </div>
              <Checkbox
                data-testid="mobile-twostep-write-toggle"
                disabled={twoStepBusy || !twoStep.enabled}
                checked={twoStep.write}
                onChange={(e) => void updateTwoStepSettings({ write: e.target.checked })}
                className="h-4 w-4 shrink-0"
              />
            </label>

            {twoStepError && (
              <div className="notice notice-danger text-xs text-danger" role="alert">
                {twoStepError}
              </div>
            )}
          </div>

          <div className="imp-mobile-twostep-card space-y-1.5">
            <div className="text-xs font-semibold text-body">{extra.twoStepAboutTitle}</div>
            <p className="text-xs leading-relaxed text-muted">{extra.twoStepAboutBody}</p>
          </div>

          {/* Pending AI action approvals ONLY (never devices / sign-ins) */}
          <div className="space-y-2" data-testid="mobile-twostep-pending-ai">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                {extra.twoStepPendingTitle}
              </span>
              {pendingGatesCount > 0 && (
                <CountBadge count={pendingGatesCount} tone="warning" />
              )}
            </div>

            {vc.pendingConfirmations.length === 0 ? (
              <div className="imp-mobile-twostep-card text-xs text-muted">
                {extra.twoStepPendingEmpty}
              </div>
            ) : (
              <div className="space-y-1.5">
                {vc.pendingConfirmations.map((g) => (
                  <div key={g.confirmation_id} className="imp-mobile-ledger-row">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-body">
                        {g.summary || g.action || g.confirmation_id}
                      </div>
                      <div className="truncate text-2xs text-muted">
                        {[g.app_id, formatLedgerTime(typeof g.created_at === 'number' ? g.created_at : undefined)]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => setActiveSheet('security')}
                    >
                      {extra.popupOpenBtn}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <Button
            variant="ghost"
            fullWidth
            data-testid="mobile-twostep-open-activity"
            onClick={() => {
              setActiveSheet('activity');
              void vc.refresh();
            }}
            leading={<Activity className="h-3.5 w-3.5 shrink-0" />}
          >
            {extra.twoStepOpenActivity}
          </Button>
        </div>
      </MobileSheet>

      {/* Activity Center Sheet (Live Agents + Decisions & Activity Log moved from 2-Step Gate) */}
      <MobileSheet
        open={activeSheet === 'activity'}
        title={extra.activityTitle}
        subtitle={extra.activitySub}
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-activity"
        headerAction={
          <IconButton
            size="lg"
            onClick={() => void vc.refresh()}
            disabled={vc.refreshing}
            label={c.refresh}
            icon={<RefreshCw className={`h-4 w-4 ${vc.refreshing ? 'animate-spin' : ''}`} />}
          />
        }
      >
        <div className="space-y-4 p-3">
          {/* Live Agents & Cloud Sessions */}
          <div className="space-y-2" data-testid="mobile-activity-agents">
            {(() => {
              const agents = vc.agents.filter((a) => isRealLiveAgent(a));
              return (
                <>
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                      {extra.activityAgentsTitle}
                    </span>
                    {agents.length > 0 && (
                      <CountBadge count={agents.length} tone="primary" />
                    )}
                  </div>

                  {agents.length === 0 ? (
                    <div className="imp-mobile-twostep-card text-xs text-muted">
                      {extra.activityAgentsEmpty}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {agents.map((ag) => {
                        const name = resolveDesktopAgentName(ag);
                        const isCloudExplicit =
                          ag.locality === 'cloud' || ag.is_local_device === false;
                        const isLocal =
                          !isCloudExplicit &&
                          Boolean(
                            ag.is_local_device ||
                              ag.locality === 'local' ||
                              ag.category === 'desktop' ||
                              ag.category === 'terminal'
                          );
                        const isMcp = ag.category === 'mcp' || (ag.surface || '').toLowerCase().includes('mcp');
                        const statePillClass =
                          ag.state === 'fail'
                            ? 'imp-mobile-status-pill imp-mobile-status-pill--danger'
                            : ag.state === 'wait'
                              ? 'imp-mobile-status-pill imp-mobile-status-pill--warning'
                              : ag.state === 'work'
                                ? 'imp-mobile-status-pill imp-mobile-status-pill--primary'
                                : 'imp-mobile-status-pill imp-mobile-status-pill--muted';
                        const stateLabel =
                          ag.state === 'fail'
                            ? extra.activityStateFail
                            : ag.state === 'wait'
                              ? extra.activityStateWait
                              : ag.state === 'work'
                                ? extra.activityStateWork
                                : extra.activityStateIdle;
                        const kindLabel = isMcp
                          ? extra.badgeMcpAgent
                          : isLocal
                            ? extra.badgeLocalAgent
                            : extra.badgeCloudAgent;
                        return (
                          <button
                            key={ag.id}
                            type="button"
                            data-testid={`activity-agent-row-${ag.id}`}
                            className="imp-mobile-ledger-row w-full text-left"
                            onClick={() => {
                              setActiveSheet(null);
                              onOpenNotificationTarget?.({ kind: 'agent', agent_id: ag.id });
                            }}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {isMcp ? (
                                  <Cpu className="h-3.5 w-3.5 shrink-0 text-muted" />
                                ) : isLocal ? (
                                  <Laptop className="h-3.5 w-3.5 shrink-0 text-muted" />
                                ) : (
                                  <Cloud className="h-3.5 w-3.5 shrink-0 text-primary" />
                                )}
                                <span className="truncate text-xs font-medium text-body">{name}</span>
                              </div>
                              <div className="mt-0.5 truncate text-2xs text-muted">
                                {[kindLabel, ag.location_label || ag.device, ag.need || ag.summary || ag.task]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            </div>
                            <span className={statePillClass}>{stateLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          {/* Decisions & Activity Log */}
          <div className="space-y-2" data-testid="mobile-activity-ledger">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                {extra.ledgerTitle}
              </span>
              {securityBadge > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  data-testid="mobile-ledger-open-security"
                  onClick={() => setActiveSheet('security')}
                >
                  {extra.ledgerOpenSecurity} ({securityBadge})
                </Button>
              )}
            </div>

            {combinedLedgerRows.length === 0 ? (
              <div className="imp-mobile-twostep-card text-xs text-muted">
                {extra.ledgerEmpty}
              </div>
            ) : (
              <div className="space-y-1.5" data-testid="mobile-activity-ledger-list">
                {combinedLedgerRows.map((row) => {
                  const pillClass =
                    row.status === 'pending'
                      ? 'imp-mobile-status-pill imp-mobile-status-pill--warning'
                      : row.status === 'confirmed' || row.status === 'approved'
                        ? 'imp-mobile-status-pill imp-mobile-status-pill--success'
                        : row.status === 'answered'
                          ? 'imp-mobile-status-pill imp-mobile-status-pill--primary'
                          : 'imp-mobile-status-pill imp-mobile-status-pill--danger';
                  const pillLabel =
                    row.status === 'pending'
                      ? extra.ledgerStatusPending
                      : row.status === 'confirmed' || row.status === 'approved'
                        ? extra.ledgerStatusConfirmed
                        : row.status === 'answered'
                          ? extra.ledgerStatusAnswered
                          : row.status === 'denied'
                            ? extra.ledgerStatusDenied
                            : extra.ledgerStatusRejected;
                  const timeStr = formatLedgerTime(row.ts);
                  return (
                    <div key={row.id} className="imp-mobile-ledger-row">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-body">{row.title}</div>
                        <div className="truncate text-2xs text-muted">
                          {[row.detail, timeStr].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <span className={pillClass}>{pillLabel}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </MobileSheet>

      {/* Draggable Bottom Menu Sheet (all secondary actions consolidated here) */}
      <MobileSheet
        open={activeSheet === 'menu'}
        title={c.menu}
        subtitle={userLabel || c.menuSub}
        height="auto"
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-menu"
      >
        <div className="space-y-1.5 p-3">
          <ListRow
            onClick={() => setActiveSheet('security')}
            data-testid="mobile-menu-security"
            leading={
              <span
                className={`imp-mobile-menu-icon relative ${
                  securityLevel === 'urgent'
                    ? 'imp-mobile-menu-icon--danger'
                    : securityLevel === 'attention'
                      ? 'imp-mobile-menu-icon--warning'
                      : securityLevel === 'ok'
                        ? 'imp-mobile-menu-icon--success'
                        : ''
                }`}
              >
                <ShieldCheck className={`h-4 w-4 ${securityIconColorClass}`} />
              </span>
            }
            title={c.security}
            description={c.securitySub}
            meta={
              <CountBadge
                count={securityBadge}
                tone={securityLevel === 'attention' ? 'warning' : 'danger'}
                data-testid="mobile-security-badge"
              />
            }
            actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
          />

          <ListRow
            onClick={() => {
              setActiveSheet('activity');
              void vc.refresh();
            }}
            data-testid="mobile-menu-activity"
            leading={
              <span className="imp-mobile-menu-icon">
                <Activity className="h-4 w-4 text-primary" />
              </span>
            }
            title={extra.activityTitle}
            description={extra.activitySub}
            meta={
              combinedLedgerRows.length > 0 ? (
                <CountBadge
                  count={combinedLedgerRows.length}
                  tone={securityBadge > 0 ? 'warning' : 'primary'}
                  data-testid="mobile-activity-badge"
                />
              ) : undefined
            }
            actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
          />

          <ListRow
            onClick={() => {
              setActiveSheet('twostep');
              void loadTwoStepSettings();
            }}
            data-testid="mobile-menu-twostep"
            leading={
              <span
                className={`imp-mobile-menu-icon ${
                  twoStep.enabled ? '' : 'imp-mobile-menu-icon--warning'
                }`}
              >
                {twoStep.enabled ? (
                  <Lock className="h-4 w-4 text-primary" />
                ) : (
                  <Zap className="h-4 w-4 text-warning" />
                )}
              </span>
            }
            title={tx('desktopHeaderBar.2_step_confirmation_gate')}
            description={`${
              twoStep.enabled
                ? tx('desktopHeaderBar.asks_first')
                : tx('desktopHeaderBar.no_asking')
            } · ${extra.twoStepSub}`}
            meta={
              pendingGatesCount > 0 ? (
                <CountBadge
                  count={pendingGatesCount}
                  tone="warning"
                  data-testid="mobile-twostep-badge"
                />
              ) : undefined
            }
            actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
          />

          {renderByollm && (
            <ListRow
              onClick={() => setActiveSheet('byollm')}
              data-testid="mobile-menu-byollm"
              leading={
                <span className="imp-mobile-menu-icon">
                  <Cpu className="h-4 w-4 text-primary" />
                </span>
              }
              title={c.byollm}
              description={activeModelLabel ? `${activeModelLabel} · ${c.byollmSub}` : c.byollmSub}
              actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
            />
          )}

          {renderApps && (
            <ListRow
              onClick={() => setActiveSheet('apps')}
              data-testid="mobile-menu-apps"
              leading={
                <span className="imp-mobile-menu-icon">
                  <Grid2x2 className="h-4 w-4 text-primary" />
                </span>
              }
              title={c.apps}
              description={c.appsSub}
              actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
            />
          )}

          {renderSettings && (
            <ListRow
              onClick={() => setActiveSheet('settings')}
              data-testid="mobile-menu-settings"
              leading={
                <span className="imp-mobile-menu-icon">
                  <Settings className="h-4 w-4 text-body" />
                </span>
              }
              title={c.settings}
              description={c.settingsSub}
              actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
            />
          )}

          <div className="my-2 border-t divide-hairline" />

          {onShareChat && canShareChat && (
            <ListRow
              onClick={() => {
                setActiveSheet(null);
                onShareChat();
              }}
              data-testid="mobile-menu-share-chat"
              leading={
                <span className="imp-mobile-menu-icon">
                  <Share2 className="h-4 w-4 text-primary" />
                </span>
              }
              title={extra.shareChat}
              description={extra.shareChatSub}
            />
          )}

          {onToggleNotificationSound && (
            <ListRow
              onClick={onToggleNotificationSound}
              data-testid="mobile-menu-notification-sound"
              leading={
                <span className="imp-mobile-menu-icon">
                  {notificationsSound ? (
                    <Volume2 className="h-4 w-4 text-primary" />
                  ) : (
                    <VolumeX className="h-4 w-4 text-muted" />
                  )}
                </span>
              }
              title={notificationsSound ? extra.notifSoundOn : extra.notifSoundOff}
              description={extra.notifSoundSub}
              actions={
                <span onClick={(e) => e.stopPropagation()}>
                  <Switch
                    checked={notificationsSound}
                    onCheckedChange={() => onToggleNotificationSound()}
                    aria-label={notificationsSound ? extra.notifSoundOn : extra.notifSoundOff}
                  />
                </span>
              }
            />
          )}

          <ListRow
            onClick={onToggleTheme}
            data-testid="mobile-menu-theme"
            leading={
              <span className="imp-mobile-menu-icon">
                {resolvedTheme === 'dark' ? (
                  <Sun className="h-4 w-4 text-primary" />
                ) : (
                  <Moon className="h-4 w-4 text-primary" />
                )}
              </span>
            }
            title={resolvedTheme === 'dark' ? c.themeLight : c.themeDark}
          />

          {onLogout && (
            <ListRow
              onClick={() => {
                setActiveSheet(null);
                onLogout();
              }}
              data-testid="mobile-menu-logout"
              className="text-danger"
              leading={
                <span className="imp-mobile-menu-icon">
                  <LogOut className="h-4 w-4 text-danger" />
                </span>
              }
              title={<span className="text-danger">{c.signOut}</span>}
            />
          )}
        </div>
      </MobileSheet>

      {/* Account-wide BYOLLM Sheet */}
      {renderByollm && (
        <MobileSheet
          open={activeSheet === 'byollm'}
          title={c.byollm}
          subtitle={c.byollmSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-byollm"
        >
          <div className="p-3">{renderByollm()}</div>
        </MobileSheet>
      )}

      {/* Apps Sheet */}
      {renderApps && (
        <MobileSheet
          open={activeSheet === 'apps'}
          title={c.apps}
          subtitle={c.appsSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-apps"
        >
          <div className="p-2">{renderApps()}</div>
        </MobileSheet>
      )}

      {/* Settings Sheet */}
      {renderSettings && (
        <MobileSheet
          open={activeSheet === 'settings'}
          title={c.settings}
          subtitle={c.settingsSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-settings"
        >
          <div className="p-2">{renderSettings()}</div>
        </MobileSheet>
      )}

      {/* Live Voice Overlay */}
      {onVoiceTurn && (
        <MobileVoiceOverlay
          open={voiceOpen}
          locale={locale}
          voiceId={voiceName}
          conversationId={conversationId}
          onConversationIdChange={onConversationIdChange}
          onClose={() => setVoiceOpen(false)}
          onSendVoiceMessage={onVoiceTurn}
        />
      )}
    </div>
  );
};
