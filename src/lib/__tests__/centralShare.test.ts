import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, DEFAULT_GATEWAY_URL } from '../api';

describe('Centralized Sharing v1 (/v1/shares)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    api.setBaseUrl(DEFAULT_GATEWAY_URL);
    api.setToken('eyJhbGciOiJub25lIn0.eyJ1c2VyX2lkIjoiaW1wX3VfMTIzIn0.');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('lists, creates, updates, and revokes shares via /v1/shares without touching sharelock', async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

      if (method === 'GET' && url.includes('/v1/shares')) {
        return new Response(
          JSON.stringify({
            version: 3,
            shares: [
              {
                id: 'shr_1',
                resource_type: 'conversation',
                resource_id: 'conv_42',
                resource_label: 'Q4 Launch Plan',
                right: 'view',
                grantee_kind: 'user',
                grantee_id: 'alice@imperal.io',
                grantee_label: 'Alice',
                direction: 'outgoing',
                status: 'active',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/v1/shares')) {
        return new Response(
          JSON.stringify({
            share: {
              id: 'shr_2',
              resource_type: 'project',
              resource_id: 'prj_9',
              right: 'work',
              grantee_kind: 'agent',
              grantee_id: 'sess_agent_1',
              grantee_label: 'Webbee Code',
              direction: 'outgoing',
              status: 'active',
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/v1/shares/shr_2/link')) {
        return new Response(
          JSON.stringify({
            url: 'https://panel.imperal.io/s/shr_2',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (method === 'PATCH' && url.endsWith('/v1/shares/shr_2')) {
        return new Response(
          JSON.stringify({
            share: {
              id: 'shr_2',
              resource_type: 'project',
              resource_id: 'prj_9',
              right: 'view',
              grantee_kind: 'agent',
              grantee_id: 'sess_agent_1',
              direction: 'outgoing',
              status: 'active',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (method === 'DELETE' && url.endsWith('/v1/shares/shr_2')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const listed = await api.listCentralShares({ resource_type: 'conversation', direction: 'outgoing' });
    expect(listed.ok).toBe(true);
    expect(listed.unsupported).toBe(false);
    expect(listed.version).toBe(3);
    expect(listed.shares).toHaveLength(1);
    expect(listed.shares[0]).toMatchObject({
      id: 'shr_1',
      resource_type: 'conversation',
      resource_id: 'conv_42',
      right: 'view',
      grantee_kind: 'user',
      grantee_id: 'alice@imperal.io',
    });

    const created = await api.createCentralShare({
      resource_type: 'project',
      resource_id: 'prj_9',
      right: 'work',
      grantee_kind: 'agent',
      grantee_id: 'sess_agent_1',
      grantee_label: 'Webbee Code',
    });
    expect(created.ok).toBe(true);
    expect(created.share?.id).toBe('shr_2');
    expect(created.share?.right).toBe('work');

    const linkRes = await api.createCentralShareLink('shr_2');
    expect(linkRes.ok).toBe(true);
    expect(linkRes.url).toBe('https://panel.imperal.io/s/shr_2');

    const updated = await api.updateCentralShare('shr_2', { right: 'view' });
    expect(updated.ok).toBe(true);
    expect(updated.share?.right).toBe('view');

    const revoked = await api.revokeCentralShare('shr_2');
    expect(revoked.ok).toBe(true);
    expect(revoked.share_id).toBe('shr_2');

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${DEFAULT_GATEWAY_URL}/v1/shares?resource_type=conversation&direction=outgoing`,
      `POST ${DEFAULT_GATEWAY_URL}/v1/shares`,
      `POST ${DEFAULT_GATEWAY_URL}/v1/shares/shr_2/link`,
      `PATCH ${DEFAULT_GATEWAY_URL}/v1/shares/shr_2`,
      `DELETE ${DEFAULT_GATEWAY_URL}/v1/shares/shr_2`,
    ]);
    expect(JSON.parse(calls[1].body || '{}')).toMatchObject({
      resource_type: 'project',
      resource_id: 'prj_9',
      grantee_kind: 'agent',
      grantee_id: 'sess_agent_1',
      right: 'work',
    });
    expect(JSON.parse(calls[3].body || '{}')).toEqual({ right: 'view' });
  });

  it('degrades gracefully with unsupported=true when gateway returns 404/405/501 pre-deploy', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ detail: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const listRes = await api.listCentralShares();
    expect(listRes.ok).toBe(false);
    expect(listRes.status).toBe(404);
    expect(listRes.unsupported).toBe(true);
    expect(listRes.shares).toEqual([]);

    const createRes = await api.createCentralShare({
      resource_type: 'conversation',
      resource_id: 'conv_1',
      role: 'viewer',
      grantee_email: 'bob@imperal.io',
    });
    expect(createRes.ok).toBe(false);
    expect(createRes.unsupported).toBe(true);
  });
});
