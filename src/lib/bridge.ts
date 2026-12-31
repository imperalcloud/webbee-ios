// Dual-Run Bridge: Seamless execution in Tauri v2 and pure Browser/Vitest

import type {
  AgentsBoardSaveResult,
  AgentsBoardsResponse,
  AgentsRoomSnapshot,
  DesktopSettings,
  DirEntry,
  GitCommitItem,
  GitStatusInfo,
  RoomInfo,
  SearchMatch,
  WorkspaceProject,
} from '../types';

import {
  DEFAULT_GATEWAY_URL,
  DEFAULT_PANEL_URL,
  IMPERAL_APP_VERSION,
  isImperalGatewayUrl,
} from './imperalConfig';

export interface TauriInvokeBridge {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  isTauri(): boolean;
}

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
}

export const isTauriRuntime = isTauriEnvironment;

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  gateway_url: DEFAULT_GATEWAY_URL,
  panel_url: DEFAULT_PANEL_URL,
  theme: 'system',
  effects_mode: 'auto',
  language: 'en',
  default_agent_mode: 'default',
  default_model_tier: '',
  marathon_mode: true,
  show_thinking: true,
  show_kernel_notes: false,
  auto_approve_reads: true,
  terminal_shell: '',
  terminal_font_size: 13,
  terminal_scrollback: 5000,
  memory_limit_mb: 0,
  notify_mirror: 'off',
  editor_font_size: 13,
  editor_word_wrap: false,
  editor_show_hidden: false,
  notifications_desktop: true,
  notifications_sound: true,
  coding_remote_sync: true,
  compact_sidebar: true,
  onboarding_completed: false,
  enabled_modules: {
    conversations: true,
    code: true,
    dev: false,
    agents: true,
    ops: false,
    coworking: false,
    apps: true,
    automations: true,
  },
};

// Minimal in-memory state for non-Tauri / Vitest runtime — never fabricates projects, rooms, boards, or agent nodes
const fallbackState = {
  credentials: {
    token: '',
    access_token: '',
    email: '',
    nickname: '',
    plan: '',
    plan_status: '',
    user_id: '',
  },
  settings: { ...DEFAULT_DESKTOP_SETTINGS },
  byollm: {
    provider: 'imperal_cloud' as const,
    model: '',
    status: 'unavailable' as const,
    is_local: false,
  },
  mcpServers: [] as Array<{
    id: string;
    name: string;
    type: 'stdio' | 'sse';
    command?: string;
    url?: string;
    enabled: boolean;
    status: string;
    tool_count?: number;
  }>,
};

