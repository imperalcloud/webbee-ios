import type { ApiTransport } from './types';
import { ApiRequestError } from './types';

export function createBillingApi(t: ApiTransport) {
  return {
    async getWallet(opts?: { silent?: boolean }): Promise<{
      balance: number;
      plan: string;
      status: string;
      cap: number;
      included_tokens: number;
      balance_tokens?: number;
    }> {
      const res = await t.request<Record<string, unknown>>('/v1/billing/wallet', {
        silent: opts?.silent,
      });
      const balance =
        typeof res.balance === 'number'
          ? res.balance
          : typeof res.balance_tokens === 'number'
            ? res.balance_tokens
            : 0;
      const plan = typeof res.plan === 'string' && res.plan.trim() ? res.plan.trim() : 'free';
      const cap = typeof res.cap === 'number' && Number.isFinite(res.cap) ? res.cap : 0;
      const includedTokens =
        typeof res.included_tokens === 'number' && Number.isFinite(res.included_tokens)
          ? res.included_tokens
          : 0;
      return {
        balance,
        plan,
        status: typeof res.status === 'string' && res.status.trim() ? res.status.trim() : 'active',
        cap,
        included_tokens: includedTokens,
        balance_tokens: balance,
      };
    },

    async getBillingPlans(opts?: { silent?: boolean }): Promise<
      Array<{
        id: string;
        name: string;
        display_name: string;
        price: number;
        interval: string;
        included_tokens: number;
        balance_cap: number;
        storage_bytes?: number;
        storage_label?: string;
        is_public?: boolean;
        is_active?: boolean;
        credits_rollover?: boolean;
        sort_order?: number;
        discount_annual?: number;
        discount_3yr?: number;
      }>
    > {
      const res = await t.request<unknown>('/v1/billing/plans', {
        method: 'GET',
        silent: opts?.silent,
      });
      const list = Array.isArray(res)
        ? res
        : res && typeof res === 'object' && Array.isArray((res as { plans?: unknown[] }).plans)
          ? (res as { plans: unknown[] }).plans
          : [];
      return list
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          id: typeof item.id === 'string' ? item.id : '',
          name: typeof item.name === 'string' ? item.name.trim() : '',
          display_name:
            typeof item.display_name === 'string' && item.display_name.trim()
              ? item.display_name.trim()
              : typeof item.name === 'string'
                ? item.name.trim()
                : '',
          price: typeof item.price === 'number' && Number.isFinite(item.price) ? item.price : 0,
          interval: typeof item.interval === 'string' ? item.interval : 'monthly',
          included_tokens:
            typeof item.included_tokens === 'number' && Number.isFinite(item.included_tokens)
              ? item.included_tokens
              : 0,
          balance_cap:
            typeof item.balance_cap === 'number' && Number.isFinite(item.balance_cap)
              ? item.balance_cap
              : 0,
          storage_bytes: typeof item.storage_bytes === 'number' ? item.storage_bytes : undefined,
          storage_label: typeof item.storage_label === 'string' ? item.storage_label : undefined,
          is_public: typeof item.is_public === 'boolean' ? item.is_public : undefined,
          is_active: typeof item.is_active === 'boolean' ? item.is_active : undefined,
          credits_rollover:
            typeof item.credits_rollover === 'boolean' ? item.credits_rollover : undefined,
          sort_order: typeof item.sort_order === 'number' ? item.sort_order : undefined,
          discount_annual:
            typeof item.discount_annual === 'number' ? item.discount_annual : undefined,
          discount_3yr: typeof item.discount_3yr === 'number' ? item.discount_3yr : undefined,
        }))
        .filter((p) => p.name.length > 0);
    },

    async getBillingPricingSchema(opts?: { silent?: boolean }): Promise<Record<string, unknown>> {
      return await t.request<Record<string, unknown>>('/v1/billing/pricing-schema', {
        method: 'GET',
        silent: opts?.silent,
      });
    },

    async createBillingCheckoutSession(
      plan: string,
      period: string = 'monthly',
      provider?: string
    ): Promise<{
      checkout_url?: string;
      redirect_url?: string;
      url?: string;
      client_secret?: string;
      publishable_key?: string;
      session_id?: string;
      payment_intent_id?: string;
      provider?: string;
      mode?: string;
      crypto_address?: string;
      crypto_network?: string;
      currency?: string;
      succeeded?: boolean;
      requires_action?: boolean;
    }> {
      const cleanPlan = plan.trim().toLowerCase();
      const cleanPeriod = period.trim().toLowerCase() || 'monthly';
      const body: Record<string, unknown> = { plan: cleanPlan, period: cleanPeriod };
      if (provider && provider.trim()) {
        body.provider = provider.trim();
      }
      try {
        return await t.request('/v1/billing/checkout', {
          method: 'POST',
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (err instanceof ApiRequestError && (err.status === 404 || err.status === 405)) {
          return await t.request('/v1/billing/subscribe', {
            method: 'POST',
            body: JSON.stringify({ plan_id: cleanPlan, period: cleanPeriod }),
          });
        }
        throw err;
      }
    },

    async getBillingPaymentProviders(opts?: { silent?: boolean }): Promise<Record<string, unknown>> {
      return await t.request<Record<string, unknown>>('/v1/billing/payment-providers', {
        method: 'GET',
        silent: opts?.silent,
      });
    },

    async getBillingPaymentMethods(opts?: { silent?: boolean }): Promise<unknown> {
      return await t.request<unknown>('/v1/billing/payment-methods', {
        method: 'GET',
        silent: opts?.silent,
      });
    },

    async setupBillingPaymentMethod(provider?: string): Promise<{
      client_secret?: string;
      provider?: string;
      publishable_key?: string;
      redirect_url?: string;
    }> {
      const body = provider && provider.trim() ? { provider: provider.trim() } : {};
      return await t.request('/v1/billing/payment-methods/setup', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },

    async setDefaultBillingPaymentMethod(methodId: string): Promise<{ status?: string }> {
      const cleanId = encodeURIComponent(methodId.trim());
      return await t.request<{ status?: string }>(`/v1/billing/payment-methods/${cleanId}/default`, {
        method: 'PUT',
      });
    },

    async deleteBillingPaymentMethod(methodId: string): Promise<{ status?: string }> {
      const cleanId = encodeURIComponent(methodId.trim());
      return await t.request<{ status?: string }>(`/v1/billing/payment-methods/${cleanId}`, {
        method: 'DELETE',
      });
    },

    async getBillingTopUpConfig(opts?: { silent?: boolean }): Promise<Record<string, unknown>> {
      return await t.request<Record<string, unknown>>('/v1/billing/topup-config', {
        method: 'GET',
        silent: opts?.silent,
      });
    },

    async createBillingTopUp(req: {
      tokens: number;
      price_cents: number;
      provider?: string;
      off_session?: boolean;
      save_payment_method?: boolean;
      purchase_key?: string;
    }): Promise<Record<string, unknown>> {
      const body: Record<string, unknown> = {
        tokens: Math.round(req.tokens),
        price_cents: Math.round(req.price_cents),
      };
      if (req.provider && req.provider.trim()) body.provider = req.provider.trim();
      if (typeof req.off_session === 'boolean') body.off_session = req.off_session;
      if (typeof req.save_payment_method === 'boolean') {
        body.save_payment_method = req.save_payment_method;
      }
      if (req.purchase_key && req.purchase_key.trim()) body.purchase_key = req.purchase_key.trim();
      return await t.request<Record<string, unknown>>('/v1/billing/topup', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },

    async createBillingPortalSession(provider?: string): Promise<{ url?: string }> {
      const body = provider && provider.trim() ? { provider: provider.trim() } : {};
      return await t.request<{ url?: string }>('/v1/billing/portal', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
  };
}
