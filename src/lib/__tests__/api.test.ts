import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, DEFAULT_GATEWAY_URL } from '../api';

describe('ApiClient Subsystem — OpenAPI Contract & Device Flow', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    api.setToken(null);
    api.setBaseUrl(DEFAULT_GATEWAY_URL);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('manages baseUrl (HTTPS-only except loopback HTTP) and tokens correctly', () => {
    expect(api.getBaseUrl()).toBe(DEFAULT_GATEWAY_URL);
    api.setBaseUrl('https://custom-gateway.imperal.io/');
    expect(api.getBaseUrl()).toBe('https://custom-gateway.imperal.io');

    api.setBaseUrl('http://localhost:8080/');
    expect(api.getBaseUrl()).toBe('http://localhost:8080');
    api.setBaseUrl('http://127.0.0.1:9000/');
    expect(api.getBaseUrl()).toBe('http://127.0.0.1:9000');
    api.setBaseUrl('http://[::1]:9000/');
    expect(api.getBaseUrl()).toBe('http://[::1]:9000');

    expect(() => api.setBaseUrl('http://insecure.example.com')).toThrow(
      'Gateway URL must use HTTPS'
    );
    expect(() => api.setBaseUrl('http://localhost.evil.com')).toThrow(
      'Gateway URL must use HTTPS'
    );
    expect(() => api.setBaseUrl('ftp://auth.imperal.io')).toThrow(
      'Gateway URL must use HTTPS'
    );

    expect(api.getToken()).toBeNull();
    api.setToken('imp_test_token_123');
    expect(api.getToken()).toBe('imp_test_token_123');
  });

  it('initiates Device Flow with PKCE challenge', async () => {
    const mockAuthResponse = {
      device_code: 'dev_code_abc',
      user_code: 'WDJK-4821',
      verification_uri: 'https://auth.imperal.io/device',
      verification_uri_complete: 'https://auth.imperal.io/device?user_code=WDJK-4821',
      expires_in: 900,
      interval: 5,
    };

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockAuthResponse,
    } as Response);

    const res = await api.startDeviceFlow();
    expect(res.device_code).toBe('dev_code_abc');
    expect(res.user_code).toBe('WDJK-4821');
    expect(res.code_verifier).toBeDefined();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://auth.imperal.io/v1/auth/cli/device/authorize',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('handles pollDeviceToken pending statuses: HTTP 200 with authorization_pending and slow_down', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ error: 'authorization_pending' }),
    } as Response);

    const pendingRes = await api.pollDeviceToken('dev_code_abc', 'verifier_123');
    expect(pendingRes.pending).toBe(true);
    expect(pendingRes.error).toBe('authorization_pending');

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ error: 'slow_down' }),
    } as Response);

    const slowRes = await api.pollDeviceToken('dev_code_abc', 'verifier_123');
    expect(slowRes.pending).toBe(true);
    expect(slowRes.error).toBe('slow_down');
  });

  it('handles pollDeviceToken pending statuses: HTTP 400 and 428 errors', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: 'authorization_pending' }),
    } as Response);

    const res400 = await api.pollDeviceToken('dev_code_abc', 'verifier_123');
    expect(res400.pending).toBe(true);
    expect(res400.error).toBe('authorization_pending');

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 428,
      json: async () => ({ error: 'slow_down' }),
    } as Response);

    const res428 = await api.pollDeviceToken('dev_code_abc', 'verifier_123');
    expect(res428.pending).toBe(true);
    expect(res428.error).toBe('slow_down');
  });

  it('returns tokens on successful authorization', async () => {
    const mockToken = {
      access_token: 'imp_at_success_789',
      refresh_token: 'imp_rt_success_789',
      expires_in: 3600,
      token_type: 'Bearer',
    };

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => mockToken,
    } as Response);

    const res = await api.pollDeviceToken('dev_code_abc', 'verifier_123');
    expect(res.tokens).toBeDefined();
    expect(res.tokens?.access_token).toBe('imp_at_success_789');
    expect(res.pending).toBe(false);
  });

  it('fetches wallet according to OpenAPI schema and preserves zero caps on free plan', async () => {
    const mockWallet = {
      balance: 3936238,
      plan: 'vault_1gb',
      status: 'active',
      cap: 10000000,
      included_tokens: 20000,
    };

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => mockWallet,
    } as Response);

    const wallet = await api.getWallet();
    expect(wallet.balance).toBe(3936238);
    expect(wallet.balance_tokens).toBe(3936238);
    expect(wallet.plan).toBe('vault_1gb');
    expect(wallet.included_tokens).toBe(20000);
    expect(wallet.status).toBe('active');

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        balance: 3000,
        plan: 'free',
        status: 'active',
        cap: 0,
        included_tokens: 0,
      }),
    } as Response);

    const freeWallet = await api.getWallet();
    expect(freeWallet.plan).toBe('free');
    expect(freeWallet.cap).toBe(0);
    expect(freeWallet.included_tokens).toBe(0);
  });

  it('fetches canonical Vault plans from /v1/billing/plans', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          id: 'plan_free',
          name: 'free',
          display_name: 'Free',
          price: 0,
          interval: 'monthly',
          included_tokens: 0,
          balance_cap: 0,
          storage_label: '100 MB',
          is_public: true,
          is_active: true,
          sort_order: 0,
        },
        {
          id: 'plan_v1',
          name: 'vault_1gb',
          display_name: 'Vault 1 GB',
          price: 29,
          interval: 'monthly',
          included_tokens: 20000,
          balance_cap: 0,
          storage_label: '1 GB',
          is_public: true,
          is_active: true,
          sort_order: 1,
        },
      ],
    } as Response);

    const plans = await api.getBillingPlans();
    expect(plans.map((p) => p.name)).toEqual(['free', 'vault_1gb']);
    expect(plans[1].price).toBe(29);
    expect(plans[1].included_tokens).toBe(20000);
  });

  it('normalizes marketplace apps response and sends function + user_id on call', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        apps: [
          {
            app_id: 'app_admin',
            title: 'Admin Suite',
            description: 'Management Tools',
            version: '1.0.0',
            installed: true,
          },
        ],
      }),
    } as Response);

    const apps = await api.getMarketplaceApps();
    expect(apps).toHaveLength(1);
    expect(apps[0].app_id).toBe('app_admin');

    let capturedBody: string | undefined;
    globalThis.fetch = vi.fn().mockImplementationOnce(async (_url, opts) => {
      capturedBody = opts?.body as string;
      return {
        ok: true,
        json: async () => ({
          status: 'ok',
          data: { result: 42 },
          ui: { type: 'card', props: { title: 'Test Card' } },
        }),
      } as Response;
    });

    const callRes = (await api.callExtension(
      'app_admin',
      'diagnostics',
      { dry_run: true },
      'imp_u_test_user'
    )) as { status: string; ui: { type: string; props: Record<string, unknown> } };

    expect(callRes.status).toBe('ok');
    expect(callRes.ui.type).toBe('card');

    const parsedBody = JSON.parse(capturedBody || '{}');
    expect(parsedBody.function).toBe('diagnostics');
    expect(parsedBody.user_id).toBe('imp_u_test_user');
    expect(parsedBody.params).toEqual({ dry_run: true });
  });

  it('supports /v1/marketplace pagination, categories, details, reviews, icon URL, URL sanitization, and filters out marketplace meta-app', async () => {
    let pageUrl = '';
    globalThis.fetch = vi.fn().mockImplementationOnce(async (url) => {
      pageUrl = String(url);
      return {
        ok: true,
        json: async () => ({
          apps: [
            {
              app_id: 'marketplace',
              display_name: 'Marketplace',
              short_description: 'Meta app',
            },
            {
              app_id: 'notes',
              display_name: 'Notes',
              short_description: 'Quick notes',
              category: 'productivity',
              category_name: 'Productivity',
              pricing_model: 'free',
              install_count: 120,
              avg_rating: 4.8,
              review_count: 12,
              is_installed: true,
              website_url: 'javascript:alert(1)',
              support_url: 'https://docs.imperal.io/notes',
              tools: [{ name: 'list_notes', description: 'List notes', price: 20 }],
            },
          ],
          total: 39,
          page: 2,
          per_page: 24,
          pages: 2,
        }),
      } as Response;
    });

    const pageRes = await api.getMarketplaceAppsPage({
      sort: 'rating',
      page: 2,
      per_page: 24,
      category: 'productivity',
      search: 'note',
    });
    expect(pageUrl).toBe(
      `${DEFAULT_GATEWAY_URL}/v1/marketplace/apps?sort=rating&page=2&per_page=24&category=productivity&search=note`
    );
    expect(pageRes.total).toBe(39);
    expect(pageRes.pages).toBe(2);
    expect(pageRes.apps).toHaveLength(1);
    expect(pageRes.apps[0].app_id).toBe('notes');
    expect(pageRes.apps[0].display_name).toBe('Notes');
    expect(pageRes.apps[0].is_installed).toBe(true);
    expect(pageRes.apps[0].website_url).toBeUndefined();
    expect(pageRes.apps[0].support_url).toBe('https://docs.imperal.io/notes');
    expect(pageRes.apps[0].tools?.[0]?.name).toBe('list_notes');

    expect(api.getMarketplaceAppIconUrl('notes')).toBe(
      `${DEFAULT_GATEWAY_URL}/v1/marketplace/apps/notes/icon`
    );

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        categories: [{ category: 'productivity', name: 'Productivity', count: 14 }],
      }),
    } as Response);
    const cats = await api.getMarketplaceCategories('en', true);
    expect(cats).toEqual([{ category: 'productivity', name: 'Productivity', count: 14 }]);

    const reviewsFetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        reviews: [{ id: 'rev_1', rating: 5, body: 'Great app', verified_install: true }],
      }),
    } as Response);
    globalThis.fetch = reviewsFetchMock;
    const reviews = await api.getMarketplaceAppReviews('notes', 10);
    expect(reviews).toHaveLength(1);
    expect(reviews[0].rating).toBe(5);
    expect(String(reviewsFetchMock.mock.calls[0]?.[0])).toContain(
      '/v1/marketplace/apps/notes/reviews?per_page=10'
    );

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        extensions: [
          { app_id: 'marketplace', name: 'Marketplace' },
          { app_id: 'mail', display_name: 'Mail', enabled: true },
        ],
      }),
    } as Response);
    const installed = await api.getInstalledExtensions();
    expect(installed).toHaveLength(1);
    expect(installed[0].app_id).toBe('mail');
  });

  it('sends desktop chat messages with surface="desktop" and conversation_id, polls live with string cursor, and streams SSE', async () => {
    let capturedBody: string | undefined;
    globalThis.fetch = vi.fn().mockImplementationOnce(async (_url, opts) => {
      capturedBody = opts?.body as string;
      return {
        ok: true,
        json: async () => ({
          ok: true,
          message_id: 'm_u1',
          assistant_message_id: 'm_a1',
          workflow_id: 'wf_1',
          surface: 'desktop',
        }),
      } as Response;
    });

    const sent = await api.sendChatMessage({
      text: 'где я сейчас с тобой разговариваю?',
      conversation_id: 'conv_test_1',
    });
    expect(sent.ok).toBe(true);
    expect(sent.assistant_message_id).toBe('m_a1');
    const body = JSON.parse(capturedBody || '{}');
    expect(body).toEqual({
      text: 'где я сейчас с тобой разговариваю?',
      surface: 'desktop',
      conversation_id: 'conv_test_1',
    });

    const polledUrls: string[] = [];
    globalThis.fetch = vi
      .fn()
      .mockImplementationOnce(async (url) => {
        polledUrls.push(String(url));
        return {
          ok: true,
          json: async () => ({
            phase: 'answer',
            delta: 'В Webbee Desktop',
            done: false,
            cursor: '1796093501165-0',
          }),
        } as Response;
      })
      .mockImplementationOnce(async (url) => {
        polledUrls.push(String(url));
        return {
          ok: true,
          json: async () => ({
            phase: 'done',
            delta: '',
            text: 'В Webbee Desktop',
            done: true,
            cursor: '1796093501166-0',
          }),
        } as Response;
      })
      .mockImplementationOnce(async (url) => {
        polledUrls.push(String(url));
        return {
          ok: true,
          json: async () => ({ phase: 'done', done: true, cursor: '0-0' }),
        } as Response;
      });

    const live1 = await api.pollChatTurnLive('m_a1', '0-0');
    expect(live1.done).toBe(false);
    expect(live1.delta).toBe('В Webbee Desktop');
    expect(live1.cursor).toBe('1796093501165-0');

    const live2 = await api.pollChatTurnLive('m_a1', live1.cursor);
    expect(live2.done).toBe(true);
    expect(live2.cursor).toBe('1796093501166-0');

    await api.pollChatTurnLive('m_a1', 'invalid-cursor');
    expect(polledUrls).toEqual([
      `${DEFAULT_GATEWAY_URL}/v1/chat/turn/m_a1/live?after=0-0`,
      `${DEFAULT_GATEWAY_URL}/v1/chat/turn/m_a1/live?after=1796093501165-0`,
      `${DEFAULT_GATEWAY_URL}/v1/chat/turn/m_a1/live?after=0-0`,
    ]);
  });

  it('streams SSE events, reopens on read error with lastId, and only sets closedByEof after done', async () => {
    const encoder = new TextEncoder();
    const streamUrls: string[] = [];

    // Case 1: read error after first event triggers reopen with after=1796093501165-0, then completes with done
    let chunkCalls = 0;
    const failingStream = new ReadableStream({
      pull(controller) {
        chunkCalls += 1;
        if (chunkCalls === 1) {
          controller.enqueue(
            encoder.encode('id: 1796093501165-0\nevent: token\ndata: {"delta":"Привет"}\n\n')
          );
        } else {
          controller.error(new Error('network reset'));
        }
      },
    });
    const finalStream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'id: 1796093501167-0\nevent: done\ndata: {"type":"done","content":"Привет из Webbee Desktop","stopped":false}\n\n'
          )
        );
        controller.close();
      },
    });

    globalThis.fetch = vi
      .fn()
      .mockImplementationOnce(async (url) => {
        streamUrls.push(String(url));
        return { ok: true, body: failingStream } as unknown as Response;
      })
      .mockImplementationOnce(async (url) => {
        streamUrls.push(String(url));
        return { ok: true, body: finalStream } as unknown as Response;
      });

    const events: Array<{ id: string; event: string; data: Record<string, unknown> }> = [];
    const sseResult = await api.streamChatTurn('m_a1', {
      after: '0-0',
      onEvent: (evt) => events.push(evt),
    });
    expect(streamUrls).toEqual([
      `${DEFAULT_GATEWAY_URL}/v1/chat/turn/m_a1/stream?after=0-0`,
      `${DEFAULT_GATEWAY_URL}/v1/chat/turn/m_a1/stream?after=1796093501165-0`,
    ]);
    expect(sseResult.closedByEof).toBe(true);
    expect(sseResult.lastId).toBe('1796093501167-0');
    expect(sseResult.events).toEqual(['token', 'done']);
    expect(events[1].data.content).toBe('Привет из Webbee Desktop');

    // Case 2: EOF without done event must NOT report closedByEof=true
    const truncatedStream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode('id: 1796093501165-0\nevent: status\ndata: {"phase":"thinking"}\n\n')
        );
        controller.close();
      },
    });
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      body: truncatedStream,
    } as unknown as Response);

    const truncatedResult = await api.streamChatTurn('m_a2', { after: '0-0' });
    expect(truncatedResult.closedByEof).toBe(false);
    expect(truncatedResult.lastId).toBe('1796093501165-0');
  });

  it('creates conversations with strictly {title, primary_surface: "desktop"} and no extra fields', async () => {
    let capturedUrl: string | undefined;
    let capturedBody: string | undefined;
    globalThis.fetch = vi.fn().mockImplementationOnce(async (url, opts) => {
      capturedUrl = String(url);
      capturedBody = opts?.body as string;
      return {
        ok: true,
        json: async () => ({
          conversation: { id: 'conv_desktop_1', title: 'Desktop Thread', primary_surface: 'desktop' },
          active_id: 'conv_panel_active',
        }),
      } as Response;
    });

    await api.createConversation('Desktop Thread', 'should_not_be_sent');
    expect(capturedUrl).toBe(`${DEFAULT_GATEWAY_URL}/v1/conversations`);
    const parsed = JSON.parse(capturedBody || '{}');
    expect(Object.keys(parsed).sort()).toEqual(['primary_surface', 'title']);
    expect(parsed).toEqual({
      title: 'Desktop Thread',
      primary_surface: 'desktop',
    });
  });

  it('uploads chat files via POST /v1/extensions/file-reader/call and handles 402/rejections', async () => {
    api.setToken('eyJhbGciOiJub25lIn0.eyJ1c2VyX2lkIjoiaW1wX3VfMTIzIn0.');
    let capturedUrl: string | undefined;
    let capturedBody: string | undefined;
    globalThis.fetch = vi.fn().mockImplementationOnce(async (url, opts) => {
      capturedUrl = String(url);
      capturedBody = opts?.body as string;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          data: {
            items: [{ file_id: 'file_abc_1', name: 'notes.txt', mime_type: 'text/plain', size: 12 }],
            rejected: [],
          },
        }),
      } as unknown as Response;
    });

    const okRes = await api.uploadChatFile({
      name: 'notes.txt',
      mime_type: 'text/plain',
      size: 12,
      data_base64: 'aGVsbG8gd29ybGQ=',
    });
    expect(capturedUrl).toBe(`${DEFAULT_GATEWAY_URL}/v1/extensions/file-reader/call`);
    const body = JSON.parse(capturedBody || '{}');
    expect(body.user_id).toBe('imp_u_123');
    expect(body.function).toBe('receive_files');
    expect(body.params.files[0]).toEqual({
      data_base64: 'aGVsbG8gd29ybGQ=',
      name: 'notes.txt',
      mime_type: 'text/plain',
      size: 12,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.items[0].file_id).toBe('file_abc_1');

    // HTTP 402 File Reader subscription required
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 402,
      json: async () => ({ detail: 'Subscription required' }),
    } as unknown as Response);
    const payRes = await api.uploadChatFile({
      name: 'notes.txt',
      mime_type: 'text/plain',
      size: 12,
      data_base64: 'aGVsbG8=',
    });
    expect(payRes.ok).toBe(false);
    expect(payRes.status).toBe(402);
    expect(payRes.payment_required).toBe(true);
    expect(payRes.error).toContain('Subscription required');
  });

  it('caps attachments to 20 items in POST /v1/chat/send', async () => {
    let capturedBody: string | undefined;
    globalThis.fetch = vi.fn().mockImplementationOnce(async (_url, opts) => {
      capturedBody = opts?.body as string;
      return {
        ok: true,
        json: async () => ({ ok: true, assistant_message_id: 'm_att_1' }),
      } as Response;
    });

    const attachments = Array.from({ length: 22 }, (_, i) => ({
      file_id: `file_${i}`,
      name: `f_${i}.txt`,
    }));
    await api.sendChatMessage({
      text: 'check files',
      conversation_id: 'conv_1',
      attachments,
    });
    const parsed = JSON.parse(capturedBody || '{}');
    expect(parsed.attachments).toHaveLength(20);
    expect(parsed.attachments[0]).toEqual({ file_id: 'file_0', name: 'f_0.txt' });
  });

  it('routes transcribeAudio through Tauri gateway_http_request multipart proxy so Rust owns auth & 401 refresh', async () => {
    const win = globalThis as unknown as {
      window?: {
        __TAURI_INTERNALS__?: {
          invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      };
    };
    const prevWindow = win.window;
    const invokeMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello via rust proxy' }),
      is_base64: false,
    });
    win.window = {
      ...(prevWindow || {}),
      __TAURI_INTERNALS__: { invoke: invokeMock },
    };

    const rawFetchMock = vi.fn();
    globalThis.fetch = rawFetchMock as unknown as typeof fetch;

    try {
      api.setToken(null);
      const res = await api.transcribeAudio(new Blob(['audio'], { type: 'audio/webm' }), 'voice.webm');
      expect(res.text).toBe('hello via rust proxy');
      expect(rawFetchMock).not.toHaveBeenCalled();
      expect(invokeMock).toHaveBeenCalledWith(
        'gateway_http_request',
        expect.objectContaining({
          req: expect.objectContaining({
            url: `${DEFAULT_GATEWAY_URL}/v1/voice/stt`,
            method: 'POST',
            body_base64: expect.any(String),
          }),
        }),
        undefined
      );
      const callReq = (invokeMock.mock.calls[0]?.[1] as { req?: { headers?: Record<string, string> } })?.req;
      expect(callReq?.headers?.Authorization).toBeUndefined();
      expect(callReq?.headers?.['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
    } finally {
      win.window = prevWindow;
    }
  });

  it('routes getOrchestraRooms through Tauri gateway_http_request proxy so Rust handles 401 refresh', async () => {
    const win = globalThis as unknown as {
      window?: {
        __TAURI_INTERNALS__?: {
          invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      };
    };
    const prevWindow = win.window;
    const invokeMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rooms: [{ id: 'room_1', name: 'Core' }] }),
      is_base64: false,
    });
    win.window = {
      ...(prevWindow || {}),
      __TAURI_INTERNALS__: { invoke: invokeMock },
    };

    const rawFetchMock = vi.fn();
    globalThis.fetch = rawFetchMock as unknown as typeof fetch;

    try {
      api.setToken('jwt_room_test');
      const res = await api.getOrchestraRooms();
      expect(res.ok).toBe(true);
      expect(res.rooms).toHaveLength(1);
      expect(rawFetchMock).not.toHaveBeenCalled();
      expect(invokeMock).toHaveBeenCalledWith(
        'gateway_http_request',
        expect.objectContaining({
          req: expect.objectContaining({
            url: `${DEFAULT_GATEWAY_URL}/v1/agents/rooms`,
            method: 'GET',
          }),
        }),
        undefined
      );
    } finally {
      win.window = prevWindow;
    }
  });

  it('sendChatMessage forwards voice_mode="live" in /v1/chat/send body', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, opts) => {
      seenBodies.push(JSON.parse(String(opts?.body || '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({ ok: true, assistant_message_id: 'msg_live_turn_1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    api.setToken('live_voice_test_token');
    const res = await api.sendChatMessage({
      text: 'Привет, как дела?',
      conversation_id: 'conv_live_1',
      voice_mode: 'live',
    });

    expect(res.ok).toBe(true);
    expect(seenBodies).toHaveLength(1);
    expect(seenBodies[0].voice_mode).toBe('live');
    expect(seenBodies[0].conversation_id).toBe('conv_live_1');
  });

  it('speakText routes mode="live" to /v1/voice/speak/live with turn_id and falls back to /v1/voice/speak on 404', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; surface?: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      const headers = (opts?.headers || {}) as Record<string, string>;
      calls.push({
        url: String(url),
        body: JSON.parse(String(opts?.body || '{}')) as Record<string, unknown>,
        surface: headers['X-Imperal-Surface'],
      });
      if (String(url).endsWith('/v1/voice/speak/live')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    });

    api.setToken('live_voice_test_token');
    const res = await api.speakText({
      text: 'Привет!',
      voice: 'nova',
      mode: 'live',
      stream: true,
      turn_id: 'msg_live_turn_1',
    });

    expect(res.content_type).toBe('audio/mpeg');
    expect(res.audio_blob.size).toBe(4);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(`${DEFAULT_GATEWAY_URL}/v1/voice/speak/live`);
    expect(calls[0].body).toEqual({
      text: 'Привет!',
      voice: 'nova',
      mode: 'live',
      stream: true,
      turn_id: 'msg_live_turn_1',
    });
    expect(calls[0].surface).toBeTruthy();
    expect(calls[1].url).toBe(`${DEFAULT_GATEWAY_URL}/v1/voice/speak`);
    expect(calls[1].body).toEqual({
      text: 'Привет!',
      voice: 'nova',
    });
  });

  it('handles Zero-Trust 1A+2A 202 login approval and polls POST /v1/auth/login/poll', async () => {
    const seen: Array<{ url: string; method?: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      seen.push({
        url: String(url),
        method: opts?.method,
        body: JSON.parse(String(opts?.body || '{}')) as Record<string, unknown>,
      });
      if (String(url).endsWith('/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            approval_required: true,
            approval_token: 'appr_tok_0123456789abcdef',
            user_code: 'ABCD-1234',
            request_id: 'req_zt_1',
            expires_in: 300,
            interval: 3,
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (String(url).endsWith('/v1/auth/login/poll') && seen.length === 2) {
        return new Response(JSON.stringify({ status: 'pending' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (String(url).endsWith('/v1/auth/login/poll') && seen.length === 3) {
        return new Response(
          JSON.stringify({
            access_token: 'jwt_approved_access',
            refresh_token: 'jwt_approved_refresh',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const loginRes = await api.loginWithPassword('admin@imperal.io', 'secret');
    expect('approval_required' in loginRes && loginRes.approval_required).toBe(true);
    if ('approval_required' in loginRes && loginRes.approval_required) {
      expect(loginRes.approval_token).toBe('appr_tok_0123456789abcdef');
      expect(loginRes.user_code).toBe('ABCD-1234');
      expect(loginRes.interval).toBe(3);
      expect(loginRes.expires_in).toBe(300);

      const pendingPoll = await api.pollLoginApproval(loginRes.approval_token);
      expect(pendingPoll).toMatchObject({ status: 'pending', pending: true });

      const approvedPoll = await api.pollLoginApproval(loginRes.approval_token);
      expect(approvedPoll.status).toBe('approved');
      expect(approvedPoll.pending).toBe(false);
      expect(approvedPoll.tokens?.access_token).toBe('jwt_approved_access');
    }

    expect(seen[1].url).toBe(`${DEFAULT_GATEWAY_URL}/v1/auth/login/poll`);
    expect(seen[1].body).toEqual({ approval_token: 'appr_tok_0123456789abcdef' });
  });

  it('reads and updates the 5 canonical security.* keys via GET/PATCH /v1/settings and triggers POST /v1/auth/sessions/revoke-all', async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      calls.push({
        url: String(url),
        method: opts?.method,
        body: opts?.body ? JSON.parse(String(opts.body)) : undefined,
      });
      if (String(url).endsWith('/v1/me/settings') && opts?.method === 'GET') {
        return new Response(
          JSON.stringify({
            user_id: 'imp_u_test',
            settings: {
              security: {
                require_approval_on_new_login: true,
                revoke_all_clears_api_keys: false,
                revoke_all_clears_oauth_tokens: true,
                revoke_all_clears_connectors: true,
                revoke_all_clears_device_keys: false,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (String(url).endsWith('/v1/me/settings') && opts?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            user_id: 'imp_u_test',
            settings: {
              security: {
                require_approval_on_new_login: false,
                revoke_all_clears_api_keys: false,
                revoke_all_clears_oauth_tokens: true,
                revoke_all_clears_connectors: true,
                revoke_all_clears_device_keys: false,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (String(url).endsWith('/v1/auth/sessions/revoke-all')) {
        return new Response(
          JSON.stringify({
            ok: true,
            sessions_revoked: 4,
            api_keys_revoked: 2,
            oauth_tokens_revoked: 1,
            connectors_disconnected: 1,
            device_keys_revoked: 3,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    api.setToken('zt_test_token');
    const sec = await api.getSecuritySettings();
    expect(sec).toEqual({
      require_approval_on_new_login: true,
      revoke_all_clears_api_keys: false,
      revoke_all_clears_oauth_tokens: true,
      revoke_all_clears_connectors: true,
      revoke_all_clears_device_keys: false,
    });

    const patched = await api.updateSecuritySettings({ require_approval_on_new_login: false });
    expect(patched.require_approval_on_new_login).toBe(false);
    expect(calls[1]).toEqual({
      url: `${DEFAULT_GATEWAY_URL}/v1/me/settings`,
      method: 'PATCH',
      body: { security: { require_approval_on_new_login: false } },
    });

    const rev = await api.revokeAllAuthSessions();
    expect(rev).toMatchObject({
      ok: true,
      sessions_revoked: 4,
      api_keys_revoked: 2,
      device_keys_revoked: 3,
    });
    expect(calls[2].url).toBe(`${DEFAULT_GATEWAY_URL}/v1/auth/sessions/revoke-all`);
  });
});
