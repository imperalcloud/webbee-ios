import React, { useState, useEffect, useCallback } from 'react';
import {
  User,
  Palette,
  Terminal,
  Server,
  Bell,
  LogOut,
  CheckCircle2,
  RotateCcw,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Compass,
  Zap,
  AlertCircle,
  Cpu,
  Volume2,
  Laptop,
  HardDrive,
  Sliders,
  Globe,
  Smartphone,
  Trash2,
  Loader2,
} from 'lucide-react';
import { invokeCommand } from '../../lib/bridge';
import { api, type AuthSessionItem } from '../../lib/api';
import {
  playWebbeeNotificationSound,
  sendWebbeeOsNotification,
  unlockWebbeeNotificationAudio,
} from '../../lib/notifications';
import {
  formatIsoShort,
  formatUnixRelative,
  UiBadge,
  UiEmpty,
  useI18n,
} from '../../lib/ui-helpers';
import { ByollmTab } from '../byollm/ByollmTab';
import type {
  AgentMode,
  ByollmConfig,
  DesktopSettings,
  ModelTier,
  SystemResourcesInfo,
  ThemeMode,
  UserAccount,
  VoiceOption,
  VoiceReplyPref,
} from '../../types';

export type SettingsSection =
  | 'account'
  | 'ai'
  | 'devices'
  | 'appearance'
  | 'voice'
  | 'machine'
  | 'connection';

export interface SettingsTabProps {
  user: UserAccount | null;
  settings: DesktopSettings;
  resolvedTheme: 'dark' | 'light';
  byollm: ByollmConfig;
  setByollm: React.Dispatch<React.SetStateAction<ByollmConfig>>;
  initialSection?: SettingsSection;
  onSaveSettings: (next: DesktopSettings) => Promise<void>;
  onResetSettings: () => Promise<void>;
  onLogout: () => void;
  onOpenCloudPanel: () => void;
  onOpenWizard?: () => void;
  /** Hide desktop-only hardware/terminal sections on mobile (iOS/Android). */
  mobileCompact?: boolean;
}

interface CloudPanelSettings {
  confirmation_enabled?: boolean;
  confirmation_actions?: {
    destructive?: boolean;
    write?: boolean;
  };
  confirmation_ttl?: number;
  max_tool_rounds?: number;
  max_response_tokens?: number;
  history_ttl_days?: number;
}

interface CloudStatusSnapshot {
  ok?: boolean;
  settings?: CloudPanelSettings;
  wallet?: {
    balance_tokens?: number;
    balance?: number;
    plan?: string;
    status?: string;
  };
}

