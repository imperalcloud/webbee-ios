import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VerificationApiClient,
  VerificationApiError,
  buildPreviewVerificationSnapshot,
  canApproveConfirmationGate,
  isPersonalWebbeeChat,
  isRealLiveAgent,
  isSharedLiveAgent,
  normalizeActiveSession,
  normalizeConfirmationGate,
  normalizeDeviceUserCode,
  normalizeLiveSessionsPayload,
  resolveConfirmationOwnerId,
  resolveDesktopAgentName,
  withLiveState,
} from '../verificationApi';

describe('normalizeDeviceUserCode', () => {
  it('strips spaces/punctuation, uppercases, and formats 8-char codes as XXXX-XXXX', () => {
    expect(normalizeDeviceUserCode('  ab12 cd34 ')).toBe('AB12-CD34');
    expect(normalizeDeviceUserCode('wxyz-9876')).toBe('WXYZ-9876');
    expect(normalizeDeviceUserCode('a1b2c3d4')).toBe('A1B2-C3D4');
  });

  it('preserves non-8-char alphanumeric codes trimmed and uppercased', () => {
    expect(normalizeDeviceUserCode('  abc-123  ')).toBe('ABC123');
    expect(normalizeDeviceUserCode('')).toBe('');
  });
});

describe('VerificationApiClient', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('fetches active confirmations with Bearer JWT and derives human_only from requires_panel_release', async () => {
    const captured: { url: string; auth: string | null }[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      captured.push({ url: String(input), auth: headers.get('Authorization') });
      return new Response(
        JSON.stringify({
          confirmations: [
            {
              confirmation_id: 'cnf_money_1',
              action: 'billing.topup',
              app_id: 'billing',
              params: { amount: 25 },
              user_id: 'imp_u_1',
              status: 'pending',
              requires_panel_release: true,
              ttl: 300,
            },
            {
              confirmation_id: 'cnf_ops_2',
              action: 'shell.run',
              app_id: 'coding-remote',
              user_id: 'imp_u_1',
              status: 'pending',
              requires_panel_release: false,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io/', 'jwt-token-123');
    const gates = await client.listActiveConfirmations();

    expect(captured).toEqual([
      {
        url: 'https://auth.imperal.io/v1/confirmations/active?include_shared=true',
        auth: 'Bearer jwt-token-123',
      },
    ]);
    expect(gates).toHaveLength(2);
    expect(gates[0]).toMatchObject({
      confirmation_id: 'cnf_money_1',
      requires_panel_release: true,
      human_only: true,
    });
    expect(gates[1]).toMatchObject({
      confirmation_id: 'cnf_ops_2',
      requires_panel_release: false,
      human_only: false,
    });
  });

  it('approves a CLI/Desktop device code via POST /v1/auth/cli/device/approve with normalized user_code', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBody = '';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenMethod = init?.method ?? 'GET';
      seenBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ ok: true, status: 'approved' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const res = await client.approveDeviceCode(' ab12 cd34 ');

    expect(seenUrl).toBe('https://auth.imperal.io/v1/auth/cli/device/approve');
    expect(seenMethod).toBe('POST');
    expect(JSON.parse(seenBody)).toEqual({ user_code: 'AB12-CD34' });
    expect(res.ok).toBe(true);
    expect(res.user_code).toBe('AB12-CD34');
  });

  it('rejects empty device code locally without hitting network', async () => {
    const spy = vi.fn();
    globalThis.fetch = spy as unknown as typeof fetch;
    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    await expect(client.approveDeviceCode('   ')).rejects.toThrow(VerificationApiError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('propagates structured 403 money-release error on POST /v1/confirmations/{id}/confirm', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          detail: 'money release requires an authenticated panel session',
          error: 'panel_release_required',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    try {
      await client.decideConfirmation('cnf_money_1', 'confirm');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(VerificationApiError);
      const apiErr = err as VerificationApiError;
      expect(apiErr.status).toBe(403);
      expect(apiErr.isPanelReleaseOnly).toBe(true);
      expect(apiErr.isAlreadyResolved).toBe(false);
    }
  });

  it('calls POST /v1/confirmations/{id}/decide with decision=reject and recognizes 409 already-resolved', async () => {
    let seenUrl = '';
    let seenBody: Record<string, unknown> = {};
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ detail: 'already decided' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    try {
      await client.decideConfirmation('cnf_42', 'reject', { actionId: 'act_9' });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(seenUrl).toBe('https://auth.imperal.io/v1/confirmations/cnf_42/decide');
      expect(seenBody).toEqual({
        decision: 'reject',
        action_id: 'act_9',
      });
      expect(err).toBeInstanceOf(VerificationApiError);
      expect((err as VerificationApiError).isAlreadyResolved).toBe(true);
    }
  });

  it('calls POST /v1/confirmations/{id}/decide with canonical text field for decision=answer (OpenAPI DecideRequest)', async () => {
    let seenUrl = '';
    let seenBody: Record<string, unknown> = {};
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ ok: true, confirmation_id: 'cnf_99', status: 'answered' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const res = await client.decideConfirmation('cnf_99', 'answer', { answer: 'Proceed with option 2' });
    expect(seenUrl).toBe('https://auth.imperal.io/v1/confirmations/cnf_99/decide');
    expect(seenBody).toEqual({
      decision: 'answer',
      text: 'Proceed with option 2',
    });
    expect(seenBody).not.toHaveProperty('answer');
    expect(seenBody).not.toHaveProperty('confirmation_id');
    expect(res.status).toBe('answered');
  });

  it('lists and revokes sessions via /v1/auth/sessions*', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/v1/auth/sessions')) {
        return new Response(
          JSON.stringify({
            sessions: [
              { session_id: 's1', device_name: 'iPhone 16 Pro', surface: 'ios-phone', is_current: true },
              { session_id: 's2', device_name: 'MacBook Pro', surface: 'desktop', is_current: false },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/revoke-others')) {
        return new Response(JSON.stringify({ ok: true, revoked_count: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const sessions = await client.listAuthSessions();
    expect(sessions).toHaveLength(2);
    expect(sessions[0].is_current).toBe(true);

    await client.revokeSession('s2');
    const others = await client.revokeOtherSessions();
    expect(others.revoked_count).toBe(1);
    expect(calls).toEqual([
      'GET https://auth.imperal.io/v1/auth/sessions',
      'POST https://auth.imperal.io/v1/auth/sessions/s2/revoke',
      'POST https://auth.imperal.io/v1/auth/sessions/revoke-others',
    ]);
  });

  it('degrades gracefully in fetchSnapshot when one endpoint fails', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v1/confirmations/active')) {
        return new Response(JSON.stringify({ confirmations: [] }), { status: 200 });
      }
      if (url.includes('/v1/auth/sessions')) {
        return new Response(JSON.stringify({ detail: 'upstream busy' }), { status: 503 });
      }
      if (url.includes('/v1/agents/rooms')) {
        return new Response(
          JSON.stringify({
            rooms: [
              {
                room_id: 'rm_1',
                name: 'Imperal Core',
                members: [
                  { session_id: 'sess_a', title: 'Master Sister', role: 'master', state: 'work' },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const snap = await client.fetchSnapshot();

    expect(snap.confirmations).toEqual([]);
    expect(snap.sessions).toEqual([]);
    expect(snap.rooms).toHaveLength(1);
    expect(snap.agents).toHaveLength(1);
    expect(snap.agents[0].state).toBe('work');
    expect(snap.errors.sessions).toBeTruthy();
    expect(snap.errors.confirmations).toBeUndefined();
    expect(snap.errors.agents).toBeUndefined();
  });

  it('denies a CLI/Desktop device code via POST /v1/auth/cli/device/deny with normalized user_code', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBody = '';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenMethod = init?.method ?? 'GET';
      seenBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ status: 'denied' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const res = await client.denyDeviceCode(' ab12 cd34 ');

    expect(seenUrl).toBe('https://auth.imperal.io/v1/auth/cli/device/deny');
    expect(seenMethod).toBe('POST');
    expect(JSON.parse(seenBody)).toEqual({ user_code: 'AB12-CD34' });
    expect(res).toMatchObject({
      ok: true,
      status: 'denied',
      user_code: 'AB12-CD34',
    });
  });

  it('returns graceful unsupported fallback from denyDeviceCode on 404 before gateway rollout', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ detail: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const res = await client.denyDeviceCode('WXYZ-1234');

    expect(res).toMatchObject({
      ok: false,
      status: 'unsupported',
      unsupported: true,
      user_code: 'WXYZ-1234',
    });
  });

  it('fetches GET /v1/agents + GET /v1/agents/live-sessions and deduplicates merged sessions', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/v1/agents')) {
        return new Response(
          JSON.stringify({
            nodes: [
              {
                id: 'sess_shared',
                name: 'Master Sister',
                state: 'work',
                room_name: 'Imperal Core',
              },
            ],
            rooms: [
              {
                id: 'rm_core',
                name: 'Imperal Core',
                member_count: 1,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/agents/live-sessions')) {
        return new Response(
          JSON.stringify({
            user_id: 'imp_u_1',
            sessions: [
              {
                session_id: 'sess_shared',
                title: 'Master Sister',
                surface: 'terminal',
                status: 'running',
                task: 'Reviewing PR',
              },
              {
                session_id: 'sess_live_only',
                title: 'Gateway Worker',
                surface: 'terminal',
                status: 'waiting',
                project: 'imperal-auth-gateway',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const overview = await client.getAgentsOverview();

    expect(calls).toContain('https://auth.imperal.io/v1/agents');
    expect(calls).toContain('https://auth.imperal.io/v1/agents/live-sessions');
    expect(overview.rooms).toHaveLength(1);
    expect(overview.agents).toHaveLength(2);
    const shared = overview.agents.find((a) => a.id === 'sess_shared');
    const liveOnly = overview.agents.find((a) => a.id === 'sess_live_only');
    expect(shared?.roomName).toBe('Imperal Core');
    expect(shared?.task).toBe('Reviewing PR');
    expect(shared?.source).toBe('merged');
    expect(liveOnly?.source).toBe('live-sessions');
    expect(liveOnly?.state).toBe('wait');
  });

  it('falls back from GET /v1/agents to GET /v1/agents/rooms on 404 and ignores 404 from /v1/agents/live-sessions', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/v1/agents')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
      }
      if (url.endsWith('/v1/agents/rooms')) {
        return new Response(
          JSON.stringify({
            rooms: [
              {
                id: 'room_fallback',
                name: 'Fallback Room',
                members: [{ id: 'sess_fb', title: 'Agent FB', state: 'work' }],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/agents/live-sessions')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const overview = await client.getAgentsOverview();

    expect(calls).toContain('https://auth.imperal.io/v1/agents');
    expect(calls).toContain('https://auth.imperal.io/v1/agents/rooms');
    expect(calls).toContain('https://auth.imperal.io/v1/agents/live-sessions');
    expect(overview.rooms).toHaveLength(1);
    expect(overview.agents).toHaveLength(1);
    expect(overview.agents[0].id).toBe('sess_fb');
    expect(overview.agents[0].source).toBe('rooms');
  });

  it('provides a realistic preview snapshot with money-release & standard gates', () => {
    const preview = buildPreviewVerificationSnapshot();
    expect(preview.confirmations.length).toBeGreaterThanOrEqual(2);
    expect(preview.confirmations.some((g) => g.requires_panel_release)).toBe(true);
    expect(preview.confirmations.some((g) => !g.requires_panel_release)).toBe(true);
    expect(preview.sessions.length).toBeGreaterThanOrEqual(2);
    expect(preview.agents.length).toBeGreaterThanOrEqual(2);
  });

  it('parses canonical v6.19.0 live-sessions categories, metadata, and supports pokeAgentSession with wake fallback', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/v1/agents/live-sessions')) {
        return new Response(
          JSON.stringify({
            sessions: [
              {
                session_id: 'mcp-1',
                title: 'Master MCP',
                category: 'mcp',
                device: 'MacBook Pro',
                access: 'admin',
                limits: '50k/day',
                status: 'work',
                can_poke: true,
                summary: 'Coordinating iOS Wave 2',
              },
              {
                session_id: 'term-1',
                title: 'SSH Deploy',
                category: 'terminal',
                status: 'wait',
                can_poke: true,
              },
              {
                session_id: 'desk-1',
                title: 'Webbee Desktop',
                category: 'desktop',
                status: 'idle',
              },
              {
                session_id: 'cloud-1',
                title: 'Cloud Worker',
                category: 'cloud',
                status: 'work',
              },
              {
                session_id: 'shared-1',
                title: 'Shared Room Agent',
                category: 'shared',
                shared: true,
                status: 'work',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/agents/mcp-1/poke')) {
        return new Response(
          JSON.stringify({ ok: true, session_id: 'mcp-1', status: 'poked', attach_hint: 'ssh mac' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/agents/term-1/poke')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
      }
      if (url.endsWith('/v1/agent/sessions/term-1/inject')) {
        return new Response(
          JSON.stringify({ ok: true, session_id: 'term-1', status: 'injected' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const live = await client.listLiveAgentSessions();
    expect(live.map((a) => a.category)).toEqual(['mcp', 'terminal', 'desktop', 'cloud', 'shared']);
    expect(live[0]).toMatchObject({
      device: 'MacBook Pro',
      access: 'admin',
      limits: '50k/day',
      can_poke: true,
      summary: 'Coordinating iOS Wave 2',
    });

    const poked = await client.pokeAgentSession('mcp-1');
    expect(poked).toMatchObject({ ok: true, session_id: 'mcp-1', attach_hint: 'ssh mac' });

    const injected = await client.pokeAgentSession('term-1', 'check status');
    expect(injected).toMatchObject({ ok: true, session_id: 'term-1', status: 'injected' });
    expect(calls).toContain('POST https://auth.imperal.io/v1/agents/mcp-1/poke');
    expect(calls).toContain('POST https://auth.imperal.io/v1/agents/term-1/poke');
    expect(calls).toContain('POST https://auth.imperal.io/v1/agent/sessions/term-1/inject');
  });

  it('does not leak raw key:value object dumps in device metadata when fields are empty', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          sessions: [
            {
              session_id: 'panel-1',
              title: 'Webbee',
              surface: 'web-panel',
              device: { id: '', name: '', kind: 'web-panel' },
              status: 'work',
            },
            {
              session_id: 'mcp-2',
              title: 'Code Agent',
              surface: 'mcp',
              device: { id: '', name: '' },
              status: 'idle',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const live = await client.listLiveAgentSessions();
    expect(live[0].device).toBe('web-panel');
    expect(live[0].device).not.toContain('id:');
    expect(live[0].device).not.toContain('kind:');
    expect(live[1].device).toBeUndefined();
  });

  it('approves sign-in requests via POST /v1/auth/cli/device/requests/{id}/approve and revokes all via POST /v1/auth/sessions/revoke-all', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method,
        body: init?.body ? String(init.body) : undefined,
      });
      if (String(input).endsWith('/v1/auth/cli/device/requests/req_42/approve')) {
        return new Response(JSON.stringify({ ok: true, status: 'approved' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (String(input).endsWith('/v1/auth/sessions/revoke-all')) {
        return new Response(
          JSON.stringify({ ok: true, sessions_revoked: 3, device_keys_revoked: 2 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    await client.approveSignInRequest('req_42', ' ab12 cd34 ');
    const rev = await client.revokeAllSessions();

    expect(calls[0]).toEqual({
      url: 'https://auth.imperal.io/v1/auth/cli/device/requests/req_42/approve',
      method: 'POST',
      body: JSON.stringify({ user_code: 'AB12-CD34' }),
    });
    expect(calls[1].url).toBe('https://auth.imperal.io/v1/auth/sessions/revoke-all');
    expect(calls[1].method).toBe('POST');
    expect(rev).toMatchObject({ ok: true, sessions_revoked: 3, device_keys_revoked: 2 });
  });

  it('keeps idle sessions idle despite fresh heartbeat and marks work/wait strictly from real activity', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const evaluated = withLiveState(
      [
        {
          id: 'idle-fresh',
          name: 'Standing Session',
          state: 'idle',
          moved_at: nowSec - 5,
          updatedAt: nowSec - 5,
          online: true,
        },
        {
          id: 'stale-work-but-not-busy',
          name: 'Finished Agent',
          state: 'work',
          busy: false,
          activity_state: 'idle',
          moved_at: nowSec - 3,
        } as unknown as import('@imperal/ui-kit/work').OrchestraAgentSession,
        {
          id: 'really-working',
          name: 'Active Builder',
          state: 'idle',
          busy: true,
          activity_state: 'working',
        } as unknown as import('@imperal/ui-kit/work').OrchestraAgentSession,
        {
          id: 'waiting-answer',
          name: 'Needs Reply',
          state: 'work',
          need: 'Confirm production deploy',
        },
        {
          id: 'waiting-canonical-idle-busy-false',
          name: 'Canonical Waiting',
          state: 'idle',
          busy: false,
          activity_state: 'waiting',
          moved_at: nowSec - 4,
        } as unknown as import('@imperal/ui-kit/work').OrchestraAgentSession,
      ],
      nowSec
    );

    expect(evaluated.map((a) => [a.id, a.state])).toEqual([
      ['idle-fresh', 'idle'],
      ['stale-work-but-not-busy', 'idle'],
      ['really-working', 'work'],
      ['waiting-answer', 'wait'],
      ['waiting-canonical-idle-busy-false', 'wait'],
    ]);
  });

  it('resolves agent names in Desktop priority order without raw session IDs when human labels exist', () => {
    expect(
      resolveDesktopAgentName({
        id: 'marathon-imp_u_1-s1234',
        label: 'Webbee Desktop · UI Kit',
        title: 'Fallback Title',
        name: 'Fallback Name',
      })
    ).toBe('Webbee Desktop · UI Kit');

    expect(
      resolveDesktopAgentName({
        id: 'mcp-imp_u_1-abc',
        title: 'Gateway Deploy Agent',
      })
    ).toBe('Gateway Deploy Agent');
  });

  it('normalizes OpenAPI SessionInfo fields (surface, client_kind, os_name, started_at)', () => {
    const iosSession = normalizeActiveSession({
      session_id: 'sess_ios_1',
      device_name: 'iPhone 17',
      surface: 'ios',
      client_kind: 'ios',
      os_name: 'iOS',
      started_at: '2026-12-25T07:00:00Z',
      last_seen_at: '2026-12-25T07:45:00Z',
      is_current: true,
    });
    expect(iosSession).toMatchObject({
      session_id: 'sess_ios_1',
      device_name: 'iPhone 17',
      surface: 'ios',
      platform: 'iOS',
      created_at: '2026-12-25T07:00:00Z',
      last_seen_at: '2026-12-25T07:45:00Z',
      is_current: true,
    });

    const watchFallback = normalizeActiveSession({
      session_id: 'sess_watch_1',
      client_kind: 'watch',
      os_name: 'watchOS',
      started_at: 1798182000,
    });
    expect(watchFallback).toMatchObject({
      session_id: 'sess_watch_1',
      surface: 'watch',
      platform: 'watchOS',
      created_at: 1798182000,
    });
  });

  it('keeps regular personal/project chats out of real agents even when gateway sends access={kind:"own",right:"owner"}', () => {
    const normalized = normalizeLiveSessionsPayload({
      sessions: [
        {
          session_id: 'conv_ios_new_1',
          conversation_id: 'conv_ios_new_1',
          title: 'New iPhone chat',
          surface: 'ios',
          kind: 'chat',
          category: 'cloud',
          access: { kind: 'own', right: 'owner' },
          activity_state: 'idle',
          busy: false,
        },
        {
          session_id: 'conv_proj_chat_2',
          conversation_id: 'conv_proj_chat_2',
          title: 'Project chat from web',
          surface: 'web-panel',
          project_id: 'proj_core',
          access: { kind: 'own', right: 'owner' },
          activity_state: 'idle',
          busy: false,
        },
        {
          session_id: 'tg_999111',
          title: 'Telegram chat',
          surface: 'telegram',
          access: { kind: 'own', right: 'owner' },
          activity_state: 'idle',
          busy: false,
        },
        {
          session_id: 'marathon-imp_u_1-s999',
          label: 'Webbee iOS Builder',
          surface: 'terminal',
          category: 'terminal',
          access: { kind: 'own', right: 'owner' },
          activity_state: 'working',
          busy: true,
        },
        {
          session_id: 'mcp-imp_u_1-xyz',
          label: 'Cursor MCP Agent',
          surface: 'mcp',
          category: 'mcp',
          access: { kind: 'own', right: 'owner' },
          activity_state: 'idle',
          busy: false,
        },
        {
          session_id: 'coding-shared-agent-1',
          label: 'Shared Reviewer',
          surface: 'terminal',
          category: 'shared',
          shared: true,
          share_id: 'shr_42',
          owner_id: 'imp_u_other',
          access: { kind: 'shared', right: 'work', owner_id: 'imp_u_other' },
          activity_state: 'waiting',
          busy: false,
        },
      ],
    });

    const byId = new Map(normalized.map((s) => [s.id, s]));

    const iosChat = byId.get('conv_ios_new_1')!;
    expect(iosChat.access_kind).toBe('own');
    expect(iosChat.access_right).toBe('owner');
    expect(isSharedLiveAgent(iosChat)).toBe(false);
    expect(isPersonalWebbeeChat(iosChat)).toBe(true);
    expect(isRealLiveAgent(iosChat)).toBe(false);

    const projChat = byId.get('conv_proj_chat_2')!;
    expect(isSharedLiveAgent(projChat)).toBe(false);
    expect(isPersonalWebbeeChat(projChat)).toBe(true);
    expect(isRealLiveAgent(projChat)).toBe(false);

    const tgChat = byId.get('tg_999111')!;
    expect(isPersonalWebbeeChat(tgChat)).toBe(true);
    expect(isRealLiveAgent(tgChat)).toBe(false);

    const marathonAgent = byId.get('marathon-imp_u_1-s999')!;
    expect(isSharedLiveAgent(marathonAgent)).toBe(false);
    expect(isPersonalWebbeeChat(marathonAgent)).toBe(false);
    expect(isRealLiveAgent(marathonAgent)).toBe(true);

    const mcpAgent = byId.get('mcp-imp_u_1-xyz')!;
    expect(isPersonalWebbeeChat(mcpAgent)).toBe(false);
    expect(isRealLiveAgent(mcpAgent)).toBe(true);

    const sharedAgent = byId.get('coding-shared-agent-1')!;
    expect(isSharedLiveAgent(sharedAgent)).toBe(true);
    expect(isPersonalWebbeeChat(sharedAgent)).toBe(false);
    expect(isRealLiveAgent(sharedAgent)).toBe(true);
  });

  it('Variant B: normalizes shared confirmations, enforces canApproveConfirmationGate, sends owner_id on decide, and classifies acting_as=member agents', async () => {
    const sharedDecideGate = normalizeConfirmationGate({
      confirmation_id: 'cnf_shared_ok',
      action: 'shell.run',
      app_id: 'coding-remote',
      owner_id: 'imp_u_owner',
      owner_label: 'Alice',
      status: 'pending',
      requires_panel_release: false,
      access: {
        kind: 'shared_in',
        owner_id: 'imp_u_owner',
        owner_label: 'Alice',
        right: 'decide',
        via: 'project',
        share_id: 'shr_p1',
        capabilities: ['read', 'write', 'run', 'steer', 'poke', 'approve'],
      },
    });
    expect(sharedDecideGate).not.toBeNull();
    expect(sharedDecideGate?.owner_id).toBe('imp_u_owner');
    expect(sharedDecideGate?.owner_label).toBe('Alice');
    expect(sharedDecideGate?.access?.kind).toBe('shared_in');
    expect(canApproveConfirmationGate(sharedDecideGate)).toBe(true);
    expect(resolveConfirmationOwnerId(sharedDecideGate)).toBe('imp_u_owner');

    const sharedReadOnlyGate = normalizeConfirmationGate({
      confirmation_id: 'cnf_shared_ro',
      action: 'shell.run',
      owner_id: 'imp_u_owner',
      status: 'pending',
      access: {
        kind: 'shared_in',
        owner_id: 'imp_u_owner',
        right: 'view',
        via: 'project',
        share_id: 'shr_p2',
        capabilities: ['read'],
      },
    });
    expect(canApproveConfirmationGate(sharedReadOnlyGate)).toBe(false);

    const sharedMoneyGate = normalizeConfirmationGate({
      confirmation_id: 'cnf_shared_money',
      action: 'billing.topup',
      kind: 'money',
      owner_id: 'imp_u_owner',
      status: 'pending',
      requires_panel_release: true,
      access: {
        kind: 'shared_in',
        owner_id: 'imp_u_owner',
        right: 'decide',
        via: 'account',
        share_id: 'shr_a1',
        capabilities: ['read', 'approve'],
      },
    });
    expect(canApproveConfirmationGate(sharedMoneyGate)).toBe(false);

    const memberAgents = normalizeLiveSessionsPayload({
      sessions: [
        {
          session_id: 'sess_member_1',
          label: 'Shared Member Agent',
          surface: 'terminal',
          acting_as: 'member',
          owner_id: 'imp_u_owner',
          project_id: 'proj_shared',
          activity_state: 'working',
          busy: true,
        },
      ],
    });
    expect(memberAgents).toHaveLength(1);
    expect(memberAgents[0].category).toBe('shared');
    expect(memberAgents[0].shared).toBe(true);
    expect(memberAgents[0].access_kind).toBe('shared_in');
    expect(isSharedLiveAgent(memberAgents[0])).toBe(true);
    expect(isRealLiveAgent(memberAgents[0])).toBe(true);

    let seenBody: Record<string, unknown> = {};
    const customFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({
          ok: true,
          confirmation_id: 'cnf_shared_ok',
          status: 'confirmed',
          owner_id: 'imp_u_owner',
          decided_by: 'imp_u_member',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    const client = new VerificationApiClient(
      'https://auth.imperal.io',
      'jwt-token-123',
      customFetch as unknown as typeof fetch
    );
    const res = await client.decideConfirmation('cnf_shared_ok', 'approve', {
      ownerId: 'imp_u_owner',
    });
    expect(seenBody).toEqual({ decision: 'approve', owner_id: 'imp_u_owner' });
    expect(res.owner_id).toBe('imp_u_owner');
    expect(res.decided_by).toBe('imp_u_member');
  });
});
