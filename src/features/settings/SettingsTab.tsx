import { saveAccountVoice, type VoiceReplyMode } from '../../lib/voicePrefs';
import { PAGE_BAR_H } from '@imperal/ui-kit/shell';
import React, { useState, useEffect, useCallback } from 'react';
import { LOCALES, tx } from '../../lib/i18n';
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
  Sliders,
  Globe,
  Smartphone,
  Trash2,
  Loader2,
} from 'lucide-react';
import { invokeCommand } from '../../lib/bridge';
import { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL, isValidGatewayUrl } from '../../lib/imperalConfig';
import {
  api,
  DEFAULT_SECURITY_SETTINGS,
  type AuthSessionItem,
  type SecuritySettings,
} from '../../lib/api';
import {
  notifyWebbeeAttention,
  playWebbeeNotificationSound,
} from '../../lib/notifications';
import {
  formatIsoShort,
  formatUnixRelative,
  UiBadge,
  UiEmpty,
  useI18n,
} from '../../lib/ui-helpers';
import { ByollmTab } from '../byollm/ByollmTab';
import { AccountSharingCard } from '../../components/AccountSharingCard';
import {
  VOICE_SPEED_OPTIONS,
  VOICE_SPEED_STORAGE_KEY,
  formatVoiceSpeed,
  loadSavedVoiceSpeed,
  mobileAudioPlayer,
  normalizeVoiceSpeed,
  type VoicePlaybackSpeed,
} from '../mobile/mobileVoice';
import type { DesktopSettings } from '../../types';
import type { AgentMode, ModelTier, ThemeMode, UserAccount, VoiceOption, VoiceReplyPref } from '@imperal/ui-kit/work';
import { Button, Checkbox, Input, ListRow, SegmentedControl, Select } from '@imperal/ui-kit/controls';

export type SettingsSection =
  | 'account'
  | 'ai'
  | 'devices'
  | 'appearance'
  | 'voice'
  | 'connection';

