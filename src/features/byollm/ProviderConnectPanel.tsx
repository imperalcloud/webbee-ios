import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Play,
  RefreshCw,
  Shield,
  Trash2,
  X,
  Loader2,
  Cpu,
} from 'lucide-react';
import { ActionProgress, InlineError } from '@imperal/ui-kit';
import type {
  ByollmConfig,
  CloudByollmConfig,
  CloudByollmModel,
  CloudByollmProviderId,
  CloudByollmTestResponse,
  LocalProviderProbe,
  OAuthLoopbackResult,
  OAuthLoopbackSession,
} from '../../types';
import { api, ApiRequestError } from '../../lib/api';
import { invokeCommand, isTauriRuntime } from '../../lib/bridge';
import { UiAlert, UiBadge, useI18n } from '../../lib/ui-helpers';
import {
  ProviderMeta,
  normalizeCloudByollmConfig,
  sanitizeCandidateKey,
  validateCustomEndpointUrl,
  validateKeyFormat,
} from './byollmMeta';

export interface ProviderConnectPanelProps {
  meta: ProviderMeta;
  cloudConfig: CloudByollmConfig | null;
  localConfig: ByollmConfig;
  setLocalConfig: React.Dispatch<React.SetStateAction<ByollmConfig>>;
  onCloudUpdated: (next: CloudByollmConfig, discoveredModels?: CloudByollmModel[]) => void;
  onClose?: () => void;
}

