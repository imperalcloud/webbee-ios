import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import type {
  ByollmConfig,
  CloudByollmConfig,
  CloudByollmModel,
  CloudByollmProviderId,
  FallbackMode,
  ReasoningEffort,
} from '../../types';
import { api, ApiRequestError } from '../../lib/api';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { UiAlert, UiBadge, UiEmpty, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import {
  ALL_PROVIDERS,
  PRIMARY_PROVIDERS,
  ProviderAvatarId,
  ProviderMeta,
  REASONING_EFFORT_OPTIONS,
  SECONDARY_PROVIDERS,
  buildCloudByollmModelsPayload,
  defaultCloudByollmConfig,
  getProviderMeta,
  normalizeCloudByollmConfig,
} from './byollmMeta';
import { ModelPicker } from './ModelPicker';
import { ProviderConnectPanel } from './ProviderConnectPanel';

export interface ByollmTabProps {
  byollm: ByollmConfig;
  setByollm: React.Dispatch<React.SetStateAction<ByollmConfig>>;
  /** Hide local on-device providers (Ollama / LM Studio), e.g. on iOS/mobile surfaces. */
  cloudOnly?: boolean;
  /** Optional external cloud BYOLLM config synced from mobile shell state. */
  externalCloudConfig?: CloudByollmConfig | null;
  /** Callback when cloud BYOLLM config updates. */
  onCloudConfigChange?: (config: CloudByollmConfig) => void;
}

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

export function ByollmTab({
  byollm,
  setByollm,
  cloudOnly = false,
  externalCloudConfig = null,
  onCloudConfigChange,
}: ByollmTabProps) {
  const { locale } = useI18n();
  const isRu = locale === 'ru';
  const syncShellCloudConfig = onCloudConfigChange;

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
          : isRu
            ? 'Не удалось обновить каталог моделей провайдера.'
            : 'Could not refresh provider model catalog.'
      );
    } finally {
      setLoadingModels(false);
    }
  }, [isRu]);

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
          isRu
            ? 'Не удалось загрузить облачные настройки BYOLLM. Вы по-прежнему можете использовать локальный режим.'
            : 'Could not load cloud BYOLLM settings. Local on-device mode remains available.'
        );
      }
    } finally {
      setLoadingConfig(false);
    }
  }, [isRu, loadModels, syncShellCloudConfig]);

  useEffect(() => {
    void loadCloudConfig();
  }, [loadCloudConfig]);

  // Reflect external cloud BYOLLM updates while Settings/BYOLLM sheet is open
  useEffect(() => {
    if (!externalCloudConfig || loadingConfig) return;
    const incoming = normalizeCloudByollmConfig(externalCloudConfig);
    setCloudConfig((prev) => {
      if (
        prev.enabled === incoming.enabled &&
        prev.fallback_mode === incoming.fallback_mode &&
        prev.updated_at === incoming.updated_at
      ) {
        return prev;
      }
      // Preserve unsaved local edits in Models & Roles tab if only top-level flags changed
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
  }, [externalCloudConfig, loadingConfig, dirtyModels]);

  const connectedCloudProviders = useMemo(() => {
    return Object.entries(cloudConfig.providers || {}).filter(
      ([id, p]) => Boolean(p?.has_key) || (id === 'openai_compatible' && Boolean(p?.base_url))
    );
  }, [cloudConfig.providers]);

  const visiblePrimaryProviders = useMemo(
    () => (cloudOnly ? PRIMARY_PROVIDERS.filter((p) => !p.isLocal) : PRIMARY_PROVIDERS),
    [cloudOnly]
  );

  const activeProviderMeta: ProviderMeta = useMemo(() => {
    const resolvedId: ProviderAvatarId =
      cloudOnly && selectedAvatar === 'local' ? 'openrouter' : selectedAvatar;
    return getProviderMeta(resolvedId) || visiblePrimaryProviders[0] || PRIMARY_PROVIDERS[0];
  }, [cloudOnly, selectedAvatar, visiblePrimaryProviders]);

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

  const handleToggleMasterEnabled = async () => {
    const nextEnabled = !cloudConfig.enabled;
    setErrorMsg(null);
    setErrorHint(null);
    setNoticeMsg(null);

    if (nextEnabled && connectedCloudProviders.length === 0) {
      setSubTab('providers');
      setErrorMsg(
        isRu
          ? 'Сначала подключите хотя бы одного провайдера (например, OpenRouter) и сохраните ключ.'
          : 'Connect at least one provider (for example OpenRouter) and save its key first.'
      );
      return;
    }

    if (nextEnabled && (!cloudConfig.models.main_model.provider || !cloudConfig.models.main_model.model)) {
      setSubTab('models');
      setErrorMsg(
        isRu
          ? 'Выберите основную модель на вкладке «Модели и роли», затем включите BYOLLM.'
          : 'Select a Main model on the Models & Roles tab before enabling BYOLLM.'
      );
      return;
    }

    if (isPreviewRuntime()) {
      const nextPreview = { ...cloudConfig, enabled: nextEnabled };
      setCloudConfig(nextPreview);
      syncShellCloudConfig?.(nextPreview);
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
      syncShellCloudConfig?.(normalized);
      refreshNativeTray();
      setNoticeMsg(
        nextEnabled
          ? isRu
            ? 'BYOLLM включён — запросы маршрутизируются через ваш провайдер.'
            : 'BYOLLM enabled — requests now route through your configured provider.'
          : isRu
            ? 'BYOLLM отключён — активна управляемая маршрутизация Imperal AI.'
            : 'BYOLLM disabled — Imperal AI managed routing is now active.'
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

  const handleSelectFallbackMode = async (mode: FallbackMode) => {
    if (cloudConfig.fallback_mode === mode || saving) return;
    const prevMode = cloudConfig.fallback_mode;
    setCloudConfig((prev) => ({ ...prev, fallback_mode: mode }));
    setErrorMsg(null);
    setErrorHint(null);
    setNoticeMsg(null);

    if (isPreviewRuntime()) {
      syncShellCloudConfig?.({ ...cloudConfig, fallback_mode: mode });
      return;
    }

    setSaving(true);
    try {
      const saved = await api.updateMyLlmConfig({ fallback_mode: mode });
      const normalized = normalizeCloudByollmConfig(saved);
      setCloudConfig(normalized);
      syncShellCloudConfig?.(normalized);
      refreshNativeTray();
      setNoticeMsg(
        mode === 'platform'
          ? isRu
            ? 'Фолбэк на платформу Imperal включён и сохранён.'
            : 'Platform fallback policy saved.'
          : isRu
            ? 'Строгий режим без фолбэка сохранён.'
            : 'Strict no-fallback policy saved.'
      );
      setTimeout(() => setNoticeMsg(null), 3500);
    } catch (e: unknown) {
      setCloudConfig((prev) => ({ ...prev, fallback_mode: prevMode }));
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

  const handleSaveModelsAndPolicy = async () => {
    setSaving(true);
    setErrorMsg(null);
    setErrorHint(null);
    setNoticeMsg(null);
    try {
      const saved = await api.updateMyLlmConfig({
        enabled: cloudConfig.enabled,
        fallback_mode: cloudConfig.fallback_mode,
        models: buildCloudByollmModelsPayload(cloudConfig.models),
      });
      const normalized = normalizeCloudByollmConfig(saved);
      setCloudConfig(normalized);
      setDirtyModels(false);
      syncShellCloudConfig?.(normalized);
      refreshNativeTray();
      setNoticeMsg(
        isRu
          ? 'Настройки BYOLLM сохранены и синхронизированы с аккаунтом.'
          : 'BYOLLM settings saved and synced across your account.'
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
        isRu
          ? 'Все облачные ключи удалены, включён режим платформы по умолчанию.'
          : 'All cloud BYOLLM keys removed. Platform default is now active.'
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
    const isLocal = Boolean(p.isLocal);
    const cloudInfo = !isLocal ? cloudConfig.providers?.[p.id as CloudByollmProviderId] : undefined;
    const isConnected = isLocal
      ? Boolean(byollm.is_local && byollm.enabled)
      : Boolean(cloudInfo?.has_key) || (p.id === 'openai_compatible' && Boolean(cloudInfo?.base_url));

    return (
      <button
        key={p.id}
        type="button"
        onClick={() => setSelectedAvatar(p.id)}
        className={`group flex flex-col items-center gap-1.5 rounded-xl border p-2 sm:p-2.5 min-w-0 transition-all ${
          isSelected
            ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10'
            : 'border-hair bg-card hover:border-default'
        }`}
        title={isRu ? p.descriptionRu : p.descriptionEn}
      >
        <div className="relative">
          <div
            className={`flex h-11 w-11 items-center justify-center rounded-full text-xs font-bold tracking-wide transition-all ${
              isConnected
                ? 'ring-2 ring-[var(--imp-color-success)] ring-offset-2 ring-offset-[var(--imp-color-bg-card)]'
                : isSelected
                  ? 'ring-2 ring-[var(--imp-color-primary)] ring-offset-2 ring-offset-[var(--imp-color-bg-card)]'
                  : 'border border-hair'
            }`}
            style={{ backgroundColor: p.accentBg, color: p.accentText }}
          >
            {p.monogram}
          </div>
          {isConnected && (
            <span
              className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--imp-color-success)] text-[var(--imp-color-text-on-primary)]"
              aria-label="Connected"
            >
              <CheckCircle2 className="h-3 w-3" />
            </span>
          )}
        </div>
        <span className="text-[11px] font-medium text-body truncate max-w-full">{p.shortLabel}</span>
        {p.recommended ? (
          <span className="text-[9px] font-semibold uppercase tracking-wider text-primary">
            {isRu ? 'Рек.' : 'Rec.'}
          </span>
        ) : isLocal ? (
          <span className="text-[9px] font-medium uppercase tracking-wider text-muted">
            {isRu ? 'На ПК' : 'On-device'}
          </span>
        ) : (
          <span className="text-[9px] text-muted">
            {isConnected ? (isRu ? 'Активен' : 'Ready') : '-'}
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
        <p className="text-[11px] text-muted mt-1.5">
          {isRu
            ? 'Уровень рассуждений не настраивается для этой модели.'
            : 'Reasoning effort is not configurable on this model.'}
        </p>
      );
    }

    return (
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-muted mr-1">
          {isRu ? 'Уровень рассуждений:' : 'Reasoning effort:'}
        </span>
        {REASONING_EFFORT_OPTIONS.map((opt) => (
          <button
            key={`${slot}-${opt.value}`}
            type="button"
            onClick={() => onChangeEffort(opt.value)}
            className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
              value === opt.value
                ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/15 text-body font-semibold'
                : 'border-hair bg-app text-muted hover:text-body'
            }`}
          >
            {isRu ? opt.labelRu : opt.labelEn}
          </button>
        ))}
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
          message: isRu
            ? `Модель подтвердила строгий structured output (${res.latency_ms ?? 0} мс).`
            : `Model passed strict structured-output check (${res.latency_ms ?? 0} ms).`,
        });
      } else {
        setCheckerTestResult({
          ok: false,
          message:
            res.message ||
            res.hint ||
            (isRu
              ? 'Модель не прошла проверку строгого структурированного вывода.'
              : 'Model did not pass strict structured-output verification.'),
        });
      }
    } catch (e: unknown) {
      setCheckerTestResult({
        ok: false,
        message:
          e instanceof ApiRequestError
            ? [e.detail, e.hint].filter(Boolean).join(' ')
            : isRu
              ? 'Не удалось выполнить живую проверку модели.'
              : 'Live structured-output verification failed.',
      });
    } finally {
      setTestingChecker(false);
    }
  };

  const mainSlot = cloudConfig.models.main_model;
  const fastSlot = cloudConfig.models.fast_model;
  const reasoningSlot = cloudConfig.models.reasoning_model;
  const checkerSlot = cloudConfig.models.answer_checker;
  const showByollmSettings = cloudConfig.enabled || byollmPanelExpanded;

  const handleSelectImperalMode = async () => {
    setByollmPanelExpanded(false);
    if (cloudConfig.enabled) {
      await handleToggleMasterEnabled();
    }
  };

  const handleSelectByollmMode = async () => {
    setByollmPanelExpanded(true);
    if (
      !cloudConfig.enabled &&
      connectedCloudProviders.length > 0 &&
      Boolean(mainSlot.provider && mainSlot.model)
    ) {
      await handleToggleMasterEnabled();
    }
  };

  return (
    <div className="w-full min-w-0 max-w-4xl mx-auto flex flex-col gap-4 sm:gap-5">
      {/* Canonical Master BYOLLM Card: Imperal AI | BYOLLM (synced across Panel, Desktop & Mobile) */}
      <div
        data-testid="byollm-master-card"
        className="rounded-2xl border border-hair bg-panel p-4 sm:p-5 flex flex-col gap-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                cloudConfig.enabled
                  ? 'bg-[var(--imp-color-success)]'
                  : 'bg-[var(--imp-color-primary)]'
              }`}
            />
            <span className="text-sm font-semibold text-body truncate">
              {cloudConfig.enabled
                ? isRu
                  ? 'Свой провайдер (BYOLLM)'
                  : 'Bring Your Own LLM (BYOLLM)'
                : isRu
                  ? 'Imperal AI · Управляемые модели'
                  : 'Imperal AI · Managed Models'}
            </span>
            {cloudConfig.enabled && mainSlot.model && (
              <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-hair bg-app px-2 py-0.5 text-[10px] font-mono text-muted truncate max-w-[220px]">
                <span>{getProviderMeta(mainSlot.provider)?.label || mainSlot.provider}</span>
                <span>·</span>
                <span className="truncate">{mainSlot.model.split('/').pop()}</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <UiBadge
              variant={cloudConfig.enabled ? 'success' : 'info'}
              label={
                cloudConfig.enabled
                  ? isRu
                    ? 'BYOLLM активен'
                    : 'BYOLLM Active'
                  : isRu
                    ? 'Imperal Cloud'
                    : 'Managed'
              }
            />
            {cloudConfig.enabled && (
              <UiBadge
                variant="default"
                label={
                  cloudConfig.fallback_mode === 'platform'
                    ? isRu
                      ? 'Фолбэк: Imperal'
                      : 'Fallback: Imperal'
                    : isRu
                      ? 'Без фолбэка'
                      : 'Strict'
                }
              />
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 min-w-0">
          <div
            role="tablist"
            aria-label={isRu ? 'Режим модели' : 'Model mode'}
            className="grid grid-cols-2 flex-1 rounded-xl border border-hair bg-app p-1 gap-1"
            data-testid="byollm-mode-switcher"
          >
            <button
              type="button"
              role="tab"
              aria-selected={!showByollmSettings}
              disabled={saving || loadingConfig}
              onClick={() => void handleSelectImperalMode()}
              data-testid="byollm-mode-imperal"
              className={`min-h-[40px] rounded-lg px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-50 ${
                !showByollmSettings
                  ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] shadow-sm'
                  : 'text-muted hover:text-body'
              }`}
            >
              Imperal AI
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={showByollmSettings}
              disabled={saving || loadingConfig}
              onClick={() => void handleSelectByollmMode()}
              data-testid="byollm-mode-byollm"
              className={`min-h-[40px] rounded-lg px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-50 inline-flex items-center justify-center gap-1.5 ${
                showByollmSettings
                  ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] shadow-sm'
                  : 'text-muted hover:text-body'
              }`}
            >
              <span>BYOLLM</span>
              {cloudConfig.enabled && (
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--imp-color-success)]" />
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadCloudConfig()}
            disabled={loadingConfig}
            className="min-h-[42px] min-w-[42px] inline-flex items-center justify-center rounded-xl border border-hair bg-card text-muted hover:text-body disabled:opacity-50 shrink-0"
            title={isRu ? 'Обновить настройки' : 'Refresh settings'}
            aria-label={isRu ? 'Обновить настройки' : 'Refresh settings'}
          >
            <RefreshCw className={`h-4 w-4 ${loadingConfig ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <p className="text-xs text-muted leading-relaxed">
            {!showByollmSettings
              ? isRu
                ? 'Управляемые модели Imperal Cloud активны на всех ваших устройствах (Panel, Desktop, Mobile). Нажмите BYOLLM, чтобы подключить свои ключи.'
                : 'Imperal Cloud managed models are active across all your surfaces (Panel, Desktop, Mobile). Tap BYOLLM to configure your own provider keys.'
              : cloudOnly
                ? isRu
                  ? 'Подключите свои API-ключи в облачном Vault — единая настройка для Panel, Desktop и Mobile.'
                  : 'Connect your own API keys in cloud Vault — synced across Panel, Desktop, and Mobile.'
                : isRu
                  ? 'Подключите свои API-ключи в облачном Vault (синхронизируется между Panel, Desktop и Mobile) или запустите локальные модели Ollama / LM Studio.'
                  : 'Connect your own API keys in cloud Vault (synced across Panel, Desktop, and Mobile) or run local Ollama / LM Studio models.'}
          </p>

          {showByollmSettings && !cloudConfig.enabled && connectedCloudProviders.length > 0 && (
            <button
              type="button"
              disabled={saving || loadingConfig}
              onClick={() => void handleToggleMasterEnabled()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--imp-color-success)] bg-[var(--imp-color-success)]/15 px-3 py-1.5 text-xs font-semibold text-body disabled:opacity-50 shrink-0"
            >
              <span className="h-2 w-2 rounded-full bg-[var(--imp-color-success)]" />
              <span>{isRu ? 'Активировать BYOLLM' : 'Activate BYOLLM'}</span>
            </button>
          )}
        </div>
      </div>

      {showByollmSettings && (
      <>
      {/* Section Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-panel p-1 border border-hair max-w-full">
          {(
            [
              ['providers', isRu ? 'Провайдеры' : 'Providers', KeyRound, connectedCloudProviders.length],
              ['models', isRu ? 'Модели и роли' : 'Models & Roles', Sliders, modelsBySlot.main_model.length || null],
              ['fallback', isRu ? 'Фолбэк и защита' : 'Fallback & Safety', Shield, null],
            ] as const
          ).map(([id, label, Icon, count]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setConfirmResetCloud(false);
                setSubTab(id);
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs transition-colors ${
                subTab === id
                  ? 'bg-card text-body font-semibold shadow-sm'
                  : 'text-muted hover:text-body'
              }`}
            >
              <Icon className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>{label}</span>
              {count !== null && count > 0 && (
                <span className="text-[10px] font-mono px-1.5 rounded bg-app text-muted">
                  {count}
                </span>
              )}
            </button>
          ))}
        </div>

        {subTab !== 'providers' && (
          <button
            type="button"
            onClick={handleSaveModelsAndPolicy}
            disabled={saving || loadingConfig}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>
              {saving
                ? isRu
                  ? 'Сохранение...'
                  : 'Saving...'
                : isRu
                  ? 'Сохранить настройки'
                  : 'Save Settings'}
            </span>
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="flex flex-col gap-1">
          <InlineError>{errorMsg}</InlineError>
          {errorHint && <p className="text-[11px] text-muted pl-1">{errorHint}</p>}
        </div>
      )}

      {noticeMsg && <UiAlert variant="success" message={noticeMsg} />}

      {loadingConfig ? (
        <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-3">
          <Skeleton height="20px" width="40%" label={isRu ? 'Загрузка настроек моделей' : 'Loading model settings'} />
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
              <div className="rounded-2xl border border-hair bg-panel p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-start justify-between gap-2 min-w-0">
                  <div className="min-w-0">
                    <h2 className="text-xs font-semibold text-body">
                      {isRu ? 'Выберите провайдера' : 'Choose a provider'}
                    </h2>
                    <p className="text-[11px] text-muted mt-0.5">
                      {isRu
                        ? 'Можно подключить несколько провайдеров одновременно и назначить разные модели на разные роли.'
                        : 'Connect multiple providers at once and assign different models to each role.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowMoreProviders((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline whitespace-nowrap shrink-0"
                  >
                    <span>{isRu ? 'Ещё провайдеры' : 'More providers'}</span>
                    {showMoreProviders ? (
                      <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    )}
                  </button>
                </div>

                <div className={`grid grid-cols-3 ${cloudOnly ? 'lg:grid-cols-5' : 'lg:grid-cols-6'} gap-2.5`}>
                  {visiblePrimaryProviders.map(renderAvatarButton)}
                </div>

                {showMoreProviders && (
                  <div className="pt-2 border-t border-hair">
                    <div className="text-[11px] text-muted mb-2">
                      {isRu
                        ? 'Дополнительные провайдеры и свой HTTPS-эндпоинт'
                        : 'Additional providers & custom HTTPS endpoint'}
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
                localConfig={byollm}
                setLocalConfig={setByollm}
                onCloudUpdated={handleCloudUpdated}
              />

              {/* Connected cloud providers summary */}
              {connectedCloudProviders.length > 0 && (
                <div className="rounded-xl border border-hair bg-card p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-primary" />
                    <span className="text-muted">
                      {isRu ? 'Подключённые провайдеры:' : 'Connected providers:'}
                    </span>
                    {connectedCloudProviders.map(([pid, info]) => {
                      const m = ALL_PROVIDERS.find((x) => x.id === pid);
                      const isSecondary = SECONDARY_PROVIDERS.some((x) => x.id === pid);
                      return (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => {
                            if (isSecondary) setShowMoreProviders(true);
                            setSelectedAvatar(pid as ProviderAvatarId);
                          }}
                          className="inline-flex items-center hover:opacity-85 transition-opacity"
                        >
                          <UiBadge
                            label={`${m?.label || pid}${info.models_count ? ` (${info.models_count})` : ''}`}
                            variant="success"
                          />
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => setSubTab('models')}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    {isRu ? 'Выбрать модели →' : 'Configure models →'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: MODELS & ROLES (P5) */}
          {subTab === 'models' && (
            <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-body">
                    {isRu ? 'Выбор моделей по ролям' : 'Model Assignment by Role'}
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    {isRu
                      ? 'Показаны только совместимые модели с поддержкой инструментов из живого каталога ваших подключённых провайдеров.'
                      : 'Showing live tool-capable compatible models discovered from your connected providers.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadModels(true)}
                  disabled={loadingModels || connectedCloudProviders.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-app px-3 py-1.5 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                  <span>{isRu ? 'Обновить каталог' : 'Refresh models'}</span>
                </button>
              </div>

              {modelsError && <InlineError>{modelsError}</InlineError>}

              {connectedCloudProviders.length === 0 ? (
                <UiEmpty
                  title={isRu ? 'Нет подключённых облачных провайдеров' : 'No cloud providers connected yet'}
                  description={
                    isRu
                      ? 'Сначала подключите OpenRouter, Claude, GPT, Gemini или Groq на вкладке «Провайдеры» - список совместимых моделей загрузится автоматически.'
                      : 'Connect OpenRouter, Claude, GPT, Gemini, or Groq on the Providers tab first to load your live compatible model catalog.'
                  }
                />
              ) : (
                <div className="flex flex-col gap-4">
                  {/* Main Model */}
                  <div className="rounded-xl border border-hair bg-card p-4">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {isRu ? 'Основная модель' : 'Main model'}
                        </div>
                        <div className="text-[11px] text-muted">
                          {isRu
                            ? 'Обязательна при включённом BYOLLM. Используется для основных диалогов и задач.'
                            : 'Required when BYOLLM is enabled. Used for primary conversations and tasks.'}
                        </div>
                      </div>
                      <UiBadge label={isRu ? 'Обязательно' : 'Required'} variant="primary" />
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
                  <div className="rounded-xl border border-hair bg-card p-4">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {isRu ? 'Быстрая модель' : 'Quick model'}
                        </div>
                        <div className="text-[11px] text-muted">
                          {isRu
                            ? 'Необязательно. Используется для быстрых лёгких запросов; если не выбрана - наследует основную.'
                            : 'Optional. Used for fast lightweight tasks; inherits Main model when unset.'}
                        </div>
                      </div>
                      <UiBadge label={isRu ? 'Опционально' : 'Optional'} variant="default" />
                    </div>
                    <ModelPicker
                      models={modelsBySlot.fast_model}
                      provider={fastSlot.provider}
                      model={fastSlot.model}
                      loading={loadingModels}
                      allowEmpty
                      emptyLabel={isRu ? 'Наследовать основную модель' : 'Inherit Main model'}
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
                  <div className="rounded-xl border border-hair bg-card p-4">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {isRu ? 'Модель рассуждений' : 'Reasoning model'}
                        </div>
                        <div className="text-[11px] text-muted">
                          {isRu
                            ? 'Необязательно. Используется для сложных аналитических задач; если не выбрана - наследует основную.'
                            : 'Optional. Used for deep analytical tasks; inherits Main model when unset.'}
                        </div>
                      </div>
                      <UiBadge label={isRu ? 'Опционально' : 'Optional'} variant="default" />
                    </div>
                    <ModelPicker
                      models={modelsBySlot.reasoning_model}
                      provider={reasoningSlot.provider}
                      model={reasoningSlot.model}
                      loading={loadingModels}
                      allowEmpty
                      emptyLabel={isRu ? 'Наследовать основную модель' : 'Inherit Main model'}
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
                  <div className="rounded-xl border border-hair bg-card p-4 flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {isRu ? 'Проверка ответов (Answer checker)' : 'Answer checker'}
                        </div>
                        <div className="text-[11px] text-muted">
                          {isRu
                            ? 'Проверяет качество и структуру ответов. Для своей модели обязательна поддержка строгого структурированного вывода.'
                            : 'Verifies response quality and format. Custom models must support strict structured output.'}
                        </div>
                      </div>
                      <div className="inline-flex rounded-lg border border-hair bg-app p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            setDirtyModels(true);
                            setCheckerTestResult(null);
                            setCloudConfig((prev) => ({
                              ...prev,
                              models: {
                                ...prev.models,
                                answer_checker: {
                                  ...prev.models.answer_checker,
                                  mode: 'platform',
                                },
                              },
                            }));
                          }}
                          className={`px-2.5 py-1 rounded-md transition-colors ${
                            checkerSlot.mode === 'platform'
                              ? 'bg-card text-body font-semibold'
                              : 'text-muted hover:text-body'
                          }`}
                        >
                          {isRu ? 'Платформа (рек.)' : 'Platform (rec.)'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDirtyModels(true);
                            setCheckerTestResult(null);
                            setCloudConfig((prev) => ({
                              ...prev,
                              models: {
                                ...prev.models,
                                answer_checker: {
                                  ...prev.models.answer_checker,
                                  mode: 'custom',
                                },
                              },
                            }));
                          }}
                          className={`px-2.5 py-1 rounded-md transition-colors ${
                            checkerSlot.mode === 'custom'
                              ? 'bg-card text-body font-semibold'
                              : 'text-muted hover:text-body'
                          }`}
                        >
                          {isRu ? 'Своя модель' : 'Custom model'}
                        </button>
                      </div>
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
                            isRu
                              ? 'Выберите модель с поддержкой structured output...'
                              : 'Select a model supporting structured output...'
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
                          <p className="text-[11px] text-muted">
                            {isRu
                              ? 'При сохранении сервер автоматически выполнит живую проверку структурированного вывода выбранной модели.'
                              : 'On save, the server runs a live structured-output verification before activating your custom checker.'}
                          </p>
                          <button
                            type="button"
                            onClick={() => void handleTestAnswerChecker()}
                            disabled={testingChecker || !checkerSlot.provider || !checkerSlot.model}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-app px-2.5 py-1 text-[11px] font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3 w-3 text-primary" />
                            <span>
                              {testingChecker
                                ? isRu
                                  ? 'Проверка...'
                                  : 'Testing...'
                                : isRu
                                  ? 'Проверить модель'
                                  : 'Test structured output'}
                            </span>
                          </button>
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
              <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-body">
                    {isRu ? 'Политика фолбэка при сбое вашего провайдера' : 'Provider Failure Fallback Policy'}
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    {isRu
                      ? 'Выберите поведение, если ваш внешний провайдер вернёт ошибку, исчерпает лимит или будет временно недоступен.'
                      : 'Choose what happens if your external provider fails, hits a rate limit, or is temporarily unreachable.'}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(
                    [
                      {
                        mode: 'platform' as FallbackMode,
                        titleEn: 'Fallback to Imperal platform (Default)',
                        titleRu: 'Фолбэк на систему Imperal (по умолчанию)',
                        descEn:
                          'If your provider fails, Imperal seamlessly completes the request using platform models. Standard platform model usage applies on fallback turns.',
                        descRu:
                          'Если ваш провайдер недоступен или вернул ошибку, наша система подхватит запрос автоматически. За резервные ходы действуют стандартные тарифы платформы.',
                      },
                      {
                        mode: 'error' as FallbackMode,
                        titleEn: 'Disable fallback - return clear error',
                        titleRu: 'Отключить фолбэк - показать ошибку с объяснением',
                        descEn:
                          'Never switch to platform models automatically. If your provider fails, you receive a clear explanation of what happened and why instead of switching models.',
                        descRu:
                          'Не переключаться на модели платформы автоматически. При сбое вашего провайдера сразу возвращается понятная ошибка с объяснением причины.',
                      },
                    ] as const
                  ).map((opt) => {
                    const active = cloudConfig.fallback_mode === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSelectFallbackMode(opt.mode)}
                        className={`rounded-xl border p-4 text-left transition-colors disabled:opacity-60 ${
                          active
                            ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10'
                            : 'border-hair bg-card hover:border-default'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-body">
                            {isRu ? opt.titleRu : opt.titleEn}
                          </span>
                          {active && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
                        </div>
                        <p className="text-[11px] text-muted mt-1.5 leading-relaxed">
                          {isRu ? opt.descRu : opt.descEn}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {cloudConfig.fallback_mode === 'platform' && (
                  <UiAlert
                    variant="info"
                    message={
                      isRu
                        ? 'При использовании вашего ключа вы напрямую оплачиваете своего LLM-провайдера. Инструменты, кадры и сервисы платформы тарифицируются по правилам вашего плана; модели платформы задействуются только при фолбэке.'
                        : 'With your own key, you pay your LLM provider directly for model inference. Platform actions, frames, and tools follow your plan rates; platform models are used only on fallback.'
                    }
                  />
                )}
              </div>

              {/* Security & Reset card */}
              <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3 max-w-xl">
                  <Shield className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                  <div className="text-xs text-muted leading-relaxed">
                    <strong className="text-body font-semibold">
                      {isRu ? 'Изоляция ключей: ' : 'Key isolation: '}
                    </strong>
                    {isRu
                      ? 'Облачные ключи хранятся только в вашем личном Vault и никогда не возвращаются в интерфейс. Локальный режим работает напрямую с 127.0.0.1 и не отправляет ключи в облако.'
                      : 'Cloud keys live exclusively in your personal Vault and are never returned to the client UI. Local mode connects only to loopback addresses (127.0.0.1) on this machine.'}
                  </div>
                </div>

                {confirmResetCloud ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[var(--imp-color-danger)]">
                      {isRu ? 'Удалить все ключи из Vault?' : 'Delete all keys from Vault?'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setConfirmResetCloud(false)}
                      disabled={saving}
                      className="inline-flex items-center rounded-lg border border-hair bg-app px-3 py-1.5 text-xs font-medium text-muted hover:text-body disabled:opacity-50"
                    >
                      {isRu ? 'Отмена' : 'Cancel'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleResetAllCloud()}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--imp-color-danger)] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{isRu ? 'Да, удалить' : 'Confirm delete'}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmResetCloud(true)}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--imp-color-danger)]/40 px-3 py-2 text-xs font-medium text-[var(--imp-color-danger)] hover:bg-[var(--imp-color-danger)]/10 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{isRu ? 'Удалить все облачные ключи' : 'Remove all cloud keys'}</span>
                  </button>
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