export async function invokeCommand<T = unknown>(
  cmd: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<T>(cmd, args);
    } catch (err) {
      console.error(`[Tauri IPC Error] "${cmd}":`, err);
      throw err;
    }
  }

  switch (cmd) {
    // ─── Auth & Credentials ────────────────────────────────────────────
    case 'get_credentials':
      return { ...fallbackState.credentials } as unknown as T;

    case 'save_credentials':
      Object.assign(fallbackState.credentials, (args.creds as Record<string, unknown>) || args);
      return { success: true } as unknown as T;

    case 'clear_credentials':
      fallbackState.credentials.token = '';
      fallbackState.credentials.access_token = '';
      return { success: true } as unknown as T;

    case 'check_auth_status':
      return {
        is_authenticated: Boolean(
          fallbackState.credentials.access_token || fallbackState.credentials.token
        ),
        email: fallbackState.credentials.email,
        plan: fallbackState.credentials.plan,
      } as unknown as T;

    // ─── BYOLLM & MCP ──────────────────────────────────────────────────
    case 'get_byollm_config':
      return { ...fallbackState.byollm } as unknown as T;

    case 'save_byollm_config':
      Object.assign(fallbackState.byollm, (args.config as Record<string, unknown>) || args);
      return { success: true } as unknown as T;

    case 'test_local_llm_proxy':
      return {
        ok: false,
        endpoint: (args.endpoint as string) || 'http://127.0.0.1:11434',
        models: [],
        latency_ms: 0,
        error: 'недоступно',
      } as unknown as T;

    case 'detect_local_llm_servers':
      return [
        {
          id: 'ollama',
          label: 'Ollama',
          endpoint: 'http://127.0.0.1:11434',
          ok: false,
          latency_ms: 0,
          models: [],
          error: 'Desktop runtime required',
        },
        {
          id: 'lm_studio',
          label: 'LM Studio',
          endpoint: 'http://127.0.0.1:1234',
          ok: false,
          latency_ms: 0,
          models: [],
          error: 'Desktop runtime required',
        },
      ] as unknown as T;

    case 'start_openrouter_oauth_loopback':
      throw new Error('OpenRouter loopback OAuth requires Tauri Desktop runtime');

    case 'wait_openrouter_oauth_loopback':
      return { ok: false, error: 'Tauri Desktop runtime required' } as unknown as T;

    case 'cancel_openrouter_oauth_loopback':
      return { ok: true } as unknown as T;

    case 'get_mcp_servers':
      return [...fallbackState.mcpServers] as unknown as T;

    case 'save_mcp_servers':
      if (Array.isArray(args.servers)) {
        fallbackState.mcpServers = args.servers as typeof fallbackState.mcpServers;
      }
      return { success: true } as unknown as T;

    case 'test_mcp_server':
      return {
        ok: false,
        server_id: (args.serverId as string) || (args.id as string) || '',
        latency_ms: 0,
        tools_count: 0,
        error: 'недоступно',
      } as unknown as T;

    // ─── PTY Terminal ──────────────────────────────────────────────────
    case 'pty_spawn':
      return {
        ok: false,
        error: 'недоступно',
      } as unknown as T;

    case 'pty_write':
    case 'pty_resize':
    case 'pty_kill':
      return { ok: true } as unknown as T;

    // ─── Desktop Window & Settings ─────────────────────────────────────
    case 'get_desktop_info':
      return {
        app_name: 'Webbee Mobile',
        version: IMPERAL_APP_VERSION,
        platform: 'web',
        panel_url: fallbackState.settings.panel_url,
        mode: 'native-mobile',
      } as unknown as T;

    case 'open_desktop_tools':
    case 'toggle_desktop_tools':
    case 'focus_panel_window':
    case 'reload_panel':
    case 'open_cloud_panel':
    case 'open_offline_fallback':
      return { ok: true } as unknown as T;

    case 'get_update_status':
    case 'check_for_updates_now':
      return {
        status: 'idle',
        current_version: IMPERAL_APP_VERSION,
        available_version: null,
        notes: null,
        downloaded_bytes: 0,
        total_bytes: null,
        error: null,
      } as unknown as T;

    case 'restart_to_update':
      return { ok: true } as unknown as T;

    case 'get_desktop_settings':
      return { ...fallbackState.settings } as unknown as T;

    case 'save_desktop_settings': {
      const next = (args.settings as Partial<DesktopSettings>) || {};
      fallbackState.settings = { ...fallbackState.settings, ...next };
      return { ...fallbackState.settings } as unknown as T;
    }

    case 'reset_desktop_settings':
      fallbackState.settings = { ...DEFAULT_DESKTOP_SETTINGS };
      return { ...fallbackState.settings } as unknown as T;

    // ─── Local Workspace, FS & Git (requires Tauri runtime) ────────────
    case 'workspace_list_projects':
      return [] as WorkspaceProject[] as unknown as T;

    case 'workspace_open_project':
    case 'fs_read_file':
    case 'fs_write_file':
      throw new Error('недоступно: локальная файловая система доступна только в Tauri Desktop');

    case 'workspace_remove_project':
      return [] as WorkspaceProject[] as unknown as T;

    case 'workspace_pick_folder':
      return null as unknown as T;

    case 'fs_list_dir':
      return [] as DirEntry[] as unknown as T;

    case 'fs_search':
      return [] as SearchMatch[] as unknown as T;

    case 'git_status': {
      const info: GitStatusInfo = {
        is_repo: false,
        branch: '',
        ahead: 0,
        behind: 0,
        clean: true,
        entries: [],
      };
      return info as unknown as T;
    }

    case 'git_diff':
      return '' as unknown as T;

    case 'git_log':
      return [] as GitCommitItem[] as unknown as T;

    // ─── Native Local Agent Engine ─────────────────────────────────────
    case 'start_agent_turn':
      throw new Error('недоступно: запуск локального агента требует среды Tauri Desktop');

    case 'respond_agent_confirm':
    case 'stop_agent_turn':
    case 'set_agent_mode':
    case 'set_agent_tier':
      return false as unknown as T;

    // ─── Rooms & Conversations ─────────────────────────────────────────
    case 'list_rooms_and_conversations':
      return [] as RoomInfo[] as unknown as T;

    case 'get_conversation_messages':
      return [] as unknown as T;

    case 'create_conversation':
      throw new Error('недоступно: создание беседы требует подключения к шлюзу Imperal');

    case 'chat_send_message':
      return {
        ok: false,
        status: 503,
        error: 'недоступно: отправка сообщения требует подключения к шлюзу Imperal',
      } as unknown as T;

    case 'chat_upload_file':
      return {
        ok: false,
        status: 503,
        payment_required: false,
        items: [],
        rejected: [],
        error: 'недоступно: загрузка файлов требует подключения к шлюзу Imperal',
      } as unknown as T;

    case 'chat_poll_turn_live':
      return {
        phase: 'error',
        delta: '',
        done: true,
        error: 'недоступно',
        cursor: '0-0',
      } as unknown as T;

    case 'chat_stop_turn':
      return { ok: false, error: 'недоступно' } as unknown as T;

    case 'chat_start_turn_stream':
    case 'chat_stop_turn_stream':
      return false as unknown as T;

    case 'chat_get_messages':
      return { ok: false, messages: [], error: 'недоступно' } as unknown as T;

    // ─── Live Agents Room & Versioned Boards ───────────────────────────
    case 'get_agents_room': {
      const resp: AgentsRoomSnapshot & { error?: string } = {
        ok: false,
        building: false,
        version: 0,
        built_at: 0,
        age_s: 0,
        fresh: false,
        nodes: [],
        links: [],
        counts: { work: 0, wait: 0, fail: 0, idle: 0 },
        error: 'недоступно',
      };
      return resp as unknown as T;
    }

    case 'get_agents_boards': {
      const resp: AgentsBoardsResponse & { error?: string } = {
        ok: false,
        version: 0,
        boards: [],
        names: {},
        error: 'недоступно',
      };
      return resp as unknown as T;
    }

    case 'save_agents_boards': {
      const resp: AgentsBoardSaveResult = {
        ok: false,
        conflict: false,
        status: 503,
        error: 'недоступно',
      };
      return resp as unknown as T;
    }

    case 'get_cloud_user_settings':
      return { ok: false, error: 'недоступно' } as unknown as T;

    case 'update_cloud_user_settings':
      throw new Error('недоступно: облачные настройки требуют подключения к шлюзу Imperal');

    // ─── Automations, Extensions & Voice (browser fallback returns unavailable) ───
    case 'list_automations':
      return { automations: [], items: [], ok: false, error: 'недоступно' } as unknown as T;

    case 'pause_automation':
    case 'resume_automation':
    case 'delete_automation':
      throw new Error('недоступно: управление автоматизациями требует подключения к шлюзу Imperal');

    case 'list_installed_extensions':
      return { extensions: [], apps: [] } as unknown as T;

    case 'list_marketplace_apps':
      return { apps: [] } as unknown as T;

    case 'toggle_extension_enabled':
    case 'install_marketplace_app':
    case 'uninstall_marketplace_app':
    case 'call_extension_action':
      throw new Error('недоступно: управление расширениями требует подключения к шлюзу Imperal');

    case 'voice_list_voices':
      return { voices: [] } as unknown as T;

    case 'voice_get_reply_pref':
      return { reply_mode: 'off' } as unknown as T;

    case 'voice_set_reply_pref':
      return {
        reply_mode: (args.reply_mode as string) || 'off',
        voice: args.voice as string | undefined,
      } as unknown as T;

    case 'update_live_activity':
    case 'end_live_activity':
    case 'ios_voice_audio_start_session':
    case 'ios_voice_audio_play_pcm16':
    case 'ios_voice_audio_play_encoded':
    case 'ios_voice_audio_stop':
    case 'ios_voice_audio_end_session':
      return { ok: true } as unknown as T;

    case 'share_content':
    case 'play_notification_sound':
    case 'send_os_notification':
      return false as unknown as T;

    case 'list_chat_projects':
      return {
        ok: false,
        status: 503,
        unsupported: false,
        projects: [],
        version: 0,
        error: 'недоступно',
      } as unknown as T;

    case 'create_chat_project':
    case 'update_chat_project':
      return {
        ok: false,
        status: 503,
        unsupported: false,
        project: null,
        error: 'недоступно',
      } as unknown as T;

    case 'delete_chat_project':
      return {
        ok: false,
        status: 503,
        unsupported: false,
        deleted_id: null,
        unassigned_conversations: 0,
        error: 'недоступно',
      } as unknown as T;

    case 'voice_transcribe_audio':
    case 'voice_speak':
    case 'rename_conversation':
    case 'update_conversation':
    case 'delete_conversation':
    case 'activate_conversation':
      throw new Error('недоступно: действие требует подключения к шлюзу Imperal');

    case 'get_orchestra_rooms':
    case 'act_orchestra_room':
      return {
        status: 503,
        ok: false,
        version: 0,
        rooms: [],
        conflict: false,
        error: 'недоступно',
      } as unknown as T;

    case 'get_orchestra_session_rooms':
      return {
        status: 503,
        ok: false,
        version: 0,
        in: [],
        error: 'недоступно',
      } as unknown as T;

    case 'get_system_resources':
      return {
        total_memory_mb:
          typeof navigator !== 'undefined' && 'deviceMemory' in navigator
            ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory || 0) * 1024
            : 0,
        available_memory_mb: 0,
        cpu_cores: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4,
        os: typeof navigator !== 'undefined' ? navigator.platform || 'browser' : 'browser',
        arch: 'web',
        configured_memory_limit_mb: fallbackState.settings.memory_limit_mb || 0,
      } as unknown as T;

    default:
      return { ok: false, error: 'недоступно', cmd } as unknown as T;
  }
}

