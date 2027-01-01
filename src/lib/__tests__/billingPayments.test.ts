import { describe, expect, it } from 'vitest';
import {
  buildPreviewBillingSnapshot,
  normalizeBillingPlansPayload,
  normalizeCheckoutSessionPayload,
  normalizePaymentProvidersPayload,
  normalizeSavedPaymentMethodsPayload,
  normalizeTopUpPresetsPayload,
} from '../billingPayments';

describe('billingPayments — modular payment providers & checkout normalization', () => {
  it('normalizes canonical and legacy payment provider payloads dynamically without hardcoded provider lists', () => {
    const res = normalizePaymentProvidersPayload({
      default_provider: 'stripe',
      providers: [
        {
          provider_id: 'stripe',
          display_name: 'Stripe',
          enabled: true,
          configured: true,
          status: 'active',
          flow_type: 'embedded_intent',
          capabilities: ['saved_methods', 'auto_topup', 'refunds'],
          currencies: ['USD', 'EUR'],
          min_amount_cents: 500,
        },
        {
          id: 'paypal',
          label: 'PayPal Checkout',
          enabled: true,
          configured: true,
          flow: 'redirect_url',
          capabilities: { hosted_checkout: true, refunds: true },
          currencies: ['USD'],
        },
        {
          provider_id: 'cryptomus',
          display_name: 'Cryptomus',
          enabled: true,
          configured: true,
          status: 'beta',
          flow_type: 'crypto_address',
          capabilities: ['crypto_invoice'],
          currencies: ['USDT', 'BTC'],
        },
        {
          provider_id: 'future_sepa',
          display_name: 'SEPA Instant',
          enabled: true,
          configured: false,
          flow_type: 'redirect_url',
          capabilities: ['hosted_checkout'],
        },
      ],
    });

    expect(res.defaultProviderId).toBe('stripe');
    expect(res.providers).toHaveLength(4);
    expect(res.providers.map((p) => p.provider_id)).toEqual([
      'stripe',
      'paypal',
      'cryptomus',
      'future_sepa',
    ]);
    expect(res.providers[1].display_name).toBe('PayPal Checkout');
    expect(res.providers[1].flow_type).toBe('redirect_url');
    expect(res.providers[1].capabilities).toContain('hosted_checkout');
    expect(res.providers[2].flow_type).toBe('crypto_address');
    expect(res.providers[3].configured).toBe(false);
  });

  it('normalizes saved payment methods from array or wrapped payload', () => {
    const methods = normalizeSavedPaymentMethodsPayload({
      payment_methods: [
        {
          id: 'pm_1',
          provider: 'stripe',
          type: 'card',
          brand: 'Visa',
          last4: '4242',
          exp_month: 12,
          exp_year: 2029,
          is_default: true,
        },
        {
          id: 'pm_2',
          type: 'paypal',
          label: 'valentin@imperal.io',
        },
      ],
    });

    expect(methods).toHaveLength(2);
    expect(methods[0]).toMatchObject({
      id: 'pm_1',
      provider: 'stripe',
      brand: 'Visa',
      last4: '4242',
      is_default: true,
    });
    expect(methods[1].provider).toBe('stripe');
    expect(methods[1].label).toBe('valentin@imperal.io');
  });

  it('normalizes top-up tiers and billing plans from Gateway payloads', () => {
    const topup = normalizeTopUpPresetsPayload({
      token_rate: 10000,
      tiers: [
        { id: 't1', label: 'Starter', tokens: 100000, price_cents: 1000 },
        { tokens: 500000, price_cents: 4500, currency: 'EUR', badge: 'Best' },
      ],
    });
    expect(topup.tokenRate).toBe(10000);
    expect(topup.presets).toHaveLength(2);
    expect(topup.presets[1]).toMatchObject({
      tokens: 500000,
      price_cents: 4500,
      currency: 'EUR',
      badge: 'Best',
    });

    const plans = normalizeBillingPlansPayload({
      plans: [
        { id: 'pro', name: 'Imperal Pro', price_cents: 2900, period: 'month', current: true },
        { plan_id: 'team', title: 'Imperal Team', amount_cents: 7900, interval: 'month' },
      ],
    });
    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatchObject({ id: 'pro', name: 'Imperal Pro', current: true });
    expect(plans[1]).toMatchObject({ id: 'team', name: 'Imperal Team', price_cents: 7900 });
  });

  it('normalizes checkout sessions across embedded_intent, redirect_url, and crypto_address modes', () => {
    const embedded = normalizeCheckoutSessionPayload(
      {
        provider: 'stripe',
        client_secret: 'pi_secret_123',
        publishable_key: 'pk_live_123',
        payment_intent_id: 'pi_123',
      },
      'stripe'
    );
    expect(embedded.mode).toBe('embedded_intent');
    expect(embedded.client_secret).toBe('pi_secret_123');

    const redirect = normalizeCheckoutSessionPayload(
      {
        provider: 'paypal',
        redirect_url: 'https://www.paypal.com/checkoutnow?token=abc',
      },
      'paypal'
    );
    expect(redirect.mode).toBe('redirect_url');
    expect(redirect.redirect_url).toBe('https://www.paypal.com/checkoutnow?token=abc');

    const crypto = normalizeCheckoutSessionPayload(
      {
        provider: 'cryptomus',
        crypto_address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE',
        crypto_network: 'TRC20',
        currency: 'USDT',
      },
      'cryptomus'
    );
    expect(crypto.mode).toBe('crypto_address');
    expect(crypto.crypto_address).toBe('TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
    expect(crypto.crypto_network).toBe('TRC20');
  });

  it('normalizes exact live Auth Gateway 0ed42389 payment-providers response without capability drift', () => {
    const res = normalizePaymentProvidersPayload({
      default_provider: 'stripe',
      providers: [
        {
          id: 'stripe',
          label: 'Credit / Debit Card',
          kind: 'card',
          flow: 'embedded_elements',
          enabled: true,
          is_default: true,
          capabilities: {
            topup: true,
            subscriptions: true,
            saved_methods: true,
            off_session: true,
            auto_topup: true,
            setup_intent: true,
            billing_portal: true,
            refunds: true,
            currencies: ['usd', 'eur'],
          },
          client_config: {
            publishable_key: 'pk_live_test_123',
          },
        },
        {
          id: 'paypal',
          label: 'PayPal',
          kind: 'wallet',
          flow: 'redirect',
          enabled: true,
          capabilities: {
            hosted_checkout: true,
            refunds: true,
            currencies: ['usd'],
          },
        },
        {
          id: 'cryptomus',
          label: 'Cryptomus',
          kind: 'crypto',
          flow: 'crypto_invoice',
          enabled: true,
          capabilities: {
            crypto_invoice: true,
            currencies: ['usdt', 'btc'],
          },
        },
      ],
    });

    expect(res.defaultProviderId).toBe('stripe');
    expect(res.providers).toHaveLength(3);
    expect(res.providers[0]).toMatchObject({
      provider_id: 'stripe',
      display_name: 'Credit / Debit Card',
      flow_type: 'embedded_intent',
      currencies: ['USD', 'EUR'],
    });
    expect(res.providers[0].capabilities).toContain('saved_methods');
    expect(res.providers[0].capabilities).toContain('auto_topup');
    expect(res.providers[0].capabilities).not.toContain('currencies');
    expect(res.providers[1]).toMatchObject({
      provider_id: 'paypal',
      flow_type: 'redirect_url',
      currencies: ['USD'],
    });
    expect(res.providers[2]).toMatchObject({
      provider_id: 'cryptomus',
      flow_type: 'crypto_address',
      currencies: ['USDT', 'BTC'],
    });
  });

  it('builds a clean preview snapshot with Stripe, PayPal, and Cryptomus providers', () => {
    const snap = buildPreviewBillingSnapshot();
    expect(snap.defaultProviderId).toBe('stripe');
    expect(snap.providers.map((p) => p.provider_id)).toEqual(['stripe', 'paypal', 'cryptomus']);
    expect(snap.topUpPresets.length).toBeGreaterThanOrEqual(3);
    expect(snap.plans.length).toBeGreaterThanOrEqual(2);
  });
});
