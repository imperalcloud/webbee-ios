import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  KeyRound,
  RefreshCw,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { InlineError, Skeleton } from '@imperal/ui-kit';
import type { CloudByollmConfig, CloudByollmModel, CloudByollmProviderId, FallbackMode, ReasoningEffort } from '@imperal/ui-kit/work';
import { api, ApiRequestError } from '../../lib/api';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { UiAlert, UiBadge, UiEmpty, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import { useOptionalDesktopShell } from '@imperal/ui-kit/shell';
import { AiEngineSwitch } from '@imperal/ui-kit/work';
import { IMPERAL_AI_LABEL, isOwnKeyActive, ALL_PROVIDERS, PRIMARY_PROVIDERS, ProviderAvatarId, ProviderMeta, REASONING_EFFORT_OPTIONS, SECONDARY_PROVIDERS, buildCloudByollmModelsPayload, defaultCloudByollmConfig, getProviderMeta, normalizeCloudByollmConfig, providerDescription, reasoningEffortLabel } from '@imperal/ui-kit/work';
import { ModelPicker } from './ModelPicker';
import { ProviderConnectPanel } from './ProviderConnectPanel';
import { tx } from '../../lib/i18n';
import { Button, Chip, CountBadge, SegmentedControl } from '@imperal/ui-kit/controls';


type ByollmSubTab = 'providers' | 'models' | 'fallback';
type ByollmModelSlot = 'main_model' | 'fast_model' | 'reasoning_model' | 'answer_checker';

const ALL_MODEL_SLOTS: readonly ByollmModelSlot[] = [
  'main_model',
  'fast_model',
  'reasoning_model',
  'answer_checker',
];

const emptyModelsBySlot = (): Record<ByollmModelSlot, CloudByollmModel[]> => ({
  main_model: [],
  fast_model: [],
  reasoning_model: [],
  answer_checker: [],
});

export interface ByollmTabProps {
  onCloudConfigChange?: (config: CloudByollmConfig) => void;
}

export function ByollmTab({ onCloudConfigChange }: ByollmTabProps = {}) {
  const { locale } = useI18n();
  const desktopShell = useOptionalDesktopShell();
  const shellSetter = desktopShell?.setCloudByollm;
  const syncShellCloudConfig = useCallback(
    (cfg: CloudByollmConfig) => {
      shellSetter?.(cfg);
      onCloudConfigChange?.(cfg);
    },
    [shellSetter, onCloudConfigChange]
  );

  const [subTab, setSubTab] = useState<ByollmSubTab>(() => {
    if (isPreviewRuntime() && typeof window !== 'undefined') {
      const q = new URLSearchParams(window.location.search).get('subtab');
      if (q === 'models' || q === 'fallback') return q;
    }
    return 'providers';
  });
  const [cloudConfig, setCloudConfig] = useState<CloudByollmConfig>(defaultCloudByollmConfig());
  const [modelsBySlot, setModelsBySlot] = useState<Record<ByollmModelSlot, CloudByollmModel[]>>(
    emptyModelsBySlot
  );
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [loadingModels, setLoadingModels] = useState(false);
  const [saving, setSaving] = useState(false);

  const [selectedAvatar, setSelectedAvatar] = useState<ProviderAvatarId>('openrouter');
  const [showMoreProviders, setShowMoreProviders] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [dirtyModels, setDirtyModels] = useState(false);
  const [testingChecker, setTestingChecker] = useState(false);
  const [checkerTestResult, setCheckerTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [confirmResetCloud, setConfirmResetCloud] = useState(false);
  const [byollmPanelExpanded, setByollmPanelExpanded] = useState(false);

  useEffect(() => {
    if (cloudConfig.enabled) {
      setByollmPanelExpanded(true);
    }
  }, [cloudConfig.enabled]);

  const refreshNativeTray = useCallback(() => {
    if (isTauriEnvironment()) {
      void invokeCommand('tray_refresh_byollm').catch(() => {});
    }
  }, []);

  const loadModels = useCallback(async (refresh = false, targetSlot?: ByollmModelSlot) => {
    setLoadingModels(true);
    setModelsError(null);
    try {
      const slotsToFetch: readonly ByollmModelSlot[] = targetSlot ? [targetSlot] : ALL_MODEL_SLOTS;
      const results = await Promise.all(
        slotsToFetch.map(async (slot) => {
          const res = await api.listMyLlmModels({ refresh, slot });
          return [slot, Array.isArray(res.models) ? res.models : []] as const;
        })
      );
      setModelsBySlot((prev) => {
        const next = { ...prev };
        for (const [slot, list] of results) {
          next[slot] = list;
        }
        return next;
      });
    } catch (e: unknown) {
      setModelsError(
        e instanceof ApiRequestError
          ? e.detail
          : tx('byollmTab.could_not_refresh_provider_model')
      );
    } finally {
      setLoadingModels(false);
    }
  }, [locale]);

  const loadCloudConfig = useCallback(async () => {
    setLoadingConfig(true);
    setErrorMsg(null);
    setErrorHint(null);
    if (isPreviewRuntime()) {
      const previewCfg: CloudByollmConfig = {
        enabled: true,
        fallback_mode: 'platform',
        providers: {
          openrouter: {
            has_key: true,
            key_hint: 'sk-or-v1-...9f2a',
            auth_mode: 'oauth_pkce',
            base_url: '',
            verified_at: new Date().toISOString(),
            models_count: 3,
          },
          anthropic: {
            has_key: true,
            key_hint: 'sk-ant-...4c1d',
            auth_mode: 'api_key',
            base_url: '',
            verified_at: new Date().toISOString(),
            models_count: 1,
          },
        },
        models: {
          main_model: {
            provider: 'openrouter',
            model: 'anthropic/claude-sonnet-4',
            reasoning_effort: 'medium',
          },
          fast_model: {
            provider: 'openrouter',
            model: 'openai/gpt-4.1-mini',
            reasoning_effort: 'off',
          },
          reasoning_model: {
            provider: 'openrouter',
            model: 'anthropic/claude-sonnet-4',
            reasoning_effort: 'high',
          },
          answer_checker: {
            mode: 'platform',
            provider: '',
            model: '',
            reasoning_effort: 'auto',
            verified_structured_output: false,
          },
        },
        updated_at: new Date().toISOString(),
      };
      setCloudConfig(previewCfg);
      const previewList: CloudByollmModel[] = [
        {
          id: 'anthropic/claude-sonnet-4',
          name: 'Claude Sonnet 4',
          provider: 'openrouter',
          context_length: 200000,
          capabilities: { tools: true, tool_choice: true, structured_output: true, reasoning: true, vision: true },
          pricing_per_1m: { prompt_per_1m: 3.0, completion_per_1m: 15.0 },
        },
        {
          id: 'openai/gpt-4.1-mini',
          name: 'GPT-4.1 Mini',
          provider: 'openrouter',
          context_length: 1000000,
          capabilities: { tools: true, tool_choice: true, structured_output: true, reasoning: false, vision: true },
          pricing_per_1m: { prompt_per_1m: 0.4, completion_per_1m: 1.6 },
        },
        {
          id: 'google/gemini-2.5-pro',
          name: 'Gemini 2.5 Pro',
          provider: 'openrouter',
          context_length: 1000000,
          capabilities: { tools: true, tool_choice: true, structured_output: true, reasoning: true, vision: true },
          pricing_per_1m: { prompt_per_1m: 1.25, completion_per_1m: 10.0 },
        },
        {
          id: 'claude-sonnet-4-20250514',
          name: 'Claude Sonnet 4 (Direct)',
          provider: 'anthropic',
          context_length: 200000,
          capabilities: { tools: true, tool_choice: true, structured_output: true, reasoning: true, vision: true },
          pricing_per_1m: { prompt_per_1m: 3.0, completion_per_1m: 15.0 },
        },
      ];
      setModelsBySlot({
        main_model: previewList,
        fast_model: previewList,
        reasoning_model: previewList,
        answer_checker: previewList.filter((m) => m.capabilities?.structured_output),
      });
      setLoadingConfig(false);
      return;
    }
    try {
      const cfg = await api.getMyLlmConfig();
      const normalized = normalizeCloudByollmConfig(cfg);
      setCloudConfig(normalized);
      syncShellCloudConfig?.(normalized);

      const hasConnected = Object.values(normalized.providers).some(
        (p) => p?.has_key || Boolean(p?.base_url)
      );
      if (hasConnected) {
        void loadModels(false);
      } else {
        setModelsBySlot(emptyModelsBySlot());
      }
    } catch (e: unknown) {
      if (e instanceof ApiRequestError) {
        setErrorMsg(e.detail);
        setErrorHint(e.hint || null);
      } else {
        setErrorMsg(
          tx('byollmTab.could_not_load_cloud_byollm')
        );
      }
    } finally {
      setLoadingConfig(false);
    }
  }, [locale, loadModels, syncShellCloudConfig]);

  useEffect(() => {
    void loadCloudConfig();
  }, [loadCloudConfig]);

  // Reflect quick toggles performed from DesktopHeaderBar or native tray while Settings is open
  useEffect(() => {
    if (!desktopShell?.cloudByollm || loadingConfig) return;
    const incoming = normalizeCloudByollmConfig(desktopShell.cloudByollm);
    setCloudConfig((prev) => {
      if (
        prev.enabled === incoming.enabled &&
        prev.fallback_mode === incoming.fallback_mode &&
        prev.updated_at === incoming.updated_at
      ) {
        return prev;
      }
      // Preserve unsaved local edits in Models & Roles tab if the user only toggled header/tray flags
      if (dirtyModels) {
        return {
          ...prev,
          enabled: incoming.enabled,
          fallback_mode: incoming.fallback_mode,
          providers: incoming.providers,
          updated_at: incoming.updated_at,
        };
      }
      return incoming;
    });
  }, [desktopShell?.cloudByollm, loadingConfig, dirtyModels]);

  const connectedCloudProviders = useMemo(() => {
    return Object.entries(cloudConfig.providers || {}).filter(
      ([id, p]) => Boolean(p?.has_key) || (id === 'openai_compatible' && Boolean(p?.base_url))
    );
  }, [cloudConfig.providers]);

  const visiblePrimaryProviders = PRIMARY_PROVIDERS;

  const activeProviderMeta: ProviderMeta = useMemo(() => {
    return getProviderMeta(selectedAvatar) || PRIMARY_PROVIDERS[0];
  }, [selectedAvatar]);

  const findModel = useCallback(
    (slot: ByollmModelSlot, prov: string, modelId: string): CloudByollmModel | undefined =>
      modelsBySlot[slot].find((m) => m.provider === prov && m.id === modelId) ||
      modelsBySlot.main_model.find((m) => m.provider === prov && m.id === modelId),
    [modelsBySlot]
  );

  const handleCloudUpdated = useCallback(
    (next: CloudByollmConfig, discoveredModels?: CloudByollmModel[]) => {
      const normalized = normalizeCloudByollmConfig(next);
      setCloudConfig(normalized);
      setDirtyModels(false);
      syncShellCloudConfig?.(normalized);
      refreshNativeTray();
      if (discoveredModels && discoveredModels.length > 0) {
        const provSet = new Set(discoveredModels.map((m) => m.provider));
        setModelsBySlot((prev) => {
          const updated = { ...prev };
          for (const slot of ALL_MODEL_SLOTS) {
            const kept = prev[slot].filter((m) => !provSet.has(m.provider));
            updated[slot] = [...discoveredModels, ...kept];
          }
          return updated;
        });
      }
      // Refresh slot-filtered catalogs from the gateway so per-role context/capability filters stay exact
      void loadModels(false);
    },
    [loadModels, syncShellCloudConfig, refreshNativeTray]
  );

  const handleSelectFallbackMode = (mode: FallbackMode) => {
    if (cloudConfig.fallback_mode === mode || saving) return;
    // only chosen here (owner 12-13): stored by Save together with everything else
    setCloudConfig((prev) => ({ ...prev, fallback_mode: mode }));
    setDirtyModels(true);
    setErrorMsg(null);
    setErrorHint(null);
    setNoticeMsg(null);
  };

  const handleSaveModelsAndPolicy = async () => {
    setErrorMsg(null);
    setErrorHint(null);
    setNoticeMsg(null);
    const nextEnabled = engineChanged ? Boolean(previewOwnKey) : cloudConfig.enabled;
    if (nextEnabled && engineChanged && connectedCloudProviders.length === 0) {
      setSubTab('providers');
      setErrorMsg(tx('byollmTab.connect_a_provider_key_first'));
      return;
    }
    if (nextEnabled && (!cloudConfig.models.main_model.provider || !cloudConfig.models.main_model.model)) {
      setSubTab('models');
      setErrorMsg(tx('byollmTab.choose_a_main_model_first'));
      return;
    }
    if (isPreviewRuntime()) {
      const nextPreview = { ...cloudConfig, enabled: nextEnabled };
      setCloudConfig(nextPreview);
      syncShellCloudConfig?.(nextPreview);
      setDirtyModels(false);
      setFormResetKey((k) => k + 1);
      return;
    }
    setSaving(true);
    try {
      const saved = await api.updateMyLlmConfig({
        enabled: nextEnabled,
        fallback_mode: cloudConfig.fallback_mode,
        models: buildCloudByollmModelsPayload(cloudConfig.models),
      });
      const normalized = normalizeCloudByollmConfig(saved);
      setCloudConfig(normalized);
      setDirtyModels(false);
      setFormResetKey((k) => k + 1);
      syncShellCloudConfig?.(normalized);
      refreshNativeTray();
      setNoticeMsg(
        tx('byollmTab.byollm_settings_saved_and_synced')
      );
      setTimeout(() => setNoticeMsg(null), 4000);
    } catch (e: unknown) {
      if (e instanceof ApiRequestError) {
        setErrorMsg(e.detail);
        setErrorHint(e.hint || null);
      } else {
        setErrorMsg(String(e));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleResetAllCloud = async () => {
    setConfirmResetCloud(false);
    setSaving(true);
    setErrorMsg(null);
    setErrorHint(null);
    setNoticeMsg(null);
    try {
      const res = await api.deleteMyLlmConfig();
      const normalized = normalizeCloudByollmConfig(res.config || defaultCloudByollmConfig());
      setCloudConfig(normalized);
      setDirtyModels(false);
      syncShellCloudConfig?.(normalized);
      refreshNativeTray();
      setModelsBySlot(emptyModelsBySlot());
      setNoticeMsg(
        tx('byollmTab.all_cloud_byollm_keys_removed')
      );
    } catch (e: unknown) {
      if (e instanceof ApiRequestError) {
        setErrorMsg(e.detail);
        setErrorHint(e.hint || null);
      } else {
        setErrorMsg(String(e));
      }
    } finally {
      setSaving(false);
    }
  };

  const renderAvatarButton = (p: ProviderMeta) => {
    const isSelected = selectedAvatar === p.id;
    const cloudInfo = cloudConfig.providers?.[p.id as CloudByollmProviderId];
    const isConnected = Boolean(cloudInfo?.has_key) || (p.id === 'openai_compatible' && Boolean(cloudInfo?.base_url));

    return (
      <button
        key={p.id}
        type="button"
        onClick={() => setSelectedAvatar(p.id)}
        className={`group flex flex-col items-center gap-1.5 p-2 sm:p-2.5 min-w-0 transition-all ${
 isSelected
 ? 'surface state-selected'
 : 'surface surface-interactive'
 }`}
        title={providerDescription(p.id)}
      >
        <div className="relative">
          <div
            className={`flex h-11 w-11 items-center justify-center rounded-full text-xs font-bold tracking-wide transition-all ${
 isConnected
 ? 'ring-2 ring-success ring-offset-2 ring-offset-card'
 : isSelected
 ? 'ring-2 ring-primary ring-offset-2 ring-offset-card'
 : 'border divide-hairline'
 }`}
            style={{ backgroundColor: p.accentBg, color: p.accentText }}
          >
            {p.monogram}
          </div>
          {isConnected && (
            <span
              className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-success text-on-primary"
              aria-label="Connected"
            >
              <CheckCircle2 className="h-3 w-3" />
            </span>
          )}
        </div>
        <span className="text-xs font-medium text-body truncate max-w-full">{p.shortLabel}</span>
        {p.recommended ? (
          <span className="text-2xs font-semibold uppercase tracking-wider text-primary">
            {tx('byollmTab.rec')}
          </span>
        ) : (
          <span className="text-2xs text-muted">
            {isConnected ? (tx('byollmTab.ready')) : '-'}
          </span>
        )}
      </button>
    );
  };

  const resolveEffortForModel = (
    slot: ByollmModelSlot,
    prov: string,
    modelId: string,
    currentEffort: ReasoningEffort
  ): ReasoningEffort => {
    if (!prov || !modelId) return 'auto';
    const modelObj = findModel(slot, prov, modelId);
    if (!modelObj?.capabilities?.reasoning) return 'auto';
    return currentEffort || 'auto';
  };

  const renderReasoningSelector = (
    slot: ByollmModelSlot,
    prov: string,
    modelId: string,
    value: ReasoningEffort,
    onChangeEffort: (effort: ReasoningEffort) => void
  ) => {
    const modelObj = prov && modelId ? findModel(slot, prov, modelId) : undefined;
    const supportsReasoning = Boolean(modelObj?.capabilities?.reasoning);

    if (!prov || !modelId) return null;

    if (!supportsReasoning) {
      return (
        <p className="text-xs text-muted mt-1.5">
          {tx('byollmTab.reasoning_effort_is_not_configurable')}
        </p>
      );
    }

    return (
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted mr-1">
          {tx('byollmTab.reasoning_effort')}
        </span>
        <SegmentedControl<ReasoningEffort>
          size="xs"
          aria-label={tx('byollmTab.reasoning_effort')}
          value={value}
          onValueChange={onChangeEffort}
          options={REASONING_EFFORT_OPTIONS.map((opt) => ({
            value: opt.value,
            label: reasoningEffortLabel(opt.value),
          }))}
        />
      </div>
    );
  };

  const handleTestAnswerChecker = async () => {
    const slot = cloudConfig.models.answer_checker;
    if (!slot.provider || !slot.model || testingChecker) return;
    setTestingChecker(true);
    setCheckerTestResult(null);
    try {
      // the gateway's stage 3 makes the kernel's own call (a forced, named tool + schema); the slot names it
      const res = await api.testMyLlm({
        provider: slot.provider,
        model: slot.model,
        check_structured_output: true,
        slot: 'answer_checker',
      });
      if (res.ok && res.structured_output_supported !== false) {
        setCheckerTestResult({
          ok: true,
          message: tx('byollmTab.model_passed_strict_structured_output', { p: res.latency_ms ?? 0 }),
        });
      } else {
        setCheckerTestResult({
          ok: false,
          message:
            res.message ||
            res.hint ||
            (tx('byollmTab.model_did_not_pass_strict')),
        });
      }
    } catch (e: unknown) {
      setCheckerTestResult({
        ok: false,
        message:
          e instanceof ApiRequestError
            ? [e.detail, e.hint].filter(Boolean).join(' ')
            : tx('byollmTab.live_structured_output_verification_failed'),
      });
    } finally {
      setTestingChecker(false);
    }
  };

  const mainSlot = cloudConfig.models.main_model;
  const fastSlot = cloudConfig.models.fast_model;
  const reasoningSlot = cloudConfig.models.reasoning_model;
  const checkerSlot = cloudConfig.models.answer_checker;
  // the variant the person is looking at (before Save): its settings are shown, nothing is switched on
  const [previewOwnKey, setPreviewOwnKey] = useState<boolean | null>(null);
  const showByollmSettings = previewOwnKey ?? (cloudConfig.enabled || byollmPanelExpanded);

  const configuredSlotsCount = useMemo(() => {
    let count = 0;
    if (mainSlot.provider && mainSlot.model) count += 1;
    if (fastSlot.provider && fastSlot.model) count += 1;
    if (reasoningSlot.provider && reasoningSlot.model) count += 1;
    if (checkerSlot.mode === 'custom' && checkerSlot.provider && checkerSlot.model) count += 1;
    return count;
  }, [mainSlot, fastSlot, reasoningSlot, checkerSlot]);

  // the engine the person chose but has not saved (the switch only chooses; Save stores it with the rest)
  const engineChanged = previewOwnKey !== null && previewOwnKey !== isOwnKeyActive(cloudConfig);
  const hasUnsaved = dirtyModels || engineChanged;
  const [formResetKey, setFormResetKey] = useState(0);
  const handleDropChanges = () => {
    setDirtyModels(false);
    setFormResetKey((k) => k + 1);
    setErrorMsg(null);
    setErrorHint(null);
    void loadCloudConfig();
  };

  return (
    <div className="w-full min-w-0 max-w-4xl mx-auto flex flex-col gap-4 sm:gap-5">
      {/* Canonical Master BYOLLM Card — aligned 1:1 with Panel AIProviderSection.tsx */}
      <div
        data-testid="byollm-master-card"
        className="surface border p-4 sm:p-5 flex flex-col gap-4 min-w-0"
      >
        {/* Header: AI Provider (BYOLLM) + Refresh (min-h-[44px]) */}
        <div className="flex items-start justify-between gap-3 min-w-0">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-body leading-snug">
              {tx('byollmTab.ai_provider_byollm')}
            </h2>
            <p className="text-xs text-muted mt-0.5 leading-relaxed">
              {tx('byollmTab.who_answers_imperal_ai_or')}
            </p>
          </div>
          <Button
            onClick={() => void loadCloudConfig()}
            disabled={loadingConfig}
            className="text-sm shrink-0"
            title={tx('byollmTab.refresh')}
            aria-label={tx('byollmTab.refresh')}
          >
            <RefreshCw className={`h-3.5 w-3.5 text-primary ${loadingConfig ? 'animate-spin' : ''}`} />
            <span>{tx('byollmTab.refresh_2')}</span>
          </Button>
        </div>

        {/* the one switch: Imperal AI | own key (components/AiEngineSwitch, the same in the header's quick panel) */}
        <AiEngineSwitch
          active={isOwnKeyActive(cloudConfig)}
          connectedCount={connectedCloudProviders.length}
          busy={saving || loadingConfig}
          onChooseImperal={() => {}}
          onChooseOwnKey={() => {}}
          onPreviewChange={setPreviewOwnKey}
          embedded
          resetKey={formResetKey}
        />

        {previewOwnKey === false && (
          <div data-testid="imperal-ai-settings" className="surface border px-3.5 py-3 flex flex-col gap-1.5 text-xs">
            <div className="font-semibold text-body">{tx('byollmTab.how_works', { IMPERAL_AI_LABEL })}</div>
            <div className="text-muted">
              {tx('byollmTab.imperal_picks_the_model_for')}
            </div>
            <div className="text-muted">
              {tx('byollmTab.the_default_model_tier_webbeesmart')}
            </div>
            {desktopShell?.wallet?.balance != null && (
              <div className="text-body">
                {tx('byollmTab.balance')}
                <span className="font-semibold tabular-nums">{desktopShell.wallet.balance.toLocaleString()}</span>
                {tx('byollmTab.credits')}
              </div>
            )}
          </div>
        )}

        {/* Compact 4-Column Status Strip (Providers, Model slots, Fallback, Monthly usage) */}
        <div
          data-testid="byollm-status-strip"
          className="grid grid-cols-2 lg:grid-cols-4 gap-2.5"
        >
          <div className="surface border px-3 py-2.5 min-w-0">
            <div className="text-2xs font-medium uppercase tracking-wider text-subtle truncate">
              {tx('byollmTab.providers')}
            </div>
            <div className="text-xs font-semibold text-body mt-0.5 truncate">
              {tx('byollmTab.connected', { connectedCloudProvidersCount: connectedCloudProviders.length })}
            </div>
          </div>

          <div className="surface border px-3 py-2.5 min-w-0">
            <div className="text-2xs font-medium uppercase tracking-wider text-subtle truncate">
              {tx('byollmTab.model_slots')}
            </div>
            <div className="text-xs font-semibold text-body mt-0.5 truncate tabular-nums">
              {tx('byollmTab.4_configured', { configuredSlotsCount })}
            </div>
          </div>

          <div className="surface border px-3 py-2.5 min-w-0">
            <div className="text-2xs font-medium uppercase tracking-wider text-subtle truncate">
              {tx('byollmTab.fallback')}
            </div>
            <div className="text-xs font-semibold text-body mt-0.5 truncate">
              {cloudConfig.fallback_mode === 'platform'
                ? IMPERAL_AI_LABEL
                : tx('byollmTab.strict_error')}
            </div>
          </div>

          <div className="surface border px-3 py-2.5 min-w-0">
            <div className="text-2xs font-medium uppercase tracking-wider text-subtle truncate">
              {tx('byollmTab.monthly_usage')}
            </div>
            <div className="text-xs font-semibold text-body mt-0.5 truncate tabular-nums">
              {cloudConfig.enabled
                ? tx('byollmTab.provider_billed')
                : desktopShell?.wallet?.balance != null
                  ? `${desktopShell.wallet.balance.toLocaleString()} tok`
                  : IMPERAL_AI_LABEL}
            </div>
          </div>
        </div>

      </div>

      {showByollmSettings && (
      <>
      {/* Section Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
        <SegmentedControl<ByollmSubTab>
          size="sm"
          className="max-w-full flex-wrap"
          value={subTab}
          onValueChange={(id) => {
            setConfirmResetCloud(false);
            setSubTab(id);
          }}
          options={(
            [
              ['providers', tx('byollmTab.providers'), KeyRound, connectedCloudProviders.length],
              ['models', tx('byollmTab.models_roles'), Sliders, modelsBySlot.main_model.length || null],
              ['fallback', tx('byollmTab.fallback_safety'), Shield, null],
            ] as const
          ).map(([id, label, Icon, count]) => ({
            value: id,
            title: label,
            icon: <Icon className="h-3.5 w-3.5 text-primary shrink-0" />,
            label: (
              <>
                {label}
                {count !== null && <CountBadge count={count} quiet className="ml-1.5" />}
              </>
            ),
          }))}
        />

        {hasUnsaved && (
          <span data-testid="byollm-unsaved" className="text-2xs text-warning inline-flex items-center gap-2">
            {tx('byollmTab.unsaved_changes')}
            <Button variant="link" size="xs" onClick={handleDropChanges}>
              {tx('byollmTab.cancel')}
            </Button>
          </span>
        )}
        {(subTab !== 'providers' || hasUnsaved) && (
          <Button variant="primary"
            onClick={handleSaveModelsAndPolicy}
            disabled={saving || loadingConfig}
            className="border text-sm"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>
              {saving
                ? tx('byollmTab.saving')
                : tx('byollmTab.save_settings')}
            </span>
          </Button>
        )}
      </div>

      {errorMsg && (
        <div className="flex flex-col gap-1">
          <InlineError>{errorMsg}</InlineError>
          {errorHint && <p className="text-xs text-muted pl-1">{errorHint}</p>}
        </div>
      )}

      {noticeMsg && <UiAlert variant="success" message={noticeMsg} />}

      {loadingConfig ? (
        <div className="surface border p-5 flex flex-col gap-3">
          <Skeleton height="20px" width="40%" label={tx('byollmTab.loading_model_settings')} />
          <Skeleton height="44px" width="100%" />
          <Skeleton height="44px" width="100%" />
          <Skeleton height="24px" width="65%" />
        </div>
      ) : (
        <>
          {/* TAB 1: PROVIDERS */}
          {subTab === 'providers' && (
            <div className="flex flex-col gap-4">
              {/* Primary 6 round avatars */}
              <div className="surface border p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-start justify-between gap-2 min-w-0">
                  <div className="min-w-0">
                    <h2 className="text-xs font-semibold text-body">
                      {tx('byollmTab.choose_a_provider')}
                    </h2>
                    <p className="text-xs text-muted mt-0.5">
                      {tx('byollmTab.connect_multiple_providers_at_once')}
                    </p>
                  </div>
                  <Button
                    variant="link"
                    size="xs"
                    onClick={() => setShowMoreProviders((v) => !v)}
                    className="whitespace-nowrap shrink-0"
                    trailing={
                      showMoreProviders ? (
                        <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                      )
                    }
                  >
                    {tx('byollmTab.more_providers')}
                  </Button>
                </div>

                <div className={`grid grid-cols-3 lg:grid-cols-5 gap-2.5`}>
                  {visiblePrimaryProviders.map(renderAvatarButton)}
                </div>

                {showMoreProviders && (
                  <div className="pt-2 border-t divide-hairline">
                    <div className="text-xs text-muted mb-2">
                      {tx('byollmTab.additional_providers_custom_https_endpoint')}
                    </div>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {SECONDARY_PROVIDERS.map(renderAvatarButton)}
                    </div>
                  </div>
                )}
              </div>

              {/* Selected Provider Connect Panel */}
              <ProviderConnectPanel
                meta={activeProviderMeta}
                cloudConfig={cloudConfig}
                onCloudUpdated={handleCloudUpdated}
              />

              {/* Connected cloud providers summary */}
              {connectedCloudProviders.length > 0 && (
                <div className="surface border p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-primary" />
                    <span className="text-muted">
                      {tx('byollmTab.connected_providers')}
                    </span>
                    {connectedCloudProviders.map(([pid, info]) => {
                      const m = ALL_PROVIDERS.find((x) => x.id === pid);
                      const isSecondary = SECONDARY_PROVIDERS.some((x) => x.id === pid);
                      return (
                        <Chip
                          key={pid}
                          onClick={() => {
                            if (isSecondary) setShowMoreProviders(true);
                            setSelectedAvatar(pid as ProviderAvatarId);
                          }}
                          className="text-success"
                        >
                          {`${m?.label || pid}${info.models_count ? ` (${info.models_count})` : ''}`}
                        </Chip>
                      );
                    })}
                  </div>
                  <Button variant="link" size="xs" onClick={() => setSubTab('models')}>
                    {tx('byollmTab.configure_models')}
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: MODELS & ROLES (P5) */}
          {subTab === 'models' && (
            <div className="surface border p-5 flex flex-col gap-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-body">
                    {tx('byollmTab.model_assignment_by_role')}
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    {tx('byollmTab.showing_live_tool_capable_compatible')}
                  </p>
                </div>
                <Button
                  onClick={() => void loadModels(true)}
                  disabled={loadingModels || connectedCloudProviders.length === 0}
                  size="xs"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                  <span>{tx('byollmTab.refresh_models')}</span>
                </Button>
              </div>

              {modelsError && <InlineError>{modelsError}</InlineError>}

              {connectedCloudProviders.length === 0 ? (
                <UiEmpty
                  title={tx('byollmTab.no_cloud_providers_connected_yet')}
                  description={
                    tx('byollmTab.connect_openrouter_claude_gpt_gemini')
                  }
                />
              ) : (
                <div className="flex flex-col gap-4">
                  {/* Main Model */}
                  <div className="surface border p-4">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('byollmTab.main_model')}
                        </div>
                        <div className="text-xs text-muted">
                          {tx('byollmTab.required_when_byollm_is_enabled')}
                        </div>
                      </div>
                      <UiBadge label={tx('byollmTab.required')} variant="primary" />
                    </div>
                    <ModelPicker
                      models={modelsBySlot.main_model}
                      provider={mainSlot.provider}
                      model={mainSlot.model}
                      loading={loadingModels}
                      onChange={(prov, modelId) => {
                        setDirtyModels(true);
                        setCloudConfig((prev) => ({
                          ...prev,
                          models: {
                            ...prev.models,
                            main_model: {
                              ...prev.models.main_model,
                              provider: prov,
                              model: modelId,
                              reasoning_effort: resolveEffortForModel(
                                'main_model',
                                prov,
                                modelId,
                                prev.models.main_model.reasoning_effort
                              ),
                            },
                          },
                        }));
                      }}
                    />
                    {renderReasoningSelector(
                      'main_model',
                      mainSlot.provider,
                      mainSlot.model,
                      mainSlot.reasoning_effort,
                      (effort) => {
                        setDirtyModels(true);
                        setCloudConfig((prev) => ({
                          ...prev,
                          models: {
                            ...prev.models,
                            main_model: { ...prev.models.main_model, reasoning_effort: effort },
                          },
                        }));
                      }
                    )}
                  </div>

                  {/* Quick Model */}
                  <div className="surface border p-4">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('byollmTab.quick_model')}
                        </div>
                        <div className="text-xs text-muted">
                          {tx('byollmTab.optional_used_for_fast_lightweight')}
                        </div>
                      </div>
                      <UiBadge label={tx('byollmTab.optional')} variant="default" />
                    </div>
                    <ModelPicker
                      models={modelsBySlot.fast_model}
                      provider={fastSlot.provider}
                      model={fastSlot.model}
                      loading={loadingModels}
                      allowEmpty
                      emptyLabel={tx('byollmTab.inherit_main_model')}
                      onChange={(prov, modelId) => {
                        setDirtyModels(true);
                        setCloudConfig((prev) => ({
                          ...prev,
                          models: {
                            ...prev.models,
                            fast_model: {
                              ...prev.models.fast_model,
                              provider: prov,
                              model: modelId,
                              reasoning_effort: resolveEffortForModel(
                                'fast_model',
                                prov,
                                modelId,
                                prev.models.fast_model.reasoning_effort
                              ),
                            },
                          },
                        }));
                      }}
                    />
                    {renderReasoningSelector(
                      'fast_model',
                      fastSlot.provider,
                      fastSlot.model,
                      fastSlot.reasoning_effort,
                      (effort) => {
                        setDirtyModels(true);
                        setCloudConfig((prev) => ({
                          ...prev,
                          models: {
                            ...prev.models,
                            fast_model: { ...prev.models.fast_model, reasoning_effort: effort },
                          },
                        }));
                      }
                    )}
                  </div>

                  {/* Reasoning Model */}
                  <div className="surface border p-4">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('byollmTab.reasoning_model')}
                        </div>
                        <div className="text-xs text-muted">
                          {tx('byollmTab.optional_used_for_deep_analytical')}
                        </div>
                      </div>
                      <UiBadge label={tx('byollmTab.optional')} variant="default" />
                    </div>
                    <ModelPicker
                      models={modelsBySlot.reasoning_model}
                      provider={reasoningSlot.provider}
                      model={reasoningSlot.model}
                      loading={loadingModels}
                      allowEmpty
                      emptyLabel={tx('byollmTab.inherit_main_model')}
                      onChange={(prov, modelId) => {
                        setDirtyModels(true);
                        setCloudConfig((prev) => ({
                          ...prev,
                          models: {
                            ...prev.models,
                            reasoning_model: {
                              ...prev.models.reasoning_model,
                              provider: prov,
                              model: modelId,
                              reasoning_effort: resolveEffortForModel(
                                'reasoning_model',
                                prov,
                                modelId,
                                prev.models.reasoning_model.reasoning_effort
                              ),
                            },
                          },
                        }));
                      }}
                    />
                    {renderReasoningSelector(
                      'reasoning_model',
                      reasoningSlot.provider,
                      reasoningSlot.model,
                      reasoningSlot.reasoning_effort,
                      (effort) => {
                        setDirtyModels(true);
                        setCloudConfig((prev) => ({
                          ...prev,
                          models: {
                            ...prev.models,
                            reasoning_model: {
                              ...prev.models.reasoning_model,
                              reasoning_effort: effort,
                            },
                          },
                        }));
                      }
                    )}
                  </div>

                  {/* Answer Checker */}
                  <div className="surface border p-4 flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('byollmTab.answer_checker')}
                        </div>
                        <div className="text-xs text-muted">
                          {tx('byollmTab.verifies_response_quality_and_format')}
                        </div>
                      </div>
                      <SegmentedControl<'platform' | 'custom'>
                        size="xs"
                        aria-label={tx('byollmTab.answer_checker')}
                        value={checkerSlot.mode === 'custom' ? 'custom' : 'platform'}
                        onValueChange={(mode) => {
                          setDirtyModels(true);
                          setCheckerTestResult(null);
                          setCloudConfig((prev) => ({
                            ...prev,
                            models: {
                              ...prev.models,
                              answer_checker: {
                                ...prev.models.answer_checker,
                                mode,
                              },
                            },
                          }));
                        }}
                        options={[
                          { value: 'platform', label: tx('byollmTab.recommended', { IMPERAL_AI_LABEL }) },
                          { value: 'custom', label: tx('byollmTab.custom_model') },
                        ]}
                      />
                    </div>

                    {checkerSlot.mode === 'custom' && (
                      <div className="flex flex-col gap-2">
                        <ModelPicker
                          models={modelsBySlot.answer_checker}
                          provider={checkerSlot.provider}
                          model={checkerSlot.model}
                          loading={loadingModels}
                          requireStructuredOutput
                          placeholder={
                            tx('byollmTab.select_a_model_supporting_structured')
                          }
                          onChange={(prov, modelId) => {
                            setDirtyModels(true);
                            setCheckerTestResult(null);
                            setCloudConfig((prev) => ({
                              ...prev,
                              models: {
                                ...prev.models,
                                answer_checker: {
                                  ...prev.models.answer_checker,
                                  provider: prov,
                                  model: modelId,
                                  reasoning_effort: resolveEffortForModel(
                                    'answer_checker',
                                    prov,
                                    modelId,
                                    prev.models.answer_checker.reasoning_effort
                                  ),
                                },
                              },
                            }));
                          }}
                        />
                        {renderReasoningSelector(
                          'answer_checker',
                          checkerSlot.provider,
                          checkerSlot.model,
                          checkerSlot.reasoning_effort,
                          (effort) => {
                            setDirtyModels(true);
                            setCloudConfig((prev) => ({
                              ...prev,
                              models: {
                                ...prev.models,
                                answer_checker: {
                                  ...prev.models.answer_checker,
                                  reasoning_effort: effort,
                                },
                              },
                            }));
                          }
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs text-muted">
                            {tx('byollmTab.on_save_the_server_runs')}
                          </p>
                          <Button
                            onClick={() => void handleTestAnswerChecker()}
                            disabled={testingChecker || !checkerSlot.provider || !checkerSlot.model}
                            size="xs"
                          >
                            <CheckCircle2 className="h-3 w-3 text-primary" />
                            <span>
                              {testingChecker
                                ? tx('byollmTab.testing')
                                : tx('byollmTab.test_structured_output')}
                            </span>
                          </Button>
                        </div>
                        {checkerTestResult && (
                          <UiAlert
                            variant={checkerTestResult.ok ? 'success' : 'error'}
                            message={checkerTestResult.message}
                          />
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: FALLBACK & SAFETY */}
          {subTab === 'fallback' && (
            <div className="flex flex-col gap-4">
              <div className="surface border p-5 flex flex-col gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-body">
                    {tx('byollmTab.provider_failure_fallback_policy')}
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    {tx('byollmTab.choose_what_happens_if_your')}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(
                    [
                      { mode: 'platform' as FallbackMode },
                      { mode: 'error' as FallbackMode },
                    ] as const
                  ).map((opt) => {
                    const active = cloudConfig.fallback_mode === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSelectFallbackMode(opt.mode)}
                        className={`p-4 text-left transition-colors disabled:opacity-60 ${
 active
 ? 'surface state-selected'
 : 'surface surface-interactive'
 }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-body">
                            {tx(`byollmTab.fallback_title.${opt.mode}`)}
                          </span>
                          {active && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
                        </div>
                        <p className="text-xs text-muted mt-1.5 leading-relaxed">
                          {tx(`byollmTab.fallback_desc.${opt.mode}`)}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {cloudConfig.fallback_mode === 'platform' && (
                  <UiAlert
                    variant="info"
                    message={
                      tx('byollmTab.with_your_own_key_you')
                    }
                  />
                )}
              </div>

              {/* Security & Reset card */}
              <div className="surface border p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3 max-w-xl">
                  <Shield className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                  <div className="text-xs text-muted leading-relaxed">
                    <strong className="text-body font-semibold">
                      {tx('byollmTab.key_isolation')}
                    </strong>
                    {tx('byollmTab.cloud_keys_live_exclusively_in')}
                  </div>
                </div>

                {confirmResetCloud ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-danger">
                      {tx('byollmTab.delete_all_keys_from_vault')}
                    </span>
                    <Button
                      onClick={() => setConfirmResetCloud(false)}
                      disabled={saving}
                      size="xs"
                    >
                      {tx('byollmTab.cancel_2')}
                    </Button>
                    <Button variant="danger"
                      onClick={() => void handleResetAllCloud()}
                      disabled={saving}
                      size="xs"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{tx('byollmTab.confirm_delete')}</span>
                    </Button>
                  </div>
                ) : (
                  <Button variant="danger"
                    onClick={() => setConfirmResetCloud(true)}
                    disabled={saving}
                    className="text-sm"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{tx('byollmTab.remove_all_cloud_keys')}</span>
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
      </>
      )}
    </div>
  );
}