export type UnlistenFn = () => void;

export async function listenEvent<T = unknown>(
  event: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (isTauriEnvironment()) {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      const unlisten = await listen<T>(event, (evt) => handler(evt.payload));
      return unlisten;
    } catch (err) {
      console.error(`[Tauri Listen Error] "${event}":`, err);
    }
  }

  const listener = (e: Event) => {
    const customEvt = e as CustomEvent<T>;
    handler(customEvt.detail);
  };

  window.addEventListener(event, listener);
  return () => window.removeEventListener(event, listener);
}

interface GatewayHttpProxyResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
  is_base64: boolean;
}

function headersToRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      out[k] = v;
    });
  } else if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[k] = v;
    }
  } else {
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined) out[k] = String(v);
    }
  }
  return out;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Serializes a browser FormData payload into a standards-compliant RFC 7578
 * `multipart/form-data` binary buffer so Tauri iOS WKWebView can proxy file uploads
 * (`/v1/files`, `/v1/voice/stt`, etc.) through Rust `gateway_http_request` without CORS failures.
 */
export async function serializeFormDataToMultipart(
  form: FormData
): Promise<{ contentType: string; bodyBase64: string; byteLength: number }> {
  const boundary = `----WebbeeBoundary${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const escapeQuotes = (s: string) => s.replace(/["\r\n]/g, '_');

  for (const [key, value] of form.entries()) {
    const safeKey = escapeQuotes(key);
    if (typeof value === 'string') {
      chunks.push(
        encoder.encode(
          `--${boundary}\r\nContent-Disposition: form-data; name="${safeKey}"\r\n\r\n${value}\r\n`
        )
      );
    } else {
      const fileObj = value as Blob & { name?: string };
      const filename = escapeQuotes(
        typeof fileObj.name === 'string' && fileObj.name.trim() ? fileObj.name : 'file'
      );
      const mime = (fileObj.type || '').trim() || 'application/octet-stream';
      const header = encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeKey}"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`
      );
      const fileBytes = new Uint8Array(await fileObj.arrayBuffer());
      chunks.push(header, fileBytes, encoder.encode('\r\n'));
    }
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));

  const totalLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }

  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    bodyBase64: uint8ArrayToBase64(merged),
    byteLength: totalLen,
  };
}

