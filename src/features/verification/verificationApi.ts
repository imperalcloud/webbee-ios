import { gatewayFetch } from '../../lib/bridge';
/**
 * Verification Center API client.
 *
 * Talks directly to the Imperal Auth Gateway (`https://auth.imperal.io`) using
 * the user's Bearer JWT — works identically across Desktop (macOS/Linux/Windows),
 * iOS, and Android inside the unified Tauri v2 runtime.
 *
 * Every endpoint below is verified against live `imperal-auth-gateway`:
 *   - GET  /v1/confirmations/active
 *   - GET  /v1/confirmations/{id}
 *   - POST /v1/confirmations/{id}/confirm
 *   - POST /v1/confirmations/{id}/reject  (preferred sibling of /accept; also /cancel exists)
 *   - POST /v1/auth/cli/device/approve    body: { user_code }
 *   - POST /v1/auth/cli/device/deny       body: { user_code } (RFC 8628 §3.5; graceful 404 fallback pre-deploy)
 *   - GET  /v1/auth/sessions
 *   - POST /v1/auth/sessions/{id}/revoke
 *   - POST /v1/auth/sessions/revoke-others
 *   - GET  /v1/agents                     (full graph: nodes + rooms; falls back to /v1/agents/rooms)
 *   - GET  /v1/agents/live-sessions       (merged active Temporal + open tab sessions; graceful 404 fallback pre-deploy)
 */

import type {
  ActiveSession,
  CanonicalAgentState,
  ConfirmationDecideResponse,
  ConfirmationGate,
  DeviceApproveResponse,
  DeviceDenyResponse,
  GateDecision,
  OrchestraAgentSession,
  OrchestraRoomSummary,
  SessionRevokeResponse,
  VerificationSnapshot,
} from './types';

export const DEFAULT_VERIFICATION_GATEWAY_URL = 'https://auth.imperal.io';
export const DEFAULT_PANEL_URL = 'https://panel.imperal.io';

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export class VerificationApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly detail: string;
  readonly isPanelOnlyMoneyGate: boolean;
  readonly isAlreadyResolved: boolean;

  get isPanelReleaseOnly(): boolean {
    return this.isPanelOnlyMoneyGate;
  }

  constructor(status: number, detail: string, code?: string) {
    super(detail || `HTTP ${status}`);
    this.name = 'VerificationApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    const lowered = `${detail} ${code ?? ''}`.toLowerCase();
    this.isPanelOnlyMoneyGate =
      status === 403 &&
      (lowered.includes('panel') ||
        lowered.includes('money') ||
        lowered.includes('requires_panel_release'));
    this.isAlreadyResolved =
      status === 409 ||
      lowered.includes('already') ||
      lowered.includes('resolved') ||
      lowered.includes('expired');
  }
}

/**
 * Extracts and normalizes a CLI / Device Flow verification code from raw input
 * or a full URL like `https://panel.imperal.io/device?user_code=ab12-cd34`.
 */
export function normalizeDeviceUserCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Support pasting a full verification URL (e.g. from QR or terminal)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const fromQuery =
        parsed.searchParams.get('user_code') ||
        parsed.searchParams.get('code') ||
        '';
      if (fromQuery) {
        return normalizeDeviceUserCode(fromQuery);
      }
    } catch {
      // Fall through to raw cleanup
    }
  }

  // Strip whitespace/dashes/punctuation to pure uppercase alphanumerics
  const alnum = trimmed.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!alnum) return '';

  // Format standard 8-character RFC 8628 device codes as XXXX-XXXX
  if (alnum.length === 8) {
    return `${alnum.slice(0, 4)}-${alnum.slice(4)}`;
  }

  return alnum;
}

export const normalizeDeviceCode = normalizeDeviceUserCode;

