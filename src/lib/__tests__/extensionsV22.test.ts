import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isSafeExternalHttpsUrl,
  isSafeLinkUrl,
  isSafeMediaUrl,
  resolveSafeExternalActionUrl,
  sanitizeExternalHttpsUrl,
  sanitizeLinkUrl,
  sanitizeMediaUrl,
} from '../extUrlSafety';
import {
  clearExtPanelCache,
  extractBatchCallResponses,
  extractViewSpec,
  getCachedExtPanel,
  getCachedExtViewSpec,
  invalidateExtPanelCache,
  mergeDeclarativeActionParams,
  parseNdjsonBatchLine,
  resolveSlotSkeletonHint,
  resolveViewSpecSlots,
  runDeduplicatedExtPrefetch,
  setCachedExtPanel,
  setCachedExtViewSpec,
  setExtPanelCacheOwner,
  touchCachedExtViewSpec,
  uploadDeclarativeFiles,
  EXT_PANEL_FRESH_TTL_MS,
  EXT_PANEL_STALE_MAX_AGE_MS,
} from '../extPanelCache';
import { extractActionRedirectUrl } from '../extensionPanels';
import * as filesModule from '../files';

describe('extUrlSafety (WKWebView & Declarative UI URL contract)', () => {
  it('allows https://, safe relative /..., mailto:, and tel: links', () => {
    expect(sanitizeLinkUrl('https://panel.imperal.io/billing?plan=pro')).toBe(
      'https://panel.imperal.io/billing?plan=pro'
    );
    expect(sanitizeLinkUrl('/billing/invoices?page=2')).toBe('/billing/invoices?page=2');
    expect(sanitizeLinkUrl('mailto:support@imperal.io')).toBe('mailto:support@imperal.io');
    expect(sanitizeLinkUrl('tel:+15551234567')).toBe('tel:+15551234567');
    expect(isSafeLinkUrl('https://imperal.io')).toBe(true);
  });

  it('strictly blocks javascript:, data:, file:, vbscript:, blob:, http:, protocol-relative //, and control chars', () => {
    const blocked = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'blob:https://panel.imperal.io/uuid',
      'http://insecure.example.com/login',
      '//evil.example.com/phish',
      '/\\evil.example.com/phish',
      '\\evil.example.com',
      'https://panel.imperal.io/\nSet-Cookie:evil=1',
      '   ',
      '',
    ];
    for (const url of blocked) {
      expect(sanitizeLinkUrl(url), `link should block ${JSON.stringify(url)}`).toBeNull();
      expect(sanitizeExternalHttpsUrl(url), `https should block ${JSON.stringify(url)}`).toBeNull();
      expect(sanitizeMediaUrl(url), `media should block ${JSON.stringify(url)}`).toBeNull();
    }
    expect(isSafeExternalHttpsUrl('mailto:test@imperal.io')).toBe(false);
    expect(isSafeMediaUrl('mailto:test@imperal.io')).toBe(false);
    expect(isSafeMediaUrl('tel:+123')).toBe(false);
    expect(isSafeMediaUrl('/icons/webbee.png')).toBe(true);
    expect(isSafeMediaUrl('https://auth.imperal.io/v1/marketplace/apps/billing/icon')).toBe(true);
  });

  it('resolves safe relative action URLs against an HTTPS panel base and blocks unsafe targets', () => {
    expect(resolveSafeExternalActionUrl('/billing?tab=invoices', 'https://panel.imperal.io')).toBe(
      'https://panel.imperal.io/billing?tab=invoices'
    );
    expect(resolveSafeExternalActionUrl('mailto:hi@imperal.io', 'https://panel.imperal.io')).toBe(
      'mailto:hi@imperal.io'
    );
    expect(resolveSafeExternalActionUrl('//evil.test/x', 'https://panel.imperal.io')).toBeNull();
    expect(resolveSafeExternalActionUrl('javascript:void(0)', 'https://panel.imperal.io')).toBeNull();
    expect(resolveSafeExternalActionUrl('/billing', 'http://panel.imperal.io')).toBeNull();
  });

  it('enforces HTTPS-only external redirects in extractActionRedirectUrl', () => {
    expect(
      extractActionRedirectUrl({
        data: { checkout_url: 'https://checkout.stripe.com/c/pay/cs_test_123' },
      })
    ).toBe('https://checkout.stripe.com/c/pay/cs_test_123');
    expect(
      extractActionRedirectUrl({
        redirect_url: 'javascript:alert(1)',
        url: 'http://insecure.example.com',
      })
    ).toBeNull();
  });
});