/**
 * CORS-safe fetch wrapper for Imperal Gateway calls inside Tauri v2 WebViews
 * (notably iOS WKWebView where origin is tauri://localhost).
 * Supports JSON/text bodies AND multipart FormData uploads via Rust `gateway_http_request`.
 * Falls back to native fetch() in browsers, Vitest, and SSE streams.
 */
/**
 * Single canonical owner of browser-fallback `Authorization: Bearer ...` headers in TypeScript.
 *
 * Inside the Tauri v2 runtime (`isTauriEnvironment() === true`), Rust (`gateway.rs` + `keychain.rs`)
 * is the sole owner of JWTs, 401 single-flight refresh, and `X-Imperal-Proof` PoP signing — the
 * WebView NEVER attaches a raw Bearer header.
 *
 * Only in pure browser / Vitest fallback mode does this helper attach the Bearer header.
 */
export function applyBrowserAuthHeader(
  headers: Record<string, string> | Headers,
  token: string | null | undefined,
  opts?: { overwrite?: boolean }
): void {
  if (isTauriEnvironment()) return;
  const trimmed = (token ?? '').trim();
  if (!trimmed) return;
  const value = `Bearer ${trimmed}`;
  if (headers instanceof Headers) {
    if (opts?.overwrite || !headers.has('Authorization')) {
      headers.set('Authorization', value);
    }
    return;
  }
  const existingKey = Object.keys(headers).find((k) => k.toLowerCase() === 'authorization');
  if (existingKey) {
    if (!opts?.overwrite) return;
    if (existingKey !== 'Authorization') {
      delete headers[existingKey];
    }
  }
  headers['Authorization'] = value;
}

