import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, DEFAULT_GATEWAY_URL } from '../api';
import {
  capabilitiesForRight,
  formatAccessRoleLabel,
  formatAccessViaLabel,
  hasCapability,
  isSharedInResource,
  isSharedOutResource,
  normalizeAccessRight,
  normalizeResourceAccess,
  resolveCrossAccountOwnerId,
  resolveResourceAccess,
  rightToRole,
  setCurrentAccessUserId,
} from '../access';
import { normalizeLiveSessionsPayload } from '../../features/verification/verificationApi';
import {
  createSignedFileUrl,
  deleteFile,
  fetchFileContent,
  fetchProjectSourceFileContent,
  listFiles,
  listProjectSourceFiles,
  listProjectSources,
} from '../files';

describe('Coworking & Sharing v2 — Canonical Access Helpers (src/lib/access.ts)', () => {
  it('normalizes canonical rights and legacy aliases into view|work|decide|manage|owner', () => {
    expect(normalizeAccessRight('view')).toBe('view');
    expect(normalizeAccessRight('viewer')).toBe('view');
    expect(normalizeAccessRight('work')).toBe('work');
    expect(normalizeAccessRight('editor')).toBe('work');
    expect(normalizeAccessRight('comment')).toBe('work');
    expect(normalizeAccessRight('participate')).toBe('work');
    expect(normalizeAccessRight('steer')).toBe('work');
    expect(normalizeAccessRight('control')).toBe('work');
    expect(normalizeAccessRight('decide')).toBe('decide');
    expect(normalizeAccessRight('decider')).toBe('decide');
    expect(normalizeAccessRight('manage')).toBe('manage');
    expect(normalizeAccessRight('admin')).toBe('manage');
    expect(normalizeAccessRight('owner')).toBe('owner');
    expect(rightToRole('manage')).toBe('manager');
    expect(rightToRole('decide')).toBe('decider');
    expect(rightToRole('work')).toBe('editor');
    expect(rightToRole('view')).toBe('viewer');
  });

  it('prefers server access.capabilities verbatim and computes safe fallbacks when absent', () => {
    const serverAccess = normalizeResourceAccess({
      kind: 'shared_in',
      owner_id: 'imp_u_alice',
      owner_label: 'Alice',
      right: 'work',
      role: 'editor',
      share_id: 'shr_42',
      via: 'project',
      capabilities: ['read', 'write', 'poke'],
    });
    expect(serverAccess).toEqual({
      kind: 'shared_in',
      owner_id: 'imp_u_alice',
      owner_label: 'Alice',
      right: 'work',
      role: 'editor',
      share_id: 'shr_42',
      via: 'project',
      capabilities: ['read', 'write', 'poke'],
    });

    const resource = { access: serverAccess };
    expect(isSharedInResource(resource)).toBe(true);
    expect(isSharedOutResource(resource)).toBe(false);
    expect(hasCapability(resource, 'write')).toBe(true);
    expect(hasCapability(resource, 'approve')).toBe(false);
    expect(hasCapability(resource, 'delete')).toBe(false);
    expect(resolveCrossAccountOwnerId(resource)).toBe('imp_u_alice');

    const ownResource = {
      access: {
        kind: 'own' as const,
        owner_id: 'imp_u_self',
        owner_label: 'Self',
        right: 'owner' as const,
        role: 'owner' as const,
        share_id: null,
        via: 'owner' as const,
        capabilities: capabilitiesForRight('owner'),
      },
    };
    expect(isSharedInResource(ownResource)).toBe(false);
    expect(resolveCrossAccountOwnerId(ownResource)).toBeNull();
    expect(hasCapability(ownResource, 'delete')).toBe(true);
    expect(hasCapability(ownResource, 'manage_shares')).toBe(true);
  });

  it('derives shared_in view-only fallback from flat legacy fields and formats RU/EN labels', () => {
    const legacy = resolveResourceAccess({
      shared: true,
      owner_id: 'imp_u_bob',
      owner_label: 'Bob',
      my_right: 'view',
      share_id: 'shr_legacy_1',
    });
    expect(legacy.kind).toBe('shared_in');
    expect(legacy.right).toBe('view');
    expect(legacy.capabilities).toEqual(['read']);
    expect(formatAccessRoleLabel('decide', true)).toBe('Решения');
    expect(formatAccessRoleLabel('decide', false)).toBe('Decider');
    expect(formatAccessViaLabel('project', true)).toBe('через проект');
    expect(formatAccessViaLabel('account', false)).toBe('via account');
  });

  it('never classifies own desktop agent waiting for answer (with owner_id, shared_out, or tandem role) as view-only', () => {
    setCurrentAccessUserId('imp_u_val');
    try {
      const ownWaitingAgents = normalizeLiveSessionsPayload({
        sessions: [
          {
            session_id: 'desktop-mac-wait-1',
            title: 'Webbee Desktop',
            category: 'desktop',
            surface: 'desktop',
            status: 'wait',
            need: 'Approve migration step',
            owner_id: 'imp_u_val',
            shared: true,
            role: 'leads',
            access: {
              kind: 'shared_in',
              owner_id: 'imp_u_val',
              owner_label: 'Valentin',
              right: 'view',
              role: 'member',
              capabilities: ['read'],
            },
          },
          {
            session_id: 'term-mac-wait-2',
            title: 'Terminal Agent',
            category: 'terminal',
            surface: 'terminal',
            status: 'wait',
            question: 'Continue with release?',
            owner_id: 'imp_u_val',
            my_role: 'master',
          },
          {
            session_id: 'shared-alice-view-3',
            title: 'Alice Agent',
            category: 'cloud',
            surface: 'terminal',
            status: 'wait',
            owner_id: 'imp_u_alice',
            owner_label: 'Alice',
            shared: true,
            access: {
              kind: 'shared_in',
              owner_id: 'imp_u_alice',
              owner_label: 'Alice',
              right: 'view',
              role: 'viewer',
              capabilities: ['read'],
            },
          },
        ],
      });

      const ownSharedOut = ownWaitingAgents[0];
      expect(isSharedInResource(ownSharedOut)).toBe(false);
      expect(isSharedOutResource(ownSharedOut)).toBe(true);
      expect(hasCapability(ownSharedOut, 'poke')).toBe(true);
      expect(hasCapability(ownSharedOut, 'steer')).toBe(true);
      expect(hasCapability(ownSharedOut, 'write')).toBe(true);
      expect(resolveCrossAccountOwnerId(ownSharedOut)).toBeNull();
      // Passing already-resolved ResourceAccess directly must preserve full owner capabilities
      const resolvedOwnAccess = resolveResourceAccess(ownSharedOut);
      expect(hasCapability(resolvedOwnAccess, 'poke')).toBe(true);
      expect(hasCapability(resolvedOwnAccess, 'approve')).toBe(true);

      const ownTandemAgent = ownWaitingAgents[1];
      expect(isSharedInResource(ownTandemAgent)).toBe(false);
      expect(hasCapability(ownTandemAgent, 'poke')).toBe(true);
      expect(hasCapability(ownTandemAgent, 'steer')).toBe(true);
      expect(resolveCrossAccountOwnerId(ownTandemAgent)).toBeNull();

      const foreignViewOnly = ownWaitingAgents[2];
      expect(isSharedInResource(foreignViewOnly)).toBe(true);
      expect(hasCapability(foreignViewOnly, 'poke')).toBe(false);
      expect(hasCapability(foreignViewOnly, 'steer')).toBe(false);
      expect(resolveCrossAccountOwnerId(foreignViewOnly)).toBe('imp_u_alice');
    } finally {
      setCurrentAccessUserId(null);
    }
  });
});

