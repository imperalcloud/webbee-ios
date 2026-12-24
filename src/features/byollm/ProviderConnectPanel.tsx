import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Play,
  Trash2,
  X,
  Loader2,
} from 'lucide-react';
import { ActionProgress, InlineError } from '@imperal/ui-kit';
import type { CloudByollmConfig, CloudByollmModel, CloudByollmProviderId, CloudByollmTestResponse, OAuthLoopbackResult, OAuthLoopbackSession } from '@imperal/ui-kit/work';
import { api, ApiRequestError } from '../../lib/api';
import { invokeCommand, isTauriRuntime, openExternalUrl } from '../../lib/bridge';
import { UiAlert, UiBadge, useI18n } from '../../lib/ui-helpers';
import { ProviderMeta, normalizeCloudByollmConfig, providerConsoleLabel, providerDescription, sanitizeCandidateKey, validateCustomEndpointUrl, validateKeyFormat } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import { Button, IconButton, Input } from '@imperal/ui-kit/controls';

export interface ProviderConnectPanelProps {
  meta: ProviderMeta;
  cloudConfig: CloudByollmConfig | null;
  onCloudUpdated: (next: CloudByollmConfig, discoveredModels?: CloudByollmModel[]) => void;
  onClose?: () => void;
}

async function openExternalBrowser(url: string): Promise<void> {
  await openExternalUrl(url);
}

