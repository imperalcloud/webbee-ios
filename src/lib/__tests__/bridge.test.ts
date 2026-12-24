import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  gatewayFetch,
  invokeCommand,
  isTauriRuntime,
  serializeFormDataToMultipart,
} from '../bridge';

describe('Bridge Subsystem', () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;

  beforeEach(() => {
    vi.restoreAllMocks();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {};
  });

  afterEach(() => {
    if (originalWindow !== undefined) {
      (globalThis as unknown as { window?: unknown }).window = originalWindow;
    } else {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });

  it('detects pure browser / test runtime when __TAURI_INTERNALS__ is absent', () => {
    expect(isTauriRuntime()).toBe(false);
  });

  it('returns empty MCP servers list in browser/test mode without sample data (Zero-Trust)', async () => {
    const servers = await invokeCommand<Array<{ id: string; name: string }>>('get_mcp_servers');
    expect(Array.isArray(servers)).toBe(true);
    expect(servers).toEqual([]);
  });

  it('returns unconfigured BYOLLM config in browser/test mode without fabricated model', async () => {
    const config = await invokeCommand<{ provider: string; model: string; status: string }>('get_byollm_config');
    expect(config).toHaveProperty('provider', 'imperal_cloud');
    expect(config).toHaveProperty('model', '');
    expect(config).toHaveProperty('status', 'unavailable');
  });

  it('handles Zero-Trust unavailable test_mcp_server in browser/test mode', async () => {
    const result = await invokeCommand<{ ok: boolean; error?: string }>('test_mcp_server', { id: 'mcp-1' });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('недоступно');
  });

  it('handles Zero-Trust unavailable pty_spawn in browser/test mode', async () => {
    const result = await invokeCommand<{ ok: boolean; error?: string; pty_id?: string }>('pty_spawn', { cols: 80, rows: 24 });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('недоступно');
    expect(result.pty_id).toBeUndefined();
  });

  it('never fabricates workspaces, rooms, or agents room nodes in browser/test mode', async () => {
    const projects = await invokeCommand<unknown[]>('workspace_list_projects');
    expect(projects).toEqual([]);

    const room = await invokeCommand<{ ok: boolean; nodes: unknown[]; links: unknown[]; error?: string }>('get_agents_room');
    expect(room.ok).toBe(false);
    expect(room.nodes).toEqual([]);
    expect(room.links).toEqual([]);
    expect(room.error).toBe('недоступно');

    const boards = await invokeCommand<{ ok: boolean; boards: unknown[]; error?: string }>('get_agents_boards');
    expect(boards.ok).toBe(false);
    expect(boards.boards).toEqual([]);
    expect(boards.error).toBe('недоступно');
  });

  it('handles native mobile host bridge commands in browser/test mode', async () => {
    const info = await invokeCommand<{ app_name: string; panel_url: string; mode: string }>('get_desktop_info');
    expect(info.app_name).toBe('Webbee Mobile');
    expect(info.panel_url).toBe('https://panel.imperal.io');
    expect(info.mode).toBe('native-mobile');

    const openRes = await invokeCommand<{ ok: boolean }>('open_desktop_tools', { tab: 'terminal' });
    expect(openRes.ok).toBe(true);

    const focusRes = await invokeCommand<{ ok: boolean }>('focus_panel_window');
    expect(focusRes.ok).toBe(true);

    const reloadRes = await invokeCommand<{ ok: boolean }>('reload_panel');
    expect(reloadRes.ok).toBe(true);

    const offlineRes = await invokeCommand<{ ok: boolean }>('open_offline_fallback');
    expect(offlineRes.ok).toBe(true);
  });

  it('handles Zero-Trust unavailable chat_upload_file in browser/test mode', async () => {
    const res = await invokeCommand<{
      ok: boolean;
      status: number;
      payment_required: boolean;
      items: unknown[];
      error?: string;
    }>('chat_upload_file', { name: 'a.txt', size: 3, data_base64: 'YWJj' });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(503);
    expect(res.payment_required).toBe(false);
    expect(res.items).toEqual([]);
  });

  it('invokes Tauri IPC when running inside Tauri runtime', async () => {
    const mockInvoke = vi.fn().mockResolvedValue({ success: true });
    (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
      __TAURI_INTERNALS__: {
        invoke: mockInvoke,
      },
    };

    expect(isTauriRuntime()).toBe(true);
    const res = await invokeCommand('greet', { name: 'Sister' });
    expect(mockInvoke).toHaveBeenCalledWith('greet', { name: 'Sister' }, undefined);
    expect(res).toEqual({ success: true });
  });

  it('serializes FormData into RFC 7578 multipart and proxies it via gateway_http_request in Tauri', async () => {
    const fd = new FormData();
    fd.append('filename', 'report.pdf');
    fd.append('purpose', 'chat_attachment');
    fd.append('file', new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: 'application/pdf' }), 'report.pdf');

    const serialized = await serializeFormDataToMultipart(fd);
    expect(serialized.contentType).toMatch(/^multipart\/form-data; boundary=----WebbeeBoundary/);
    expect(serialized.byteLength).toBeGreaterThan(40);
    const decoded = atob(serialized.bodyBase64);
    expect(decoded).toContain('name="filename"');
    expect(decoded).toContain('report.pdf');
    expect(decoded).toContain('Content-Type: application/pdf');
    expect(decoded).toContain('%PDF');

    const mockInvoke = vi.fn().mockResolvedValue({
      status: 201,
      ok: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_id: 'fil_proxy_1', filename: 'report.pdf' }),
      is_base64: false,
    });
    (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
      __TAURI_INTERNALS__: { invoke: mockInvoke },
    };

    const resp = await gatewayFetch('https://auth.imperal.io/v1/files', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok_1', Accept: 'application/json' },
      body: fd,
    });
    expect(resp.status).toBe(201);
    expect(await resp.json()).toEqual({ file_id: 'fil_proxy_1', filename: 'report.pdf' });

    const [cmd, payload] = mockInvoke.mock.calls[0] as [string, { req: Record<string, unknown> }];
    expect(cmd).toBe('gateway_http_request');
    expect(payload.req.url).toBe('https://auth.imperal.io/v1/files');
    expect(payload.req.method).toBe('POST');
    expect(payload.req.body).toBeUndefined();
    expect(typeof payload.req.body_base64).toBe('string');
    const hdrs = payload.req.headers as Record<string, string>;
    expect(hdrs['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
  });

  it('surfaces Rust proxy errors in Tauri instead of falling back to unauthenticated browser fetch', async () => {
    const mockInvoke = vi.fn().mockRejectedValue(new Error('Gateway 400: header too large'));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
      __TAURI_INTERNALS__: { invoke: mockInvoke },
    };

    await expect(
      gatewayFetch('https://auth.imperal.io/v1/confirmations/active', { method: 'GET' })
    ).rejects.toThrow('Gateway 400: header too large');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
