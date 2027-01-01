/**
 * Canonical Modular Billing normalizers & adapters for `webbee-ios`.
 *
 * Strictly aligned with:
 * - Auth Gateway OpenAPI contract (`/v1/billing/payment-providers`, `/v1/billing/payment-methods*`,
 *   `/v1/billing/topup-config`, `/v1/billing/topup`, `/v1/billing/checkout`, `/v1/billing/portal`)
 * - `@imperal/ui-kit/workspace` v0.24.0 (`ModularBillingPanel`, `PaymentMethodPicker`)
 *
 * Supports Stripe, PayPal, Cryptomus, and any future provider adapter returned dynamically
 * by `GET /v1/billing/payment-providers` with zero hardcoded provider branching.
 */

import {
  normalizePaymentProvider,
  type BillingPlanOption,
  type BillingTopUpPreset,
  type CheckoutSession,
  type NormalizedPaymentProvider,
  type PaymentProviderDescriptor,
  type PaymentProvidersResponse,
  type SavedPaymentMethod,
} from '@imperal/ui-kit/workspace';

export interface MobileBillingSnapshot {
  providers: NormalizedPaymentProvider[];
  defaultProviderId: string | null;
  methods: SavedPaymentMethod[];
  topUpPresets: BillingTopUpPreset[];
  plans: BillingPlanOption[];
  tokenRate?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeBillingFlowType(rawFlow?: string): string {
  const f = (rawFlow || '').trim().toLowerCase();
  if (!f) return 'redirect_url';
  if (f === 'embedded_elements' || f === 'embedded_intent' || f === 'embedded') {
    return 'embedded_intent';
  }
  if (f === 'redirect' || f === 'redirect_url' || f === 'hosted_checkout') {
    return 'redirect_url';
  }
  if (f === 'crypto' || f === 'crypto_invoice' || f === 'crypto_address') {
    return 'crypto_address';
  }
  return rawFlow!.trim();
}

/**
 * Normalizes `GET /v1/billing/payment-providers` accepting both canonical v1 fields
 * (`provider_id`, `display_name`, `flow_type`, `status`, `capabilities: string[]`)
 * and live Auth Gateway registry fields (`id`, `label`, `name`, `flow: "embedded_elements"`,
 * `is_default`, `capabilities: { topup: true, ..., currencies: ["usd"] }`, `client_config`).
 */
export function normalizePaymentProvidersPayload(raw: unknown): {
  defaultProviderId: string | null;
  providers: NormalizedPaymentProvider[];
  response: PaymentProvidersResponse;
} {
  const rec = asRecord(raw);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(rec?.providers)
      ? rec.providers
      : Array.isArray(rec?.items)
        ? rec.items
        : [];

  let inferredDefault = nonEmptyString(rec?.default_provider) ?? null;
  const descriptors: PaymentProviderDescriptor[] = [];

  for (const entry of rawList) {
    const item = asRecord(entry);
    if (!item) continue;
    const providerId = nonEmptyString(item.provider_id) || nonEmptyString(item.id);
    if (!providerId) continue;

    if (!inferredDefault && item.is_default === true) {
      inferredDefault = providerId;
    }

    const displayName =
      nonEmptyString(item.display_name) ||
      nonEmptyString(item.label) ||
      nonEmptyString(item.name) ||
      providerId;

    const capabilitiesRec = asRecord(item.capabilities);
    const normalizedCapabilities: string[] = Array.isArray(item.capabilities)
      ? item.capabilities.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : capabilitiesRec
        ? Object.entries(capabilitiesRec)
            .filter(([, val]) => val === true)
            .map(([key]) => key)
        : [];

    const rawCurrencies = Array.isArray(item.currencies)
      ? item.currencies
      : Array.isArray(capabilitiesRec?.currencies)
        ? capabilitiesRec.currencies
        : [];
    const normalizedCurrencies = rawCurrencies
      .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      .map((c) => c.trim().toUpperCase());

    const normalizedFlow = normalizeBillingFlowType(
      nonEmptyString(item.flow_type) || nonEmptyString(item.flow)
    );

    descriptors.push({
      provider_id: providerId,
      id: providerId,
      display_name: displayName,
      name: displayName,
      kind: nonEmptyString(item.kind),
      enabled: typeof item.enabled === 'boolean' ? item.enabled : item.status !== 'disabled',
      configured: typeof item.configured === 'boolean' ? item.configured : item.enabled !== false,
      status: nonEmptyString(item.status) || (item.enabled === false ? 'disabled' : 'active'),
      flow_type: normalizedFlow,
      flow: normalizedFlow,
      capabilities: normalizedCapabilities,
      currencies: normalizedCurrencies.length > 0 ? normalizedCurrencies : ['USD'],
      min_amount_cents: finiteNumber(item.min_amount_cents),
      icon: nonEmptyString(item.icon),
      description: nonEmptyString(item.description) || nonEmptyString(item.badge),
    });
  }

  const providers = descriptors.map((d) => normalizePaymentProvider(d));
  const defaultProviderId =
    inferredDefault ||
    providers.find((p) => p.enabled)?.provider_id ||
    providers[0]?.provider_id ||
    null;

  return {
    defaultProviderId,
    providers,
    response: {
      default_provider: defaultProviderId ?? undefined,
      providers: descriptors,
    },
  };
}

/**
 * Normalizes `GET /v1/billing/payment-methods` payloads into canonical `SavedPaymentMethod[]`.
 */
export function normalizeSavedPaymentMethodsPayload(raw: unknown): SavedPaymentMethod[] {
  const rec = asRecord(raw);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(rec?.payment_methods)
      ? rec.payment_methods
      : Array.isArray(rec?.methods)
        ? rec.methods
        : Array.isArray(rec?.items)
          ? rec.items
          : [];

  const out: SavedPaymentMethod[] = [];
  for (const entry of rawList) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = nonEmptyString(item.id) || nonEmptyString(item.pm_id);
    if (!id) continue;
    const card = asRecord(item.card);
    out.push({
      id,
      provider: nonEmptyString(item.provider) || nonEmptyString(item.provider_id) || 'stripe',
      type: nonEmptyString(item.type) || (card ? 'card' : 'payment_method'),
      brand: nonEmptyString(item.brand) || nonEmptyString(card?.brand),
      last4: nonEmptyString(item.last4) || nonEmptyString(card?.last4),
      exp_month: finiteNumber(item.exp_month) ?? finiteNumber(card?.exp_month) ?? null,
      exp_year: finiteNumber(item.exp_year) ?? finiteNumber(card?.exp_year) ?? null,
      is_default: Boolean(item.is_default ?? item.default),
      status: nonEmptyString(item.status) || 'active',
      label: nonEmptyString(item.label),
      metadata: asRecord(item.metadata) ?? undefined,
    });
  }
  return out;
}