export interface SettingsTabProps {
  user: UserAccount | null;
  settings: DesktopSettings;
  resolvedTheme: 'dark' | 'light';
  initialSection?: SettingsSection;
  onSaveSettings: (next: DesktopSettings) => Promise<void>;
  onResetSettings: () => Promise<void>;
  onLogout: () => void;
  onOpenCloudPanel: () => void;
  onOpenWizard?: () => void;
  /** Hide desktop-only hardware/terminal sections on mobile (iOS/Android). */
  mobileCompact?: boolean;
  /** True while iOS Low Power Mode is active (auto-disables heavy visual effects). */
  iosLowPowerMode?: boolean;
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
  initialSection,
  onSaveSettings,
  onResetSettings,
  onLogout,
  onOpenCloudPanel,
  onOpenWizard,
  mobileCompact = false,
  iosLowPowerMode = false,
}: SettingsTabProps) {
  const { t, locale } = useI18n();

  const [section, setSection] = useState<SettingsSection>(() => {
    if (initialSection) return initialSection;
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab')?.toLowerCase();
      if (tab === 'byollm' || tab === 'ai') return 'ai';
      if (tab === 'devices' || tab === 'sessions') return 'devices';
      if (tab === 'voice') return 'voice';
      if (tab === 'appearance') return 'appearance';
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
  const [confirmingRevokeAll, setConfirmingRevokeAll] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);
  const [sessionsFeedback, setSessionsFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  // Zero-Trust Security Policy (GET/PATCH /v1/me/settings -> security.*)
  const [securitySettings, setSecuritySettings] = useState<SecuritySettings>(
    DEFAULT_SECURITY_SETTINGS
  );
  const [loadingSecurity, setLoadingSecurity] = useState(false);
  const [savingSecurityKey, setSavingSecurityKey] = useState<keyof SecuritySettings | null>(null);
  const [securityFeedback, setSecurityFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  // Voice preferences
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [voicePref, setVoicePref] = useState<VoiceReplyPref>({ reply_mode: 'off', voice: '' });
  const [voiceSpeed, setVoiceSpeed] = useState<VoicePlaybackSpeed>(() => loadSavedVoiceSpeed());
  const [loadingVoice, setLoadingVoice] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSpeedChanged = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      setVoiceSpeed(normalizeVoiceSpeed(detail ?? loadSavedVoiceSpeed()));
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === VOICE_SPEED_STORAGE_KEY) {
        setVoiceSpeed(loadSavedVoiceSpeed());
      }
    };
    window.addEventListener('webbee-voice-speed-changed', onSpeedChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('webbee-voice-speed-changed', onSpeedChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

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

  const loadSecuritySettings = useCallback(async () => {
    setLoadingSecurity(true);
    try {
      const sec = await api.getSecuritySettings();
      setSecuritySettings(sec);
    } catch {
      // Keep canonical defaults if endpoint unavailable
    } finally {
      setLoadingSecurity(false);
    }
  }, []);

  const handleToggleSecuritySetting = useCallback(
    async (key: keyof SecuritySettings, nextVal: boolean) => {
      const prev = securitySettings;
      setSecuritySettings({ ...prev, [key]: nextVal });
      setSavingSecurityKey(key);
      setSecurityFeedback(null);
      try {
        const updated = await api.updateSecuritySettings({ [key]: nextVal });
        setSecuritySettings(updated);
        setSecurityFeedback({
          kind: 'success',
          message:
            locale === 'ru'
              ? 'Настройки Zero-Trust синхронизированы'
              : 'Zero-Trust security policy synced',
        });
      } catch (err) {
        setSecuritySettings(prev);
        setSecurityFeedback({
          kind: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setSavingSecurityKey(null);
      }
    },
    [securitySettings, locale]
  );

  const handleRevokeAllSessions = useCallback(async () => {
    setRevokingAll(true);
    setSessionsFeedback(null);
    try {
      await api.revokeAllAuthSessions();
      setConfirmingRevokeAll(false);
      onLogout();
    } catch (err) {
      setConfirmingRevokeAll(false);
      setSessionsFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRevokingAll(false);
    }
  }, [onLogout]);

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
          message: tx('settingsTab.session_revoked'),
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
    [locale]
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
        message: tx('settingsTab.all_other_sessions_signed_out'),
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
  }, [locale]);

  const handleSaveCloudPanelSettings = useCallback(async () => {
    setSavingCloud(true);
    setError(null);
    try {
      const patch: CloudPanelSettings = {
        confirmation_enabled: Boolean(cloudDraft.confirmation_enabled),
        confirmation_actions: {
          destructive: cloudDraft.confirmation_actions?.destructive ?? true,
          write: cloudDraft.confirmation_actions?.write ?? false,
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
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('webbee-cloud-settings-updated', {
              detail: {
                enabled: Boolean(updated.settings.confirmation_enabled),
                destructive: updated.settings.confirmation_actions?.destructive ?? true,
                write: updated.settings.confirmation_actions?.write ?? false,
              },
            })
          );
        }
      }
      setSavedToast(
        tx('settingsTab.cloud_panel_settings_synced')
      );
      setTimeout(() => setSavedToast(null), 2600);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCloud(false);
    }
  }, [cloudDraft, locale]);

  const loadVoiceData = useCallback(async () => {
    setLoadingVoice(true);
    try {
      const [vRes, prefRes] = await Promise.allSettled([
        invokeCommand<{ voices?: VoiceOption[] } | VoiceOption[]>('voice_list_voices'),
        invokeCommand<VoiceReplyPref & { voice_reply_mode?: string }>('voice_get_reply_pref'),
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
        const rawMode = String(
          prefRes.value.voice_reply_mode || prefRes.value.reply_mode || 'off'
        ).toLowerCase();
        let resolvedMode: VoiceReplyPref['reply_mode'] = 'off';
        if (rawMode === 'when_spoken' || rawMode === 'always') {
          resolvedMode = rawMode;
        } else if (rawMode === 'on') {
          const savedLocal =
            typeof window !== 'undefined'
              ? window.localStorage.getItem('webbee_voice_reply_mode_pref')
              : null;
          resolvedMode = savedLocal === 'always' ? 'always' : 'when_spoken';
        }
        setVoicePref({
          reply_mode: resolvedMode,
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
    loadSecuritySettings();
  }, [loadCloudSettings, loadVoiceData, loadSessions, loadSecuritySettings]);

  const isDirty = JSON.stringify(draft) !== JSON.stringify(settings);

  const handleSave = async (nextDraft: DesktopSettings = draft) => {
    setError(null);
    if (!isValidGatewayUrl(nextDraft.gateway_url)) {
      setError(
        tx('settingsTab.server_url_must_use_https')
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
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem('webbee_voice_reply_mode_pref', nextPref.reply_mode);
        window.dispatchEvent(
          new CustomEvent('webbee-voice-reply-pref-changed', { detail: nextPref })
        );
      } catch {
        // ignore storage errors
      }
    }
    setSavingVoice(true);
    try {
      // the account holds the mode for every device (off | always | when_spoken), the old door too
      await saveAccountVoice({ reply_mode: nextPref.reply_mode as VoiceReplyMode, voice: nextPref.voice || undefined });
      setSavedToast(tx('settingsTab.voice_preferences_updated'));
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
    {
      id: 'connection',
      label: t('settings.nav_connection'),
      desc: t('settings.nav_connection_desc'),
      icon: <Server className="h-4 w-4" />,
    },
  ];

  return (
    <div className="flex flex-col md:flex-row h-full w-full pane-app overflow-hidden">
      {/* Left Settings Navigation */}
      {/* the one layout of every screen (components/SidebarSection): same sidebar width, top, rows and page bar */}
      <aside className="w-full md:w-72 border-b md:border-b-0 md:border-r divide-hairline pane-panel flex flex-col shrink-0">
        {!mobileCompact && (
          <div className={`${PAGE_BAR_H} px-4 border-b divide-hairline flex flex-col justify-center shrink-0`}>
            <h2 className="text-sm font-semibold text-body">{t('settings.title')}</h2>
            <p className="hidden md:block text-xs text-muted truncate">{t('settings.subtitle')}</p>
          </div>
        )}

        <nav
          className={
            mobileCompact
              ? 'p-2 flex flex-nowrap overflow-x-auto imp-no-scrollbar gap-1 md:flex-col md:overflow-y-auto md:flex-1'
              : 'p-2 flex flex-wrap md:flex-nowrap md:flex-col gap-0.5 md:overflow-y-auto md:flex-1'
          }
        >
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <ListRow
                key={item.id}
                size="sm"
                selected={active}
                onClick={() => setSection(item.id)}
                className="shrink-0 md:shrink"
                leading={<span className={active ? 'text-primary' : 'text-muted'}>{item.icon}</span>}
                title={item.label}
                description={<span className="hidden md:block truncate">{item.desc}</span>}
              />
            );
          })}
        </nav>

        <div className="hidden md:flex p-3 border-t divide-hairline flex-col gap-2">
          <Button
            onClick={onOpenCloudPanel}
            className="text-sm w-full"
          >
            <ExternalLink className="h-3.5 w-3.5 text-primary" />
            <span>{t('app.open_panel_title')}</span>
          </Button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Sticky Action Bar */}
        <div
          className={
            mobileCompact
              ? 'min-h-12 px-3 py-2 border-b divide-hairline pane-panel flex flex-wrap items-center justify-between gap-2 shrink-0'
              : `${PAGE_BAR_H} px-4 sm:px-6 border-b divide-hairline pane-panel flex items-center justify-between gap-3 shrink-0`
          }
        >
          <div className="flex items-center gap-2 min-w-0">
            {savedToast && (
              <span className="inline-flex items-center gap-1.5 text-xs text-body">
                <span className="status-dot status-dot-work" />
                <span className="truncate">{savedToast}</span>
              </span>
            )}
            {error && (
              <span className="inline-flex items-center gap-1.5 text-xs text-danger">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{error}</span>
              </span>
            )}
            {!savedToast && !error && (
              <span className="text-xs text-muted">
                {isDirty ? t('settings.unsaved') : t('settings.synced')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              onClick={handleReset}
              disabled={saving}
              size="xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t('settings.reset')}</span>
            </Button>
            <Button
              variant="primary"
              size={mobileCompact ? 'xs' : 'sm'}
              onClick={() => handleSave()}
              disabled={saving || !isDirty}
              className="border transition-opacity"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{saving ? t('settings.saving') : t('settings.save')}</span>
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-3xl flex flex-col gap-5">
            {/* ACCOUNT SECTION */}
            {section === 'account' && (
              <>
                <div className="surface border p-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                    <div className="flex items-center gap-3.5">
                      <div className="h-12 w-12 pill-shape state-selected border flex items-center justify-center text-lg font-bold text-primary">
                        {(user?.nickname || user?.email || 'W')[0].toUpperCase()}
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-body flex items-center gap-2">
                          <span>{user?.nickname || 'Imperal User'}</span>
                          <span className="badge badge-primary text-2xs py-0.5 font-mono font-semibold uppercase">
                            {cloudInfo?.wallet?.plan || user?.plan || 'free'}
                          </span>
                        </div>
                        <div className="text-xs text-muted font-mono mt-0.5">
                          {user?.email || '-'}
                        </div>
                      </div>
                    </div>

                    <Button
                      onClick={loadCloudSettings}
                      disabled={loadingCloud}
                      size="xs"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingCloud ? 'animate-spin' : ''}`} />
                      <span>{t('chat.refresh')}</span>
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t divide-hairline pt-4 text-xs">
                    <div className="p-3 surface border">
                      <span className="text-xs text-muted block mb-1">Imperal ID</span>
                      <code className="text-body font-mono text-xs break-all">
                        {user?.imperal_id || user?.user_id || '-'}
                      </code>
                    </div>
                    <div className="p-3 surface border">
                      <span className="text-xs text-muted block mb-1">
                        {tx('settingsTab.plan_status')}
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-medium text-body capitalize">
                        <span className="status-dot status-dot-work" />
                        <span>{cloudInfo?.wallet?.status || user?.plan_status || 'active'}</span>
                      </span>
                    </div>
                    <div className="p-3 surface border">
                      <span className="text-xs text-muted block mb-1">{t('app.tokens_balance')}</span>
                      <span className="text-body font-mono font-semibold text-sm">
                        {typeof balanceValue === 'number'
                          ? balanceValue.toLocaleString()
                          : '-'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="surface border p-5">
                  <h3 className="text-sm font-semibold text-body">
                    {tx('settingsTab.unified_ecosystem_auth_memory')}
                  </h3>
                  <p className="text-xs text-muted mt-1 leading-relaxed">
                    {mobileCompact
                      ? locale === 'ru'
                        ? 'Webbee Mobile использует единую учётную запись, память и защищённую сессию Imperal Cloud на iPhone, Apple Watch, Desktop, в CLI и веб-панели.'
                        : 'Webbee Mobile shares the same Imperal Cloud account, unified memory, and encrypted session across iPhone, Apple Watch, Desktop, CLI, and the Web Panel.'
                      : tx('settingsTab.webbee_desktop_shares_the_same')}
                  </p>
                </div>

                {(user?.imperal_id || user?.user_id) && (
                  <AccountSharingCard
                    userId={user?.imperal_id || user?.user_id || ''}
                    userLabel={user?.nickname || user?.email || undefined}
                    isRu={locale === 'ru'}
                  />
                )}

                <div className="notice notice-danger p-5">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-body">{t('settings.logout')}</div>
                      <p className="text-xs text-muted mt-0.5">{t('settings.logout_desc')}</p>
                    </div>
                    <Button variant="danger"
                      onClick={onLogout}
                      className="text-sm transition-opacity shrink-0"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>{t('settings.logout')}</span>
                    </Button>
                  </div>
                </div>
              </>
            )}

            {/* CONNECTED DEVICES SECTION */}
            {section === 'devices' && (
              <div className="flex flex-col gap-4">
                <div className="surface border p-5 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Laptop className="h-4 w-4 text-primary" />
                      <h3 className="text-sm font-semibold text-body">
                        {t('settings.nav_devices')}
                      </h3>
                    </div>
                    <p className="text-xs text-muted mt-1 leading-relaxed">
                      {tx('settingsTab.all_active_imperal_sessions_across')}
                    </p>
                  </div>
                  <Button
                    onClick={() => void loadSessions()}
                    disabled={loadingSessions}
                    size="xs" className="shrink-0"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingSessions ? 'animate-spin' : ''}`} />
                    <span>{t('chat.refresh')}</span>
                  </Button>
                </div>

                {sessionsError && (
                  <div className="notice notice-danger px-4 py-3 text-xs text-danger flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{sessionsError}</span>
                  </div>
                )}

                <section
                  data-testid="sessions-panel"
                  aria-label={t('settings.nav_devices')}
                  className="surface border p-4 sm:p-5"
                >
                  <header className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-semibold text-body">
                          {tx('settingsTab.active_sessions')}
                        </h4>
                        <UiBadge label={String(sessions.length)} variant="default" size="sm" />
                      </div>
                      <p className="mt-0.5 text-xs text-muted">
                        {tx('settingsTab.revoke_devices_you_no_longer')}
                      </p>
                    </div>

                    {sessions.some((s) => !s.is_current) && (
                      <div className="flex items-center gap-2">
                        {confirmingRevokeOthers ? (
                          <>
                            <Button
                              onClick={() => setConfirmingRevokeOthers(false)}
                              disabled={revokingOthers}
                              size="xs"
                            >
                              {tx('settingsTab.cancel')}
                            </Button>
                            <Button variant="danger"
                              data-testid="confirm-revoke-others-btn"
                              onClick={() => void handleRevokeOtherSessions()}
                              disabled={revokingOthers}
                              size="xs"
                            >
                              {revokingOthers && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              <span>{tx('settingsTab.confirm_sign_out_others')}</span>
                            </Button>
                          </>
                        ) : (
                          <Button
                            data-testid="revoke-others-btn"
                            onClick={() => setConfirmingRevokeOthers(true)}
                            size="xs"
                          >
                            <LogOut className="h-3.5 w-3.5 text-danger" />
                            <span>{tx('settingsTab.sign_out_other_devices')}</span>
                          </Button>
                        )}
                      </div>
                    )}
                  </header>

                  {sessionsFeedback && (
                    <div className="mt-3" data-testid="sessions-feedback" role="status" aria-live="polite">
                      {sessionsFeedback.kind === 'success' ? (
                        <div className="flex items-start gap-2 notice notice-success px-3 py-2 text-xs text-body">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                          <span>{sessionsFeedback.message}</span>
                        </div>
                      ) : (
                        <div className="flex items-start gap-2 notice notice-danger px-3 py-2 text-xs text-danger">
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>{sessionsFeedback.message}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-4 space-y-2.5">
                    {sessions.length === 0 ? (
                      <div className="card-shape border-dashed divide-hairline bg-app/50 py-2">
                        <UiEmpty
                          title={tx('settingsTab.no_active_sessions')}
                          description={
                            tx('settingsTab.active_devices_and_cli_sessions')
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
                                lastSeenVal > 1e12 ? Math.floor(lastSeenVal / 1000) : lastSeenVal
                              )
                            : typeof lastSeenVal === 'string' && lastSeenVal.trim()
                              ? formatIsoShort(lastSeenVal)
                              : '-';
                        const metaParts = [
                          session.platform || session.surface,
                          session.ip_address,
                          `${tx('settingsTab.last_active')}: ${lastSeenLabel}`,
                        ].filter(Boolean);

                        return (
                          <div
                            key={session.session_id}
                            data-testid={`session-row-${session.session_id}`}
                            className="flex flex-wrap items-center justify-between gap-3 surface border p-3"
                          >
                            <div className="flex min-w-0 items-start gap-3">
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center surface border text-primary">
                                {deviceIcon}
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-xs font-semibold text-body">
                                    {session.device_name ||
                                      session.surface ||
                                      (tx('settingsTab.imperal_device'))}
                                  </span>
                                  {session.is_current && (
                                    <UiBadge
                                      label={tx('settingsTab.current')}
                                      variant="success"
                                      size="sm"
                                    />
                                  )}
                                </div>
                                <div className="mt-0.5 text-xs text-muted">
                                  {metaParts.join(' · ')}
                                </div>
                              </div>
                            </div>

                            {!session.is_current && (
                              <div className="flex items-center gap-2 shrink-0">
                                {isConfirming ? (
                                  <>
                                    <Button
                                      onClick={() => setConfirmingSessionId(null)}
                                      disabled={isBusy}
                                      size="xs"
                                    >
                                      {tx('settingsTab.cancel')}
                                    </Button>
                                    <Button variant="danger"
                                      onClick={() => void handleRevokeSession(session.session_id)}
                                      disabled={isBusy}
                                      size="xs"
                                    >
                                      {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                      <span>{tx('settingsTab.revoke')}</span>
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    onClick={() => setConfirmingSessionId(session.session_id)}
                                    disabled={isBusy}
                                    size="xs"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span>{tx('settingsTab.revoke')}</span>
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>

                {/* Zero-Trust Security Policy (GET/PATCH /v1/me/settings -> security.*) */}
                <section
                  data-testid="zero-trust-security-panel"
                  aria-label={locale === 'ru' ? 'Политика Zero-Trust' : 'Zero-Trust Security'}
                  className="surface border p-4 sm:p-5 flex flex-col gap-3.5"
                >
                  <header className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
                        <h4 className="text-sm font-semibold text-body">
                          {locale === 'ru'
                            ? 'Защита входа и Zero-Trust'
                            : 'Zero-Trust Sign-In & Revocation'}
                        </h4>
                      </div>
                      <p className="mt-0.5 text-xs text-muted">
                        {locale === 'ru'
                          ? 'Контроль новых входов и область глобального сброса сессий.'
                          : 'Control new login approvals and what global revocation clears.'}
                      </p>
                    </div>
                    <Button
                      onClick={() => void loadSecuritySettings()}
                      disabled={loadingSecurity}
                      size="xs"
                      className="shrink-0"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingSecurity ? 'animate-spin' : ''}`} />
                      <span>{t('chat.refresh')}</span>
                    </Button>
                  </header>

                  {securityFeedback && (
                    <div
                      data-testid="security-settings-feedback"
                      role="status"
                      aria-live="polite"
                    >
                      {securityFeedback.kind === 'success' ? (
                        <div className="flex items-start gap-2 notice notice-success px-3 py-2 text-xs text-body">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                          <span>{securityFeedback.message}</span>
                        </div>
                      ) : (
                        <div className="flex items-start gap-2 notice notice-danger px-3 py-2 text-xs text-danger">
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>{securityFeedback.message}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-col gap-2">
                    {(
                      [
                        {
                          key: 'require_approval_on_new_login',
                          title:
                            locale === 'ru'
                              ? 'Подтверждение нового входа (1A+2A)'
                              : 'Require approval on new login',
                          desc:
                            locale === 'ru'
                              ? 'Новый вход по паролю требует подтверждения с уже доверенного устройства.'
                              : 'New password logins must be approved from an already signed-in device.',
                        },
                        {
                          key: 'revoke_all_clears_api_keys',
                          title:
                            locale === 'ru'
                              ? 'Глобальный сброс отзывает API-ключи'
                              : 'Revoke-all clears API keys',
                          desc:
                            locale === 'ru'
                              ? 'Отзывать все персональные API-ключи при экстренном выходе.'
                              : 'Revoke all personal API keys on global session revocation.',
                        },
                        {
                          key: 'revoke_all_clears_oauth_tokens',
                          title:
                            locale === 'ru'
                              ? 'Глобальный сброс отзывает OAuth-токены'
                              : 'Revoke-all clears OAuth tokens',
                          desc:
                            locale === 'ru'
                              ? 'Сбрасывать выданные OAuth-токены сторонних клиентов.'
                              : 'Invalidate issued OAuth access & refresh tokens.',
                        },
                        {
                          key: 'revoke_all_clears_connectors',
                          title:
                            locale === 'ru'
                              ? 'Глобальный сброс отключает коннекторы'
                              : 'Revoke-all clears connectors',
                          desc:
                            locale === 'ru'
                              ? 'Отключать привязанные внешние коннекторы (Telegram и др.).'
                              : 'Disconnect linked external connectors on global revocation.',
                        },
                        {
                          key: 'revoke_all_clears_device_keys',
                          title:
                            locale === 'ru'
                              ? 'Глобальный сброс отзывает ключи устройств'
                              : 'Revoke-all clears device keys',
                          desc:
                            locale === 'ru'
                              ? 'Сбрасывать криптографические ключи (PoP/PQ) доверенных устройств.'
                              : 'Revoke cryptographic device PoP/PQ keys across all devices.',
                        },
                      ] as Array<{ key: keyof SecuritySettings; title: string; desc: string }>
                    ).map((item) => (
                      <label
                        key={item.key}
                        className="flex items-center justify-between gap-4 p-3 surface border cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-body">{item.title}</div>
                          <div className="text-xs text-muted mt-0.5">{item.desc}</div>
                        </div>
                        <Checkbox
                          data-testid={`security-toggle-${item.key}`}
                          checked={securitySettings[item.key]}
                          disabled={savingSecurityKey === item.key}
                          onChange={(e) =>
                            void handleToggleSecuritySetting(item.key, e.target.checked)
                          }
                          className="h-4 w-4 shrink-0"
                        />
                      </label>
                    ))}
                  </div>
                </section>

                {/* Global Zero-Trust Kill-Switch (POST /v1/auth/sessions/revoke-all) */}
                <div
                  data-testid="revoke-all-killswitch-card"
                  className="notice notice-danger p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-body">
                      {locale === 'ru'
                        ? 'Экстренный выход со всех устройств'
                        : 'Revoke all sessions everywhere'}
                    </div>
                    <p className="text-xs text-muted mt-0.5 leading-relaxed">
                      {locale === 'ru'
                        ? 'Немедленно завершает все сессии (включая этот iPhone) и очищает выбранные выше ключи и токены.'
                        : 'Immediately terminates every active session (including this device) and clears selected keys & tokens.'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {confirmingRevokeAll ? (
                      <>
                        <Button
                          size="xs"
                          disabled={revokingAll}
                          onClick={() => setConfirmingRevokeAll(false)}
                        >
                          {tx('settingsTab.cancel')}
                        </Button>
                        <Button
                          variant="danger"
                          size="xs"
                          data-testid="confirm-revoke-all-btn"
                          disabled={revokingAll}
                          onClick={() => void handleRevokeAllSessions()}
                        >
                          {revokingAll && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>
                            {locale === 'ru' ? 'Подтвердить сброс' : 'Confirm revoke all'}
                          </span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="danger"
                        size="xs"
                        data-testid="revoke-all-sessions-btn"
                        onClick={() => setConfirmingRevokeAll(true)}
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>
                          {locale === 'ru' ? 'Отозвать всё' : 'Revoke all'}
                        </span>
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* AI & BYOLLM SECTION */}
            {section === 'ai' && (
              <>
                <ByollmTab />

                {/* Default Agent Mode & Tier */}
                <div className="surface border p-5 flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-body">
                      {tx('settingsTab.default_agent_mode_model_tier')}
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
                      <ListRow
                        key={m.id}
                        selected={draft.default_agent_mode === m.id}
                        onClick={() => patchDraft('default_agent_mode', m.id)}
                        leading={m.icon}
                        title={m.title}
                        description={m.desc}
                      />
                    ))}
                  </div>

                  <Select
                    value={draft.default_model_tier}
                    onChange={(e) => patchDraft('default_model_tier', e.target.value as ModelTier)}
                    size="sm" className="w-full sm:w-80"
                  >
                    <option value="">{tx('settingsTab.server_default_auto')}</option>
                    <option value="webbeesmart">WebbeeSmart</option>
                    <option value="supersmart">SuperSmart</option>
                    <option value="ultrasmart">UltraSmart</option>
                  </Select>

                  <div className="flex flex-col gap-2.5 pt-2 border-t divide-hairline">
                    {(
                      [
                        {
                          key: 'marathon_mode',
                          title: tx('settingsTab.marathon_mode_by_default'),
                          desc: tx('settingsTab.autonomously_drive_multi_step_goals'),
                        },
                        {
                          key: 'show_thinking',
                          title: tx('settingsTab.show_thinking_steps'),
                          desc: tx('settingsTab.display_collapsible_agent_reasoning_blocks'),
                        },
                        {
                          key: 'auto_approve_reads',
                          title: tx('settingsTab.auto_approve_safe_file_reads'),
                          desc: tx('settingsTab.allow_reading_project_files_without'),
                        },
                      ] as const
                    ).map((row) => (
                      <label
                        key={row.key}
                        className="flex items-center justify-between gap-4 p-3 surface border cursor-pointer"
                      >
                        <div>
                          <div className="text-xs font-semibold text-body">{row.title}</div>
                          <div className="text-xs text-muted mt-0.5">{row.desc}</div>
                        </div>
                        <Checkbox
                          checked={draft[row.key]}
                          onChange={(e) => patchDraft(row.key, e.target.checked)}
                          className="h-4 w-4 shrink-0"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                {/* Cloud Panel Agent Settings (/v1/me/settings) */}
                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sliders className="h-4 w-4 text-primary" />
                      <div>
                        <h3 className="text-sm font-semibold text-body">
                          {tx('settingsTab.imperal_cloud_panel_settings')}
                        </h3>
                        <p className="text-xs text-muted">
                          {tx('settingsTab.synced_with_v1_me_settings')}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        onClick={() => void loadCloudSettings()}
                        disabled={loadingCloud}
                        size="xs"
                      >
                        <RefreshCw className={`h-3 w-3 ${loadingCloud ? 'animate-spin' : ''}`} />
                        <span>{t('chat.refresh')}</span>
                      </Button>
                      <Button variant="primary"
                        onClick={() => void handleSaveCloudPanelSettings()}
                        disabled={savingCloud}
                        size="xs" className="border"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          {savingCloud
                            ? t('settings.saving')
                            : tx('settingsTab.sync_to_cloud')}
                        </span>
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    <label className="flex items-center justify-between gap-4 p-3 surface border cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('settingsTab.require_confirmation_gate')}
                        </div>
                        <div className="text-xs text-muted mt-0.5">
                          {tx('settingsTab.ask_for_approval_before_destructive')}
                        </div>
                      </div>
                      <Checkbox
                        checked={Boolean(cloudDraft.confirmation_enabled)}
                        onChange={(e) =>
                          setCloudDraft((prev) => ({
                            ...prev,
                            confirmation_enabled: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 shrink-0"
                      />
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer">
                        <span className="text-xs font-medium text-body">
                          {tx('settingsTab.confirm_destructive_actions')}
                        </span>
                        <Checkbox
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
                          className="h-4 w-4 shrink-0"
                        />
                      </label>

                      <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer">
                        <span className="text-xs font-medium text-body">
                          {tx('settingsTab.confirm_write_actions')}
                        </span>
                        <Checkbox
                          checked={cloudDraft.confirmation_actions?.write ?? false}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              confirmation_actions: {
                                destructive: prev.confirmation_actions?.destructive ?? true,
                                write: e.target.checked,
                              },
                            }))
                          }
                          className="h-4 w-4 shrink-0"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                      <div className="p-3 surface border">
                        <label className="text-xs font-semibold text-body block mb-1">
                          {tx('settingsTab.max_tool_rounds')}
                        </label>
                        <Input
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
                          size="sm" className="w-full font-mono" />
                      </div>

                      <div className="p-3 surface border">
                        <label className="text-xs font-semibold text-body block mb-1">
                          {tx('settingsTab.max_response_tokens')}
                        </label>
                        <Input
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
                          size="sm" className="w-full font-mono" />
                      </div>

                      <div className="p-3 surface border">
                        <label className="text-xs font-semibold text-body block mb-1">
                          {tx('settingsTab.history_ttl_days')}
                        </label>
                        <Input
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
                          size="sm" className="w-full font-mono" />
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* APPEARANCE & LANGUAGE SECTION */}
            {section === 'appearance' && (
              <>
                <div className="surface border p-5 flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-body">{t('settings.theme_label')}</h3>
                    <p className="text-xs text-muted mt-0.5">
                      {t('settings.theme_active')}:{' '}
                      <strong className="text-body">
                        {resolvedTheme === 'dark' ? t('app.theme_dark') : t('app.theme_light')}
                      </strong>
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {(
                      [
                        ['system', t('app.theme_system'), tx('settingsTab.follow_os_theme')],
                        ['dark', t('app.theme_dark'), tx('settingsTab.dark_ui_kit_theme')],
                        ['light', t('app.theme_light'), tx('settingsTab.light_ui_kit_theme')],
                      ] as Array<[ThemeMode, string, string]>
                    ).map(([id, label, desc]) => (
                      <ListRow
                        key={id}
                        selected={draft.theme === id}
                        onClick={() => patchDraft('theme', id)}
                        title={label}
                        description={desc}
                      />
                    ))}
                  </div>
                </div>

                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-body">{t('settings.effects_label')}</h3>
                      <p className="text-xs text-muted mt-0.5">{t('settings.effects_desc')}</p>
                    </div>
                    {iosLowPowerMode && (
                      <span data-testid="settings-low-power-badge">
                        <UiBadge variant="warning" label={t('settings.low_power_active')} />
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {(
                      [
                        ['auto', t('settings.effects_auto'), t('settings.effects_auto_desc')],
                        ['on', t('settings.effects_on'), t('settings.effects_on_desc')],
                        ['off', t('settings.effects_off'), t('settings.effects_off_desc')],
                      ] as Array<['auto' | 'on' | 'off', string, string]>
                    ).map(([id, label, desc]) => (
                      <ListRow
                        key={id}
                        selected={(draft.effects_mode ?? 'auto') === id}
                        onClick={() => patchDraft('effects_mode', id)}
                        title={label}
                        description={desc}
                      />
                    ))}
                  </div>
                </div>

                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-semibold text-body block mb-1.5">
                        {t('settings.language_label')}
                      </label>
                      <Select
                        value={draft.language}
                        onChange={(e) =>
                          patchDraft('language', e.target.value as DesktopSettings['language'])
                        }
                        size="sm" className="w-full"
                      >
                        {/* every language there is a file for in src/locales (lib/i18n) */}
                        {LOCALES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.name}
                          </option>
                        ))}
                        <option value="auto">{tx('settingsTab.auto_system')}</option>
                      </Select>
                    </div>

                    {!mobileCompact && (
                      <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer self-end">
                        <div>
                          <div className="text-xs font-semibold text-body">{t('settings.compact_sidebar')}</div>
                          <div className="text-2xs text-muted">{t('settings.compact_sidebar_desc')}</div>
                        </div>
                        <Checkbox
                          checked={draft.compact_sidebar}
                          onChange={(e) => patchDraft('compact_sidebar', e.target.checked)}
                          className="h-4 w-4"
                        />
                      </label>
                    )}
                  </div>
                </div>

                {onOpenWizard && (
                  <div className="surface border p-5 flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-body">
                        {tx('settingsTab.workspace_modules')}
                      </div>
                      <p className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.choose_which_sections_are_loaded')}
                      </p>
                    </div>
                    <Button
                      onClick={onOpenWizard}
                      data-testid="settings-open-wizard-btn"
                      className="text-sm shrink-0"
                    >
                      <Compass className="h-3.5 w-3.5 text-primary" />
                      <span>{tx('settingsTab.configure_modules')}</span>
                    </Button>
                  </div>
                )}
              </>
            )}

            {/* VOICE SECTION */}
            {section === 'voice' && (
              <div className="surface border p-5 flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-body">{t('settings.nav_voice')}</h3>
                    <p className="text-xs text-muted mt-0.5">{t('settings.nav_voice_desc')}</p>
                  </div>
                  <Button
                    onClick={loadVoiceData}
                    disabled={loadingVoice}
                    size="xs"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingVoice ? 'animate-spin' : ''}`} />
                    <span>{t('chat.refresh')}</span>
                  </Button>
                </div>

                <div>
                  <label className="text-xs font-semibold text-body block mb-2">
                    {t('settings.voice_reply_label')}
                  </label>
                  <SegmentedControl
                    fullWidth
                    aria-label={t('settings.voice_reply_label')}
                    value={voicePref.reply_mode}
                    onValueChange={(mode) => handleSaveVoicePref({ ...voicePref, reply_mode: mode })}
                    options={(
                      [
                        ['off', t('chat.voice_off')],
                        ['when_spoken', t('chat.voice_only')],
                        ['always', t('chat.voice_always')],
                      ] as const
                    ).map(([mode, label]) => ({ value: mode, label, disabled: savingVoice }))}
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-body block mb-1.5">
                    {t('settings.voice_model_label')}
                  </label>
                  <Select
                    value={voicePref.voice || ''}
                    disabled={savingVoice}
                    onChange={(e) => handleSaveVoicePref({ ...voicePref, voice: e.target.value })}
                    size="sm" className="w-full sm:w-80"
                  >
                    <option value="">{tx('settingsTab.system_default_voice')}</option>
                    {voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label || v.id} {v.language ? `(${v.language})` : ''}
                      </option>
                    ))}
                  </Select>
                </div>

                <div className="pt-2 border-t divide-hairline">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div>
                      <label className="text-xs font-semibold text-body block">
                        {tx('settingsTab.voice_playback_speed_tts')}
                      </label>
                      <p className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.instantly_synced_with_the_composer')}
                      </p>
                    </div>
                    <span
                      data-testid="settings-voice-speed-value"
                      className="badge badge-primary py-0.5 font-mono text-xs font-semibold shrink-0"
                    >
                      {formatVoiceSpeed(voiceSpeed)}
                    </span>
                  </div>
                  <SegmentedControl
                    fullWidth
                    aria-label={tx('settingsTab.voice_playback_speed')}
                    value={String(voiceSpeed)}
                    onValueChange={(v) => {
                      const spd = VOICE_SPEED_OPTIONS.find((o) => String(o) === v);
                      if (spd === undefined) return;
                      const applied = mobileAudioPlayer.setPlaybackRate(spd);
                      setVoiceSpeed(applied);
                      setSavedToast(
                        tx('settingsTab.voice_speed', { p: formatVoiceSpeed(applied) })
                      );
                      setTimeout(() => setSavedToast(null), 1800);
                    }}
                    options={VOICE_SPEED_OPTIONS.map((spd) => ({
                      value: String(spd),
                      label: <span className="font-mono">{formatVoiceSpeed(spd)}</span>,
                    }))}
                  />
                </div>
              </div>
            )}

            {/* CONNECTION & SYNC SECTION */}
            {section === 'connection' && (
              <>
                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="flex items-center gap-2">
                    <Server className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-semibold text-body">
                      {tx('settingsTab.imperal_cloud_endpoints')}
                    </h3>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-body block mb-1">
                      Imperal Cloud Auth URL
                    </label>
                    <Input
                      type="text"
                      value={draft.gateway_url}
                      onChange={(e) => patchDraft('gateway_url', e.target.value)}
                      placeholder={DEFAULT_GATEWAY_URL}
                      size="sm" className="w-full font-mono" />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-body block mb-1">
                      Imperal Web Panel URL
                    </label>
                    <Input
                      type="text"
                      value={draft.panel_url}
                      onChange={(e) => patchDraft('panel_url', e.target.value)}
                      placeholder={DEFAULT_PANEL_URL}
                      size="sm" className="w-full font-mono" />
                  </div>
                </div>

                <div className="surface border p-5 flex flex-col gap-3">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-semibold text-body">
                      {tx('settingsTab.notifications_sync')}
                    </h3>
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 surface border">
                    <label className="flex-1 min-w-0 cursor-pointer">
                      <div className="text-xs font-semibold text-body">
                        {tx('settingsTab.desktop_os_notifications')}
                      </div>
                      <div className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.show_a_native_os_notification')}
                      </div>
                    </label>
                    <Checkbox
                      data-testid="settings-notifications-desktop-toggle"
                      checked={draft.notifications_desktop}
                      onChange={(e) => patchDraft('notifications_desktop', e.target.checked)}
                      className="h-4 w-4 shrink-0 cursor-pointer"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 surface border">
                    <label className="flex-1 min-w-0 cursor-pointer">
                      <div className="text-xs font-semibold text-body">
                        {tx('settingsTab.webbee_notification_sound')}
                      </div>
                      <div className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.play_the_signature_webbee_uh')}
                      </div>
                    </label>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        data-testid="settings-notifications-sound-test-btn"
                        onClick={() => {
                          void playWebbeeNotificationSound({ force: true });
                          if (draft.notifications_desktop) {
                            void notifyWebbeeAttention({
                              kind: 'waiting',
                              preview: tx('settingsTab.waiting_for_your_reply'),
                              settings: {
                                notifications_desktop: true,
                                notifications_sound: false,
                                language: draft.language,
                              },
                              force: true,
                            });
                          }
                        }}
                        size="xs"
                        title={tx('settingsTab.test_notification_sound')}
                      >
                        <Volume2 className="h-3 w-3 text-primary" />
                        <span>{tx('settingsTab.test')}</span>
                      </Button>
                      <Checkbox
                        data-testid="settings-notifications-sound-toggle"
                        checked={draft.notifications_sound}
                        onChange={(e) => patchDraft('notifications_sound', e.target.checked)}
                        className="h-4 w-4 cursor-pointer"
                      />
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-4 p-3 surface border cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-body">
                        {tx('settingsTab.imperal_cloud_coding_remote_sync')}
                      </div>
                    </div>
                    <Checkbox
                      checked={draft.coding_remote_sync}
                      onChange={(e) => patchDraft('coding_remote_sync', e.target.checked)}
                      className="h-4 w-4"
                    />
                  </label>

                  <div className="p-3 surface border flex flex-col gap-2">
                    <div>
                      <div className="text-xs font-semibold text-body">
                        {tx('settingsTab.session_mirroring_notify')}
                      </div>
                      <div className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.where_to_mirror_active_local')}
                      </div>
                    </div>
                    <SegmentedControl
                      size="sm"
                      fullWidth
                      value={draft.notify_mirror ?? 'off'}
                      onValueChange={(mode) => patchDraft('notify_mirror', mode)}
                      options={(
                        [
                          ['off', tx('settingsTab.off')],
                          ['tg', 'Telegram'],
                          ['panel', tx('settingsTab.web_panel')],
                          ['both', tx('settingsTab.both')],
                        ] as Array<[NonNullable<DesktopSettings['notify_mirror']>, string]>
                      ).map(([mode, label]) => ({ value: mode, label }))}
                    />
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