export function SettingsTab({
  user,
  settings,
  resolvedTheme,
  byollm,
  setByollm,
  initialSection,
  onSaveSettings,
  onResetSettings,
  onLogout,
  onOpenCloudPanel,
  onOpenWizard,
  mobileCompact = false,
}: SettingsTabProps) {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';

  const [section, setSection] = useState<SettingsSection>(() => {
    if (initialSection) return initialSection;
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab')?.toLowerCase();
      if (tab === 'byollm' || tab === 'ai') return 'ai';
      if (tab === 'devices' || tab === 'sessions') return 'devices';
      if (tab === 'voice') return 'voice';
      if (tab === 'appearance') return 'appearance';
      if (tab === 'machine' || tab === 'ram' || tab === 'terminal') return 'machine';
      if (tab === 'connection') return 'connection';
    }
    return 'account';
  });

  useEffect(() => {
    if (initialSection) {
      setSection(initialSection);
    }
  }, [initialSection]);
  const [draft, setDraft] = useState<DesktopSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cloudInfo, setCloudInfo] = useState<CloudStatusSnapshot | null>(null);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [cloudDraft, setCloudDraft] = useState<CloudPanelSettings>({});
  const [savingCloud, setSavingCloud] = useState(false);

  // Connected Devices (live /v1/auth/sessions)
  const [sessions, setSessions] = useState<AuthSessionItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [confirmingSessionId, setConfirmingSessionId] = useState<string | null>(null);
  const [confirmingRevokeOthers, setConfirmingRevokeOthers] = useState(false);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [sessionsFeedback, setSessionsFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  // Host Machine Resources (RAM / CPU cores / OS)
  const [sysResources, setSysResources] = useState<SystemResourcesInfo | null>(null);

  // Voice preferences
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [voicePref, setVoicePref] = useState<VoiceReplyPref>({ reply_mode: 'off', voice: '' });
  const [loadingVoice, setLoadingVoice] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const loadCloudSettings = useCallback(async () => {
    setLoadingCloud(true);
    try {
      const res = await invokeCommand<CloudStatusSnapshot>('get_cloud_user_settings');
      setCloudInfo(res);
      if (res?.settings && typeof res.settings === 'object') {
        setCloudDraft(res.settings);
      }
    } catch {
      setCloudInfo(null);
    } finally {
      setLoadingCloud(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    setSessionsError(null);
    try {
      const list = await api.listAuthSessions();
      setSessions(list);
    } catch (err) {
      setSessionsError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const loadSystemResources = useCallback(async () => {
    try {
      const info = await invokeCommand<SystemResourcesInfo>('get_system_resources');
      if (info && typeof info === 'object') {
        setSysResources(info);
      }
    } catch {
      // ignore if unavailable
    }
  }, []);

  const handleRevokeSession = useCallback(
    async (sessionId: string) => {
      setPendingSessionId(sessionId);
      setSessionsFeedback(null);
      try {
        await api.revokeAuthSession(sessionId);
        setSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
        setConfirmingSessionId(null);
        setSessionsFeedback({
          kind: 'success',
          message: isRu ? 'Сессия отозвана.' : 'Session revoked.',
        });
      } catch (err) {
        setConfirmingSessionId(null);
        setSessionsFeedback({
          kind: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setPendingSessionId(null);
      }
    },
    [isRu]
  );

  const handleRevokeOtherSessions = useCallback(async () => {
    setRevokingOthers(true);
    setSessionsFeedback(null);
    try {
      await api.revokeOtherAuthSessions();
      setSessions((prev) => prev.filter((s) => s.is_current));
      setConfirmingRevokeOthers(false);
      setSessionsFeedback({
        kind: 'success',
        message: isRu ? 'Все остальные сессии завершены.' : 'All other sessions signed out.',
      });
    } catch (err) {
      setConfirmingRevokeOthers(false);
      setSessionsFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRevokingOthers(false);
    }
  }, [isRu]);

  const handleSaveCloudPanelSettings = useCallback(async () => {
    setSavingCloud(true);
    setError(null);
    try {
      const patch: CloudPanelSettings = {
        confirmation_enabled: Boolean(cloudDraft.confirmation_enabled),
        confirmation_actions: {
          destructive: cloudDraft.confirmation_actions?.destructive ?? true,
          write: cloudDraft.confirmation_actions?.write ?? true,
        },
        max_tool_rounds:
          typeof cloudDraft.max_tool_rounds === 'number'
            ? Math.max(1, Math.min(50, cloudDraft.max_tool_rounds))
            : undefined,
        max_response_tokens:
          typeof cloudDraft.max_response_tokens === 'number'
            ? Math.max(1000, Math.min(64000, cloudDraft.max_response_tokens))
            : undefined,
        history_ttl_days:
          typeof cloudDraft.history_ttl_days === 'number'
            ? Math.max(1, Math.min(90, cloudDraft.history_ttl_days))
            : undefined,
      };
      const updated = await invokeCommand<CloudStatusSnapshot>('update_cloud_user_settings', {
        patch,
      });
      if (updated?.settings) {
        setCloudInfo((prev) => ({ ...(prev || {}), ...updated }));
        setCloudDraft(updated.settings);
      }
      setSavedToast(
        isRu ? 'Настройки панели сохранены в Imperal Cloud' : 'Cloud Panel settings synced'
      );
      setTimeout(() => setSavedToast(null), 2600);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCloud(false);
    }
  }, [cloudDraft, isRu]);

  const loadVoiceData = useCallback(async () => {
    setLoadingVoice(true);
    try {
      const [vRes, prefRes] = await Promise.allSettled([
        invokeCommand<{ voices?: VoiceOption[] } | VoiceOption[]>('voice_list_voices'),
        invokeCommand<VoiceReplyPref>('voice_get_reply_pref'),
      ]);
      if (vRes.status === 'fulfilled' && vRes.value) {
        const arr = Array.isArray(vRes.value)
          ? vRes.value
          : Array.isArray(vRes.value.voices)
            ? vRes.value.voices
            : [];
        setVoices(arr);
      }
      if (prefRes.status === 'fulfilled' && prefRes.value && typeof prefRes.value === 'object') {
        setVoicePref({
          reply_mode: prefRes.value.reply_mode || 'off',
          voice: prefRes.value.voice || '',
        });
      }
    } finally {
      setLoadingVoice(false);
    }
  }, []);

  useEffect(() => {
    loadCloudSettings();
    loadVoiceData();
    loadSessions();
    loadSystemResources();
  }, [loadCloudSettings, loadVoiceData, loadSessions, loadSystemResources]);

  const isDirty = JSON.stringify(draft) !== JSON.stringify(settings);

  const isValidGateway = (url: string): boolean => {
    try {
      const parsed = new URL(url.trim());
      if (parsed.protocol === 'https:') return true;
      if (
        parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
      ) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const handleSave = async (nextDraft: DesktopSettings = draft) => {
    setError(null);
    if (!isValidGateway(nextDraft.gateway_url)) {
      setError(
        isRu
          ? 'Сервер URL должен использовать https:// или локальный loopback (127.0.0.1 / localhost)'
          : 'Server URL must use https:// or local loopback (127.0.0.1 / localhost)'
      );
      return;
    }
    setSaving(true);
    try {
      await onSaveSettings(nextDraft);
      api.setBaseUrl(nextDraft.gateway_url.trim().replace(/\/+$/, ''));
      localStorage.setItem('imp_gateway_url', nextDraft.gateway_url.trim().replace(/\/+$/, ''));
      setSavedToast(t('settings.saved_toast'));
      setTimeout(() => setSavedToast(null), 2600);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setError(null);
    setSaving(true);
    try {
      await onResetSettings();
      setSavedToast(t('settings.reset_toast'));
      setTimeout(() => setSavedToast(null), 2600);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const patchDraft = <K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleSaveVoicePref = async (nextPref: VoiceReplyPref) => {
    setVoicePref(nextPref);
    setSavingVoice(true);
    try {
      await invokeCommand('voice_set_reply_pref', {
        reply_mode: nextPref.reply_mode,
        voice: nextPref.voice || undefined,
      });
      setSavedToast(isRu ? 'Настройки голоса обновлены' : 'Voice preferences updated');
      setTimeout(() => setSavedToast(null), 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingVoice(false);
    }
  };

  const balanceValue =
    cloudInfo?.wallet?.balance_tokens ??
    cloudInfo?.wallet?.balance ??
    user?.balance_tokens ??
    user?.balance;

  const navItems: Array<{ id: SettingsSection; label: string; desc: string; icon: React.ReactNode }> = [
    {
      id: 'account',
      label: t('settings.nav_account'),
      desc: t('settings.nav_account_desc'),
      icon: <User className="h-4 w-4" />,
    },
    {
      id: 'devices',
      label: t('settings.nav_devices'),
      desc: t('settings.nav_devices_desc'),
      icon: <Laptop className="h-4 w-4" />,
    },
    {
      id: 'ai',
      label: t('settings.nav_ai'),
      desc: t('settings.nav_ai_desc'),
      icon: <Cpu className="h-4 w-4" />,
    },
    {
      id: 'appearance',
      label: t('settings.nav_appearance'),
      desc: t('settings.nav_appearance_desc'),
      icon: <Palette className="h-4 w-4" />,
    },
    {
      id: 'voice',
      label: t('settings.nav_voice'),
      desc: t('settings.nav_voice_desc'),
      icon: <Volume2 className="h-4 w-4" />,
    },
    ...(!mobileCompact
      ? [
          {
            id: 'machine' as SettingsSection,
            label: t('settings.nav_machine'),
            desc: t('settings.nav_machine_desc'),
            icon: <Terminal className="h-4 w-4" />,
          },
        ]
      : []),
    {
      id: 'connection',
      label: t('settings.nav_connection'),
      desc: t('settings.nav_connection_desc'),
      icon: <Server className="h-4 w-4" />,
    },
  ];

  return (
    <div className="flex flex-col md:flex-row h-full w-full bg-app overflow-hidden">
      {/* Left Settings Navigation */}
      <aside className="w-full md:w-[240px] border-b md:border-b-0 md:border-r border-hair bg-panel flex flex-col shrink-0">
        <div className="px-4 py-2.5 md:py-3.5 border-b border-hair">
          <h2 className="text-sm font-semibold text-body">{t('settings.title')}</h2>
          <p className="hidden md:block text-[11px] text-muted mt-0.5">{t('settings.subtitle')}</p>
        </div>

        <nav className="p-2 flex flex-wrap md:flex-nowrap md:flex-col gap-1 md:overflow-y-auto md:flex-1">
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex items-center md:items-start gap-1.5 md:gap-2.5 px-2.5 py-1.5 md:px-3 md:py-2.5 rounded-xl text-left transition-colors shrink-0 md:shrink ${
                  active
                    ? 'bg-[var(--imp-color-primary)]/12 text-body border border-[var(--imp-color-primary)]/30'
                    : 'text-muted hover:text-body hover:bg-card/60 border border-transparent'
                }`}
              >
                <span className={`md:mt-0.5 ${active ? 'text-primary' : 'text-muted'}`}>
                  {item.icon}
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] md:text-xs font-semibold md:truncate">{item.label}</div>
                  <div className="hidden md:block text-[10px] text-muted truncate mt-0.5">{item.desc}</div>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="hidden md:flex p-3 border-t border-hair flex-col gap-2">
          <button
            type="button"
            onClick={onOpenCloudPanel}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-xs font-medium text-body transition-colors"
          >
            <ExternalLink className="h-3.5 w-3.5 text-primary" />
            <span>{t('app.open_panel_title')}</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Sticky Action Bar */}
        <div className="px-4 sm:px-6 py-3 border-b border-hair bg-panel/80 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {savedToast && (
              <span className="inline-flex items-center gap-1.5 text-xs text-body">
                <span className="status-dot status-dot-work" />
                <span className="truncate">{savedToast}</span>
              </span>
            )}
            {error && (
              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--imp-color-danger)]">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{error}</span>
              </span>
            )}
            {!savedToast && !error && (
              <span className="text-xs text-muted truncate">
                {isDirty ? t('settings.unsaved') : t('settings.synced')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleReset}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-app border border-hair hover:border-default text-xs text-muted hover:text-body transition-colors disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t('settings.reset')}</span>
            </button>
            <button
              type="button"
              onClick={() => handleSave()}
              disabled={saving || !isDirty}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-40 transition-opacity"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{saving ? t('settings.saving') : t('settings.save')}</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-3xl flex flex-col gap-5">
            {/* ACCOUNT SECTION */}
            {section === 'account' && (
              <>
                <div className="rounded-2xl border border-hair bg-panel p-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                    <div className="flex items-center gap-3.5">
                      <div className="h-12 w-12 rounded-2xl bg-[var(--imp-color-primary)]/15 border border-[var(--imp-color-primary)]/35 flex items-center justify-center text-lg font-bold text-primary">
                        {(user?.nickname || user?.email || 'W')[0].toUpperCase()}
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-body flex items-center gap-2">
                          <span>{user?.nickname || 'Imperal User'}</span>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--imp-color-primary)]/15 border border-[var(--imp-color-primary)]/30 text-primary font-mono font-semibold uppercase">
                            {cloudInfo?.wallet?.plan || user?.plan || 'pro'}
                          </span>
                        </div>
                        <div className="text-xs text-muted font-mono mt-0.5">
                          {user?.email || '-'}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={loadCloudSettings}
                      disabled={loadingCloud}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-xs text-muted hover:text-body transition-colors"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingCloud ? 'animate-spin' : ''}`} />
                      <span>{t('chat.refresh')}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-hair pt-4 text-xs">
                    <div className="p-3 rounded-xl bg-app border border-hair">
                      <span className="text-[11px] text-muted block mb-1">Imperal ID</span>
                      <code className="text-body font-mono text-[11px] break-all">
                        {user?.imperal_id || user?.user_id || '-'}
                      </code>
                    </div>
                    <div className="p-3 rounded-xl bg-app border border-hair">
                      <span className="text-[11px] text-muted block mb-1">
                        {isRu ? 'Статус подписки' : 'Plan status'}
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-medium text-body capitalize">
                        <span className="status-dot status-dot-work" />
                        <span>{cloudInfo?.wallet?.status || user?.plan_status || 'active'}</span>
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-app border border-hair">
                      <span className="text-[11px] text-muted block mb-1">{t('app.tokens_balance')}</span>
                      <span className="text-body font-mono font-semibold text-sm">
                        {typeof balanceValue === 'number'
                          ? balanceValue.toLocaleString()
                          : '-'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl border border-hair bg-panel p-5">
                  <h3 className="text-sm font-semibold text-body">
                    {isRu ? 'Единая память и авторизация экосистемы' : 'Unified Ecosystem Auth & Memory'}
                  </h3>
                  <p className="text-xs text-muted mt-1 leading-relaxed">
                    {isRu
                      ? 'Webbee Desktop использует тот же защищённый токен в OS Keychain и ~/.imperal/credentials.json, что и терминальный CLI webbee и imperal-mcp. Вся память и разговоры едины между Desktop, веб-панелью и Telegram.'
                      : 'Webbee Desktop shares the same OS Keychain token and ~/.imperal/credentials.json as webbee CLI and imperal-mcp. Memory and conversations stay unified across Desktop, Web Panel, and Telegram.'}
                  </p>
                </div>

                <div className="rounded-2xl border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/5 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-body">{t('settings.logout')}</div>
                      <p className="text-xs text-muted mt-0.5">{t('settings.logout_desc')}</p>
                    </div>
                    <button
                      type="button"
                      onClick={onLogout}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--imp-color-danger)] text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 transition-opacity shrink-0"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>{t('settings.logout')}</span>
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* CONNECTED DEVICES SECTION */}
            {section === 'devices' && (
              <div className="flex flex-col gap-4">
                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Laptop className="h-4 w-4 text-primary" />
                      <h3 className="text-sm font-semibold text-body">
                        {t('settings.nav_devices')}
                      </h3>
                    </div>
                    <p className="text-xs text-muted mt-1 leading-relaxed">
                      {isRu
                        ? 'Все активные сессии вашего аккаунта Imperal на Mac, в терминале CLI, веб-панели и мобильных устройствах. Можно мгновенно отозвать любую лишнюю сессию.'
                        : 'All active Imperal sessions across Desktop, CLI terminal, Web Panel, and mobile devices. Revoke any device immediately.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadSessions()}
                    disabled={loadingSessions}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-xs text-muted hover:text-body transition-colors shrink-0"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingSessions ? 'animate-spin' : ''}`} />
                    <span>{t('chat.refresh')}</span>
                  </button>
                </div>

                {sessionsError && (
                  <div className="rounded-xl border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/10 px-4 py-3 text-xs text-[var(--imp-color-danger)] flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{sessionsError}</span>
                  </div>
                )}

                <section
                  data-testid="sessions-panel"
                  aria-label={t('settings.nav_devices')}
                  className="rounded-2xl border border-hair bg-panel p-4 sm:p-5"
                >
                  <header className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-semibold text-body">
                          {isRu ? 'Активные сессии' : 'Active sessions'}
                        </h4>
                        <UiBadge label={String(sessions.length)} variant="default" size="sm" />
                      </div>
                      <p className="mt-0.5 text-xs text-muted">
                        {isRu
                          ? 'Отозвите устройства, которыми больше не пользуетесь.'
                          : 'Revoke devices you no longer use.'}
                      </p>
                    </div>

                    {sessions.some((s) => !s.is_current) && (
                      <div className="flex items-center gap-2">
                        {confirmingRevokeOthers ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setConfirmingRevokeOthers(false)}
                              disabled={revokingOthers}
                              className="inline-flex min-h-[36px] items-center rounded-lg border border-hair bg-app px-3 py-1.5 text-xs font-medium text-body"
                            >
                              {isRu ? 'Отмена' : 'Cancel'}
                            </button>
                            <button
                              type="button"
                              data-testid="confirm-revoke-others-btn"
                              onClick={() => void handleRevokeOtherSessions()}
                              disabled={revokingOthers}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[var(--imp-color-danger)] px-3 py-1.5 text-xs font-medium text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
                            >
                              {revokingOthers && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              <span>{isRu ? 'Точно выйти везде' : 'Confirm sign out others'}</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            data-testid="revoke-others-btn"
                            onClick={() => setConfirmingRevokeOthers(true)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-hair bg-app px-3 py-1.5 text-xs font-medium text-body hover:border-[var(--imp-color-danger)]/50 transition-colors"
                          >
                            <LogOut className="h-3.5 w-3.5 text-[var(--imp-color-danger)]" />
                            <span>{isRu ? 'Выйти везде, кроме этого' : 'Sign out other devices'}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </header>

                  {sessionsFeedback && (
                    <div className="mt-3" data-testid="sessions-feedback" role="status" aria-live="polite">
                      {sessionsFeedback.kind === 'success' ? (
                        <div className="flex items-start gap-2 rounded-xl border border-[var(--imp-color-success)]/30 bg-[var(--imp-color-success)]/10 px-3 py-2 text-xs text-body">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--imp-color-success)]" />
                          <span>{sessionsFeedback.message}</span>
                        </div>
                      ) : (
                        <div className="flex items-start gap-2 rounded-xl border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-[var(--imp-color-danger)]">
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>{sessionsFeedback.message}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-4 space-y-2.5">
                    {sessions.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-hair bg-app/50 py-2">
                        <UiEmpty
                          title={isRu ? 'Нет активных сессий' : 'No active sessions'}
                          description={
                            isRu
                              ? 'Активные устройства и CLI-сессии появятся здесь после входа.'
                              : 'Active devices and CLI sessions will appear here after sign-in.'
                          }
                        />
                      </div>
                    ) : (
                      sessions.map((session) => {
                        const isBusy = pendingSessionId === session.session_id;
                        const isConfirming = confirmingSessionId === session.session_id;
                        const hint = `${session.surface ?? ''} ${session.platform ?? ''} ${session.device_name ?? ''}`.toLowerCase();
                        const deviceIcon =
                          hint.includes('ios') ||
                          hint.includes('iphone') ||
                          hint.includes('android') ||
                          hint.includes('mobile') ? (
                            <Smartphone className="h-4 w-4" aria-hidden="true" />
                          ) : hint.includes('terminal') ||
                            hint.includes('cli') ||
                            hint.includes('ssh') ? (
                            <Terminal className="h-4 w-4" aria-hidden="true" />
                          ) : hint.includes('panel') ||
                            hint.includes('web') ||
                            hint.includes('browser') ? (
                            <Globe className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Laptop className="h-4 w-4" aria-hidden="true" />
                          );
                        const lastSeenVal = session.last_seen_at ?? session.created_at;
                        const lastSeenLabel =
                          typeof lastSeenVal === 'number' && Number.isFinite(lastSeenVal)
                            ? formatUnixRelative(
                                lastSeenVal > 1e12 ? Math.floor(lastSeenVal / 1000) : lastSeenVal,
                                locale
                              )
                            : typeof lastSeenVal === 'string' && lastSeenVal.trim()
                              ? formatIsoShort(lastSeenVal)
                              : '-';
                        const metaParts = [
                          session.platform || session.surface,
                          session.ip_address,
                          `${isRu ? 'Активность' : 'Last active'}: ${lastSeenLabel}`,
                        ].filter(Boolean);

                        return (
                          <div
                            key={session.session_id}
                            data-testid={`session-row-${session.session_id}`}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hair bg-app p-3"
                          >
                            <div className="flex min-w-0 items-start gap-3">
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-hair bg-panel text-primary">
                                {deviceIcon}
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-xs font-semibold text-body">
                                    {session.device_name ||
                                      session.surface ||
                                      (isRu ? 'Устройство Imperal' : 'Imperal device')}
                                  </span>
                                  {session.is_current && (
                                    <UiBadge
                                      label={isRu ? 'Текущая' : 'Current'}
                                      variant="success"
                                      size="sm"
                                    />
                                  )}
                                </div>
                                <div className="mt-0.5 text-[11px] text-muted">
                                  {metaParts.join(' · ')}
                                </div>
                              </div>
                            </div>

                            {!session.is_current && (
                              <div className="flex items-center gap-2 shrink-0">
                                {isConfirming ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmingSessionId(null)}
                                      disabled={isBusy}
                                      className="inline-flex min-h-[34px] items-center rounded-lg border border-hair bg-panel px-2.5 py-1 text-xs text-body"
                                    >
                                      {isRu ? 'Отмена' : 'Cancel'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRevokeSession(session.session_id)}
                                      disabled={isBusy}
                                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[var(--imp-color-danger)] px-2.5 py-1 text-xs font-medium text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
                                    >
                                      {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                      <span>{isRu ? 'Отозвать' : 'Revoke'}</span>
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmingSessionId(session.session_id)}
                                    disabled={isBusy}
                                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-hair bg-panel px-2.5 py-1 text-xs text-muted hover:text-[var(--imp-color-danger)] hover:border-[var(--imp-color-danger)]/40 transition-colors"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span>{isRu ? 'Отозвать' : 'Revoke'}</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* AI & BYOLLM SECTION */}
            {section === 'ai' && (
              <>
                <ByollmTab byollm={byollm} setByollm={setByollm} cloudOnly={mobileCompact} />

                {/* Default Agent Mode & Tier */}
                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-body">
                      {isRu ? 'Режим агента и модель по умолчанию' : 'Default Agent Mode & Model Tier'}
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(
                      [
                        {
                          id: 'default',
                          title: t('chat.mode_default'),
                          desc: t('chat.mode_default_desc'),
                          icon: <ShieldCheck className="h-4 w-4 text-primary" />,
                        },
                        {
                          id: 'plan',
                          title: t('chat.mode_plan'),
                          desc: t('chat.mode_plan_desc'),
                          icon: <Compass className="h-4 w-4 text-primary" />,
                        },
                        {
                          id: 'autopilot',
                          title: t('chat.mode_autopilot'),
                          desc: t('chat.mode_autopilot_desc'),
                          icon: <Zap className="h-4 w-4 text-primary" />,
                        },
                      ] as Array<{ id: AgentMode; title: string; desc: string; icon: React.ReactNode }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => patchDraft('default_agent_mode', m.id)}
                        className={`p-3.5 rounded-xl border text-left transition-colors ${
                          draft.default_agent_mode === m.id
                            ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10'
                            : 'border-hair bg-app hover:border-default'
                        }`}
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold text-body">
                          {m.icon}
                          <span>{m.title}</span>
                        </div>
                        <p className="text-[11px] text-muted mt-1.5 leading-relaxed">{m.desc}</p>
                      </button>
                    ))}
                  </div>

                  <select
                    value={draft.default_model_tier}
                    onChange={(e) => patchDraft('default_model_tier', e.target.value as ModelTier)}
                    className="w-full sm:w-80 bg-app border border-hair rounded-lg px-3 py-2 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                  >
                    <option value="">{isRu ? 'По умолчанию (Auto)' : 'Server Default (Auto)'}</option>
                    <option value="webbeesmart">WebbeeSmart</option>
                    <option value="supersmart">SuperSmart</option>
                    <option value="ultrasmart">UltraSmart</option>
                  </select>

                  <div className="flex flex-col gap-2.5 pt-2 border-t border-hair">
                    {(
                      [
                        {
                          key: 'marathon_mode',
                          title: isRu ? 'Marathon Mode по умолчанию' : 'Marathon Mode by default',
                          desc: isRu
                            ? 'Автономное доведение многошаговых задач до проверки'
                            : 'Autonomously drive multi-step goals to verification',
                        },
                        {
                          key: 'show_thinking',
                          title: isRu ? 'Показывать размышления (Thinking)' : 'Show thinking steps',
                          desc: isRu
                            ? 'Отображать сворачиваемые блоки хода мыслей агента'
                            : 'Display collapsible agent reasoning blocks',
                        },
                        {
                          key: 'auto_approve_reads',
                          title: isRu ? 'Авто-одобрение безопасного чтения' : 'Auto-approve safe file reads',
                          desc: isRu
                            ? 'Разрешать чтение файлов и поиск без лишних запросов'
                            : 'Allow reading project files without prompts',
                        },
                      ] as const
                    ).map((row) => (
                      <label
                        key={row.key}
                        className="flex items-center justify-between gap-4 p-3 rounded-xl bg-app border border-hair cursor-pointer"
                      >
                        <div>
                          <div className="text-xs font-semibold text-body">{row.title}</div>
                          <div className="text-[11px] text-muted mt-0.5">{row.desc}</div>
                        </div>
                        <input
                          type="checkbox"
                          checked={draft[row.key]}
                          onChange={(e) => patchDraft(row.key, e.target.checked)}
                          className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                {/* Cloud Panel Agent Settings (/v1/me/settings) */}
                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sliders className="h-4 w-4 text-primary" />
                      <div>
                        <h3 className="text-sm font-semibold text-body">
                          {isRu ? 'Облачные настройки панели Imperal' : 'Imperal Cloud Panel Settings'}
                        </h3>
                        <p className="text-[11px] text-muted">
                          {isRu
                            ? 'Синхронизируются с /v1/me/settings и действуют в Desktop, панели и Telegram'
                            : 'Synced with /v1/me/settings across Desktop, Web Panel, and Telegram'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void loadCloudSettings()}
                        disabled={loadingCloud}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-app border border-hair text-xs text-muted hover:text-body"
                      >
                        <RefreshCw className={`h-3 w-3 ${loadingCloud ? 'animate-spin' : ''}`} />
                        <span>{t('chat.refresh')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveCloudPanelSettings()}
                        disabled={savingCloud}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          {savingCloud
                            ? t('settings.saving')
                            : isRu
                              ? 'Синхронизировать в облако'
                              : 'Sync to Cloud'}
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    <label className="flex items-center justify-between gap-4 p-3 rounded-xl bg-app border border-hair cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {isRu ? 'Подтверждение опасных действий (Confirmation Gate)' : 'Require confirmation gate'}
                        </div>
                        <div className="text-[11px] text-muted mt-0.5">
                          {isRu
                            ? 'Запрашивать подтверждение перед destructive и write-операциями'
                            : 'Ask for approval before destructive or write operations'}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(cloudDraft.confirmation_enabled)}
                        onChange={(e) =>
                          setCloudDraft((prev) => ({
                            ...prev,
                            confirmation_enabled: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                      />
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-app border border-hair cursor-pointer">
                        <span className="text-xs font-medium text-body">
                          {isRu ? 'Подтверждать destructive-действия' : 'Confirm destructive actions'}
                        </span>
                        <input
                          type="checkbox"
                          checked={cloudDraft.confirmation_actions?.destructive ?? true}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              confirmation_actions: {
                                destructive: e.target.checked,
                                write: prev.confirmation_actions?.write ?? true,
                              },
                            }))
                          }
                          className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                        />
                      </label>

                      <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-app border border-hair cursor-pointer">
                        <span className="text-xs font-medium text-body">
                          {isRu ? 'Подтверждать write-действия' : 'Confirm write actions'}
                        </span>
                        <input
                          type="checkbox"
                          checked={cloudDraft.confirmation_actions?.write ?? true}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              confirmation_actions: {
                                destructive: prev.confirmation_actions?.destructive ?? true,
                                write: e.target.checked,
                              },
                            }))
                          }
                          className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                      <div className="p-3 rounded-xl bg-app border border-hair">
                        <label className="text-[11px] font-semibold text-body block mb-1">
                          {isRu ? 'Макс. раундов инструментов' : 'Max tool rounds'}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={50}
                          value={cloudDraft.max_tool_rounds ?? 15}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              max_tool_rounds: Number(e.target.value) || 15,
                            }))
                          }
                          className="w-full bg-panel border border-hair rounded-lg px-2.5 py-1.5 text-xs font-mono text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                        />
                      </div>

                      <div className="p-3 rounded-xl bg-app border border-hair">
                        <label className="text-[11px] font-semibold text-body block mb-1">
                          {isRu ? 'Макс. токенов ответа' : 'Max response tokens'}
                        </label>
                        <input
                          type="number"
                          min={1000}
                          max={64000}
                          step={1000}
                          value={cloudDraft.max_response_tokens ?? 16000}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              max_response_tokens: Number(e.target.value) || 16000,
                            }))
                          }
                          className="w-full bg-panel border border-hair rounded-lg px-2.5 py-1.5 text-xs font-mono text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                        />
                      </div>

                      <div className="p-3 rounded-xl bg-app border border-hair">
                        <label className="text-[11px] font-semibold text-body block mb-1">
                          {isRu ? 'Хранение истории (дней)' : 'History TTL (days)'}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={cloudDraft.history_ttl_days ?? 3}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              history_ttl_days: Number(e.target.value) || 3,
                            }))
                          }
                          className="w-full bg-panel border border-hair rounded-lg px-2.5 py-1.5 text-xs font-mono text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* APPEARANCE & LANGUAGE SECTION */}
            {section === 'appearance' && (
              <>
                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-body">{t('settings.theme_label')}</h3>
                    <p className="text-xs text-muted mt-0.5">
                      {t('settings.theme_active')}:{' '}
                      <strong className="text-body">
                        {resolvedTheme === 'dark' ? t('app.theme_dark') : t('app.theme_light')}
                      </strong>
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    {(
                      [
                        ['system', t('app.theme_system'), isRu ? 'Следовать ОС' : 'Follow OS theme'],
                        ['dark', t('app.theme_dark'), isRu ? 'Тёмная тема' : 'Dark UI Kit theme'],
                        ['light', t('app.theme_light'), isRu ? 'Светлая тема' : 'Light UI Kit theme'],
                      ] as Array<[ThemeMode, string, string]>
                    ).map(([id, label, desc]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => patchDraft('theme', id)}
                        className={`p-3.5 rounded-xl border text-left transition-colors ${
                          draft.theme === id
                            ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10'
                            : 'border-hair bg-app hover:border-default'
                        }`}
                      >
                        <div className="text-xs font-semibold text-body">{label}</div>
                        <div className="text-[11px] text-muted mt-1">{desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-semibold text-body block mb-1.5">
                        {t('settings.language_label')}
                      </label>
                      <select
                        value={draft.language}
                        onChange={(e) =>
                          patchDraft('language', e.target.value as DesktopSettings['language'])
                        }
                        className="w-full bg-app border border-hair rounded-lg px-3 py-2 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                      >
                        <option value="en">English</option>
                        <option value="ru">Русский</option>
                        <option value="auto">{isRu ? 'Автоматически (ОС)' : 'Auto (System)'}</option>
                      </select>
                    </div>

                    <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-app border border-hair cursor-pointer self-end">
                      <div>
                        <div className="text-xs font-semibold text-body">{t('settings.compact_sidebar')}</div>
                        <div className="text-[10px] text-muted">{t('settings.compact_sidebar_desc')}</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.compact_sidebar}
                        onChange={(e) => patchDraft('compact_sidebar', e.target.checked)}
                        className="h-4 w-4 accent-[var(--imp-color-primary)]"
                      />
                    </label>
                  </div>
                </div>

                {onOpenWizard && (
                  <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-body">
                        {isRu ? 'Модули рабочего пространства' : 'Workspace modules'}
                      </div>
                      <p className="text-xs text-muted mt-0.5">
                        {isRu
                          ? 'Выберите, какие разделы загружаются и отображаются в боковой панели.'
                          : 'Choose which sections are loaded and shown in your sidebar.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenWizard}
                      data-testid="settings-open-wizard-btn"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-xs font-medium text-body transition-colors shrink-0"
                    >
                      <Compass className="h-3.5 w-3.5 text-primary" />
                      <span>{isRu ? 'Настроить модули' : 'Configure modules'}</span>
                    </button>
                  </div>
                )}
              </>
            )}

            {/* VOICE SECTION */}
            {section === 'voice' && (
              <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-body">{t('settings.nav_voice')}</h3>
                    <p className="text-xs text-muted mt-0.5">{t('settings.nav_voice_desc')}</p>
                  </div>
                  <button
                    type="button"
                    onClick={loadVoiceData}
                    disabled={loadingVoice}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-app border border-hair text-xs text-muted hover:text-body"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingVoice ? 'animate-spin' : ''}`} />
                    <span>{t('chat.refresh')}</span>
                  </button>
                </div>

                <div>
                  <label className="text-xs font-semibold text-body block mb-2">
                    {t('settings.voice_reply_label')}
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {(
                      [
                        ['off', t('chat.voice_off')],
                        ['when_spoken', t('chat.voice_only')],
                        ['always', t('chat.voice_always')],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={savingVoice}
                        onClick={() => handleSaveVoicePref({ ...voicePref, reply_mode: mode })}
                        className={`p-3 rounded-xl border text-left text-xs font-medium transition-colors ${
                          voicePref.reply_mode === mode
                            ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10 text-body'
                            : 'border-hair bg-app text-muted hover:text-body'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-body block mb-1.5">
                    {t('settings.voice_model_label')}
                  </label>
                  <select
                    value={voicePref.voice || ''}
                    disabled={savingVoice}
                    onChange={(e) => handleSaveVoicePref({ ...voicePref, voice: e.target.value })}
                    className="w-full sm:w-80 bg-app border border-hair rounded-lg px-3 py-2 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                  >
                    <option value="">{isRu ? 'По умолчанию системы' : 'System default voice'}</option>
                    {voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label || v.id} {v.language ? `(${v.language})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* MACHINE & TERMINAL SECTION */}
            {section === 'machine' && (
              <>
                {/* RAM Limit & Host Resources */}
                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <HardDrive className="h-4 w-4 text-primary" />
                      <div>
                        <h3 className="text-sm font-semibold text-body">
                          {isRu ? 'Память (RAM) и ресурсы машины' : 'Memory (RAM) & Machine Resources'}
                        </h3>
                        <p className="text-[11px] text-muted">
                          {isRu
                            ? 'Ограничение RAM для встроенного PTY-терминала и Node-инструментов (NODE_OPTIONS / WEBBEE_MEMORY_LIMIT_MB)'
                            : 'RAM ceiling for embedded PTY shell and Node tooling (NODE_OPTIONS / WEBBEE_MEMORY_LIMIT_MB)'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadSystemResources()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-app border border-hair text-xs text-muted hover:text-body"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>{t('chat.refresh')}</span>
                    </button>
                  </div>

                  {sysResources && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="p-3 rounded-xl bg-app border border-hair">
                        <span className="text-[11px] text-muted block mb-0.5">
                          {isRu ? 'Всего RAM' : 'Total RAM'}
                        </span>
                        <span className="font-mono font-semibold text-body">
                          {sysResources.total_memory_mb > 0
                            ? `${(sysResources.total_memory_mb / 1024).toFixed(1)} GB`
                            : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-app border border-hair">
                        <span className="text-[11px] text-muted block mb-0.5">
                          {isRu ? 'Доступно RAM' : 'Available RAM'}
                        </span>
                        <span className="font-mono font-semibold text-body">
                          {sysResources.available_memory_mb > 0
                            ? `${(sysResources.available_memory_mb / 1024).toFixed(1)} GB`
                            : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-app border border-hair">
                        <span className="text-[11px] text-muted block mb-0.5">
                          {isRu ? 'CPU / Платформа' : 'CPU / Platform'}
                        </span>
                        <span className="font-mono font-semibold text-body">
                          {sysResources.cpu_cores} cores · {sysResources.os}/{sysResources.arch}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="p-3.5 rounded-xl bg-app border border-hair flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-body">
                        {isRu ? 'Лимит RAM для рабочих процессов' : 'Workspace process RAM limit'}
                      </span>
                      <span className="text-xs font-mono text-primary font-semibold">
                        {(draft.memory_limit_mb ?? 0) === 0
                          ? isRu
                            ? 'Авто (без лимита)'
                            : 'Auto (unlimited)'
                          : `${draft.memory_limit_mb} MB (${((draft.memory_limit_mb ?? 0) / 1024).toFixed(1)} GB)`}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          [0, isRu ? 'Авто' : 'Auto'],
                          [2048, '2 GB'],
                          [4096, '4 GB'],
                          [8192, '8 GB'],
                          [16384, '16 GB'],
                        ] as Array<[number, string]>
                      ).map(([mb, label]) => {
                        const active = (draft.memory_limit_mb ?? 0) === mb;
                        return (
                          <button
                            key={mb}
                            type="button"
                            onClick={() => patchDraft('memory_limit_mb', mb)}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono transition-colors ${
                              active
                                ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body font-semibold'
                                : 'border-hair bg-panel text-muted hover:text-body'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>

                    <input
                      type="range"
                      min={0}
                      max={Math.max(16384, Math.min(65536, sysResources?.total_memory_mb || 32768))}
                      step={512}
                      value={draft.memory_limit_mb ?? 0}
                      onChange={(e) => patchDraft('memory_limit_mb', Number(e.target.value))}
                      className="w-full accent-[var(--imp-color-primary)]"
                    />
                  </div>
                </div>

                {/* Terminal & Editor Preferences */}
                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-body">{t('settings.nav_machine')}</h3>
                    <p className="text-xs text-muted mt-0.5">{t('settings.nav_machine_desc')}</p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="p-3.5 rounded-xl bg-app border border-hair">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-body">
                          {isRu ? 'Шрифт редактора' : 'Editor font size'}
                        </span>
                        <span className="text-xs font-mono text-primary">{draft.editor_font_size} px</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={24}
                        value={draft.editor_font_size}
                        onChange={(e) => patchDraft('editor_font_size', Number(e.target.value))}
                        className="w-full accent-[var(--imp-color-primary)]"
                      />
                    </div>

                    <div className="p-3.5 rounded-xl bg-app border border-hair">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-body">
                          {isRu ? 'Шрифт терминала' : 'Terminal font size'}
                        </span>
                        <span className="text-xs font-mono text-primary">{draft.terminal_font_size} px</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={24}
                        value={draft.terminal_font_size}
                        onChange={(e) => patchDraft('terminal_font_size', Number(e.target.value))}
                        className="w-full accent-[var(--imp-color-primary)]"
                      />
                    </div>

                    <div className="p-3.5 rounded-xl bg-app border border-hair">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-body">
                          {isRu ? 'Буфер (Scrollback)' : 'Terminal scrollback'}
                        </span>
                        <span className="text-xs font-mono text-primary">
                          {(draft.terminal_scrollback ?? 5000).toLocaleString()}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={500}
                        max={50000}
                        step={500}
                        value={draft.terminal_scrollback ?? 5000}
                        onChange={(e) => patchDraft('terminal_scrollback', Number(e.target.value))}
                        className="w-full accent-[var(--imp-color-primary)]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-body block mb-1.5">
                      {isRu ? 'Оболочка терминала (пусто = $SHELL)' : 'Terminal shell (empty = system $SHELL)'}
                    </label>
                    <input
                      type="text"
                      value={draft.terminal_shell}
                      onChange={(e) => patchDraft('terminal_shell', e.target.value)}
                      placeholder="/bin/zsh"
                      className="w-full bg-app border border-hair rounded-lg px-3 py-2 text-xs font-mono text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-app border border-hair cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {isRu ? 'Факты ядра под ответами (/facts)' : 'Show kernel facts line (/facts)'}
                        </div>
                        <div className="text-[10px] text-muted mt-0.5">
                          {isRu
                            ? 'Как команда /facts on в терминале Webbee CLI'
                            : 'Matches /facts on in Webbee CLI terminal'}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.show_kernel_notes}
                        onChange={(e) => patchDraft('show_kernel_notes', e.target.checked)}
                        className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-app border border-hair cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {isRu ? 'Перенос длинных строк' : 'Editor word wrap'}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.editor_word_wrap}
                        onChange={(e) => patchDraft('editor_word_wrap', e.target.checked)}
                        className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-app border border-hair cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {isRu ? 'Показывать скрытые файлы' : 'Show hidden dotfiles'}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.editor_show_hidden}
                        onChange={(e) => patchDraft('editor_show_hidden', e.target.checked)}
                        className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                      />
                    </label>
                  </div>
                </div>
              </>
            )}

            {/* CONNECTION & SYNC SECTION */}
            {section === 'connection' && (
              <>
                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                  <div className="flex items-center gap-2">
                    <Server className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-semibold text-body">
                      {isRu ? 'Точки подключения Imperal Cloud' : 'Imperal Cloud Endpoints'}
                    </h3>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-body block mb-1">
                      Imperal Cloud Auth URL
                    </label>
                    <input
                      type="text"
                      value={draft.gateway_url}
                      onChange={(e) => patchDraft('gateway_url', e.target.value)}
                      placeholder="https://auth.imperal.io"
                      className="w-full bg-app border border-hair rounded-lg px-3 py-2 text-xs font-mono text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-body block mb-1">
                      Imperal Web Panel URL
                    </label>
                    <input
                      type="text"
                      value={draft.panel_url}
                      onChange={(e) => patchDraft('panel_url', e.target.value)}
                      placeholder="https://panel.imperal.io"
                      className="w-full bg-app border border-hair rounded-lg px-3 py-2 text-xs font-mono text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                    />
                  </div>
                </div>

                <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-3">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-semibold text-body">
                      {isRu ? 'Уведомления и синхронизация' : 'Notifications & Sync'}
                    </h3>
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-app border border-hair">
                    <label className="flex-1 min-w-0 cursor-pointer">
                      <div className="text-xs font-semibold text-body">
                        {isRu ? 'Системные уведомления ОС' : 'OS notifications'}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        {isRu
                          ? 'Показывать системное уведомление «Waiting for your reply», когда Webbee ответила или ждёт подтверждения'
                          : 'Show a native OS notification (e.g. "Waiting for your reply") when Webbee replies or needs approval'}
                      </div>
                    </label>
                    <input
                      type="checkbox"
                      data-testid="settings-notifications-desktop-toggle"
                      checked={draft.notifications_desktop}
                      onChange={(e) => patchDraft('notifications_desktop', e.target.checked)}
                      className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0 cursor-pointer"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-app border border-hair">
                    <label className="flex-1 min-w-0 cursor-pointer">
                      <div className="text-xs font-semibold text-body">
                        {isRu ? 'Звук оповещений Webbee' : 'Webbee notification sound'}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        {isRu
                          ? 'Проигрывать фирменный сигнал webbee-uh-oh-playful-soft.wav, когда пишет Webbee'
                          : 'Play the signature webbee-uh-oh-playful-soft.wav chime whenever Webbee messages you'}
                      </div>
                    </label>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid="settings-notifications-sound-test"
                        onClick={() => {
                          unlockWebbeeNotificationAudio();
                          void playWebbeeNotificationSound({ force: true });
                          if (draft.notifications_desktop) {
                            void sendWebbeeOsNotification(
                              'Webbee',
                              isRu ? 'Ждёт твоего ответа' : 'Waiting for your reply',
                              { force: true }
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-hair bg-panel hover:border-[var(--imp-color-primary)] text-[11px] font-medium text-body transition-colors"
                      >
                        <Volume2 className="h-3.5 w-3.5 text-primary" />
                        <span>{isRu ? 'Проверить' : 'Test'}</span>
                      </button>
                      <input
                        type="checkbox"
                        data-testid="settings-notifications-sound-toggle"
                        checked={draft.notifications_sound}
                        onChange={(e) => {
                          if (e.target.checked) {
                            unlockWebbeeNotificationAudio();
                          }
                          patchDraft('notifications_sound', e.target.checked);
                        }}
                        className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0 cursor-pointer"
                      />
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-4 p-3 rounded-xl bg-app border border-hair cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-body">
                        {isRu ? 'Синхронизация с Imperal Cloud' : 'Imperal Cloud coding-remote sync'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.coding_remote_sync}
                      onChange={(e) => patchDraft('coding_remote_sync', e.target.checked)}
                      className="h-4 w-4 accent-[var(--imp-color-primary)]"
                    />
                  </label>

                  <div className="p-3 rounded-xl bg-app border border-hair flex flex-col gap-2">
                    <div>
                      <div className="text-xs font-semibold text-body">
                        {isRu ? 'Зеркалирование сессий (/notify)' : 'Session mirroring (/notify)'}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        {isRu
                          ? 'Куда дублировать события локальной сессии для управления на ходу'
                          : 'Where to mirror active local coding turns for remote steering'}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(
                        [
                          ['off', isRu ? 'Выкл' : 'Off'],
                          ['tg', 'Telegram'],
                          ['panel', isRu ? 'Веб-панель' : 'Web Panel'],
                          ['both', isRu ? 'Оба' : 'Both'],
                        ] as Array<[NonNullable<DesktopSettings['notify_mirror']>, string]>
                      ).map(([mode, label]) => {
                        const active = (draft.notify_mirror ?? 'off') === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => patchDraft('notify_mirror', mode)}
                            className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                              active
                                ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                                : 'border-hair bg-panel text-muted hover:text-body'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