describe('extPanelCache (SWR, Zero-Trust owner isolation, File Bus upload, Batch & NDJSON)', () => {
  beforeEach(() => {
    clearExtPanelCache();
    setExtPanelCacheOwner('user_a');
    vi.restoreAllMocks();
  });

  it('serves fresh/stale entries within TTL and wipes cache when owner switches', () => {
    const t0 = 1_700_000_000_000;
    const node = { id: 'card-1', type: 'Card', props: { title: 'Billing' } };
    setCachedExtPanel('billing', '__panel__dashboard', { section: 'account' }, node, {
      ownerId: 'user_a',
      now: t0,
      etag: '"etag-1"',
    });

    const freshHit = getCachedExtPanel('billing', '__panel__dashboard', { section: 'account' }, {
      ownerId: 'user_a',
      now: t0 + EXT_PANEL_FRESH_TTL_MS - 100,
    });
    expect(freshHit?.fresh).toBe(true);
    expect(freshHit?.stale).toBe(false);
    expect(freshHit?.etag).toBe('"etag-1"');
    expect(freshHit?.node).toEqual(node);

    const staleHit = getCachedExtPanel('billing', '__panel__dashboard', { section: 'account' }, {
      ownerId: 'user_a',
      now: t0 + EXT_PANEL_FRESH_TTL_MS + 5_000,
    });
    expect(staleHit?.fresh).toBe(false);
    expect(staleHit?.stale).toBe(true);

    const expired = getCachedExtPanel('billing', '__panel__dashboard', { section: 'account' }, {
      ownerId: 'user_a',
      now: t0 + EXT_PANEL_STALE_MAX_AGE_MS + 1,
    });
    expect(expired).toBeNull();

    setCachedExtPanel('billing', '__panel__dashboard', {}, node, { ownerId: 'user_a', now: t0 });
    setExtPanelCacheOwner('user_b');
    expect(getCachedExtPanel('billing', '__panel__dashboard', {}, { ownerId: 'user_a', now: t0 })).toBeNull();
  });

  it('invalidates only the specified appId while preserving other apps', () => {
    const t0 = 1_700_000_000_000;
    setCachedExtPanel('billing', '__panel__dashboard', {}, { id: 'b', type: 'Card', props: {} }, { now: t0 });
    setCachedExtPanel('notes', '__panel__list', {}, { id: 'n', type: 'Card', props: {} }, { now: t0 });

    invalidateExtPanelCache('billing', 'user_a');
    expect(getCachedExtPanel('billing', '__panel__dashboard', {}, { now: t0 })).toBeNull();
    expect(getCachedExtPanel('notes', '__panel__list', {}, { now: t0 })?.node.id).toBe('n');
  });

  it('merges declarative action params and resolves canonical ViewSkeleton hints', () => {
    const merged = mergeDeclarativeActionParams({
      action: 'call',
      function: '__checkout__',
      plan: 'pro',
      params: { period: 'annual' },
    } as never);
    expect(merged).toEqual({ plan: 'pro', period: 'annual' });

    expect(resolveSlotSkeletonHint('billing', 'left')).toEqual({ variant: 'list', rows: 6 });
    expect(resolveSlotSkeletonHint('billing', 'right')).toEqual({ variant: 'form', rows: 4 });
    expect(resolveSlotSkeletonHint('billing', 'center', { section: 'invoices' })).toEqual({
      variant: 'table',
      rows: 6,
      columns: 4,
    });
  });

  it('uploads DFileUpload files strictly through Unified File Bus v1 and returns file_ref without base64', async () => {
    const uploadSpy = vi.spyOn(filesModule, 'uploadFile').mockResolvedValue({
      ok: true,
      status: 201,
      via: 'files_v1',
      file: {
        file_id: 'file_01HXYZ',
        document_id: null,
        filename: 'invoice.pdf',
        mime_type: 'application/pdf',
        size_bytes: 128,
        sha256: null,
        status: 'ready',
        name: 'invoice.pdf',
        size: 128,
      },
    });

    const sampleFile = new File(['%PDF-1.7'], 'invoice.pdf', { type: 'application/pdf' });
    const uploaded = await uploadDeclarativeFiles(
      [{ client_id: 'cid-1', file: sampleFile }],
      { paramName: 'file_ref', uploadMode: 'file_ref', signal: new AbortController().signal },
      { appId: 'billing', ownerId: 'user_a' }
    );

    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy.mock.calls[0][0]).toMatchObject({
      file: sampleFile,
      name: 'invoice.pdf',
      mime_type: 'application/pdf',
      purpose: 'extension:billing',
      owner_id: 'user_a',
    });
    expect(uploaded).toEqual([
      {
        client_id: 'cid-1',
        file_ref: 'file_01HXYZ',
        name: 'invoice.pdf',
        size: 128,
        mime_type: 'application/pdf',
      },
    ]);
  });

  it('unwraps /batch envelopes and parses NDJSON /batch/stream chunks', () => {
    const batch = extractBatchCallResponses(
      {
        results: [
          { result: { ui: { id: 'left', type: 'List' } } },
          { body: { ui: { id: 'center', type: 'Card' } } },
        ],
      },
      2
    );
    expect(batch).toEqual([
      { ui: { id: 'left', type: 'List' } },
      { ui: { id: 'center', type: 'Card' } },
    ]);

    expect(parseNdjsonBatchLine('')).toBeNull();
    expect(parseNdjsonBatchLine(': keepalive')).toBeNull();
    expect(parseNdjsonBatchLine('data: [DONE]')).toBeNull();

    const chunk = parseNdjsonBatchLine(
      JSON.stringify({
        index: 1,
        function: '__panel__dashboard',
        ok: true,
        result: { ui: { id: 'dash', type: 'Card' } },
      })
    );
    expect(chunk).toEqual({
      index: 1,
      id: undefined,
      function: '__panel__dashboard',
      ok: true,
      error: undefined,
      payload: { ui: { id: 'dash', type: 'Card' } },
    });
  });

  it('extracts canonical Zero-Worker ViewSpec without confusing Declarative UINode', () => {
    const uiNode = { id: 'card-1', type: 'Card', props: { title: 'Hello' } };
    expect(extractViewSpec({ ui: uiNode })).toBeNull();
    expect(extractViewSpec(uiNode)).toBeNull();

    const spec = {
      schema_version: 1 as const,
      view_id: 'overview',
      title: 'Overview',
      layout: 'dashboard' as const,
      blocks: [],
    };
    expect(extractViewSpec(spec)).toEqual(spec);
    expect(extractViewSpec({ view_spec: spec })).toEqual(spec);
    expect(extractViewSpec({ data: { view: spec } })).toEqual(spec);
  });

  it('deduplicates concurrent extension prefetches by key and cleans up after settlement', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const p1 = runDeduplicatedExtPrefetch('user_a::billing', async () => {
      calls += 1;
      await gate;
    });
    const p2 = runDeduplicatedExtPrefetch('user_a::billing', async () => {
      calls += 1;
    });
    expect(p1).toBe(p2);
    release();
    await p1;
    expect(calls).toBe(1);

    await runDeduplicatedExtPrefetch('user_a::billing', async () => {
      calls += 1;
    });
    expect(calls).toBe(2);
  });

  it('caches Zero-Worker ViewSpec by owner with ETag/304 touch and resolves left/center/right slots', () => {
    const t0 = 1_700_000_000_000;
    const centerSpec = {
      schema_version: 1 as const,
      view_id: 'billing-main',
      title: 'Billing',
      layout: 'dashboard' as const,
      blocks: [],
    };
    const rightSpec = {
      schema_version: 1 as const,
      view_id: 'billing-secrets',
      title: 'Secrets',
      layout: 'form' as const,
      blocks: [],
    };

    const payload = {
      app_id: 'billing',
      etag: '"vs-etag-1"',
      has_view_spec: true,
      ui_mode: 'view_spec' as const,
      slots: ['center', 'right'],
      version: '1.0.0',
      view_spec: centerSpec,
      views: {
        center: centerSpec,
        right: rightSpec,
      },
    };

    setCachedExtViewSpec('billing', '"vs-etag-1"', payload, { ownerId: 'user_a', now: t0 });

    const fresh = getCachedExtViewSpec('billing', {
      ownerId: 'user_a',
      now: t0 + EXT_PANEL_FRESH_TTL_MS - 10,
    });
    expect(fresh?.fresh).toBe(true);
    expect(fresh?.etag).toBe('"vs-etag-1"');

    const stale = getCachedExtViewSpec('billing', {
      ownerId: 'user_a',
      now: t0 + EXT_PANEL_FRESH_TTL_MS + 1_000,
    });
    expect(stale?.stale).toBe(true);

    const touched = touchCachedExtViewSpec('billing', '"vs-etag-1"', {
      ownerId: 'user_a',
      now: t0 + EXT_PANEL_FRESH_TTL_MS + 2_000,
    });
    expect(touched?.app_id).toBe('billing');
    expect(
      getCachedExtViewSpec('billing', {
        ownerId: 'user_a',
        now: t0 + EXT_PANEL_FRESH_TTL_MS + 2_500,
      })?.fresh
    ).toBe(true);

    const slots = resolveViewSpecSlots(payload);
    expect(slots.left).toBeNull();
    expect(slots.center?.view_id).toBe('billing-main');
    expect(slots.right?.view_id).toBe('billing-secrets');

    // Legacy panel mode must return all-null ViewSpec slots so ExtAppView falls back cleanly
    expect(
      resolveViewSpecSlots({
        ...payload,
        has_view_spec: false,
        ui_mode: 'legacy_panel',
      })
    ).toEqual({ left: null, center: null, right: null });

    // Owner switch wipes ViewSpec cache (Zero-Trust)
    setExtPanelCacheOwner('user_b');
    expect(getCachedExtViewSpec('billing', { ownerId: 'user_a', now: t0 })).toBeNull();
  });
});
