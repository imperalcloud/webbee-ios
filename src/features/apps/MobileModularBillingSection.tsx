import React, { useCallback, useEffect, useState } from 'react';
import {
  ModularBillingPanel,
  type CheckoutSession,
  type StartCheckoutRequest,
  type StartTopUpRequest,
} from '@imperal/ui-kit/workspace';
import { Button } from '@imperal/ui-kit/controls';
import { ExternalLink, ShieldCheck } from 'lucide-react';
import { api } from '../../lib/api';
import {
  buildPreviewBillingSnapshot,
  normalizeBillingPlansPayload,
  normalizeCheckoutSessionPayload,
  normalizePaymentProvidersPayload,
  normalizeSavedPaymentMethodsPayload,
  normalizeTopUpPresetsPayload,
  type MobileBillingSnapshot,
} from '../../lib/billingPayments';
import { DEFAULT_PANEL_URL } from '../../lib/imperalConfig';
import { openExternalUrl } from '../../lib/bridge';
import { resolveSafeExternalActionUrl } from '../../lib/extUrlSafety';
import { isPreviewRuntime, useI18n } from '../../lib/ui-helpers';

export interface MobileModularBillingSectionProps {
  walletBalance?: number;
  walletPlan?: string;
  panelUrl?: string;
  onBalanceChanged?: () => void;
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
  onOpenCloudPanel: () => void;
}