export async function gatewayFetch(
  input: RequestInfo | URL,
  init?: RequestInit & { responseBase64?: boolean }
): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const headersObj = headersToRecord(init?.headers);
  const accept = (headersObj['Accept'] || headersObj['accept'] || '').toLowerCase();
  const isSse = accept.includes('text/event-stream');
  const body = init?.body;
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const canProxyBody =
    body === undefined || body === null || typeof body === 'string' || isFormData;

  if (isTauriEnvironment() && isImperalGatewayUrl(url) && !isSse && canProxyBody) {
    try {
      let bodyText: string | undefined = typeof body === 'string' ? body : undefined;
      let bodyBase64: string | undefined;
      const proxiedHeaders: Record<string, string> = { ...headersObj };

      if (isFormData) {
        for (const k of Object.keys(proxiedHeaders)) {
          if (k.toLowerCase() === 'content-type') {
            delete proxiedHeaders[k];
          }
        }
        const serialized = await serializeFormDataToMultipart(body as FormData);
        proxiedHeaders['Content-Type'] = serialized.contentType;
        bodyBase64 = serialized.bodyBase64;
        bodyText = undefined;
      }

      const res = await invokeCommand<GatewayHttpProxyResponse>('gateway_http_request', {
        req: {
          url,
          method: (init?.method || 'GET').toUpperCase(),
          headers: proxiedHeaders,
          body: bodyText,
          body_base64: bodyBase64,
          response_base64: Boolean(init?.responseBase64),
        },
      });

      const respHeaders = new Headers(res.headers || {});
      if (res.is_base64) {
        const bin = atob(res.body || '');
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        return new Response(bytes, { status: res.status, headers: respHeaders });
      }
      return new Response(res.body ?? '', { status: res.status, headers: respHeaders });
    } catch (err) {
      // In zero-trust Tauri runtime (especially iOS WKWebView on tauri://localhost),
      // falling back to native fetch() strips Rust auth/PoP and collapses real gateway
      // errors into an opaque CORS "Load failed". Surface the real proxy error instead.
      console.warn('[gatewayFetch] Rust proxy failed:', err);
      throw err instanceof Error ? err : new Error(String(err || 'Gateway request failed'));
    }
  }

  return fetch(input, init);
}

import { sanitizeLinkUrl } from './extUrlSafety';

/**
 * Opens an external URL (`https://`, `mailto:`, `tel:`) using Tauri opener plugin on iOS/Android/Desktop,
 * with browser fallback. Rejects unsafe schemes (`javascript:`, `data:`, `file:`, `http:`, protocol-relative `//`).
 */
export async function openExternalUrl(url: string): Promise<void> {
  const safe = sanitizeLinkUrl(url);
  if (!safe || safe.startsWith('/')) return;

  if (isTauriEnvironment()) {
    try {
      const opener = await import('@tauri-apps/plugin-opener');
      if (typeof opener.openUrl === 'function') {
        await opener.openUrl(safe);
        return;
      }
    } catch (err) {
      console.warn('[openExternalUrl] plugin-opener failed, falling back to window.open:', err);
    }
  }

  if (typeof window !== 'undefined') {
    window.open(safe, '_blank', 'noopener,noreferrer');
  }
}