/**
 * Normalizes `GET /v1/billing/topup-config` tiers into `BillingTopUpPreset[]`.
 */
export function normalizeTopUpPresetsPayload(raw: unknown): {
  presets: BillingTopUpPreset[];
  tokenRate?: number;
} {
  const rec = asRecord(raw);
  const tiers = Array.isArray(rec?.tiers)
    ? rec.tiers
    : Array.isArray(rec?.presets)
      ? rec.presets
      : Array.isArray(raw)
        ? raw
        : [];
  const tokenRate = finiteNumber(rec?.token_rate);
  const presets: BillingTopUpPreset[] = [];

  for (let i = 0; i < tiers.length; i += 1) {
    const item = asRecord(tiers[i]);
    if (!item) continue;
    const tokens = finiteNumber(item.tokens) ?? finiteNumber(item.credits);
    const priceCents =
      finiteNumber(item.price_cents) ??
      (finiteNumber(item.price_usd) !== undefined
        ? Math.round((finiteNumber(item.price_usd) as number) * 100)
        : finiteNumber(item.amount_cents));
    if (tokens === undefined || priceCents === undefined || tokens <= 0 || priceCents <= 0) {
      continue;
    }
    presets.push({
      id: nonEmptyString(item.id) || `tier-${tokens}-${i}`,
      label: nonEmptyString(item.label) || nonEmptyString(item.name),
      tokens,
      price_cents: Math.round(priceCents),
      currency: nonEmptyString(item.currency) || 'USD',
      badge: nonEmptyString(item.badge),
    });
  }

  return { presets, tokenRate };
}

/**
 * Maps `GET /v1/billing/plans` entries into `BillingPlanOption[]` for `ModularBillingPanel`.
 */