export const MobileModularBillingSection: React.FC<MobileModularBillingSectionProps> = ({
  walletBalance,
  walletPlan,
  panelUrl,
  onBalanceChanged,
  onNotice,
  onError,
  onOpenCloudPanel,
}) => {
  const { locale } = useI18n();
  const isRu = locale === 'ru';
  const [snapshot, setSnapshot] = useState<MobileBillingSnapshot>(() =>
    isPreviewRuntime()
      ? buildPreviewBillingSnapshot()
      : {
          providers: [],
          defaultProviderId: null,
          methods: [],
          topUpPresets: [],
          plans: [],
        }
  );
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(
    () => (isPreviewRuntime() ? 'stripe' : null)
  );
  const [loading, setLoading] = useState<boolean>(() => !isPreviewRuntime());
  const [error, setError] = useState<string | null>(null);

  const panelBase = (panelUrl || DEFAULT_PANEL_URL).replace(/\/+$/, '');

  const loadBillingData = useCallback(async () => {
    if (isPreviewRuntime()) {
      const preview = buildPreviewBillingSnapshot();
      setSnapshot(preview);
      setSelectedProviderId((prev) => prev || preview.defaultProviderId || 'stripe');
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const [providersRes, methodsRes, topUpCfgRes, plansRes] = await Promise.allSettled([
        api.getBillingPaymentProviders({ silent: true }),
        api.getBillingPaymentMethods({ silent: true }),
        api.getBillingTopUpConfig({ silent: true }),
        api.getBillingPlans({ silent: true }),
      ]);

      const providersPayload =
        providersRes.status === 'fulfilled'
          ? normalizePaymentProvidersPayload(providersRes.value)
          : topUpCfgRes.status === 'fulfilled'
            ? normalizePaymentProvidersPayload(topUpCfgRes.value)
            : { defaultProviderId: null, providers: [] };

      const methods =
        methodsRes.status === 'fulfilled'
          ? normalizeSavedPaymentMethodsPayload(methodsRes.value)
          : [];

      const topUp =
        topUpCfgRes.status === 'fulfilled'
          ? normalizeTopUpPresetsPayload(topUpCfgRes.value)
          : { presets: [] };

      const plans =
        plansRes.status === 'fulfilled'
          ? normalizeBillingPlansPayload(plansRes.value, walletPlan)
          : [];

      setSnapshot({
        providers: providersPayload.providers,
        defaultProviderId: providersPayload.defaultProviderId,
        methods,
        topUpPresets: topUp.presets,
        plans,
        tokenRate: topUp.tokenRate,
      });

      setSelectedProviderId((prev) => {
        if (prev && providersPayload.providers.some((p) => p.provider_id === prev && p.enabled)) {
          return prev;
        }
        return (
          providersPayload.defaultProviderId ||
          providersPayload.providers.find((p) => p.enabled)?.provider_id ||
          providersPayload.providers[0]?.provider_id ||
          null
        );
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onError?.(msg);
    } finally {
      setLoading(false);
    }
  }, [onError, walletPlan]);

  useEffect(() => {
    void loadBillingData();
  }, [loadBillingData]);

  const handleOpenRedirectUrl = useCallback(
    (url: string) => {
      const safe = resolveSafeExternalActionUrl(url, panelBase);
      if (safe) {
        void openExternalUrl(safe);
      }
    },
    [panelBase]
  );

  const handleStartTopUp = useCallback(
    async (req: StartTopUpRequest): Promise<CheckoutSession | void> => {
      if (isPreviewRuntime()) {
        onNotice?.(
          isRu
            ? `Предпросмотр пополнения: ${req.tokens.toLocaleString()} токенов через ${req.provider}`
            : `Preview top-up: ${req.tokens.toLocaleString()} tokens via ${req.provider}`
        );
        return;
      }
      setError(null);
      try {
        const res = await api.createBillingTopUp({
          provider: req.provider,
          tokens: req.tokens,
          price_cents: req.price_cents,
          save_payment_method: true,
        });
        const session = normalizeCheckoutSessionPayload(res, req.provider, req.currency);
        if (session.succeeded) {
          onNotice?.(isRu ? 'Баланс успешно пополнен.' : 'Balance topped up successfully.');
          onBalanceChanged?.();
          void loadBillingData();
        } else if (session.redirect_url) {
          handleOpenRedirectUrl(session.redirect_url);
          onNotice?.(
            isRu
              ? 'Открыта защищённая страница оплаты.'
              : 'Opened secure payment authorization page.'
          );
        }
        return session;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        onError?.(msg);
        return undefined;
      }
    },
    [handleOpenRedirectUrl, isRu, loadBillingData, onBalanceChanged, onError, onNotice]
  );

  const handleStartCheckout = useCallback(
    async (req: StartCheckoutRequest): Promise<CheckoutSession | void> => {
      if (isPreviewRuntime()) {
        onNotice?.(
          isRu
            ? `Предпросмотр подписки: ${req.plan} через ${req.provider}`
            : `Preview plan checkout: ${req.plan} via ${req.provider}`
        );
        return;
      }
      setError(null);
      try {
        const res = await api.createBillingCheckoutSession(
          req.plan,
          req.period || 'monthly',
          req.provider
        );
        const session = normalizeCheckoutSessionPayload(res, req.provider);
        if (session.succeeded) {
          onNotice?.(isRu ? 'Тариф успешно обновлён.' : 'Subscription updated successfully.');
          onBalanceChanged?.();
          void loadBillingData();
        } else if (session.redirect_url) {
          handleOpenRedirectUrl(session.redirect_url);
          onNotice?.(
            isRu
              ? 'Открыта защищённая страница оформления подписки.'
              : 'Opened secure subscription checkout page.'
          );
        }
        return session;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        onError?.(msg);
        return undefined;
      }
    },
    [handleOpenRedirectUrl, isRu, loadBillingData, onBalanceChanged, onError, onNotice]
  );

  const handleOpenPortal = useCallback(
    async (providerId?: string) => {
      if (isPreviewRuntime()) {
        onOpenCloudPanel();
        return;
      }
      try {
        const res = await api.createBillingPortalSession(providerId);
        if (res?.url) {
          handleOpenRedirectUrl(res.url);
          return;
        }
        onOpenCloudPanel();
      } catch {
        onOpenCloudPanel();
      }
    },
    [handleOpenRedirectUrl, onOpenCloudPanel]
  );

  const handleSetDefaultMethod = useCallback(
    async (methodId: string) => {
      if (isPreviewRuntime()) return;
      try {
        await api.setDefaultBillingPaymentMethod(methodId);
        onNotice?.(isRu ? 'Способ оплаты по умолчанию обновлён.' : 'Default payment method updated.');
        await loadBillingData();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        onError?.(msg);
      }
    },
    [isRu, loadBillingData, onError, onNotice]
  );

  const handleDeleteMethod = useCallback(
    async (methodId: string) => {
      if (isPreviewRuntime()) return;
      try {
        await api.deleteBillingPaymentMethod(methodId);
        onNotice?.(isRu ? 'Способ оплаты удалён.' : 'Payment method removed.');
        await loadBillingData();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        onError?.(msg);
      }
    },
    [isRu, loadBillingData, onError, onNotice]
  );

  const handleAddMethod = useCallback(
    async (providerId: string) => {
      if (isPreviewRuntime()) {
        onNotice?.(
          isRu
            ? `Добавление способа оплаты для ${providerId}`
            : `Adding payment method for ${providerId}`
        );
        return;
      }
      try {
        const res = await api.setupBillingPaymentMethod(providerId);
        if (res?.redirect_url) {
          handleOpenRedirectUrl(res.redirect_url);
          return;
        }
        onOpenCloudPanel();
      } catch {
        onOpenCloudPanel();
      }
    },
    [handleOpenRedirectUrl, isRu, onNotice, onOpenCloudPanel]
  );

  if (!loading && snapshot.providers.length === 0 && !error) {
    return null;
  }

  return (
    <section
      data-testid="mobile-modular-billing-section"
      className="surface p-4 sm:p-5 flex flex-col gap-3"
    >
      <ModularBillingPanel
        testId="mobile-modular-billing-panel"
        providers={{
          default_provider: snapshot.defaultProviderId || undefined,
          providers: snapshot.providers,
        }}
        methods={snapshot.methods}
        balance={{
          tokens: walletBalance,
          plan_name: walletPlan,
        }}
        topUpPresets={snapshot.topUpPresets}
        plans={snapshot.plans}
        selectedProviderId={selectedProviderId}
        onSelectProvider={(id) => setSelectedProviderId(id)}
        onStartTopUp={handleStartTopUp}
        onStartCheckout={handleStartCheckout}
        onOpenPortal={handleOpenPortal}
        onOpenRedirectUrl={(url) => handleOpenRedirectUrl(url)}
        onSetDefaultMethod={handleSetDefaultMethod}
        onDeleteMethod={handleDeleteMethod}
        onAddMethod={handleAddMethod}
        onRefresh={loadBillingData}
        loading={loading}
        error={error}
        renderEmbeddedCheckout={(session, controls) => (
          <div
            data-testid="mobile-embedded-checkout-card"
            className="surface-raised p-3.5 flex flex-col gap-2.5"
          >
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-body">
                  {isRu
                    ? `Защищённое подтверждение оплаты (${session.provider})`
                    : `Secure payment confirmation (${session.provider})`}
                </div>
                <p className="text-xs text-muted mt-0.5 leading-relaxed">
                  {isRu
                    ? 'Платёжная сессия создана через Auth Gateway. Завершите ввод реквизитов в защищённом браузере или панели Imperal.'
                    : 'Payment session initialized via Auth Gateway. Complete card confirmation in your secure browser or Imperal Web Panel.'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button size="xs" onClick={controls.onDismiss}>
                {isRu ? 'Закрыть' : 'Dismiss'}
              </Button>
              <Button
                size="xs"
                variant="primary"
                onClick={() => {
                  if (session.redirect_url) {
                    handleOpenRedirectUrl(session.redirect_url);
                  } else {
                    onOpenCloudPanel();
                  }
                }}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>{isRu ? 'Продолжить оплату' : 'Continue Checkout'}</span>
              </Button>
            </div>
          </div>
        )}
      />
    </section>
  );
};