async function openExternalBrowser(url: string): Promise<void> {
  if (isTauriRuntime()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export const ProviderConnectPanel: React.FC<ProviderConnectPanelProps> = ({
  meta,
  cloudConfig,
  localConfig,
  setLocalConfig,
  onCloudUpdated,
  onClose,
}) => {
  const { locale } = useI18n();
  const isRu = locale === 'ru';

  const isLocal = Boolean(meta.isLocal);
  const cloudProvId = isLocal ? null : (meta.id as CloudByollmProviderId);
  const existing = cloudProvId ? cloudConfig?.providers?.[cloudProvId] : undefined;

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState(existing?.base_url || '');
  const [showManualForOAuth, setShowManualForOAuth] = useState(false);

  const [busyAction, setBusyAction] = useState<'none' | 'oauth' | 'test' | 'save' | 'disconnect'>('none');
  const [oauthSessionId, setOauthSessionId] = useState<string | null>(null);
  const oauthSessionIdRef = useRef<string | null>(null);
  const oauthCancelledRef = useRef(false);
  const activeProviderRef = useRef(meta.id);
  const [progressStep, setProgressStep] = useState<string>('');
  const [testResult, setTestResult] = useState<CloudByollmTestResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Local mode state
  const [localProbes, setLocalProbes] = useState<LocalProviderProbe[]>([]);
  const [detectingLocal, setDetectingLocal] = useState(false);
  const [testingLocal, setTestingLocal] = useState(false);
  const [localTestRes, setLocalTestRes] = useState<{
    ok: boolean;
    latency_ms?: number;
    models?: string[];
    error?: string;
  } | null>(null);

  useEffect(() => {
    activeProviderRef.current = meta.id;
    oauthCancelledRef.current = true;
    const pendingOAuth = oauthSessionIdRef.current;
    if (pendingOAuth) {
      oauthSessionIdRef.current = null;
      setOauthSessionId(null);
      void invokeCommand('cancel_openrouter_oauth_loopback', { sessionId: pendingOAuth }).catch(
        () => {}
      );
    }
    setBusyAction('none');
    setProgressStep('');
    setApiKeyInput('');
    setBaseUrlInput(existing?.base_url || '');
    setTestResult(null);
    setLocalTestRes(null);
    setErrorMsg(null);
    setErrorHint(null);
    setSuccessMsg(null);
    setShowManualForOAuth(false);
  }, [meta.id]);

  useEffect(() => {
    setBaseUrlInput(existing?.base_url || '');
  }, [existing?.base_url]);

  useEffect(() => {
    return () => {
      oauthCancelledRef.current = true;
      const pendingOAuth = oauthSessionIdRef.current;
      if (pendingOAuth) {
        oauthSessionIdRef.current = null;
        void invokeCommand('cancel_openrouter_oauth_loopback', { sessionId: pendingOAuth }).catch(
          () => {}
        );
      }
    };
  }, []);

  const runLocalDetect = async () => {
    setDetectingLocal(true);
    try {
      const probes = await invokeCommand<LocalProviderProbe[]>('detect_local_llm_servers');
      if (Array.isArray(probes)) {
        setLocalProbes(probes);
      }
    } catch {
      setLocalProbes([]);
    } finally {
      setDetectingLocal(false);
    }
  };

  useEffect(() => {
    if (isLocal) {
      void runLocalDetect();
    }
  }, [isLocal]);

  const handleOpenRouterOAuth = async () => {
    setErrorMsg(null);
    setErrorHint(null);
    setSuccessMsg(null);
    setTestResult(null);

    if (!isTauriRuntime()) {
      setShowManualForOAuth(true);
      setErrorMsg(
        isRu
          ? 'OAuth в 1 клик доступен в настольном приложении Webbee Desktop. В веб-предпросмотре введите API-ключ вручную ниже.'
          : '1-click OAuth requires the Webbee Desktop app. Enter an API key manually below in web preview.'
      );
      return;
    }

    const startedProvider = meta.id;
    oauthCancelledRef.current = false;
    setBusyAction('oauth');
    setProgressStep(
      isRu ? 'Запуск локального OAuth-приёмника...' : 'Starting local OAuth callback listener...'
    );

    let session: OAuthLoopbackSession | null = null;
    const isAborted = () =>
      oauthCancelledRef.current || activeProviderRef.current !== startedProvider;

    try {
      session = await invokeCommand<OAuthLoopbackSession>('start_openrouter_oauth_loopback');
      if (isAborted()) {
        void invokeCommand('cancel_openrouter_oauth_loopback', { sessionId: session.session_id }).catch(
          () => {}
        );
        return;
      }
      oauthSessionIdRef.current = session.session_id;
      setOauthSessionId(session.session_id);

      setProgressStep(
        isRu ? 'Подготовка PKCE-сессии OpenRouter...' : 'Creating OpenRouter PKCE session...'
      );
      const start = await api.startOpenRouterOAuth(session.callback_url);
      if (isAborted()) {
        void invokeCommand('cancel_openrouter_oauth_loopback', { sessionId: session.session_id }).catch(
          () => {}
        );
        return;
      }
      const authUrl = (start.authorize_url || start.auth_url || '').trim();
      if (!authUrl) {
        throw new Error(
          isRu
            ? 'Шлюз не вернул ссылку авторизации OpenRouter.'
            : 'Gateway did not return an OpenRouter authorization URL.'
        );
      }

      setProgressStep(
        isRu
          ? 'Ожидание подтверждения в браузере...'
          : 'Waiting for authorization in your browser...'
      );
      await openExternalBrowser(authUrl);
      if (isAborted()) {
        void invokeCommand('cancel_openrouter_oauth_loopback', { sessionId: session.session_id }).catch(
          () => {}
        );
        return;
      }

      const cb = await invokeCommand<OAuthLoopbackResult>('wait_openrouter_oauth_loopback', {
        sessionId: session.session_id,
        timeoutSecs: 180,
      });
      oauthSessionIdRef.current = null;
      setOauthSessionId(null);

      if (isAborted()) {
        return;
      }

      if (!cb.ok || !cb.code) {
        setErrorMsg(
          cb.error ||
            (isRu ? 'Авторизация OpenRouter не завершена.' : 'OpenRouter authorization was not completed.')
        );
        return;
      }

      setProgressStep(
        isRu
          ? 'Сохранение ключа в личное хранилище и загрузка моделей...'
          : 'Saving key securely and loading compatible models...'
      );
      const exchanged = await api.exchangeOpenRouterOAuth(cb.code, cb.state || start.state);
      const updatedRaw = exchanged.config || (await api.getMyLlmConfig());
      const updated = normalizeCloudByollmConfig(updatedRaw);
      onCloudUpdated(updated, exchanged.models);
      if (!isAborted()) {
        setSuccessMsg(
          isRu
            ? `OpenRouter подключён (${exchanged.key_hint}) - найдено ${exchanged.models_count} совместимых моделей.`
            : `OpenRouter connected (${exchanged.key_hint}) - ${exchanged.models_count} compatible models ready.`
        );
      }
    } catch (e: unknown) {
      if (session?.session_id) {
        void invokeCommand('cancel_openrouter_oauth_loopback', { sessionId: session.session_id }).catch(
          () => {}
        );
      }
      oauthSessionIdRef.current = null;
      setOauthSessionId(null);
      if (!isAborted()) {
        if (e instanceof ApiRequestError) {
          setErrorMsg(e.detail);
          setErrorHint(e.hint || null);
        } else {
          setErrorMsg(String(e));
        }
      }
    } finally {
      if (activeProviderRef.current === startedProvider) {
        setBusyAction('none');
        setProgressStep('');
      }
    }
  };

  const handleCancelOAuth = async () => {
    oauthCancelledRef.current = true;
    const activeId = oauthSessionIdRef.current || oauthSessionId;
    oauthSessionIdRef.current = null;
    setOauthSessionId(null);
    setBusyAction('none');
    setProgressStep('');
    if (activeId) {
      await invokeCommand('cancel_openrouter_oauth_loopback', { sessionId: activeId }).catch(
        () => {}
      );
    }
  };

  const handleTestCloud = async () => {
    if (!cloudProvId) return;
    setErrorMsg(null);
    setErrorHint(null);
    setSuccessMsg(null);
    setTestResult(null);

    const trimmedKey = apiKeyInput.trim();
    const trimmedUrl = baseUrlInput.trim();
    let cleanedKey = trimmedKey ? sanitizeCandidateKey(trimmedKey) : '';

    if (meta.requiresBaseUrl) {
      const urlErr = validateCustomEndpointUrl(trimmedUrl, locale);
      if (urlErr) {
        setErrorMsg(urlErr);
        return;
      }
    }

    if (trimmedKey) {
      const formatCheck = validateKeyFormat(cloudProvId, trimmedKey, locale);
      if (!formatCheck.ok) {
        setErrorMsg(formatCheck.message || (isRu ? 'Неверный формат ключа.' : 'Invalid key format.'));
        setErrorHint(formatCheck.hint || null);
        return;
      }
      cleanedKey = formatCheck.cleaned;
    } else if (!existing?.has_key && cloudProvId !== 'openai_compatible') {
      setErrorMsg(isRu ? 'Введите API-ключ для проверки.' : 'Enter an API key to test.');
      return;
    }

    setBusyAction('test');
    setProgressStep(
      isRu
        ? 'Проверка формата → авторизация → каталог моделей → тест инструментов...'
        : 'Format check → Auth → Live models → Tool-calling probe...'
    );

    try {
      const res = await api.testMyLlm({
        provider: cloudProvId,
        api_key: cleanedKey || undefined,
        base_url: meta.requiresBaseUrl ? trimmedUrl : undefined,
      });
      setTestResult(res);
      if (!res.ok) {
        setErrorMsg(res.message || (isRu ? 'Проверка не пройдена.' : 'Verification failed.'));
        setErrorHint(res.hint || null);
      }
    } catch (e: unknown) {
      if (e instanceof ApiRequestError) {
        setErrorMsg(e.detail);
        setErrorHint(e.hint || null);
      } else {
        setErrorMsg(String(e));
      }
    } finally {
      setBusyAction('none');
      setProgressStep('');
    }
  };

  const handleSaveCloud = async () => {
    if (!cloudProvId) return;
    setErrorMsg(null);
    setErrorHint(null);
    setSuccessMsg(null);

    const trimmedKey = apiKeyInput.trim();
    const trimmedUrl = baseUrlInput.trim();
    let cleanedKey = trimmedKey ? sanitizeCandidateKey(trimmedKey) : '';

    if (meta.requiresBaseUrl) {
      const urlErr = validateCustomEndpointUrl(trimmedUrl, locale);
      if (urlErr) {
        setErrorMsg(urlErr);
        return;
      }
    }

    if (trimmedKey) {
      const formatCheck = validateKeyFormat(cloudProvId, trimmedKey, locale);
      if (!formatCheck.ok) {
        setErrorMsg(formatCheck.message || (isRu ? 'Неверный формат ключа.' : 'Invalid key format.'));
        setErrorHint(formatCheck.hint || null);
        return;
      }
      cleanedKey = formatCheck.cleaned;
    } else if (!existing?.has_key && cloudProvId !== 'openai_compatible') {
      setErrorMsg(isRu ? 'Введите API-ключ перед сохранением.' : 'Enter an API key before saving.');
      return;
    }

    setBusyAction('save');
    setProgressStep(
      isRu ? 'Сохранение ключа в защищённое хранилище...' : 'Saving key to your account vault...'
    );
    try {
      const providerPayload: Record<string, unknown> = {
        auth_mode: existing?.auth_mode === 'oauth_pkce' && !cleanedKey ? 'oauth_pkce' : 'api_key',
      };
      if (cleanedKey) providerPayload.api_key = cleanedKey;
      if (meta.requiresBaseUrl) providerPayload.base_url = trimmedUrl;

      const updatedRaw = await api.updateMyLlmConfig({
        providers: {
          [cloudProvId]: providerPayload,
        },
      });
      const updated = normalizeCloudByollmConfig(updatedRaw);
      setApiKeyInput('');
      onCloudUpdated(updated, testResult?.ok ? testResult.models : undefined);
      setSuccessMsg(
        isRu
          ? `${meta.label} сохранён и синхронизирован с аккаунтом.`
          : `${meta.label} saved and synced to your account.`
      );
    } catch (e: unknown) {
      if (e instanceof ApiRequestError) {
        setErrorMsg(e.detail);
        setErrorHint(e.hint || null);
      } else {
        setErrorMsg(String(e));
      }
    } finally {
      setBusyAction('none');
      setProgressStep('');
    }
  };

  const handleDisconnectCloud = async () => {
    if (!cloudProvId) return;
    setErrorMsg(null);
    setErrorHint(null);
    setSuccessMsg(null);
    setBusyAction('disconnect');
    try {
      const res = await api.deleteMyLlmProviderKey(cloudProvId);
      setApiKeyInput('');
      setTestResult(null);
      onCloudUpdated(normalizeCloudByollmConfig(res.config));
      setSuccessMsg(
        isRu ? `Ключ ${meta.label} удалён.` : `${meta.label} key removed.`
      );
    } catch (e: unknown) {
      setErrorMsg(e instanceof ApiRequestError ? e.detail : String(e));
    } finally {
      setBusyAction('none');
    }
  };

  // Local mode handlers
  const handleTestLocal = async () => {
    setTestingLocal(true);
    setLocalTestRes(null);
    try {
      const res = await invokeCommand<{
        ok: boolean;
        endpoint: string;
        latency_ms: number;
        models: string[];
        error?: string;
      }>('test_local_llm_proxy', {
        endpoint: localConfig.base_url || 'http://127.0.0.1:11434',
      });
      setLocalTestRes(res);
      if (res.ok && res.models.length > 0 && !localConfig.model) {
        setLocalConfig((prev) => ({ ...prev, model: res.models[0] }));
      }
    } catch (e: unknown) {
      setLocalTestRes({ ok: false, error: String(e) });
    } finally {
      setTestingLocal(false);
    }
  };

  const handleSaveLocal = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await invokeCommand('save_byollm_config', {
        config: {
          enabled: true,
          mode: 'byollm',
          provider: localConfig.provider || 'ollama',
          model: localConfig.model,
          base_url: localConfig.base_url || 'http://127.0.0.1:11434',
          is_local: true,
          fallback: localConfig.fallback || 'platform',
        },
      });
      setLocalConfig((prev) => ({ ...prev, enabled: true, mode: 'byollm', is_local: true }));
      setSuccessMsg(
        isRu
          ? 'Локальная конфигурация сохранена на этом компьютере.'
          : 'Local LLM configuration saved on this machine.'
      );
    } catch (e: unknown) {
      setErrorMsg(String(e));
    }
  };

  const handleDisableLocal = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await invokeCommand('save_byollm_config', {
        config: {
          enabled: false,
          mode: 'imperal',
          provider: localConfig.provider || 'ollama',
          model: localConfig.model,
          base_url: localConfig.base_url || 'http://127.0.0.1:11434',
          is_local: false,
          fallback: localConfig.fallback || 'platform',
        },
      });
      setLocalConfig((prev) => ({ ...prev, enabled: false, mode: 'imperal', is_local: false }));
      setSuccessMsg(
        isRu
          ? 'Локальный режим отключён.'
          : 'Local LLM mode disabled.'
      );
    } catch (e: unknown) {
      setErrorMsg(String(e));
    }
  };

  if (isLocal) {
    const activeProbe = localProbes.find(
      (p) => (localConfig.base_url || '').replace(/\/+$/, '') === p.endpoint
    );
    const availableLocalModels = Array.from(
      new Set([
        ...(localTestRes?.ok && Array.isArray(localTestRes.models) ? localTestRes.models : []),
        ...(activeProbe?.models || []),
      ])
    ).filter(Boolean);

    return (
      <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="h-10 w-10 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
              style={{ background: meta.accentBg, color: meta.accentText }}
            >
              <Cpu className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-body">
                {isRu ? 'Локальные модели (Ollama / LM Studio)' : 'Local Models (Ollama / LM Studio)'}
              </h3>
              <p className="text-xs text-muted mt-0.5">
                {isRu ? meta.descriptionRu : meta.descriptionEn}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={runLocalDetect}
              disabled={detectingLocal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-app px-2.5 py-1.5 text-xs text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${detectingLocal ? 'animate-spin' : ''}`} />
              <span>{isRu ? 'Найти серверы' : 'Auto-detect'}</span>
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-muted hover:text-body hover:bg-app"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {localProbes.map((probe) => {
            const active = (localConfig.base_url || '').replace(/\/+$/, '') === probe.endpoint;
            return (
              <button
                key={probe.id}
                type="button"
                onClick={() =>
                  setLocalConfig((prev) => ({
                    ...prev,
                    provider: probe.id === 'lm_studio' ? 'lm_studio' : 'ollama',
                    is_local: true,
                    base_url: probe.endpoint,
                    model: probe.models[0] || prev.model,
                  }))
                }
                className={`rounded-xl border p-3.5 text-left transition-colors ${
                  active
                    ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/8'
                    : 'border-hair bg-app hover:border-default'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-body">{probe.label}</span>
                  <UiBadge
                    label={
                      probe.ok
                        ? isRu
                          ? `Онлайн (${probe.models.length})`
                          : `Online (${probe.models.length})`
                        : isRu
                          ? 'Не найден'
                          : 'Offline'
                    }
                    variant={probe.ok ? 'success' : 'default'}
                    size="sm"
                    dot={probe.ok}
                  />
                </div>
                <div className="text-[11px] font-mono text-muted mt-1">{probe.endpoint}</div>
                {probe.models.length > 0 && (
                  <div className="text-[10px] font-mono text-muted mt-2 truncate">
                    {probe.models.slice(0, 3).join(', ')}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block text-muted mb-1 font-medium">
              {isRu ? 'Локальный URL' : 'Loopback Endpoint URL'}
            </label>
            <input
              type="text"
              value={localConfig.base_url || ''}
              onChange={(e) => setLocalConfig((prev) => ({ ...prev, base_url: e.target.value }))}
              placeholder="http://127.0.0.1:11434"
              className="w-full rounded-lg border border-hair bg-app px-3 py-2 text-body font-mono focus:outline-none focus:border-[var(--imp-color-primary)]"
            />
          </div>
          <div>
            <label className="block text-muted mb-1 font-medium">
              {isRu ? 'Идентификатор модели' : 'Model Identifier'}
            </label>
            {availableLocalModels.length > 0 && (
              <select
                value={availableLocalModels.includes(localConfig.model || '') ? localConfig.model || '' : ''}
                onChange={(e) => {
                  if (e.target.value) {
                    setLocalConfig((prev) => ({ ...prev, model: e.target.value }));
                  }
                }}
                className="w-full rounded-lg border border-hair bg-app px-3 py-2 text-body font-mono focus:outline-none focus:border-[var(--imp-color-primary)] mb-1.5"
              >
                <option value="">
                  {isRu
                    ? `Выбрать из найденных (${availableLocalModels.length})...`
                    : `Pick detected model (${availableLocalModels.length})...`}
                </option>
                {availableLocalModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            )}
            <input
              type="text"
              value={localConfig.model || ''}
              onChange={(e) => setLocalConfig((prev) => ({ ...prev, model: e.target.value }))}
              placeholder="qwen2.5-coder:32b"
              className="w-full rounded-lg border border-hair bg-app px-3 py-2 text-body font-mono focus:outline-none focus:border-[var(--imp-color-primary)]"
            />
          </div>
        </div>

        {localTestRes && (
          <UiAlert
            variant={localTestRes.ok ? 'success' : 'error'}
            title={
              localTestRes.ok
                ? isRu
                  ? `Подключение подтверждено (${localTestRes.latency_ms ?? 0} мс)`
                  : `Connection verified (${localTestRes.latency_ms ?? 0} ms)`
                : isRu
                  ? 'Локальный сервер недоступен'
                  : 'Local server unreachable'
            }
            message={
              localTestRes.ok
                ? localTestRes.models?.length
                  ? `${isRu ? 'Модели' : 'Models'}: ${localTestRes.models.slice(0, 6).join(', ')}`
                  : isRu
                    ? 'Сервер отвечает, но список моделей пуст.'
                    : 'Server responded, but no models were listed.'
                : localTestRes.error || 'Connection failed'
            }
          />
        )}

        {errorMsg && <InlineError>{errorMsg}</InlineError>}
        {successMsg && <UiAlert variant="success" message={successMsg} />}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={handleTestLocal}
            disabled={testingLocal}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-app px-3 py-2 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5 text-primary" />
            <span>
              {testingLocal
                ? isRu
                  ? 'Проверка...'
                  : 'Probing...'
                : isRu
                  ? 'Проверить подключение'
                  : 'Test Local Connection'}
            </span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {localConfig.enabled && localConfig.is_local && (
              <button
                type="button"
                onClick={handleDisableLocal}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-app px-3 py-2 text-xs font-medium text-muted hover:text-body hover:border-default"
              >
                <span>{isRu ? 'Отключить локальный режим' : 'Disable Local'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleSaveLocal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{isRu ? 'Сохранить локально' : 'Save Local Settings'}</span>
            </button>
          </div>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl border border-hair bg-app p-3 text-[11px] text-muted">
          <Shield className="h-3.5 w-3.5 text-primary mt-0.5 shrink-0" />
          <span>
            {isRu
              ? 'Локальный режим проверяет подключение к Ollama / LM Studio на этой машине (loopback / локальная сеть). Облачные ходы агента сейчас маршрутизируются через облачных провайдеров BYOLLM или Imperal AI.'
              : 'Local mode verifies connectivity to Ollama / LM Studio on this machine (loopback / LAN). Cloud agent turns currently route through cloud BYOLLM providers or Imperal AI.'}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className="h-10 w-10 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
            style={{ background: meta.accentBg, color: meta.accentText }}
          >
            {meta.monogram}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-body">{meta.label}</h3>
              {existing?.has_key && (
                <UiBadge
                  label={
                    existing.auth_mode === 'oauth_pkce'
                      ? isRu
                        ? 'OAuth подключён'
                        : 'Connected via OAuth'
                      : isRu
                        ? 'Подключён'
                        : 'Connected'
                  }
                  variant="success"
                  size="sm"
                  dot
                />
              )}
              {meta.recommended && !existing?.has_key && (
                <UiBadge label={isRu ? 'Рекомендуем' : 'Recommended'} variant="primary" size="sm" />
              )}
            </div>
            <p className="text-xs text-muted mt-0.5">
              {isRu ? meta.descriptionRu : meta.descriptionEn}
            </p>
          </div>
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted hover:text-body hover:bg-app"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {existing?.has_key && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hair bg-app px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-muted">
            <KeyRound className="h-3.5 w-3.5 text-primary" />
            <span>{isRu ? 'Сохранённый ключ:' : 'Saved key:'}</span>
            <code className="font-mono text-body">{existing.key_hint || '••••••••'}</code>
            {typeof existing.models_count === 'number' && existing.models_count > 0 && (
              <span className="text-[11px] text-muted">
                · {existing.models_count} {isRu ? 'моделей' : 'models'}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleDisconnectCloud}
            disabled={busyAction !== 'none'}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--imp-color-danger)] hover:underline disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            <span>{isRu ? 'Отключить / удалить ключ' : 'Disconnect / remove key'}</span>
          </button>
        </div>
      )}

      {/* OpenRouter 1-Click OAuth PKCE */}
      {meta.supportsOAuth && (
        <div className="rounded-xl border border-[var(--imp-color-primary)]/30 bg-[var(--imp-color-primary)]/5 p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-body">
                {isRu ? 'Подключение OpenRouter в 1 клик (OAuth PKCE)' : '1-Click OpenRouter Sign-In (OAuth PKCE)'}
              </div>
              <p className="text-[11px] text-muted mt-0.5 leading-relaxed">
                {isRu
                  ? 'Авторизуйтесь в аккаунте OpenRouter и задайте лимит расходов. Ключ сохраняется напрямую на сервере и не попадает на диск.'
                  : 'Sign in with your OpenRouter account and optionally set a spending limit. Your key is stored directly in your account vault without touching disk.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {busyAction === 'oauth' ? (
                <button
                  type="button"
                  onClick={handleCancelOAuth}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-panel px-3 py-2 text-xs font-medium text-body hover:border-[var(--imp-color-danger)]"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>{isRu ? 'Отменить' : 'Cancel'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleOpenRouterOAuth}
                  disabled={busyAction !== 'none'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-50"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>
                    {existing?.has_key
                      ? isRu
                        ? 'Переподключить через OpenRouter'
                        : 'Reconnect with OpenRouter'
                      : isRu
                        ? 'Подключить через OpenRouter'
                        : 'Connect with OpenRouter'}
                  </span>
                </button>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowManualForOAuth((v) => !v)}
            className="self-start text-[11px] text-muted hover:text-body underline"
          >
            {showManualForOAuth
              ? isRu
                ? 'Скрыть ручной ввод API-ключа'
                : 'Hide manual API key entry'
              : isRu
                ? 'Или ввести API-ключ вручную'
                : 'Or enter an API key manually'}
          </button>
        </div>
      )}

      {/* Manual API Key / Custom HTTPS Endpoint */}
      {(!meta.supportsOAuth || showManualForOAuth) && (
        <div className="flex flex-col gap-3 text-xs">
          {meta.requiresBaseUrl && (
            <div>
              <label className="block text-muted mb-1 font-medium">
                {isRu ? 'HTTPS Base URL' : 'Public HTTPS Base URL'}
              </label>
              <input
                type="url"
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
                placeholder="https://api.example.com/v1"
                className="w-full rounded-lg border border-hair bg-app px-3 py-2 text-body font-mono focus:outline-none focus:border-[var(--imp-color-primary)]"
              />
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-muted font-medium">
                {isRu ? 'API-ключ (только запись)' : 'API Key (write-only)'}
              </label>
              {meta.consoleUrl && (
                <button
                  type="button"
                  onClick={() => void openExternalBrowser(meta.consoleUrl!)}
                  className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                >
                  <span>{isRu ? meta.consoleLabelRu : meta.consoleLabelEn}</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
            <input
              type="password"
              autoComplete="off"
              value={apiKeyInput}
              onChange={(e) => {
                setApiKeyInput(e.target.value);
                setTestResult(null);
              }}
              placeholder={
                existing?.has_key
                  ? isRu
                    ? 'Оставьте пустым, чтобы сохранить текущий ключ'
                    : 'Leave blank to keep existing key'
                  : meta.keyPlaceholder || 'sk-...'
              }
              className="w-full rounded-lg border border-hair bg-app px-3 py-2 text-body font-mono focus:outline-none focus:border-[var(--imp-color-primary)]"
            />
            {meta.keyPrefixHint && (
              <p className="text-[11px] text-muted mt-1">
                {isRu
                  ? `Ожидаемый формат: ${meta.keyPrefixHint}`
                  : `Expected format: ${meta.keyPrefixHint}`}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={handleTestCloud}
              disabled={busyAction !== 'none'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-app px-3 py-2 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50"
            >
              {busyAction === 'test' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : (
                <Play className="h-3.5 w-3.5 text-primary" />
              )}
              <span>
                {busyAction === 'test'
                  ? isRu
                    ? 'Проверка...'
                    : 'Verifying...'
                  : isRu
                    ? 'Проверить ключ и модели'
                    : 'Verify Key & Models'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleSaveCloud}
              disabled={busyAction !== 'none'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>
                {testResult?.ok
                  ? isRu
                    ? 'Сохранить и использовать'
                    : 'Save & Use'
                  : isRu
                    ? 'Сохранить провайдера'
                    : 'Save Provider'}
              </span>
            </button>
          </div>
        </div>
      )}

      {busyAction !== 'none' && progressStep && (
        <ActionProgress label={progressStep} />
      )}

      {errorMsg && (
        <div className="flex flex-col gap-1">
          <InlineError>{errorMsg}</InlineError>
          {errorHint && <p className="text-[11px] text-muted pl-1">{errorHint}</p>}
        </div>
      )}

      {testResult?.ok && (
        <UiAlert
          variant="success"
          title={
            isRu
              ? `Проверка пройдена (${testResult.latency_ms} мс)`
              : `Verification passed (${testResult.latency_ms} ms)`
          }
          message={
            isRu
              ? `Найдено совместимых моделей: ${testResult.models_count ?? 0}. Модель ${testResult.model || '-'} поддерживает вызов инструментов.`
              : `${testResult.models_count ?? 0} compatible models found. ${testResult.model || 'Model'} passed live tool-calling check.`
          }
        />
      )}

      {successMsg && <UiAlert variant="success" message={successMsg} />}
    </div>
  );
};
