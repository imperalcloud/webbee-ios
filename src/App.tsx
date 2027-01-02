import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ImperalUIProvider,
  type AppIconRenderProps,
  type OnUploadFilesFn,
} from '@imperal/ui-kit';
import { AppIcon, PortalLoader, PortalStage, PortalStatus } from '@imperal/ui-kit/shell';
import { normalizeCloudByollmConfig } from '@imperal/ui-kit/work';
import { uploadDeclarativeFiles } from './lib/extPanelCache';
import { LoginScreen } from './features/auth/LoginScreen';
import { SettingsTab } from './features/settings/SettingsTab';
import { ConversationsView } from './features/conversations/ConversationsView';
import { AppsView } from './features/apps/AppsView';
import { ExtAppView } from './features/apps/ExtAppView';
import { MobileUltraShell, type MobileSheetKind } from './features/mobile/MobileUltraShell';
import { useVerificationCenter } from './features/verification/useVerificationCenter';
import { isRealLiveAgent } from './features/verification/verificationApi';
import {
  buildDynamicIslandPayload,
  buildLiveActivityFeed,
  useLiveActivityStore,
} from './lib/liveActivityStream';
import { streamBrowserLiveVoiceTurn, type LiveVoiceTurnHooks } from './features/mobile/liveVoicePipeline';
import { ByollmTab } from './features/byollm/ByollmTab';
import { api } from './lib/api';
import { setCurrentAccessUserId } from './lib/access';
import { localStore } from './lib/localStore';
import {
  getClientKvString,
  hydrateClientKv,
  resetClientKvMemory,
} from './lib/clientKv';
import {
  requestIosPushRegistration,
  wakeHubAndFlushOutbox,
} from './lib/pushBackgroundSync';
import { rememberLastAccount } from './lib/lastAccount';
import type { NotificationClickTarget } from './lib/notifications';
import {
  AUTH_TERMINAL_EVENT,
  DEFAULT_PANEL_URL,
} from './lib/imperalConfig';
import {
  buildInstantUserFromStoredCredentials,
  revalidateBootAuthSession,
} from './lib/authBootstrap';
import {
  DEFAULT_DESKTOP_SETTINGS,
  invokeCommand,
  isTauriEnvironment,
  listenEvent,
  openExternalUrl,
} from './lib/bridge';
import { I18nProvider, resolveLocale } from './lib/ui-helpers';
import {
  fetchIosRuntimeStatus,
  listenIosRuntimeEvents,
  resolveEffectiveEffectsMode,
  syncDocumentEffectsAttributes,
} from './lib/iosRuntime';
import type {
  ChatSendResponse,
  CloudByollmConfig,
  DesktopSettings,
  ExtensionApp,
  UserAccount,
} from './types';