export function formatDeviceCodeInput(raw: string): string {
  const cleaned = raw
    .toUpperCase()
    .replace(/[\u2010-\u2015\u2212\s_]+/g, "-")
    .replace(/[^A-Z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-/, "");
  if (!cleaned.includes("-") && cleaned.length > 4 && cleaned.length <= 8) {
    return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
  }
  return cleaned.slice(0, 17);
}

export function isValidDeviceUserCode(code: string): boolean {
  const normalized = normalizeDeviceUserCode(code);
  const compact = normalized.replace(/-/g, '');
  return compact.length >= 4 && compact.length <= 16 && /^[A-Z0-9-]+$/.test(normalized);
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function normalizeAgentState(raw: unknown): CanonicalAgentState {
  const val = String(raw ?? '').toLowerCase().trim();
  if (val === 'work' || val === 'working' || val === 'running' || val === 'executing' || val === 'thinking') {
    return 'work';
  }
  if (val === 'wait' || val === 'waiting' || val === 'blocked' || val === 'needs_user') {
    return 'wait';
  }
  if (val === 'fail' || val === 'failed' || val === 'error' || val === 'crashed') {
    return 'fail';
  }
  return 'idle';
}

export function normalizeConfirmationGate(raw: unknown): ConfirmationGate | null {
  const obj = asRecord(raw);
  const confirmationId =
    asString(obj.confirmation_id) ?? asString(obj.id);
  if (!confirmationId) return null;

  const requiresPanelRelease = Boolean(obj.requires_panel_release);
  const paramsRaw = obj.params;
  const params =
    paramsRaw && typeof paramsRaw === 'object' && !Array.isArray(paramsRaw)
      ? (paramsRaw as Record<string, unknown>)
      : undefined;

  return {
    confirmation_id: confirmationId,
    action: asString(obj.action) ?? 'action',
    app_id: asString(obj.app_id),
    params,
    user_id: asString(obj.user_id) ?? '',
    status: asString(obj.status) ?? 'pending',
    created_at:
      typeof obj.created_at === 'number' || typeof obj.created_at === 'string'
        ? obj.created_at
        : undefined,
    ttl: asNumber(obj.ttl),
    requires_panel_release: requiresPanelRelease,
    // Derived on host per Part 1 contract: requires_panel_release === true => human_only
    human_only: requiresPanelRelease || Boolean(obj.human_only),
    released_via: asString(obj.released_via),
    released_at:
      typeof obj.released_at === 'number' || typeof obj.released_at === 'string'
        ? obj.released_at
        : undefined,
    summary: asString(obj.summary) ?? asString(obj.description),
  };
}

export function normalizeActiveSession(raw: unknown): ActiveSession | null {
  const obj = asRecord(raw);
  const sessionId = asString(obj.session_id) ?? asString(obj.id);
  if (!sessionId) return null;

  const scopes = Array.isArray(obj.scopes)
    ? obj.scopes.filter((s): s is string => typeof s === 'string')
    : undefined;

  return {
    session_id: sessionId,
    device_name:
      asString(obj.device_name) ??
      asString(obj.name) ??
      asString(obj.label) ??
      asString(obj.client_name),
    surface: asString(obj.surface) ?? asString(obj.client_type),
    platform: asString(obj.platform) ?? asString(obj.os),
    ip_address: asString(obj.ip_address) ?? asString(obj.ip),
    user_agent: asString(obj.user_agent),
    created_at:
      typeof obj.created_at === 'number' || typeof obj.created_at === 'string'
        ? obj.created_at
        : undefined,
    last_seen_at:
      typeof obj.last_seen_at === 'number' || typeof obj.last_seen_at === 'string'
        ? obj.last_seen_at
        : typeof obj.updated_at === 'number' || typeof obj.updated_at === 'string'
          ? obj.updated_at
          : undefined,
    expires_at:
      typeof obj.expires_at === 'number' || typeof obj.expires_at === 'string'
        ? obj.expires_at
        : undefined,
    is_current: Boolean(obj.is_current ?? obj.current),
    scopes,
  };
}

export function normalizeAgentsRoomPayload(payload: unknown): {
  agents: OrchestraAgentSession[];
  rooms: OrchestraRoomSummary[];
} {
  const root = asRecord(payload);
  const rawNodes = Array.isArray(root.nodes)
    ? root.nodes
    : Array.isArray(root.agents)
      ? root.agents
      : Array.isArray(root.sessions)
        ? root.sessions
        : [];

  const agents: OrchestraAgentSession[] = [];
  for (const item of rawNodes) {
    const obj = asRecord(item);
    const id = asString(obj.id) ?? asString(obj.session_id);
    if (!id) continue;
    agents.push({
      id,
      name: asString(obj.name),
      title: asString(obj.title) ?? asString(obj.label),
      surface: asString(obj.surface),
      state: normalizeAgentState(obj.state ?? obj.status),
      task: asString(obj.task) ?? asString(obj.summary),
      project: asString(obj.project),
      done: asNumber(obj.done),
      all: asNumber(obj.all),
      need: asString(obj.need),
      needs: asNumber(obj.needs),
      error: asString(obj.error),
      moved_at: asNumber(obj.moved_at) ?? asNumber(obj.updated_at),
      updatedAt: asNumber(obj.moved_at) ?? asNumber(obj.updated_at),
      roomName: asString(obj.room_name) ?? asString(obj.roomName),
      progress:
        asNumber(obj.progress) ??
        (asNumber(obj.done) !== undefined && asNumber(obj.all) && (asNumber(obj.all) as number) > 0
          ? Math.round(((asNumber(obj.done) as number) / (asNumber(obj.all) as number)) * 100)
          : undefined),
      online: typeof obj.online === 'boolean' ? obj.online : undefined,
      mode: asString(obj.mode),
    });
  }

  const rawRooms = Array.isArray(root.rooms)
    ? root.rooms
    : Array.isArray(root.boards)
      ? root.boards
      : [];
  const rooms: OrchestraRoomSummary[] = [];
  for (const r of rawRooms) {
    const obj = asRecord(r);
    const id = asString(obj.id) ?? asString(obj.room_id);
    if (!id) continue;
    const membersRaw = Array.isArray(obj.members)
      ? obj.members
      : Array.isArray(obj.sessions)
        ? obj.sessions
        : [];
    const roomName = asString(obj.name) ?? id;
    rooms.push({
      id,
      name: roomName,
      goal: asString(obj.goal),
      master_session_id: asString(obj.master_session_id) ?? asString(obj.master),
      member_count: asNumber(obj.member_count) ?? membersRaw.length,
    });

    const seenIds = new Set(agents.map((a) => a.id));
    for (const member of membersRaw) {
      if (!member || typeof member !== "object") continue;
      const m = asRecord(member);
      const mid = asString(m.id) ?? asString(m.session_id);
      if (!mid || seenIds.has(mid)) continue;
      seenIds.add(mid);
      const done = asNumber(m.done);
      const all = asNumber(m.all);
      agents.push({
        id: mid,
        name: asString(m.name),
        title: asString(m.title) ?? asString(m.label),
        surface: asString(m.surface),
        state: normalizeAgentState(m.state ?? m.status),
        task: asString(m.task) ?? asString(m.summary),
        project: asString(m.project),
        done,
        all,
        need: asString(m.need),
        needs: asNumber(m.needs),
        error: asString(m.error),
        moved_at: asNumber(m.moved_at) ?? asNumber(m.updated_at),
        updatedAt: asNumber(m.moved_at) ?? asNumber(m.updated_at),
        roomName: asString(m.room_name) ?? asString(m.roomName) ?? roomName,
        progress:
          asNumber(m.progress) ??
          (done !== undefined && all && all > 0 ? Math.round((done / all) * 100) : undefined),
        online: typeof m.online === "boolean" ? m.online : undefined,
        mode: asString(m.mode) ?? asString(m.role),
      });
    }
  }

  return { agents, rooms };
}


export function normalizeLiveSessionsPayload(payload: unknown): OrchestraAgentSession[] {
  const root = asRecord(payload);
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(root.sessions)
      ? root.sessions
      : Array.isArray(root.items)
        ? root.items
        : [];

  const out: OrchestraAgentSession[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const obj = asRecord(item);
    const id =
      asString(obj.id) ??
      asString(obj.session_id) ??
      asString(obj.conversation_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const done = asNumber(obj.done);
    const all = asNumber(obj.all);
    const updatedAt =
      asNumber(obj.moved_at) ??
      asNumber(obj.updated_at) ??
      asNumber(obj.last_activity_at);

    out.push({
      id,
      name: asString(obj.name) ?? asString(obj.agent_name),
      title: asString(obj.title) ?? asString(obj.label) ?? asString(obj.about),
      surface: asString(obj.surface),
      state: normalizeAgentState(obj.state ?? obj.status),
      task:
        asString(obj.task) ??
        asString(obj.summary) ??
        asString(obj.last_request),
      project: asString(obj.project) ?? asString(obj.workspace) ?? asString(obj.repo),
      roomName: asString(obj.room_name) ?? asString(obj.roomName),
      done,
      all,
      progress:
        asNumber(obj.progress) ??
        (done !== undefined && all && all > 0 ? Math.round((done / all) * 100) : undefined),
      need: asString(obj.need),
      needs: asNumber(obj.needs),
      error: asString(obj.error),
      moved_at: updatedAt,
      updatedAt,
      online: typeof obj.online === "boolean" ? obj.online : true,
      mode: asString(obj.mode) ?? asString(obj.role) ?? asString(obj.kind),
      source: "live-sessions",
    });
  }
  return out;
}

export function mergeAgentSessions(
  baseAgents: OrchestraAgentSession[],
  liveAgents: OrchestraAgentSession[]
): OrchestraAgentSession[] {
  const byId = new Map<string, OrchestraAgentSession>();

  for (const agent of baseAgents) {
    byId.set(agent.id, { ...agent, source: agent.source ?? "rooms" });
  }

  for (const live of liveAgents) {
    const existing = byId.get(live.id);
    if (!existing) {
      byId.set(live.id, { ...live, source: "live-sessions" });
      continue;
    }

    const mergedUpdatedAt = Math.max(existing.updatedAt ?? 0, live.updatedAt ?? 0) || undefined;
    const mergedState =
      existing.state === "idle" && live.state !== "idle" ? live.state : existing.state;

    byId.set(live.id, {
      ...existing,
      name: existing.name ?? live.name,
      title: existing.title ?? live.title,
      surface: existing.surface ?? live.surface,
      state: mergedState,
      task: existing.task ?? live.task,
      project: existing.project ?? live.project,
      roomName: existing.roomName ?? live.roomName,
      done: existing.done ?? live.done,
      all: existing.all ?? live.all,
      progress: existing.progress ?? live.progress,
      need: existing.need ?? live.need,
      needs: existing.needs ?? live.needs,
      error: existing.error ?? live.error,
      moved_at: mergedUpdatedAt,
      updatedAt: mergedUpdatedAt,
      online: live.online ?? existing.online,
      mode: existing.mode ?? live.mode,
      source: "merged",
    });
  }

  return Array.from(byId.values());
}

export interface VerificationClientOptions {
  baseUrl?: string;
  gatewayUrl?: string;
  accessToken?: string;
  token?: string | null;
  fetchImpl?: FetchLike;
}

export class VerificationApiClient {
  private readonly baseUrl: string;
  private readonly accessToken: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: VerificationClientOptions);
  constructor(baseUrl: string, accessToken: string, fetchImpl?: FetchLike);
  constructor(
    optionsOrBaseUrl: VerificationClientOptions | string,
    accessTokenArg?: string,
    fetchImplArg?: FetchLike
  ) {
    if (typeof optionsOrBaseUrl === "string") {
      this.baseUrl = (optionsOrBaseUrl || DEFAULT_VERIFICATION_GATEWAY_URL).replace(/\/+$/, "");
      this.accessToken = accessTokenArg ?? "";
      this.fetchImpl = fetchImplArg ?? gatewayFetch;
    } else {
      this.baseUrl = (optionsOrBaseUrl.baseUrl || optionsOrBaseUrl.gatewayUrl || DEFAULT_VERIFICATION_GATEWAY_URL).replace(/\/+$/, "");
      this.accessToken = optionsOrBaseUrl.accessToken ?? optionsOrBaseUrl.token ?? "";
      this.fetchImpl = optionsOrBaseUrl.fetchImpl ?? gatewayFetch;
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.accessToken) {
      headers.set('Authorization', `Bearer ${this.accessToken}`);
    }
    headers.set('Accept', 'application/json');
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!response.ok) {
      let detail = response.statusText || `HTTP ${response.status}`;
      let code: string | undefined;
      try {
        const body = asRecord(await response.json());
        const d = body.detail ?? body.message ?? body.error;
        if (typeof d === 'string' && d.trim()) {
          detail = d.trim();
        }
        if (typeof body.error === 'string' && body.error.trim()) {
          code = body.error.trim();
        } else if (typeof body.code === 'string' && body.code.trim()) {
          code = body.code.trim();
        }
      } catch {
        // Fallback to HTTP statusText
      }
      throw new VerificationApiError(response.status, detail, code);
    }

    if (response.status === 204) {
      return { ok: true } as T;
    }

    return (await response.json()) as T;
  }

  /** GET /v1/confirmations/active */
  async listActiveConfirmations(): Promise<ConfirmationGate[]> {
    const raw = await this.request<unknown>('/v1/confirmations/active', { method: 'GET' });
    const root = asRecord(raw);
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(root.confirmations)
        ? root.confirmations
        : Array.isArray(root.items)
          ? root.items
          : [];
    return list
      .map(normalizeConfirmationGate)
      .filter((item): item is ConfirmationGate => item !== null);
  }

  /** GET /v1/confirmations/{confirmation_id} */
  async getConfirmation(confirmationId: string): Promise<ConfirmationGate | null> {
    const raw = await this.request<unknown>(
      `/v1/confirmations/${encodeURIComponent(confirmationId.trim())}`,
      { method: 'GET' }
    );
    const root = asRecord(raw);
    return normalizeConfirmationGate(root.confirmation ?? raw);
  }

  /**
   * POST /v1/confirmations/{confirmation_id}/{decision}
   *
   * Gateway supports confirm | accept | reject | cancel.
   * For denials, `/reject` is preferred (sets status="cancelled" + SSE event cleanly).
   */
  async decideConfirmation(
    confirmationId: string,
    decision: GateDecision
  ): Promise<ConfirmationDecideResponse> {
    const id = confirmationId.trim();
    const actionPath: GateDecision = decision === 'cancel' ? 'reject' : decision;
    const raw = await this.request<unknown>(
      `/v1/confirmations/${encodeURIComponent(id)}/${actionPath}`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      confirmation_id: asString(obj.confirmation_id) ?? id,
      status:
        asString(obj.status) ??
        (actionPath === 'confirm' || actionPath === 'accept' ? 'confirmed' : 'cancelled'),
      decision: actionPath,
      released_via: asString(obj.released_via),
      released_at:
        typeof obj.released_at === 'number' || typeof obj.released_at === 'string'
          ? obj.released_at
          : undefined,
    };
  }

  /** POST /v1/auth/cli/device/approve */
  async approveDeviceCode(rawUserCode: string): Promise<DeviceApproveResponse> {
    const userCode = normalizeDeviceUserCode(rawUserCode);
    if (!isValidDeviceUserCode(userCode)) {
      throw new VerificationApiError(422, 'Invalid device code format', 'invalid_user_code');
    }

    const raw = await this.request<unknown>('/v1/auth/cli/device/approve', {
      method: 'POST',
      body: JSON.stringify({ user_code: userCode }),
    });
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      status: asString(obj.status) ?? 'approved',
      user_code: asString(obj.user_code) ?? userCode,
      message: asString(obj.message),
      client_name: asString(obj.client_name) ?? asString(obj.device_name),
    };
  }

  /**
   * POST /v1/auth/cli/device/deny
   *
   * Rejects a pending RFC 8628 CLI/Desktop device authorization code so the
   * polling client immediately receives `400 access_denied`.
   * Gracefully returns `{ ok: false, unsupported: true }` on 404/405 when
   * talking to a gateway build that has not rolled out /device/deny yet.
   */
  async denyDeviceCode(rawUserCode: string): Promise<DeviceDenyResponse> {
    const userCode = normalizeDeviceUserCode(rawUserCode);
    if (!isValidDeviceUserCode(userCode)) {
      throw new VerificationApiError(422, 'Invalid device code format', 'invalid_user_code');
    }

    try {
      const raw = await this.request<unknown>('/v1/auth/cli/device/deny', {
        method: 'POST',
        body: JSON.stringify({ user_code: userCode }),
      });
      const obj = asRecord(raw);
      return {
        ok: obj.ok !== false,
        status: asString(obj.status) ?? 'denied',
        user_code: asString(obj.user_code) ?? userCode,
        message: asString(obj.message),
      };
    } catch (err) {
      if (err instanceof VerificationApiError && (err.status === 404 || err.status === 405)) {
        return {
          ok: false,
          status: 'unsupported',
          user_code: userCode,
          unsupported: true,
          message: err.detail,
        };
      }
      throw err;
    }
  }

  /** GET /v1/auth/sessions */
  async listSessions(): Promise<ActiveSession[]> {
    const raw = await this.request<unknown>('/v1/auth/sessions', { method: 'GET' });
    const root = asRecord(raw);
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(root.sessions)
        ? root.sessions
        : Array.isArray(root.items)
          ? root.items
          : [];
    return list
      .map(normalizeActiveSession)
      .filter((item): item is ActiveSession => item !== null)
      .sort((a, b) => Number(b.is_current) - Number(a.is_current));
  }

  /** POST /v1/auth/sessions/{session_id}/revoke */
  async revokeSession(sessionId: string): Promise<SessionRevokeResponse> {
    const id = sessionId.trim();
    const raw = await this.request<unknown>(
      `/v1/auth/sessions/${encodeURIComponent(id)}/revoke`,
      { method: 'POST' }
    );
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      session_id: asString(obj.session_id) ?? id,
    };
  }

  /** POST /v1/auth/sessions/revoke-others */
  async revokeOtherSessions(): Promise<SessionRevokeResponse> {
    const raw = await this.request<unknown>('/v1/auth/sessions/revoke-others', {
      method: 'POST',
    });
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      revoked_count: asNumber(obj.revoked_count) ?? asNumber(obj.revoked),
    };
  }

  /**
   * GET /v1/agents/live-sessions
   *
   * Returns merged active Temporal agent sessions + open tab sessions for the
   * authenticated user. Gracefully returns [] on 404/405 pre-deploy.
   */
  async listLiveAgentSessions(): Promise<OrchestraAgentSession[]> {
    try {
      const raw = await this.request<unknown>('/v1/agents/live-sessions', { method: 'GET' });
      return normalizeLiveSessionsPayload(raw);
    } catch (err) {
      if (err instanceof VerificationApiError && (err.status === 404 || err.status === 405)) {
        return [];
      }
      throw err;
    }
  }

  /**
   * Fetches full agent graph (GET /v1/agents, falling back to GET /v1/agents/rooms)
   * and merges live user sessions from GET /v1/agents/live-sessions.
   */
  async getAgentsOverview(): Promise<{
    agents: OrchestraAgentSession[];
    rooms: OrchestraRoomSummary[];
  }> {
    const loadGraph = async (): Promise<{
      agents: OrchestraAgentSession[];
      rooms: OrchestraRoomSummary[];
    }> => {
      try {
        const raw = await this.request<unknown>('/v1/agents', { method: 'GET' });
        return normalizeAgentsRoomPayload(raw);
      } catch (err) {
        if (err instanceof VerificationApiError && (err.status === 404 || err.status === 405)) {
          const fallbackRaw = await this.request<unknown>('/v1/agents/rooms', { method: 'GET' });
          return normalizeAgentsRoomPayload(fallbackRaw);
        }
        throw err;
      }
    };

    const [graphRes, liveRes] = await Promise.allSettled([
      loadGraph(),
      this.listLiveAgentSessions(),
    ]);

    if (graphRes.status === 'rejected' && liveRes.status === 'rejected') {
      throw graphRes.reason;
    }

    const graph =
      graphRes.status === 'fulfilled'
        ? graphRes.value
        : { agents: [], rooms: [] };
    const live = liveRes.status === 'fulfilled' ? liveRes.value : [];

    return {
      agents: mergeAgentSessions(graph.agents, live),
      rooms: graph.rooms,
    };
  }

  /**
   * Fetches all Verification Center sections in parallel with partial-failure resilience:
   * if one endpoint fails, the remaining sections still render cleanly.
   */
  listAuthSessions(): Promise<ActiveSession[]> {
    return this.listSessions();
  }

  loadSnapshot(): Promise<VerificationSnapshot> {
    return this.fetchSnapshot();
  }

  async fetchSnapshot(): Promise<VerificationSnapshot> {
    const errors: VerificationSnapshot['errors'] = {};
    const [confirmationsRes, sessionsRes, agentsRes] = await Promise.allSettled([
      this.listActiveConfirmations(),
      this.listSessions(),
      this.getAgentsOverview(),
    ]);

    const confirmations =
      confirmationsRes.status === 'fulfilled'
        ? confirmationsRes.value
        : (() => {
            errors.confirmations =
              confirmationsRes.reason instanceof Error
                ? confirmationsRes.reason.message
                : 'Failed to load confirmations';
            return [];
          })();

    const sessions =
      sessionsRes.status === 'fulfilled'
        ? sessionsRes.value
        : (() => {
            errors.sessions =
              sessionsRes.reason instanceof Error
                ? sessionsRes.reason.message
                : 'Failed to load sessions';
            return [];
          })();

    const { agents, rooms } =
      agentsRes.status === 'fulfilled'
        ? agentsRes.value
        : (() => {
            errors.agents =
              agentsRes.reason instanceof Error
                ? agentsRes.reason.message
                : 'Failed to load agents';
            return { agents: [], rooms: [] };
          })();

    return {
      confirmations,
      sessions,
      agents,
      rooms,
      fetchedAt: Date.now(),
      errors,
    };
  }
}