export function mapGatewayPlansToBillingOptions(
  plans: ReadonlyArray<{
    id: string;
    name: string;
    display_name?: string;
    price: number;
    interval?: string;
    included_tokens?: number;
    is_public?: boolean;
    is_active?: boolean;
  }>,
  currentPlan?: string | null
): BillingPlanOption[] {
  const currentNorm = (currentPlan || '').trim().toLowerCase();
  return plans
    .filter((p) => p.is_active !== false && p.is_public !== false)
    .map((p) => {
      const priceCents = p.price >= 1000 && Number.isInteger(p.price)
        ? p.price
        : Math.round(p.price * 100);
      return {
        id: p.name || p.id,
        name: p.display_name || p.name,
        period: p.interval === 'yearly' || p.interval === 'annual' ? 'year' : 'month',
        price_cents: Math.max(0, priceCents),
        currency: 'USD',
        description:
          typeof p.included_tokens === 'number' && p.included_tokens > 0
            ? `${p.included_tokens.toLocaleString()} tokens / ${p.interval || 'month'}`
            : undefined,
        current:
          currentNorm.length > 0 &&
          (p.name.trim().toLowerCase() === currentNorm || p.id.trim().toLowerCase() === currentNorm),
      };
    });
}

/**
 * Normalizes raw `GET /v1/billing/plans` payloads (`{ plans: [...] }` or `[...]`)
 * into `BillingPlanOption[]` for `ModularBillingPanel`.
 */
export function normalizeBillingPlansPayload(
  raw: unknown,
  currentPlan?: string | null
): BillingPlanOption[] {
  const rec = asRecord(raw);
  const rawList: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray(rec?.plans)
      ? rec.plans
      : Array.isArray(rec?.items)
        ? rec.items
        : [];
  const currentNorm = (currentPlan || '').trim().toLowerCase();
  const out: BillingPlanOption[] = [];

  for (const item of rawList) {
    const p = asRecord(item);
    if (!p) continue;
    if (p.is_active === false || p.is_public === false) continue;

    const id = nonEmptyString(p.id) || nonEmptyString(p.plan_id) || nonEmptyString(p.name);
    if (!id) continue;
    const name =
      nonEmptyString(p.display_name) || nonEmptyString(p.title) || nonEmptyString(p.name) || id;

    const explicitCents = finiteNumber(p.price_cents) ?? finiteNumber(p.amount_cents);
    const rawPrice = finiteNumber(p.price);
    const priceCents =
      explicitCents !== undefined
        ? Math.round(explicitCents)
        : rawPrice !== undefined
          ? rawPrice >= 1000 && Number.isInteger(rawPrice)
            ? rawPrice
            : Math.round(rawPrice * 100)
          : 0;

    const rawPeriod = (nonEmptyString(p.period) || nonEmptyString(p.interval) || 'month').toLowerCase();
    const period = rawPeriod === 'year' || rawPeriod === 'yearly' || rawPeriod === 'annual' ? 'year' : 'month';
    const includedTokens = finiteNumber(p.included_tokens);
    const description =
      nonEmptyString(p.description) ||
      (includedTokens && includedTokens > 0
        ? `${includedTokens.toLocaleString()} tokens / ${period}`
        : undefined);
    const isCurrent =
      p.current === true ||
      (currentNorm.length > 0 &&
        (id.toLowerCase() === currentNorm ||
          (nonEmptyString(p.name) || '').toLowerCase() === currentNorm));

    out.push({
      id,
      name,
      period,
      price_cents: Math.max(0, priceCents),
      currency: (nonEmptyString(p.currency) || 'USD').toUpperCase(),
      description,
      current: isCurrent || undefined,
    });
  }

  return out;
}

/**
 * Normalizes a Gateway checkout / top-up response into `@imperal/ui-kit` `CheckoutSession`.
 */