function resolveTheme(mode: DesktopSettings['theme']): 'dark' | 'light' {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

function isLoopbackPreviewAllowed(): boolean {
  if (typeof window === 'undefined' || isTauriEnvironment()) return false;
  const host = (window.location.hostname || '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

const PREVIEW_SHEETS: ReadonlySet<string> = new Set([
  'security',
  'activity',
  'twostep',
  'menu',
  'byollm',
  'apps',
  'settings',
]);

function getInitialQueryParams(): {
  preview: string;
  themeOverride: 'dark' | 'light' | null;
  sheetOverride: MobileSheetKind;
  extAppId: string | null;
  sidebarOpen: boolean;
  emptyChat: boolean;
} {
  if (typeof window === 'undefined') {
    return {
      preview: '',
      themeOverride: null,
      sheetOverride: null,
      extAppId: null,
      sidebarOpen: false,
      emptyChat: false,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawPreview = isLoopbackPreviewAllowed() ? (params.get('preview') || '').trim().toLowerCase() : '';
  const rawTheme = rawPreview ? (params.get('theme') || '').trim().toLowerCase() : '';
  const themeOverride = rawTheme === 'dark' || rawTheme === 'light' ? rawTheme : null;
  const rawSheet = rawPreview ? (params.get('sheet') || '').trim().toLowerCase() : '';
  const sheetOverride: MobileSheetKind = PREVIEW_SHEETS.has(rawSheet)
    ? (rawSheet as MobileSheetKind)
    : null;
  const rawExtApp = rawPreview ? (params.get('app') || '').trim().toLowerCase() : '';
  const extAppId = rawExtApp && /^[a-z0-9_-]{1,64}$/.test(rawExtApp) ? rawExtApp : null;
  const sidebarOpen = Boolean(rawPreview && params.get('sidebar') === '1');
  const emptyChat = Boolean(rawPreview && params.get('empty') === '1');
  return { preview: rawPreview, themeOverride, sheetOverride, extAppId, sidebarOpen, emptyChat };
}

function MarketplaceAppIcon({ appId, displayName, className }: AppIconRenderProps) {
  return (
    <AppIcon
      appId={appId}
      name={displayName}
      className={className || 'w-6 h-6 rounded-lg object-contain'}
    />
  );
}

export function App() {
  const initialQuery = useMemo(() => getInitialQueryParams(), []);
  const isPreviewAuthenticated =
    initialQuery.preview === 'auth' ||
    initialQuery.preview === 'authenticated' ||
    initialQuery.preview === '1';
  const isPreviewLogin = initialQuery.preview === 'login';
  const isPreviewLoading = initialQuery.preview === 'loading';

  const [authChecking, setAuthChecking] = useState(
    () => isPreviewLoading || (!isPreviewAuthenticated && !isPreviewLogin)
  );
  const [user, setUser] = useState<UserAccount | null>(() => {
    const initialUser = isPreviewAuthenticated
      ? {
          signed_in: true,
          user_id: 'imp_u_preview',
          email: 'preview@imperal.io',
          nickname: 'Valentin',
          plan: 'vault_1gb',
          plan_status: 'active',
          balance: 23000,
          balance_tokens: 23000,
        }
      : null;
    setCurrentAccessUserId(initialUser?.user_id ?? null);
    return initialUser;
  });
  const [settings, setSettings] = useState<DesktopSettings>(() =>
    initialQuery.themeOverride
      ? { ...DEFAULT_DESKTOP_SETTINGS, theme: initialQuery.themeOverride }
      : DEFAULT_DESKTOP_SETTINGS
  );
  const [activeExtAppId, setActiveExtAppId] = useState<string | null>(() => initialQuery.extAppId);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [newChatSignal, setNewChatSignal] = useState(0);
  const [mobileVoiceOpen, setMobileVoiceOpen] = useState(false);
  const [mobileThreadsSignal, setMobileThreadsSignal] = useState(0);
  const [mobileShareSignal, setMobileShareSignal] = useState(0);
  const [mobileThreadTitle, setMobileThreadTitle] = useState<string | null>(null);
  const [mobileThreadKind, setMobileThreadKind] = useState<'chat' | 'cloud-agent' | 'local-agent' | 'mcp-agent'>('chat');
  const [mobileCanShareChat, setMobileCanShareChat] = useState<boolean>(true);
  const [openSecuritySignal, setOpenSecuritySignal] = useState(0);
  const [openConversationTarget, setOpenConversationTarget] = useState<{
    conversationId: string;
    seq: number;
  } | null>(null);
  const [focusAgentId, setFocusAgentId] = useState<string | null>(null);
  const [apps, setApps] = useState<ExtensionApp[]>([]);
  const [cloudByollm, setCloudByollm] = useState<CloudByollmConfig | null>(null);
  const [iosLowPowerMode, setIosLowPowerMode] = useState(false);
  const lastForegroundWakeAtRef = useRef(0);

  useEffect(() => {
    setCurrentAccessUserId(user?.user_id ?? user?.imperal_id ?? user?.id ?? null);
  }, [user?.user_id, user?.imperal_id, user?.id]);

  // Single canonical Verification & Live Agents owner shared across MobileUltraShell & left sidebar
  const vc = useVerificationCenter({
    signedIn: Boolean(user),
    userId: user?.user_id ?? null,
    token: api.getToken(),
    gatewayUrl: settings.gateway_url,
    previewMode: isPreviewAuthenticated,
    enabled: Boolean(user),
    pollIntervalMs: 15_000,
  });

  const [systemPrefersLight, setSystemPrefersLight] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-color-scheme: light)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersLight(e.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);

  const resolvedTheme: 'dark' | 'light' =
    settings.theme === 'system'
      ? systemPrefersLight
        ? 'light'
        : 'dark'
      : resolveTheme(settings.theme);

  const resolvedLocale = useMemo(() => resolveLocale(settings.language), [settings.language]);
  const effectiveEffectsMode = useMemo(
    () => resolveEffectiveEffectsMode(settings.effects_mode, iosLowPowerMode),
    [settings.effects_mode, iosLowPowerMode]
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    document.documentElement.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  useEffect(() => {
    syncDocumentEffectsAttributes(effectiveEffectsMode, iosLowPowerMode);
  }, [effectiveEffectsMode, iosLowPowerMode]);

  // Native iOS runtime bridge: sync Low Power Mode -> data-effects="off" and wake SSE on Wi-Fi <-> 5G switches
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void fetchIosRuntimeStatus().then((status) => {
      if (!disposed && status.supported) {
        setIosLowPowerMode(status.low_power_mode);
      }
    });
    void listenIosRuntimeEvents((ev) => {
      if (disposed) return;
      if (
        (ev.kind === 'runtime_snapshot' || ev.kind === 'power_state' || ev.kind === 'low_power_mode') &&
        typeof ev.low_power_mode === 'boolean'
      ) {
        setIosLowPowerMode(ev.low_power_mode);
      } else if (ev.kind === 'network_path_change' && ev.network_satisfied && ev.switched_interface) {
        if (isTauriEnvironment()) {
          void wakeHubAndFlushOutbox();
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('webbee-foreground-resume', { detail: { source: 'reconnect' } }));
        }
      }
    }).then((off) => {
      if (disposed) {
        off();
      } else {
        unlisten = off;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Load persisted mobile settings on startup
  useEffect(() => {
    invokeCommand<DesktopSettings>('get_desktop_settings')
      .then((loaded) => {
        if (loaded) {
          const merged: DesktopSettings = {
            ...DEFAULT_DESKTOP_SETTINGS,
            ...loaded,
            ...(initialQuery.themeOverride ? { theme: initialQuery.themeOverride } : {}),
          };
          setSettings(merged);
          if (loaded.gateway_url) {
            api.setBaseUrl(loaded.gateway_url);
          }
        }
      })
      .catch(() => {
        const storedGw = getClientKvString('imp_gateway_url');
        if (storedGw) api.setBaseUrl(storedGw);
      });
  }, [initialQuery.themeOverride]);

  // Local-first 0 ms startup: hydrate from sealed local session immediately (never block UI/SQLite on network),
  // then revalidate profile + wallet in the background (Telegram-style instant boot).
  useEffect(() => {
    if (isPreviewAuthenticated || isPreviewLogin) {
      setAuthChecking(false);
      return;
    }
    let cancelled = false;
    async function checkAuth() {
      try {
        const creds = await api.getStoredCredentials();
        if (cancelled) return;
        const instantUser = buildInstantUserFromStoredCredentials(creds);
        if (!instantUser) {
          setAuthChecking(false);
          return;
        }
        // Unblock shell, SQLite hydration (chats, messages, live agents, projects), and SSE streams at ~0 ms
        setCurrentAccessUserId(instantUser.user_id ?? instantUser.imperal_id ?? instantUser.id ?? null);
        setUser(instantUser);
        setAuthChecking(false);

        // Background revalidation (parallel getMe + getWallet)
        const reval = await revalidateBootAuthSession(api);
        if (cancelled) return;
        if (reval.revoked) {
          setCurrentAccessUserId(null);
          resetClientKvMemory();
          void localStore.stopConversationEventsStream();
          void localStore.wipe();
          setActiveSessionId(null);
          setActiveExtAppId(null);
          setApps([]);
          setCloudByollm(null);
          setUser(null);
          return;
        }
        if (reval.user) {
          setCurrentAccessUserId(reval.user.user_id ?? reval.user.imperal_id ?? reval.user.id ?? null);
          setUser(reval.user);
        }
      } catch {
        // Not signed in
        if (!cancelled) setAuthChecking(false);
      }
    }
    void checkAuth();
    return () => {
      cancelled = true;
    };
  }, [isPreviewAuthenticated, isPreviewLogin]);

  // Listen for Rust terminal auth revocation / invalid_grant events (imperal-auth-v2)
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listenEvent<{ reason?: string }>(AUTH_TERMINAL_EVENT, () => {
      if (disposed) return;
      setCurrentAccessUserId(null);
      resetClientKvMemory();
      void localStore.stopConversationEventsStream();
      void localStore.wipe();
      api.setToken(null);
      setActiveSessionId(null);
      setActiveExtAppId(null);
      setApps([]);
      setCloudByollm(null);
      setNewChatSignal(0);
      setUser(null);
      setAuthChecking(false);
    }).then((off) => {
      if (disposed) {
        off();
      } else {
        unlisten = off;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Hydrate per-user SQLite kv_state (and perform one-time safe migration from legacy browser storage)
  useEffect(() => {
    if (!user || isPreviewAuthenticated) return;
    void hydrateClientKv().then(() => {
      const storedGw = getClientKvString('imp_gateway_url');
      if (storedGw && !settings.gateway_url) {
        api.setBaseUrl(storedGw);
      }
    });
  }, [user, isPreviewAuthenticated, settings.gateway_url]);

  // Start live account hub SSE stream (/v1/events/stream) and APNs push registration once authenticated in Tauri
  useEffect(() => {
    if (!user || isPreviewAuthenticated || !isTauriEnvironment()) return;
    void invokeCommand('hub_events_start', {
      gateway_url: settings.gateway_url || undefined,
    }).catch(() => {});
    void requestIosPushRegistration();
    return () => {
      void invokeCommand('hub_events_stop').catch(() => {});
    };
  }, [user, isPreviewAuthenticated, settings.gateway_url]);

  // Instant foreground resume & SSE reconnect catch-up bridge:
  // Rust hub_events_foreground + hub_events_reconnect + visibilitychange -> webbee-foreground-resume
  useEffect(() => {
    if (!user || isPreviewAuthenticated) return;
    let disposed = false;
    let unlistenFg: (() => void) | null = null;
    let unlistenReconnect: (() => void) | null = null;
    const triggerForegroundResume = (
      callRustWake: boolean,
      source: 'foreground' | 'reconnect' | 'visibility' = 'foreground'
    ) => {
      const now = Date.now();
      const throttleMs = source === 'reconnect' ? 600 : 1500;
      if (now - lastForegroundWakeAtRef.current < throttleMs) return;
      lastForegroundWakeAtRef.current = now;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('webbee-foreground-resume', { detail: { source } }));
      }
      if (callRustWake && isTauriEnvironment()) {
        void wakeHubAndFlushOutbox(settings.gateway_url || undefined);
      }
    };
    if (isTauriEnvironment()) {
      void listenEvent<unknown>('hub_events_foreground', () => {
        if (!disposed) triggerForegroundResume(false, 'foreground');
      }).then((off) => {
        if (disposed) off();
        else unlistenFg = off;
      });
      void listenEvent<unknown>('hub_events_reconnect', () => {
        if (!disposed) triggerForegroundResume(false, 'reconnect');
      }).then((off) => {
        if (disposed) off();
        else unlistenReconnect = off;
      });
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerForegroundResume(true, 'visibility');
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      unlistenFg?.();
      unlistenReconnect?.();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user, isPreviewAuthenticated]);

  const handleOpenNotificationTarget = useCallback((target: NotificationClickTarget) => {
    const kind = (target.kind || '').toLowerCase();
    if (kind === 'voice' || kind === 'live') {
      setMobileVoiceOpen(true);
      return;
    }
    if (kind === 'security' || kind === 'approval' || kind === 'approvals' || target.confirmation_id || target.request_id) {
      setOpenSecuritySignal((s) => s + 1);
      return;
    }
    if (target.conversation_id) {
      setOpenConversationTarget((prev) => ({
        conversationId: target.conversation_id!,
        seq: (prev?.seq ?? 0) + 1,
      }));
      return;
    }
    const targetAgentId = target.agent_id || target.session_id;
    if (targetAgentId) {
      setFocusAgentId(targetAgentId);
      setMobileThreadsSignal((s) => s + 1);
    }
  }, []);

  // Unified real-time Live Activity feed shared 1:1 between Dynamic Island and Hub Home cards
  const liveActivitySnapshot = useLiveActivityStore();
  const liveActivityFeed = useMemo(
    () =>
      buildLiveActivityFeed({
        snapshot: liveActivitySnapshot,
        agents: vc.agents,
        confirmations: vc.pendingConfirmations,
        signInRequests: vc.signInRequests,
        incomingShares: vc.incomingShares,
        isRu: resolvedLocale === 'ru',
      }),
    [
      liveActivitySnapshot,
      vc.agents,
      vc.pendingConfirmations,
      vc.signInRequests,
      vc.incomingShares,
      resolvedLocale,
    ]
  );

  // Smart Dynamic Island Live Activity sync for Webbee turns, remote agents, Guide commentary & alerts
  // (yields immediately to MobileVoiceOverlay whenever Live Voice is active)
  const islandAgentsActiveRef = useRef(false);
  useEffect(() => {
    if (!user || isPreviewAuthenticated || !isTauriEnvironment()) return;
    if (mobileVoiceOpen) {
      islandAgentsActiveRef.current = false;
      return;
    }

    const isRu = resolvedLocale === 'ru';
    const payload = buildDynamicIslandPayload(liveActivityFeed, { isRu });

    if (payload.active) {
      islandAgentsActiveRef.current = true;
      void invokeCommand('update_live_activity', {
        phase: payload.phase,
        mode: payload.mode,
        subtitle: payload.subtitle,
        transcript: payload.transcript,
        reply: payload.reply,
        active_agents_count: payload.activeAgentsCount,
        waiting_count: payload.waitingCount,
        progress: payload.progress,
        device_label: payload.deviceLabel,
        deep_link: payload.deepLink,
        task_title: payload.taskTitle,
        action_line: payload.actionLine,
        thinking_line: payload.thinkingLine,
        guide_line: payload.guideLine,
        alert_text: payload.alertText,
        step_label: payload.stepLabel,
        focused_agent_id: payload.focusedAgentId,
        agent_slots: payload.agentSlots,
        recent_beats: payload.recentBeats,
      }).catch(() => {});
      return;
    }

    if (islandAgentsActiveRef.current) {
      islandAgentsActiveRef.current = false;
      void invokeCommand('end_live_activity').catch(() => {});
    }
  }, [user, isPreviewAuthenticated, mobileVoiceOpen, liveActivityFeed, resolvedLocale]);

  // Load cloud BYOLLM & Marketplace apps once authenticated (0 ms SQLite hydration + write-through)
  useEffect(() => {
    if (!user || isPreviewAuthenticated) return;
    let cancelled = false;

    void localStore
      .getEntityCache<ExtensionApp>('apps', { kind: 'marketplace' })
      .then((cached) => {
        if (!cancelled && cached.length > 0) {
          setApps((prev) => (prev.length > 0 ? prev : cached));
        }
      })
      .catch(() => {});

    api
      .getMyLlmConfig()
      .then((cfg) => {
        if (!cancelled && cfg) setCloudByollm(normalizeCloudByollmConfig(cfg));
      })
      .catch(() => {});

    api
      .getMarketplaceApps()
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setApps(list);
          void localStore.replaceEntityCache('apps', list, { kind: 'marketplace' });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [user, isPreviewAuthenticated]);

  const handleSaveSettings = useCallback(async (next: DesktopSettings) => {
    const saved = await invokeCommand<DesktopSettings>('save_desktop_settings', {
      settings: next,
    });
    setSettings(saved || next);
  }, []);

  const handlePatchSettings = useCallback((patch: Partial<DesktopSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      invokeCommand<DesktopSettings>('save_desktop_settings', { settings: next }).catch(() => {});
      return next;
    });
  }, []);

  const handleResetSettings = useCallback(async () => {
    const defaults = await invokeCommand<DesktopSettings>('reset_desktop_settings');
    setSettings(defaults || DEFAULT_DESKTOP_SETTINGS);
  }, []);

  const handleToggleTheme = useCallback(() => {
    const nextTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    handlePatchSettings({ theme: nextTheme });
  }, [resolvedTheme, handlePatchSettings]);

  const triggerNewChat = useCallback(() => {
    setNewChatSignal((s) => s + 1);
  }, []);

  const handleLogout = useCallback(async () => {
    resetClientKvMemory();
    await localStore.stopConversationEventsStream();
    await localStore.wipe();
    await api.logout();
    setActiveSessionId(null);
    setActiveExtAppId(null);
    setApps([]);
    setCloudByollm(null);
    setNewChatSignal(0);
    setUser(null);
  }, []);

  const handleOpenCloudPanel = useCallback(() => {
    void openExternalUrl(DEFAULT_PANEL_URL);
  }, []);

  const mobileActiveModelLabel = useMemo(() => {
    if (cloudByollm?.enabled) {
      const prov = cloudByollm.models?.main_model?.provider;
      const labelMap: Record<string, string> = {
        openrouter: 'OpenRouter',
        openai: 'OpenAI',
        anthropic: 'Anthropic',
        google: 'Gemini',
        xai: 'xAI',
        groq: 'Groq',
        deepseek: 'DeepSeek',
        mistral: 'Mistral',
        openai_compatible: 'Custom LLM',
      };
      return (prov && labelMap[prov]) || 'BYOLLM';
    }
    return 'Imperal AI';
  }, [cloudByollm]);

  // Real-time streaming voice turn handler for MobileVoiceOverlay
  const handleMobileVoiceTurn = useCallback(
    async (transcript: string, hooks?: LiveVoiceTurnHooks): Promise<string> => {
      const text = transcript.trim();
      if (!text) return '';

      const convId = activeSessionId || undefined;

      // When the active thread is a live remote agent (terminal/MCP/desktop/cloud/shared),
      // route voice input through canonical agent steering (`vc.pokeAgent`) instead of `/v1/chat/send`.
      if (convId) {
        const matchedAgent = vc.agents.find(
          (a) =>
            isRealLiveAgent(a) &&
            (a.id === convId || (Boolean(a.conversation_id) && a.conversation_id === convId))
        );
        if (matchedAgent) {
          hooks?.onPhase?.('working');
          const res = await vc.pokeAgent(matchedAgent.id, text);
          if (!res.ok) {
            throw new Error(
              res.error ||
                (resolvedLocale === 'ru'
                  ? 'Не удалось передать указание агенту'
                  : 'Failed to steer remote agent')
            );
          }
          const agentLabel =
            matchedAgent.label || matchedAgent.name || matchedAgent.title || matchedAgent.project || 'Agent';
          const ack =
            resolvedLocale === 'ru'
              ? `Передала указание агенту «${agentLabel}».`
              : `Sent instruction to “${agentLabel}”.`;
          hooks?.onDelta?.(ack, ack);
          hooks?.onPhase?.('done');
          return ack;
        }
      }

      const sendRes = isTauriEnvironment()
        ? await invokeCommand<ChatSendResponse>('chat_send_message', {
            text,
            conversation_id: convId,
            voice_mode: 'live',
          })
        : await api.sendChatMessage({
            text,
            conversation_id: convId,
            voice_mode: 'live',
          });

      if (sendRes?.ok === false || !sendRes?.assistant_message_id) {
        const errMsg =
          sendRes && 'error' in sendRes && typeof sendRes.error === 'string'
            ? sendRes.error
            : 'Failed to send voice turn';
        throw new Error(errMsg);
      }

      if (!activeSessionId && 'conversation_id' in sendRes && sendRes.conversation_id) {
        setActiveSessionId(String(sendRes.conversation_id));
      }

      const assistantId = String(sendRes.assistant_message_id);
      hooks?.onTurnId?.(assistantId);
      let cursor = '0-0';
      let accumulated = '';

      if (isTauriEnvironment()) {
        const streamCleanup: { unlisten: (() => void) | null } = { unlisten: null };
        let abortWatcher: number | null = null;
        try {
          const streamedText = await new Promise<string>((resolve, reject) => {
            let finished = false;
            const finish = (value: string) => {
              if (finished) return;
              finished = true;
              resolve(value);
            };
            const fail = (err: Error) => {
              if (finished) return;
              finished = true;
              reject(err);
            };

            const timeoutId = window.setTimeout(() => {
              finish(accumulated.trim());
            }, 90_000);

            abortWatcher = window.setInterval(() => {
              if (hooks?.signal?.aborted) {
                window.clearTimeout(timeoutId);
                void invokeCommand('chat_stop_turn_stream', {
                  assistant_message_id: assistantId,
                }).catch(() => {});
                void invokeCommand('chat_stop_turn', {
                  assistant_message_id: assistantId,
                }).catch(() => {});
                finish('');
              }
            }, 120);

            void (async () => {
              try {
                streamCleanup.unlisten = await listenEvent<{
                  assistant_message_id?: string;
                  id?: string;
                  event?: string;
                  data?: Record<string, unknown>;
                }>('chat_stream_event', (evt) => {
                  if (finished) return;
                  if (evt.assistant_message_id && evt.assistant_message_id !== assistantId) return;
                  if (hooks?.signal?.aborted) {
                    window.clearTimeout(timeoutId);
                    finish('');
                    return;
                  }
                  if (evt.id && /^[0-9]+-[0-9]+$/.test(evt.id)) {
                    cursor = evt.id;
                  }
                  const data = evt.data || {};
                  if (
                    evt.event === 'status' ||
                    evt.event === 'guide' ||
                    evt.event === 'thinking' ||
                    evt.event === 'progress' ||
                    evt.event === 'tool_call' ||
                    evt.event === 'tool_result' ||
                    evt.event === 'step_started' ||
                    evt.event === 'step_finished'
                  ) {
                    hooks?.onActivityEvent?.(evt.event, data);
                  }
                  if (evt.event === 'status') {
                    hooks?.onPhase?.(String(data.phase || 'working'));
                  } else if (evt.event === 'guide') {
                    const guideText = String(data.text || data.message || data.summary || '').trim();
                    const guidePhase = data.phase ? String(data.phase) : undefined;
                    if (guidePhase) {
                      hooks?.onPhase?.(guidePhase);
                    }
                    if (guideText) {
                      hooks?.onGuide?.(guideText, guidePhase);
                    }
                  } else if (evt.event === 'say') {
                    const sayText = String(
                      data.text || data.delta || data.content || data.message || ''
                    ).trim();
                    if (sayText) {
                      hooks?.onSay?.(sayText);
                    }
                  } else if (evt.event === 'token') {
                    const delta = String(data.delta || data.text || '');
                    if (delta) {
                      accumulated += delta;
                      hooks?.onDelta?.(delta, accumulated);
                    }
                  } else if (evt.event === 'done') {
                    window.clearTimeout(timeoutId);
                    const finalContent = String(data.content || data.text || accumulated || '');
                    if (finalContent.length > accumulated.length && finalContent.startsWith(accumulated)) {
                      const tail = finalContent.slice(accumulated.length);
                      accumulated = finalContent;
                      hooks?.onDelta?.(tail, accumulated);
                    } else if (!accumulated && finalContent) {
                      accumulated = finalContent;
                      hooks?.onDelta?.(finalContent, accumulated);
                    }
                    finish(finalContent.trim());
                  } else if (evt.event === 'error') {
                    window.clearTimeout(timeoutId);
                    fail(new Error(String(data.error || 'Voice stream error')));
                  } else if (evt.event === 'stream_closed') {
                    window.clearTimeout(timeoutId);
                    finish('__STREAM_CLOSED_NEEDS_POLL__');
                  }
                });

                await invokeCommand('chat_start_turn_stream', {
                  assistant_message_id: assistantId,
                  after: cursor,
                });
              } catch (streamErr) {
                window.clearTimeout(timeoutId);
                fail(streamErr instanceof Error ? streamErr : new Error(String(streamErr)));
              }
            })();
          });

          if (streamedText !== '__STREAM_CLOSED_NEEDS_POLL__') {
            return streamedText;
          }
        } finally {
          if (abortWatcher !== null) window.clearInterval(abortWatcher);
          streamCleanup.unlisten?.();
          void invokeCommand('chat_stop_turn_stream', {
            assistant_message_id: assistantId,
          }).catch(() => {});
        }

        const fallbackDeadline = Date.now() + 30_000;
        while (Date.now() < fallbackDeadline && !hooks?.signal?.aborted) {
          const poll = await invokeCommand<{
            text?: string;
            content?: string;
            delta?: string;
            done?: boolean;
            error?: string | null;
            cursor?: string;
          }>('chat_poll_turn_live', {
            assistant_message_id: assistantId,
            after: cursor,
          });
          if (poll?.cursor) cursor = poll.cursor;
          const full = poll?.text || poll?.content;
          if (typeof full === 'string' && full.length > accumulated.length) {
            const delta = full.startsWith(accumulated) ? full.slice(accumulated.length) : full;
            accumulated = full;
            hooks?.onDelta?.(delta, accumulated);
          } else if (typeof poll?.delta === 'string' && poll.delta.length > 0) {
            accumulated += poll.delta;
            hooks?.onDelta?.(poll.delta, accumulated);
          }
          if (poll?.error) throw new Error(String(poll.error));
          if (poll?.done) return accumulated.trim();
          await new Promise((r) => setTimeout(r, 250));
        }
        return accumulated.trim();
      }

      return streamBrowserLiveVoiceTurn(assistantId, api, hooks);
    },
    [activeSessionId, vc.agents, vc.pokeAgent, resolvedLocale]
  );

  const handleProviderUploadFiles = useCallback<OnUploadFilesFn>(
    async (files, context) => {
      return uploadDeclarativeFiles(files, context, {
        appId: activeExtAppId || 'webbee-ios',
        ownerId: user?.user_id || user?.imperal_id || user?.id || undefined,
      });
    },
    [activeExtAppId, user?.id, user?.imperal_id, user?.user_id]
  );

  // Loading Splash — canonical Lit Hive entrance (1:1 parity with Webbee Desktop v0.2.30)
  if (authChecking) {
    return (
      <I18nProvider language={settings.language}>
        <ImperalUIProvider
          theme="dark"
          locale={resolvedLocale}
          effects={effectiveEffectsMode}
          appIconRenderer={(props) => <MarketplaceAppIcon {...props} />}
        >
          <PortalStage
            variant="splash"
            density="rich"
            data-testid="app-loading-splash"
            className="imp-portal-stage--mobile"
          >
            <div className="flex flex-col items-center justify-center gap-5 px-4 text-center">
              <PortalLoader />
              <PortalStatus dots>
                {resolvedLocale === 'ru'
                  ? 'Подключение к Imperal Cloud OS'
                  : 'Connecting to Imperal Cloud OS'}
              </PortalStatus>
            </div>
          </PortalStage>
        </ImperalUIProvider>
      </I18nProvider>
    );
  }

  // Unauthenticated -> Canonical Lit Hive Login Screen
  if (!user) {
    return (
      <I18nProvider language={settings.language}>
        <ImperalUIProvider
          theme="dark"
          locale={resolvedLocale}
          effects={effectiveEffectsMode}
          appIconRenderer={(props) => <MarketplaceAppIcon {...props} />}
        >
          <LoginScreen
            onSuccess={(account) => {
              rememberLastAccount(account.email);
              setCurrentAccessUserId(account.user_id ?? account.imperal_id ?? account.id ?? null);
              setUser(account);
            }}
          />
        </ImperalUIProvider>
      </I18nProvider>
    );
  }

  // Authenticated -> Standalone Ultra-Minimal Mobile Shell
  return (
    <I18nProvider language={settings.language}>
      <ImperalUIProvider
        theme={resolvedTheme}
        locale={resolvedLocale}
        effects={effectiveEffectsMode}
        appIconRenderer={(props) => <MarketplaceAppIcon {...props} />}
        onUploadFiles={handleProviderUploadFiles}
      >
        <MobileUltraShell
          signedIn={Boolean(user)}
          userId={user.user_id}
          token={api.getToken()}
          authenticated={Boolean(user)}
          initialSheet={initialQuery.sheetOverride}
          previewMode={isPreviewAuthenticated}
          verificationCenter={vc}
          openSecuritySignal={openSecuritySignal}
          onOpenNotificationTarget={handleOpenNotificationTarget}
          gatewayUrl={settings.gateway_url}
          panelUrl={DEFAULT_PANEL_URL}
          locale={resolvedLocale}
          resolvedTheme={resolvedTheme}
          onToggleTheme={handleToggleTheme}
          onOpenExternalUrl={(url) => {
            void openExternalUrl(url);
          }}
          onLogout={handleLogout}
          activeModelLabel={mobileActiveModelLabel}
          userLabel={user.email || user.nickname || undefined}
          activeThreadTitle={mobileThreadTitle || undefined}
          activeThreadKind={mobileThreadKind}
          onOpenThreads={() => setMobileThreadsSignal((s) => s + 1)}
          onNewChat={triggerNewChat}
          onShareChat={() => setMobileShareSignal((s) => s + 1)}
          canShareChat={Boolean(activeSessionId) && mobileCanShareChat}
          notificationsSound={settings.notifications_sound}
          onToggleNotificationSound={() => {
            void handlePatchSettings({ notifications_sound: !settings.notifications_sound });
          }}
          onVoiceTurn={handleMobileVoiceTurn}
          voiceOpen={mobileVoiceOpen}
          onVoiceOpenChange={setMobileVoiceOpen}
          conversationId={activeSessionId}
          onConversationIdChange={(cid) => {
            if (cid && cid !== activeSessionId) {
              setActiveSessionId(cid);
            }
          }}
          renderByollm={() => (
            <ByollmTab onCloudConfigChange={setCloudByollm} />
          )}
          renderApps={() =>
            activeExtAppId ? (
              <ExtAppView
                appId={activeExtAppId}
                apps={apps}
                userId={user.user_id}
                onBack={() => setActiveExtAppId(null)}
                onSelectApp={(id) => setActiveExtAppId(id)}
                onOpenCloudPanel={handleOpenCloudPanel}
              />
            ) : (
              <AppsView
                apps={apps}
                setApps={setApps}
                userId={user.user_id}
                onOpenApp={(id) => setActiveExtAppId(id)}
                onOpenCloudPanel={handleOpenCloudPanel}
              />
            )
          }
          renderSettings={() => (
            <SettingsTab
              user={user}
              settings={settings}
              resolvedTheme={resolvedTheme}
              iosLowPowerMode={iosLowPowerMode}
              mobileCompact
              onSaveSettings={handleSaveSettings}
              onResetSettings={handleResetSettings}
              onLogout={handleLogout}
              onOpenCloudPanel={handleOpenCloudPanel}
            />
          )}
        >
          <ConversationsView
            currentUserId={user.user_id}
            userName={user.nickname || (user.email ? user.email.split('@')[0] : '')}
            userBalance={user.balance_tokens ?? user.balance}
            settings={settings}
            resolvedTheme={resolvedTheme}
            disableEffects={effectiveEffectsMode === 'off' || (effectiveEffectsMode === 'auto' && iosLowPowerMode)}
            onUpdateSettings={handlePatchSettings}
            onActiveSessionChange={setActiveSessionId}
            newChatSignal={newChatSignal}
            enableLocalCoding={false}
            onOpenLiveVoice={() => setMobileVoiceOpen(true)}
            hideMobileSubBar
            openThreadsSignal={mobileThreadsSignal}
            shareChatSignal={mobileShareSignal}
            onActiveTitleChange={setMobileThreadTitle}
            onActiveThreadKindChange={setMobileThreadKind}
            onActiveCanShareChange={setMobileCanShareChat}
            liveAgents={vc.agents}
            liveActivityFeed={liveActivityFeed}
            liveAgentsRefreshing={vc.refreshing}
            pokingAgentId={vc.pokingAgentId}
            onRefreshLiveAgents={() => void vc.refresh()}
            onPokeAgent={vc.pokeAgent}
            onOpenSecurityCenter={() => setOpenSecuritySignal((s) => s + 1)}
            pendingConfirmations={vc.pendingConfirmations}
            pendingGateId={vc.pendingGateId}
            onDecideConfirmation={vc.decideConfirmation}
            initialSidebarOpen={initialQuery.sidebarOpen}
            initialEmptyChat={initialQuery.emptyChat}
            openConversationTarget={openConversationTarget}
            focusAgentId={focusAgentId}
            onClearFocusAgent={() => setFocusAgentId(null)}
          />
        </MobileUltraShell>
      </ImperalUIProvider>
    </I18nProvider>
  );
}

export default App;