/** Deterministic preview fixture for visual / UI verification on localhost?preview=1 */
export function createPreviewVerificationSnapshot(): VerificationSnapshot {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    confirmations: [
      {
        confirmation_id: 'conf_deploy_prod_01',
        action: 'deploy_release',
        app_id: 'coding-remote',
        params: {
          service: 'imperal-auth-gateway',
          target: '198.51.100.1',
          commit: 'main@a8f3d21',
        },
        user_id: 'imp_u_preview',
        status: 'pending',
        created_at: nowSec - 45,
        ttl: 600,
        requires_panel_release: false,
        human_only: false,
        summary: 'Push verified auth-gateway patch to production node',
      },
      {
        confirmation_id: 'conf_billing_topup_02',
        action: 'billing.charge_wallet',
        app_id: 'billing',
        params: {
          amount_usd: 25,
          reason: 'Auto top-up credits',
        },
        user_id: 'imp_u_preview',
        status: 'pending',
        created_at: nowSec - 120,
        ttl: 900,
        requires_panel_release: true,
        human_only: true,
        summary: 'Wallet top-up requires clean human browser session on panel.imperal.io',
      },
    ],
    sessions: [
      {
        session_id: 'sess_this_phone_01',
        device_name: 'Webbee iPhone 16 Pro',
        surface: 'ios-phone',
        platform: 'iOS 26.5',
        ip_address: '192.168.1.42',
        created_at: nowSec - 86400 * 3,
        last_seen_at: nowSec - 5,
        is_current: true,
      },
      {
        session_id: 'sess_macbook_desktop_02',
        device_name: 'Val MacBook Pro (Webbee Desktop)',
        surface: 'desktop',
        platform: 'macOS',
        ip_address: '192.168.1.18',
        created_at: nowSec - 86400 * 11,
        last_seen_at: nowSec - 180,
        is_current: false,
      },
      {
        session_id: 'sess_cli_node_03',
        device_name: 'Webbee Code CLI (Linux)',
        surface: 'terminal',
        platform: 'Linux',
        ip_address: '198.51.100.14',
        created_at: nowSec - 86400 * 2,
        last_seen_at: nowSec - 900,
        is_current: false,
      },
    ],
    agents: [
      {
        id: 'marathon-master-sa584e1',
        name: 'Webbee Master',
        title: 'Imperal Platform Coordinator',
        surface: 'terminal',
        state: 'work',
        task: 'Coordinating Gateway & Unified Mobile contracts',
        project: 'imperal-cloud-main',
        done: 4,
        all: 5,
        moved_at: nowSec - 12,
        updatedAt: nowSec - 12,
        roomName: 'Imperal Core',
        online: true,
        source: 'rooms',
      },
      {
        id: 'marathon-desktop-s768252',
        name: 'Webbee Desktop',
        title: 'Hub Chat & Voice UX Polish',
        surface: 'terminal',
        state: 'wait',
        task: 'Waiting for owner confirmation on Piece 2 commit',
        project: 'webbee-code-desktop',
        done: 2,
        all: 5,
        need: 'Approve Piece 2 commit on main',
        needs: 1,
        moved_at: nowSec - 65,
        updatedAt: nowSec - 65,
        roomName: 'Imperal Core',
        online: true,
        source: 'merged',
      },
      {
        id: 'live-android-verify-03',
        name: 'Webbee Mobile',
        title: 'Verification Center Live Sync',
        surface: 'android-phone',
        state: 'work',
        task: 'Monitoring /v1/confirmations & device approvals',
        project: 'webbee-code-desktop',
        moved_at: nowSec - 8,
        updatedAt: nowSec - 8,
        online: true,
        source: 'live-sessions',
      },
      {
        id: 'live-cli-gateway-gw3',
        name: 'Gateway Smoke Runner',
        title: 'Live Terminal Session',
        surface: 'terminal',
        state: 'work',
        task: 'Running /opt/gw-w3 full pytest suite',
        project: 'imperal-auth-gateway',
        moved_at: nowSec - 28,
        updatedAt: nowSec - 28,
        online: true,
        source: 'live-session',
      },
    ],
    rooms: [
      {
        id: 'room-imperal-core',
        name: 'Imperal Core',
        goal: 'Unified Tauri v2 Desktop + iOS/Android + Gateway vNext',
        master_session_id: 'marathon-master-sa584e1',
        member_count: 3,
      },
    ],
    fetchedAt: Date.now(),
    errors: {},
  };
}

export const buildPreviewVerificationSnapshot = createPreviewVerificationSnapshot;