export const ProviderConnectPanel: React.FC<ProviderConnectPanelProps> = ({
  meta,
  cloudConfig,
  onCloudUpdated,
  onClose,
}) => {
  useI18n(); // re-render when the language changes

  const cloudProvId = meta.id as CloudByollmProviderId;
  const existing = cloudProvId ? cloudConfig?.providers?.[cloudProvId] : undefined;

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState(existing?.base_url || '');
  const [showManualForOAuth, setShowManualForOAuth] = useState(() => Boolean(meta.supportsOAuth));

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

  useEffect(() => {
    activeProviderRef.current = meta.id;
    oauthCancelledRef.current = true;
    const pendingOAuth = oauthSessionIdRef.current;
    if (pendingOAuth) {
      oauthSessionIdRef.current = null;
      setOauthSessionId(null);
      void invokeCommand('cancel_openrouter_oauth_loopback', { session_id: pendingOAuth }).catch(
        () => {}
      );
    }
    setBusyAction('none');
    setProgressStep('');
    setApiKeyInput('');
    setBaseUrlInput(existing?.base_url || '');
    setTestResult(null);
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
        void invokeCommand('cancel_openrouter_oauth_loopback', { session_id: pendingOAuth }).catch(
          () => {}
        );
      }
    };
  }, []);

  const handleOpenRouterOAuth = async () => {
    setErrorMsg(null);
    setErrorHint(null);
    setSuccessMsg(null);
    setTestResult(null);

    if (!isTauriRuntime()) {
      setShowManualForOAuth(true);
      setErrorMsg(
        tx('providerConnectPanel.1_click_oauth_requires_the')
      );
      return;
    }

    const startedProvider = meta.id;
    oauthCancelledRef.current = false;
    setBusyAction('oauth');
    setProgressStep(
      tx('providerConnectPanel.starting_local_oauth_callback_listener')
    );

    let session: OAuthLoopbackSession | null = null;
    const isAborted = () =>
      oauthCancelledRef.current || activeProviderRef.current !== startedProvider;

    try {
      session = await invokeCommand<OAuthLoopbackSession>('start_openrouter_oauth_loopback');
      if (isAborted()) {
        void invokeCommand('cancel_openrouter_oauth_loopback', { session_id: session.session_id }).catch(
          () => {}
        );
        return;
      }
      oauthSessionIdRef.current = session.session_id;
      setOauthSessionId(session.session_id);

      setProgressStep(
        tx('providerConnectPanel.creating_openrouter_pkce_session')
      );
      const start = await api.startOpenRouterOAuth(session.callback_url);
      if (isAborted()) {
        void invokeCommand('cancel_openrouter_oauth_loopback', { session_id: session.session_id }).catch(
          () => {}
        );
        return;
      }
      const authUrl = (start.authorize_url || start.auth_url || '').trim();
      if (!authUrl) {
        throw new Error(
          tx('providerConnectPanel.gateway_did_not_return_an')
        );
      }

      setProgressStep(
        tx('providerConnectPanel.waiting_for_authorization_in_your')
      );
      await openExternalBrowser(authUrl);
      if (isAborted()) {
        void invokeCommand('cancel_openrouter_oauth_loopback', { session_id: session.session_id }).catch(
          () => {}
        );
        return;
      }

      const cb = await invokeCommand<OAuthLoopbackResult>('wait_openrouter_oauth_loopback', {
        session_id: session.session_id,
        timeout_secs: 180,
      });
      oauthSessionIdRef.current = null;
      setOauthSessionId(null);

      if (isAborted()) {
        return;
      }

      if (!cb.ok || !cb.code) {
        setErrorMsg(
          cb.error ||
            (tx('providerConnectPanel.openrouter_authorization_was_not_completed'))
        );
        return;
      }

      setProgressStep(
        tx('providerConnectPanel.saving_key_securely_and_loading')
      );
      const exchanged = await api.exchangeOpenRouterOAuth(cb.code, cb.state || start.state);
      const updatedRaw = exchanged.config || (await api.getMyLlmConfig());
      const updated = normalizeCloudByollmConfig(updatedRaw);
      onCloudUpdated(updated, exchanged.models);
      if (!isAborted()) {
        setSuccessMsg(
          tx('providerConnectPanel.openrouter_connected_compatible_models_ready', { key_hint: exchanged.key_hint, models_count: exchanged.models_count })
        );
      }
    } catch (e: unknown) {
      if (session?.session_id) {
        void invokeCommand('cancel_openrouter_oauth_loopback', { session_id: session.session_id }).catch(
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
      await invokeCommand('cancel_openrouter_oauth_loopback', { session_id: activeId }).catch(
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
      const urlErr = validateCustomEndpointUrl(trimmedUrl);
      if (urlErr) {
        setErrorMsg(urlErr);
        return;
      }
    }

    if (trimmedKey) {
      const formatCheck = validateKeyFormat(cloudProvId, trimmedKey);
      if (!formatCheck.ok) {
        setErrorMsg(formatCheck.message || (tx('providerConnectPanel.invalid_key_format')));
        setErrorHint(formatCheck.hint || null);
        return;
      }
      cleanedKey = formatCheck.cleaned;
    } else if (!existing?.has_key && cloudProvId !== 'openai_compatible') {
      setErrorMsg(tx('providerConnectPanel.enter_an_api_key_to'));
      return;
    }

    setBusyAction('test');
    setProgressStep(
      tx('providerConnectPanel.format_check_auth_live_models')
    );

    try {
      const res = await api.testMyLlm({
        provider: cloudProvId,
        api_key: cleanedKey || undefined,
        base_url: meta.requiresBaseUrl ? trimmedUrl : undefined,
      });
      setTestResult(res);
      if (!res.ok) {
        setErrorMsg(res.message || (tx('providerConnectPanel.verification_failed')));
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
      const urlErr = validateCustomEndpointUrl(trimmedUrl);
      if (urlErr) {
        setErrorMsg(urlErr);
        return;
      }
    }

    if (trimmedKey) {
      const formatCheck = validateKeyFormat(cloudProvId, trimmedKey);
      if (!formatCheck.ok) {
        setErrorMsg(formatCheck.message || (tx('providerConnectPanel.invalid_key_format')));
        setErrorHint(formatCheck.hint || null);
        return;
      }
      cleanedKey = formatCheck.cleaned;
    } else if (!existing?.has_key && cloudProvId !== 'openai_compatible') {
      setErrorMsg(tx('providerConnectPanel.enter_an_api_key_before'));
      return;
    }

    setBusyAction('save');
    setProgressStep(
      tx('providerConnectPanel.saving_key_to_your_account')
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
        tx('providerConnectPanel.saved_and_synced_to_your', { label: meta.label })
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
        tx('providerConnectPanel.key_removed', { label: meta.label })
      );
    } catch (e: unknown) {
      setErrorMsg(e instanceof ApiRequestError ? e.detail : String(e));
    } finally {
      setBusyAction('none');
    }
  };

  return (
    <div className="surface border p-5 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className="h-10 w-10 pill-shape flex items-center justify-center text-xs font-bold shrink-0"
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
                      ? tx('providerConnectPanel.connected_via_oauth')
                      : tx('providerConnectPanel.connected')
                  }
                  variant="success"
                  size="sm"
                  dot
                />
              )}
              {meta.recommended && !existing?.has_key && (
                <UiBadge label={tx('providerConnectPanel.recommended')} variant="primary" size="sm" />
              )}
            </div>
            <p className="text-xs text-muted mt-0.5">
              {providerDescription(meta.id)}
            </p>
          </div>
        </div>

        {onClose && (
          <IconButton
            size="xs"
            onClick={onClose}
            label={tx('apps.close')}
            icon={<X className="h-4 w-4" />}
          />
        )}
      </div>

      {existing?.has_key && (
        <div className="flex flex-wrap items-center justify-between gap-2 surface border px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-muted">
            <KeyRound className="h-3.5 w-3.5 text-primary" />
            <span>{tx('providerConnectPanel.saved_key')}</span>
            <code className="font-mono text-body">{existing.key_hint || '••••••••'}</code>
            {typeof existing.models_count === 'number' && existing.models_count > 0 && (
              <span className="text-xs text-muted">
                · {existing.models_count} {tx('providerConnectPanel.models')}
              </span>
            )}
          </div>
          <Button
            variant="ghost-danger"
            size="xs"
            onClick={handleDisconnectCloud}
            disabled={busyAction !== 'none'}
            leading={<Trash2 className="h-3 w-3" />}
          >
            {tx('providerConnectPanel.disconnect_remove_key')}
          </Button>
        </div>
      )}

      {/* OpenRouter 1-Click OAuth PKCE */}
      {meta.supportsOAuth && (
        <div className="notice notice-info p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-body">
                {tx('providerConnectPanel.1_click_openrouter_sign_in')}
              </div>
              <p className="text-xs text-muted mt-0.5 leading-relaxed">
                {tx('providerConnectPanel.sign_in_with_your_openrouter')}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {busyAction === 'oauth' ? (
                <Button
                  onClick={handleCancelOAuth}
                  className="text-sm"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>{tx('providerConnectPanel.cancel')}</span>
                </Button>
              ) : (
                <Button variant="primary"
                  onClick={handleOpenRouterOAuth}
                  disabled={busyAction !== 'none'}
                  className="border text-sm"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>
                    {existing?.has_key
                      ? tx('providerConnectPanel.reconnect_with_openrouter')
                      : tx('providerConnectPanel.connect_with_openrouter')}
                  </span>
                </Button>
              )}
            </div>
          </div>

          <Button
            variant="link"
            size="xs"
            onClick={() => setShowManualForOAuth((v) => !v)}
            className="self-start"
          >
            {showManualForOAuth
              ? tx('providerConnectPanel.hide_manual_api_key_entry')
              : tx('providerConnectPanel.or_enter_an_api_key')}
          </Button>
        </div>
      )}

      {/* Manual API Key / Custom HTTPS Endpoint */}
      {(!meta.supportsOAuth || showManualForOAuth) && (
        <div className="flex flex-col gap-3 text-xs">
          {meta.requiresBaseUrl && (
            <div>
              <label className="block text-muted mb-1 font-medium">
                {tx('providerConnectPanel.public_https_base_url')}
              </label>
              <Input
                type="url"
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
                placeholder="https://api.example.com/v1"
                className="w-full font-mono" />
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-muted font-medium">
                {tx('providerConnectPanel.api_key_write_only')}
              </label>
              {meta.consoleUrl && (
                <Button
                  variant="link"
                  size="xs"
                  onClick={() => void openExternalBrowser(meta.consoleUrl!)}
                  trailing={<ExternalLink className="h-3 w-3" />}
                >
                  {providerConsoleLabel(meta.id)}
                </Button>
              )}
            </div>
            <Input
              type="password"
              autoComplete="off"
              value={apiKeyInput}
              onChange={(e) => {
                setApiKeyInput(e.target.value);
                setTestResult(null);
              }}
              placeholder={
                existing?.has_key
                  ? tx('providerConnectPanel.leave_blank_to_keep_existing')
                  : meta.keyPlaceholder || 'sk-...'
              }
              className="w-full font-mono" />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              onClick={handleTestCloud}
              disabled={busyAction !== 'none'}
              className="text-sm"
            >
              {busyAction === 'test' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : (
                <Play className="h-3.5 w-3.5 text-primary" />
              )}
              <span>
                {busyAction === 'test'
                  ? tx('providerConnectPanel.verifying')
                  : tx('providerConnectPanel.verify_key_models')}
              </span>
            </Button>

            <Button variant="primary"
              onClick={handleSaveCloud}
              disabled={busyAction !== 'none'}
              className="border text-sm"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>
                {testResult?.ok
                  ? tx('providerConnectPanel.save_use')
                  : tx('providerConnectPanel.save_provider')}
              </span>
            </Button>
          </div>
        </div>
      )}

      {busyAction !== 'none' && progressStep && (
        <ActionProgress label={progressStep} />
      )}

      {errorMsg && (
        <div className="flex flex-col gap-1">
          <InlineError>{errorMsg}</InlineError>
          {errorHint && <p className="text-xs text-muted pl-1">{errorHint}</p>}
        </div>
      )}

      {testResult?.ok && (
        <UiAlert
          variant="success"
          title={
            tx('providerConnectPanel.verification_passed_ms', { latency_ms: testResult.latency_ms })
          }
          message={
            testResult.model
              ? tx('providerConnectPanel.models_found_tool_check', {
                  count: testResult.models_count ?? 0,
                  model: testResult.model,
                })
              : tx('providerConnectPanel.models_found_tool_check_no_model', { count: testResult.models_count ?? 0 })
          }
        />
      )}

      {successMsg && <UiAlert variant="success" message={successMsg} />}
    </div>
  );
};
