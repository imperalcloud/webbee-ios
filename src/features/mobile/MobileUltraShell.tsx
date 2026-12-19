import React, { useMemo, useState } from 'react';
import {
  Activity,
  ChevronRight,
  Cpu,
  Grid2x2,
  LogOut,
  Menu,
  Moon,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Share2,
  ShieldCheck,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { VerificationCenterView } from '../verification/VerificationCenterView';
import { useVerificationCenter } from '../verification/useVerificationCenter';
import { MobileSheet } from './MobileSheet';
import { MobileVoiceOverlay } from './MobileVoiceOverlay';
import type { LiveVoiceTurnHooks } from './liveVoicePipeline';
import './mobile.css';

export type MobileSheetKind =
  | null
  | 'security'
  | 'activity'
  | 'menu'
  | 'byollm'
  | 'apps'
  | 'settings';

export interface MobileUltraShellProps {
  /** Bearer JWT for auth.imperal.io (used for single shared Verification Center controller). */
  token: string | null;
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
  /** Primary full-screen canvas — Conversations (1-to-1 with Panel). */
  children: React.ReactNode;
  /** Renderers for compact on-demand sheets (no heavy desktop chrome). */
  renderByollm?: () => React.ReactNode;
  renderApps?: () => React.ReactNode;
  renderSettings?: () => React.ReactNode;
}

const COPY = {
  en: {
    threads: 'Chat threads',
    newChat: 'New chat',
    shareChat: 'Share chat',
    shareChatSub: 'Export or share via iOS Share Sheet',
    notifSoundOn: 'Notification sound: On',
    notifSoundOff: 'Notification sound: Off',
    notifSoundSub: 'Webbee chime when a reply arrives',
    defaultTitle: 'Webbee',
    security: 'Security Center',
    securitySub: 'Approvals, device codes & active sessions',
    activity: 'Activity Center',
    activitySub: 'Live agents & orchestra rooms',
    voice: 'Live Voice',
    menu: 'Menu',
    menuSub: 'Security, models, apps & settings',
    byollm: 'Models & BYOLLM',
    byollmSub: 'Imperal AI or your own provider',
    apps: 'Apps & Extensions',
    appsSub: 'Connected tools and workspace extensions',
    settings: 'Settings',
    settingsSub: 'Language, voice & account',
    themeLight: 'Light appearance',
    themeDark: 'Dark appearance',
    signOut: 'Sign out',
    refresh: 'Refresh',
    back: 'Menu',
  },
  ru: {
    threads: 'Чаты',
    newChat: 'Новый чат',
    shareChat: 'Поделиться чатом',
    shareChatSub: 'Отправить или сохранить через iOS Share Sheet',
    notifSoundOn: 'Звук уведомлений: Вкл',
    notifSoundOff: 'Звук уведомлений: Выкл',
    notifSoundSub: 'Фирменный сигнал, когда отвечает Webbee',
    defaultTitle: 'Webbee',
    security: 'Центр безопасности',
    securitySub: 'Подтверждения, коды устройств и сессии',
    activity: 'Активность',
    activitySub: 'Живые агенты и комнаты оркестра',
    voice: 'Голосовой режим',
    menu: 'Меню',
    menuSub: 'Безопасность, модели, приложения и настройки',
    byollm: 'Модели и BYOLLM',
    byollmSub: 'Imperal AI или свой провайдер',
    apps: 'Приложения',
    appsSub: 'Установленные расширения и инструменты',
    settings: 'Настройки',
    settingsSub: 'Язык, голос и профиль',
    themeLight: 'Светлая тема',
    themeDark: 'Тёмная тема',
    signOut: 'Выйти',
    refresh: 'Обновить',
    back: 'Меню',
  },
} as const;

/**
 * Ultra-minimalist single-row mobile shell for Webbee iOS & Android.
 *
 * Design principles:
 * - Zero second header row: single slim top bar with only genuinely functional controls:
 *   [Chat Threads]   [Active Thread Title]   [+ New Chat] [Menu ≡]
 * - Everything secondary (Security Center, Activity Center, Models/BYOLLM, Apps, Settings,
 *   Theme, Sign out) lives inside the draggable bottom Menu sheet.
 * - Single shared `useVerificationCenter` controller prevents duplicate gateway polling.
 */
export const MobileUltraShell: React.FC<MobileUltraShellProps> = ({
  token,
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
  children,
  renderByollm,
  renderApps,
  renderSettings,
}) => {
  const c = locale === 'ru' ? COPY.ru : COPY.en;
  const [activeSheet, setActiveSheet] = useState<MobileSheetKind>(null);
  const [internalVoiceOpen, setInternalVoiceOpen] = useState(false);
  const voiceOpen = controlledVoiceOpen ?? internalVoiceOpen;
  const setVoiceOpen = onVoiceOpenChange ?? setInternalVoiceOpen;

  const vc = useVerificationCenter({
    token,
    gatewayUrl,
    enabled: Boolean(token),
    pollIntervalMs: 15_000,
  });

  const securityBadge = vc.pendingConfirmations.length;
  const activityBadge = useMemo(
    () => vc.agents.filter((a) => a.state === 'wait' || a.state === 'work').length,
    [vc.agents]
  );
  const menuBadge = securityBadge;

  return (
    <div className="imp-mobile-shell" data-testid="mobile-ultra-shell">
      {/* Ultra-minimal single top row: Threads | Thread Title | New Chat + Menu */}
      <header className="imp-mobile-header">
        <div className="imp-mobile-header-inner">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {onOpenThreads && (
              <button
                type="button"
                onClick={onOpenThreads}
                aria-label={c.threads}
                title={c.threads}
                data-testid="mobile-header-threads-btn"
                className="imp-mobile-icon-btn shrink-0"
              >
                <PanelLeftOpen className="h-[18px] w-[18px]" />
              </button>
            )}

            <span
              data-testid="mobile-header-title"
              className="truncate text-[15px] font-semibold tracking-tight text-[var(--imp-color-text)]"
            >
              {(activeThreadTitle || '').trim() || c.defaultTitle}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {onShareChat && canShareChat && (
              <button
                type="button"
                onClick={onShareChat}
                aria-label={c.shareChat}
                title={c.shareChat}
                data-testid="mobile-header-share-btn"
                className="imp-mobile-icon-btn"
              >
                <Share2 className="h-[17px] w-[17px]" />
              </button>
            )}

            {onNewChat && (
              <button
                type="button"
                onClick={onNewChat}
                aria-label={c.newChat}
                title={c.newChat}
                data-testid="mobile-header-new-chat-btn"
                className="imp-mobile-icon-btn"
              >
                <Plus className="h-[18px] w-[18px]" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveSheet('menu')}
              aria-label={c.menu}
              title={c.menu}
              data-testid="mobile-header-menu-btn"
              className="imp-mobile-icon-btn relative"
            >
              <Menu className="h-[18px] w-[18px]" />
              {menuBadge > 0 && (
                <span
                  data-testid="mobile-menu-badge"
                  className="imp-mobile-header-badge imp-mobile-header-badge--danger"
                >
                  {menuBadge > 99 ? '99+' : menuBadge}
                </span>
              )}
              {menuBadge === 0 && activityBadge > 0 && (
                <span
                  data-testid="mobile-menu-activity-dot"
                  className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[var(--imp-color-primary)]"
                />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Primary full-bleed Conversations canvas (no second sub-bar row on mobile) */}
      <main className="imp-mobile-main imp-mobile-main--chat">{children}</main>

      {/* Security Center Sheet */}
      <MobileSheet
        open={activeSheet === 'security'}
        title={c.security}
        subtitle={c.securitySub}
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-security"
        headerAction={
          <button
            type="button"
            onClick={() => void vc.refresh()}
            disabled={vc.refreshing}
            aria-label={c.refresh}
            className="imp-mobile-icon-btn"
          >
            <RefreshCw className={`h-4 w-4 ${vc.refreshing ? 'animate-spin' : ''}`} />
          </button>
        }
      >
        <VerificationCenterView
          token={token}
          gatewayUrl={gatewayUrl}
          panelUrl={panelUrl}
          language={locale}
          compact
          hideHeader
          controller={vc}
          sections={['approvals', 'device', 'sessions']}
          initialSection="all"
          onOpenExternalUrl={onOpenExternalUrl}
        />
      </MobileSheet>

      {/* Activity Center Sheet */}
      <MobileSheet
        open={activeSheet === 'activity'}
        title={c.activity}
        subtitle={c.activitySub}
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-activity"
        headerAction={
          <button
            type="button"
            onClick={() => void vc.refresh()}
            disabled={vc.refreshing}
            aria-label={c.refresh}
            className="imp-mobile-icon-btn"
          >
            <RefreshCw className={`h-4 w-4 ${vc.refreshing ? 'animate-spin' : ''}`} />
          </button>
        }
      >
        <VerificationCenterView
          token={token}
          gatewayUrl={gatewayUrl}
          panelUrl={panelUrl}
          language={locale}
          compact
          hideHeader
          controller={vc}
          sections={['agents']}
          initialSection="agents"
          onOpenExternalUrl={onOpenExternalUrl}
        />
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
          <button
            type="button"
            onClick={() => setActiveSheet('security')}
            data-testid="mobile-menu-security"
            className="imp-mobile-menu-row"
          >
            <span className="imp-mobile-menu-icon relative">
              <ShieldCheck className="h-4 w-4 text-[var(--imp-color-primary)]" />
            </span>
            <span className="min-w-0 flex-1 text-left">
              <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                {c.security}
              </span>
              <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                {c.securitySub}
              </span>
            </span>
            {securityBadge > 0 && (
              <span
                data-testid="mobile-security-badge"
                className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-[var(--imp-color-danger)] px-1.5 py-0.5 text-[10px] font-bold text-white"
              >
                {securityBadge > 99 ? '99+' : securityBadge}
              </span>
            )}
            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
          </button>

          <button
            type="button"
            onClick={() => setActiveSheet('activity')}
            data-testid="mobile-menu-activity"
            className="imp-mobile-menu-row"
          >
            <span className="imp-mobile-menu-icon">
              <Activity className="h-4 w-4 text-[var(--imp-color-primary)]" />
            </span>
            <span className="min-w-0 flex-1 text-left">
              <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                {c.activity}
              </span>
              <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                {c.activitySub}
              </span>
            </span>
            {activityBadge > 0 && (
              <span
                data-testid="mobile-activity-badge"
                className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-[var(--imp-color-primary)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--imp-color-text-on-primary)]"
              >
                {activityBadge > 99 ? '99+' : activityBadge}
              </span>
            )}
            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
          </button>

          {renderByollm && (
            <button
              type="button"
              onClick={() => setActiveSheet('byollm')}
              data-testid="mobile-menu-byollm"
              className="imp-mobile-menu-row"
            >
              <span className="imp-mobile-menu-icon">
                <Cpu className="h-4 w-4 text-[var(--imp-color-primary)]" />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                  {c.byollm}
                </span>
                <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                  {activeModelLabel ? `${activeModelLabel} · ${c.byollmSub}` : c.byollmSub}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
            </button>
          )}

          {renderApps && (
            <button
              type="button"
              onClick={() => setActiveSheet('apps')}
              data-testid="mobile-menu-apps"
              className="imp-mobile-menu-row"
            >
              <span className="imp-mobile-menu-icon">
                <Grid2x2 className="h-4 w-4 text-[var(--imp-color-primary)]" />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                  {c.apps}
                </span>
                <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                  {c.appsSub}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
            </button>
          )}

          {renderSettings && (
            <button
              type="button"
              onClick={() => setActiveSheet('settings')}
              data-testid="mobile-menu-settings"
              className="imp-mobile-menu-row"
            >
              <span className="imp-mobile-menu-icon">
                <Settings className="h-4 w-4 text-[var(--imp-color-text)]" />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                  {c.settings}
                </span>
                <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                  {c.settingsSub}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
            </button>
          )}

          <div className="my-2 border-t border-[var(--imp-color-border-subtle)]" />

          {onShareChat && canShareChat && (
            <button
              type="button"
              onClick={() => {
                setActiveSheet(null);
                onShareChat();
              }}
              data-testid="mobile-menu-share-chat"
              className="imp-mobile-menu-row"
            >
              <span className="imp-mobile-menu-icon">
                <Share2 className="h-4 w-4 text-[var(--imp-color-primary)]" />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                  {c.shareChat}
                </span>
                <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                  {c.shareChatSub}
                </span>
              </span>
            </button>
          )}

          {onToggleNotificationSound && (
            <button
              type="button"
              onClick={onToggleNotificationSound}
              data-testid="mobile-menu-notification-sound"
              className="imp-mobile-menu-row"
            >
              <span className="imp-mobile-menu-icon">
                {notificationsSound ? (
                  <Volume2 className="h-4 w-4 text-[var(--imp-color-primary)]" />
                ) : (
                  <VolumeX className="h-4 w-4 text-[var(--imp-color-text-muted)]" />
                )}
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                  {notificationsSound ? c.notifSoundOn : c.notifSoundOff}
                </span>
                <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                  {c.notifSoundSub}
                </span>
              </span>
              <span
                className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${
                  notificationsSound
                    ? 'bg-[var(--imp-color-primary)] justify-end'
                    : 'bg-[var(--imp-color-border-strong,var(--imp-color-border-subtle))] justify-start'
                }`}
              >
                <span className="h-4 w-4 rounded-full bg-white shadow-xs" />
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            data-testid="mobile-menu-theme"
            className="imp-mobile-menu-row"
          >
            <span className="imp-mobile-menu-icon">
              {resolvedTheme === 'dark' ? (
                <Sun className="h-4 w-4 text-[var(--imp-color-primary)]" />
              ) : (
                <Moon className="h-4 w-4 text-[var(--imp-color-primary)]" />
              )}
            </span>
            <span className="min-w-0 flex-1 text-left text-[13px] font-medium text-[var(--imp-color-text)]">
              {resolvedTheme === 'dark' ? c.themeLight : c.themeDark}
            </span>
          </button>

          {onLogout && (
            <button
              type="button"
              onClick={() => {
                setActiveSheet(null);
                onLogout();
              }}
              data-testid="mobile-menu-logout"
              className="imp-mobile-menu-row text-[var(--imp-color-danger)]"
            >
              <span className="imp-mobile-menu-icon">
                <LogOut className="h-4 w-4 text-[var(--imp-color-danger)]" />
              </span>
              <span className="min-w-0 flex-1 text-left text-[13px] font-medium">
                {c.signOut}
              </span>
            </button>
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