export function normalizeCheckoutSessionPayload(
  raw: unknown,
  fallbackProvider = 'stripe',
  fallbackCurrency = 'USD'
): CheckoutSession {
  const rec = asRecord(raw) || {};
  const provider = nonEmptyString(rec.provider) || fallbackProvider;
  const redirectUrl = nonEmptyString(rec.redirect_url) || nonEmptyString(rec.checkout_url) || nonEmptyString(rec.url);
  const clientSecret = nonEmptyString(rec.client_secret);
  const cryptoAddress = nonEmptyString(rec.crypto_address) || nonEmptyString(rec.address);

  const explicitMode = nonEmptyString(rec.mode);
  const mode = explicitMode
    ? normalizeBillingFlowType(explicitMode)
    : cryptoAddress
      ? 'crypto_address'
      : redirectUrl
        ? 'redirect_url'
        : clientSecret
          ? 'embedded_intent'
          : 'redirect_url';

  return {
    provider,
    mode,
    client_secret: clientSecret,
    publishable_key: nonEmptyString(rec.publishable_key),
    redirect_url: redirectUrl,
    crypto_address: cryptoAddress,
    crypto_network: nonEmptyString(rec.crypto_network) || nonEmptyString(rec.network),
    amount_cents: finiteNumber(rec.amount_cents) ?? finiteNumber(rec.price_cents),
    currency: (nonEmptyString(rec.currency) || fallbackCurrency || 'USD').toUpperCase(),
    expires_at: nonEmptyString(rec.expires_at),
    payment_intent_id: nonEmptyString(rec.payment_intent_id) || nonEmptyString(rec.session_id),
    succeeded: typeof rec.succeeded === 'boolean' ? rec.succeeded : undefined,
    requires_action: typeof rec.requires_action === 'boolean' ? rec.requires_action : undefined,
  };
}

/**
 * Loopback-only preview fixture for visual verification of `ModularBillingPanel`
 * (Stripe + PayPal + Cryptomus) when `?preview=auth` is active on 127.0.0.1.
 */
export function buildPreviewBillingSnapshot(): MobileBillingSnapshot {
  const { defaultProviderId, providers } = normalizePaymentProvidersPayload({
    default_provider: 'stripe',
    providers: [
      {
        provider_id: 'stripe',
        display_name: 'Stripe',
        enabled: true,
        configured: true,
        status: 'active',
        flow_type: 'embedded_intent',
        capabilities: ['saved_methods', 'auto_topup', 'hosted_checkout', 'refunds'],
        currencies: ['USD', 'EUR'],
        min_amount_cents: 500,
        description: 'Cards, Apple Pay & saved payment methods',
      },
      {
        provider_id: 'paypal',
        display_name: 'PayPal',
        enabled: true,
        configured: true,
        status: 'active',
        flow_type: 'redirect_url',
        capabilities: ['hosted_checkout', 'refunds'],
        currencies: ['USD', 'EUR'],
        min_amount_cents: 500,
        description: 'Hosted PayPal Checkout',
      },
      {
        provider_id: 'cryptomus',
        display_name: 'Cryptomus',
        enabled: true,
        configured: true,
        status: 'beta',
        flow_type: 'crypto_address',
        capabilities: ['crypto_invoice'],
        currencies: ['USD', 'USDT', 'BTC'],
        min_amount_cents: 1000,
        description: 'USDT, USDC, BTC instant settlement',
      },
    ],
  });

  return {
    providers,
    defaultProviderId,
    methods: [
      {
        id: 'pm_preview_visa',
        provider: 'stripe',
        type: 'card',
        brand: 'Visa',
        last4: '4242',
        exp_month: 12,
        exp_year: 2028,
        is_default: true,
        status: 'active',
      },
    ],
    topUpPresets: [
      { id: 'pack-100k', label: 'Starter Pack', tokens: 100_000, price_cents: 1000, currency: 'USD' },
      { id: 'pack-500k', label: 'Pro Pack', tokens: 500_000, price_cents: 4500, currency: 'USD', badge: 'Popular' },
      { id: 'pack-1m', label: 'Scale Pack', tokens: 1_000_000, price_cents: 8500, currency: 'USD' },
    ],
    plans: [
      {
        id: 'pro',
        name: 'Imperal Pro',
        period: 'month',
        price_cents: 2900,
        currency: 'USD',
        description: '300,000 tokens / month · Priority Cloud Agents',
        current: true,
      },
      {
        id: 'team',
        name: 'Imperal Team',
        period: 'month',
        price_cents: 7900,
        currency: 'USD',
        description: '1,000,000 tokens / month · Shared Rooms & Spaces',
      },
    ],
    tokenRate: 10_000,
  };
}