describe('Coworking & Sharing v2 — Gateway API & Presence & owner_id propagation', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    api.setBaseUrl(DEFAULT_GATEWAY_URL);
    api.setToken('eyJhbGciOiJub25lIn0.eyJ1c2VyX2lkIjoiaW1wX3VfMTIzIn0.');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('covers /v1/shared-with-me, /v1/shares/{id}/open, /v1/shares/{id}/resend, and /v1/presence/*', async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

      if (method === 'GET' && url.includes('/v1/shared-with-me')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                share_id: 'shr_file_1',
                resource_type: 'file',
                resource_id: 'fil_99',
                resource_title: 'Spec.pdf',
                owner_id: 'imp_u_alice',
                owner_label: 'Alice',
                right: 'view',
                status: 'active',
                via: 'direct',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (method === 'GET' && url.includes('/v1/shares/shr_file_1/open')) {
        return new Response(
          JSON.stringify({
            resource_type: 'file',
            resource_id: 'fil_99',
            owner_id: 'imp_u_alice',
            owner_label: 'Alice',
            access: {
              kind: 'shared_in',
              owner_id: 'imp_u_alice',
              owner_label: 'Alice',
              right: 'view',
              role: 'viewer',
              share_id: 'shr_file_1',
              via: 'direct',
              capabilities: ['read'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (method === 'POST' && url.endsWith('/v1/shares/shr_file_1/resend')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/v1/presence/heartbeat')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.includes('/v1/presence/conversation/conv_77')) {
        return new Response(
          JSON.stringify({
            participants: [
              {
                user_id: 'imp_u_alice',
                label: 'Alice',
                kind: 'user',
                surface: 'web',
                status: 'active',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const sharedList = await api.listSharedWithMe('file');
    expect(sharedList.ok).toBe(true);
    expect(sharedList.items).toHaveLength(1);
    expect(sharedList.items[0].resource_type).toBe('file');

    const opened = await api.openCentralShare('shr_file_1', 'imp_u_alice');
    expect(opened.ok).toBe(true);
    expect(opened.resource_id).toBe('fil_99');
    expect(opened.access?.capabilities).toEqual(['read']);

    const resent = await api.resendCentralShare('shr_file_1');
    expect(resent.ok).toBe(true);

    const hb = await api.sendPresenceHeartbeat({
      resource_type: 'conversation',
      resource_id: 'conv_77',
      owner_id: 'imp_u_alice',
      surface: 'ios',
      status: 'active',
    });
    expect(hb.ok).toBe(true);

    const snap = await api.getResourcePresence('conversation', 'conv_77', 'imp_u_alice');
    expect(snap.ok).toBe(true);
    expect(snap.participants).toHaveLength(1);
    expect(snap.participants[0].label).toBe('Alice');

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${DEFAULT_GATEWAY_URL}/v1/shared-with-me?resource_type=file`,
      `GET ${DEFAULT_GATEWAY_URL}/v1/shares/shr_file_1/open?owner=imp_u_alice`,
      `POST ${DEFAULT_GATEWAY_URL}/v1/shares/shr_file_1/resend`,
      `POST ${DEFAULT_GATEWAY_URL}/v1/presence/heartbeat`,
      `GET ${DEFAULT_GATEWAY_URL}/v1/presence/conversation/conv_77?owner_id=imp_u_alice`,
    ]);
    expect(JSON.parse(calls[3].body || '{}')).toEqual({
      resource_type: 'conversation',
      resource_id: 'conv_77',
      owner_id: 'imp_u_alice',
      surface: 'ios',
      status: 'active',
    });
  });

  it('propagates owner_id across /v1/chat/send, /v1/conversations/{id}/control|steer, /v1/files*, and /v1/projects/{id}/sources*', async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

      if (url.includes('/content')) {
        return new Response('hello shared file', {
          status: 200,
          headers: {
            'Content-Type': 'text/plain',
            'Content-Disposition': 'attachment; filename="note.txt"',
          },
        });
      }
      if (url.includes('/signed-url')) {
        return new Response(JSON.stringify({ url: 'https://auth.imperal.io/dl/1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/sources/imperal/files')) {
        return new Response(
          JSON.stringify({
            entries: [{ path: 'README.md', name: 'README.md', kind: 'file', size_bytes: 120 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/sources')) {
        return new Response(
          JSON.stringify({ sources: [{ id: 'imperal', name: 'Imperal', kind: 'imperal' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (method === 'GET' && url.includes('/v1/files')) {
        return new Response(JSON.stringify({ files: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, conversation_id: 'conv_shared_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await api.sendChatMessage({
      text: 'hi team',
      conversation_id: 'conv_shared_1',
      owner_id: 'imp_u_alice',
    });
    await api.controlConversation('conv_shared_1', { action: 'cancel', owner_id: 'imp_u_alice' });
    await api.steerConversation('conv_shared_1', { text: 'check tests', owner_id: 'imp_u_alice' });

    await listFiles({ projectId: 'prj_shared_1', ownerId: 'imp_u_alice' });
    await fetchFileContent('fil_shared_1', { ownerId: 'imp_u_alice' });
    await createSignedFileUrl('fil_shared_1', { ownerId: 'imp_u_alice', ttlSeconds: 300 });
    await deleteFile('fil_shared_1', { ownerId: 'imp_u_alice' });

    const sources = await listProjectSources('prj_shared_1', { ownerId: 'imp_u_alice' });
    expect(sources.ok).toBe(true);
    expect(sources.sources[0]?.id).toBe('imperal');

    const srcFiles = await listProjectSourceFiles('prj_shared_1', 'imperal', '', {
      ownerId: 'imp_u_alice',
    });
    expect(srcFiles.ok).toBe(true);
    expect(srcFiles.entries[0]?.name).toBe('README.md');

    const srcContent = await fetchProjectSourceFileContent('prj_shared_1', 'imperal', 'README.md', {
      ownerId: 'imp_u_alice',
    });
    expect(srcContent.ok).toBe(true);

    expect(JSON.parse(calls[0].body || '{}')).toMatchObject({
      conversation_id: 'conv_shared_1',
      owner_id: 'imp_u_alice',
    });
    expect(calls[1].url).toBe(
      `${DEFAULT_GATEWAY_URL}/v1/conversations/conv_shared_1/control?owner_id=imp_u_alice`
    );
    expect(JSON.parse(calls[1].body || '{}')).toMatchObject({
      action: 'cancel',
      owner_id: 'imp_u_alice',
    });
    expect(calls[2].url).toBe(
      `${DEFAULT_GATEWAY_URL}/v1/conversations/conv_shared_1/steer?owner_id=imp_u_alice`
    );
    expect(JSON.parse(calls[2].body || '{}')).toMatchObject({
      text: 'check tests',
      owner_id: 'imp_u_alice',
    });
    expect(calls[3].url).toContain('/v1/files?');
    expect(calls[3].url).toContain('project_id=prj_shared_1');
    expect(calls[3].url).toContain('owner_id=imp_u_alice');
    expect(calls[4].url).toBe(`${DEFAULT_GATEWAY_URL}/v1/files/fil_shared_1/content?owner_id=imp_u_alice`);
    expect(calls[5].url).toBe(`${DEFAULT_GATEWAY_URL}/v1/files/fil_shared_1/signed-url?owner_id=imp_u_alice`);
    expect(calls[6].url).toBe(`${DEFAULT_GATEWAY_URL}/v1/files/fil_shared_1?owner_id=imp_u_alice`);
    expect(calls[7].url).toBe(`${DEFAULT_GATEWAY_URL}/v1/projects/prj_shared_1/sources?owner_id=imp_u_alice`);
    expect(calls[8].url).toBe(
      `${DEFAULT_GATEWAY_URL}/v1/projects/prj_shared_1/sources/imperal/files?owner_id=imp_u_alice`
    );
    expect(calls[9].url).toBe(
      `${DEFAULT_GATEWAY_URL}/v1/projects/prj_shared_1/sources/imperal/content?path=README.md&owner_id=imp_u_alice`
    );
  });
});
