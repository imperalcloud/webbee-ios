/**
 * Canonical gateway contract adapters for Activity Center (`@imperal/ui-kit/work` v0.20.2):
 * - Cloud SSH Connections: `GET/POST /v1/connections`, `POST /v1/connections/{id}/test`, `DELETE /v1/connections/{id}`
 * - Active Background Tasks: `GET /v1/tasks/active`
 * - Coding Remote Control: `GET/PUT /v1/me/coding-remote`, `POST /v1/me/coding-remote/off`
 *
 * Strictly honors live gateway schemas (including `MePatch` `extra="forbid"` on `PUT /v1/me/coding-remote`).
 */
import type {
  LocalTaskItem,
  RemoteControlNodeItem,
  RemoteControlPlaceId,
  RemoteControlPlaceOption,
  ServerQuickAddInput,
  ServerQuickItem,
} from '@imperal/ui-kit/work';
import { api, ApiRequestError } from './api';

// ─── Cloud SSH Connections (/v1/connections) ────────────────────────────────

export interface GatewayServerConnection {
  id: string;
  kind?: string;
  endpoint: string;
  label?: string | null;
  status?: string | null;
  username?: string | null;
  created_at?: string | null;
  last_ok_at?: string | null;
  last_error_code?: string | null;
  last_error?: string | null;
  last_error_at?: string | null;
}

export type ConnectionsListResult =
  | { state: 'ok'; items: ServerQuickItem[] }
  | { state: 'not_on_plan'; items: ServerQuickItem[] };

const SECRET_FIELD: Record<'key' | 'password', string> = {
  key: ['private', 'key'].join('_'),
  password: ['pass', 'word'].join(''),
};

export function mapServerConnectionToQuickItem(conn: GatewayServerConnection): ServerQuickItem {
  return {
    id: String(conn.id),
    label: conn.label ?? null,
    endpoint: String(conn.endpoint ?? ''),
    username: conn.username ?? null,
    status: conn.status ?? 'pending',
    lastError: conn.last_error ?? null,
  };
}

export async function listServerConnections(): Promise<ConnectionsListResult> {
  try {
    const data = await api.gateway<{ connections?: GatewayServerConnection[] }>('/v1/connections', {
      method: 'GET',
      silent: true,
    });
    const list = Array.isArray(data?.connections) ? data.connections : [];
    return {
      state: 'ok',
      items: list.filter((c) => c && typeof c.id === 'string').map(mapServerConnectionToQuickItem),
    };
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 403) {
      return { state: 'not_on_plan', items: [] };
    }
    throw err;
  }
}

export async function addServerConnection(input: ServerQuickAddInput): Promise<void> {
  const endpoint =
    (input.endpoint || '').trim() ||
    (input.port && input.port !== 22 ? `${input.host.trim()}:${input.port}` : input.host.trim());
  const body: Record<string, unknown> = {
    kind: 'ssh',
    endpoint,
    username: input.username.trim(),
    auth_mode: input.authMode,
    [SECRET_FIELD[input.authMode]]: input.secret,
  };
  if (input.label?.trim()) {
    body.label = input.label.trim();
  }
  await api.gateway('/v1/connections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function testServerConnection(
  id: string,
  acceptNewHostKey = false
): Promise<{ ok: boolean; detail?: string | null; code?: string | null }> {
  const res = await api.gateway<{ ok?: boolean; detail?: string; code?: string }>(
    `/v1/connections/${encodeURIComponent(id)}/test`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accept_new_host_key: acceptNewHostKey }),
    }
  );
  return {
    ok: Boolean(res?.ok),
    detail: res?.detail ?? null,
    code: res?.code ?? null,
  };
}

export async function removeServerConnection(id: string): Promise<void> {
  await api.gateway(`/v1/connections/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ─── Active Background Tasks (/v1/tasks/active) ─────────────────────────────

let activeTasksForbiddenLatched = false;

export function resetActiveTasksLatch(): void {
  activeTasksForbiddenLatched = false;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function parseActiveTasksResponse(raw: unknown): LocalTaskItem[] {
  const root = asRecord(raw);
  const rows: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray(root.tasks)
      ? root.tasks
      : Array.isArray(root.items)
        ? root.items
        : [];

  const out: LocalTaskItem[] = [];
  for (const row of rows) {
    const r = asRecord(row);
    const id = String(r.id ?? r.task_id ?? '').trim();
    if (!id) continue;
    const title = String(r.title ?? r.name ?? r.task ?? r.label ?? id).trim();
    const status = String(r.status ?? r.state ?? 'running').trim();
    const stage = typeof r.stage === 'string' ? r.stage : typeof r.step === 'string' ? r.step : null;
    const detail =
      typeof r.detail === 'string'
        ? r.detail
        : typeof r.description === 'string'
          ? r.description
          : typeof r.command === 'string'
            ? r.command
            : null;
    const progress = typeof r.progress === 'number' && Number.isFinite(r.progress) ? r.progress : null;
    const sessionId =
      typeof r.session_id === 'string'
        ? r.session_id
        : typeof r.conversation_id === 'string'
          ? r.conversation_id
          : undefined;
    const sessionLabel =
      typeof r.session_label === 'string'
        ? r.session_label
        : typeof r.agent_label === 'string'
          ? r.agent_label
          : null;
    const startedAt =
      typeof r.started_at === 'string' || typeof r.started_at === 'number'
        ? r.started_at
        : typeof r.created_at === 'string' || typeof r.created_at === 'number'
          ? r.created_at
          : null;

    const normalizedStatus = status.toLowerCase();
    const isRunning =
      normalizedStatus === 'running' ||
      normalizedStatus === 'active' ||
      normalizedStatus === 'working' ||
      normalizedStatus === 'pending' ||
      normalizedStatus === 'queued';

    out.push({
      id,
      title,
      status,
      stage,
      detail,
      progress,
      source: 'cloud',
      kind: typeof r.kind === 'string' ? r.kind : 'cloud',
      sessionId,
      sessionLabel,
      startedAt,
      canStop: isRunning,
      canViewLog: false,
      canRemove: false,
    });
  }
  return out;
}

export async function listActiveTasks(): Promise<LocalTaskItem[]> {
  if (activeTasksForbiddenLatched) {
    return [];
  }
  try {
    const raw = await api.gateway<unknown>('/v1/tasks/active', {
      method: 'GET',
      silent: true,
    });
    return parseActiveTasksResponse(raw);
  } catch (err) {
    if (err instanceof ApiRequestError && (err.status === 403 || err.status === 404)) {
      activeTasksForbiddenLatched = true;
      return [];
    }
    throw err;
  }
}

export async function cancelActiveTask(taskId: string): Promise<{ ok: boolean }> {
  await api.gateway<unknown>(`/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
    method: 'POST',
  });
  return { ok: true };
}

// ─── Coding Remote Control (/v1/me/coding-remote) ───────────────────────────

export const CANONICAL_REMOTE_PLACE_ORDER: readonly RemoteControlPlaceId[] = [
  'web',
  'tg',
  'ios',
  'desktop',
];

export interface CodingRemoteRoute {
  enabled: boolean;
  places: RemoteControlPlaceId[];
}

export interface CodingRemoteTab {
  sessionId: string;
  title: string;
  live: boolean;
  route: CodingRemoteRoute | null;
}

export interface CodingRemoteStatus {
  account: CodingRemoteRoute;
  tabs: CodingRemoteTab[];
  telegramLinked: boolean | null;
  placesAvailable: Record<string, { ok: boolean; reason?: string }> | null;
}

/**
 * Maps a live gateway surface/place name (`panel`, `telegram`, `ios`, `desktop`)
 * into `@imperal/ui-kit/work` `RemoteControlPanel` canonical place id (`web`, `tg`, `ios`, `desktop`).
 */
export function normalizeUiRemotePlace(raw: string): RemoteControlPlaceId | null {
  const s = raw.trim().toLowerCase();
  if (s === 'web' || s === 'panel' || s === 'web-panel') return 'web';
  if (s === 'tg' || s === 'telegram') return 'tg';
  if (s === 'ios' || s === 'iphone' || s === 'ipad' || s === 'mobile' || s === 'android') return 'ios';
  if (s === 'desktop' || s === 'mac' || s === 'macos') return 'desktop';
  return null;
}

/**
 * Maps a UI place id (`web`, `tg`, `ios`, `desktop`) to the exact live gateway `MePatch` place token
 * (`panel`, `telegram`, `ios`, `desktop`).
 */
export function toGatewayRemotePlace(place: string): 'panel' | 'telegram' | 'ios' | 'desktop' | null {
  const ui = normalizeUiRemotePlace(place);
  if (ui === 'web') return 'panel';
  if (ui === 'tg') return 'telegram';
  if (ui === 'ios') return 'ios';
  if (ui === 'desktop') return 'desktop';
  return null;
}

function extractPlacesFromState(state: Record<string, unknown>): RemoteControlPlaceId[] {
  const lists = [state.mirror, state.steer].flatMap((l) => (Array.isArray(l) ? l : []));
  const seen = new Set<RemoteControlPlaceId>();
  for (const item of lists) {
    const mapped = normalizeUiRemotePlace(String(item ?? ''));
    if (mapped) seen.add(mapped);
  }
  return CANONICAL_REMOTE_PLACE_ORDER.filter((p) => seen.has(p));
}

export function parseCodingRemoteRoute(raw: unknown): CodingRemoteRoute {
  const st = asRecord(raw);
  const places = extractPlacesFromState(st);
  return {
    enabled: Boolean(st.enabled) && places.length > 0,
    places,
  };
}

function parsePlacesAvailable(
  raw: unknown
): Record<string, { ok: boolean; reason?: string }> | null {
  if (Array.isArray(raw)) {
    const map: Record<string, { ok: boolean; reason?: string }> = {};
    for (const p of CANONICAL_REMOTE_PLACE_ORDER) {
      map[p] = { ok: false };
    }
    for (const item of raw) {
      const ui = normalizeUiRemotePlace(String(item ?? ''));
      if (ui) map[ui] = { ok: true };
    }
    return map;
  }
  if (raw && typeof raw === 'object') {
    const map: Record<string, { ok: boolean; reason?: string }> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const ui = normalizeUiRemotePlace(k);
      if (!ui) continue;
      if (v && typeof v === 'object') {
        const obj = v as Record<string, unknown>;
        map[ui] = {
          ok: obj.ok === true,
          reason: typeof obj.reason === 'string' ? obj.reason : undefined,
        };
      } else {
        map[ui] = { ok: v === true };
      }
    }
    return Object.keys(map).length > 0 ? map : null;
  }
  return null;
}

export function parseCodingRemoteStatus(raw: unknown): CodingRemoteStatus {
  const d = asRecord(raw);
  const account = parseCodingRemoteRoute(
    d.state ?? { enabled: d.enabled, mirror: d.mirror, steer: d.steer }
  );
  const tabsRaw = Array.isArray(d.tabs) ? d.tabs : [];
  const tabs: CodingRemoteTab[] = [];
  for (const t of tabsRaw) {
    const r = asRecord(t);
    const sessionId = String(r.session_id ?? r.id ?? '').trim();
    if (!sessionId) continue;
    tabs.push({
      sessionId,
      title: String(r.title ?? r.repo ?? r.label ?? sessionId).trim(),
      live: Boolean(r.live ?? r.active ?? r.terminal_online),
      route: r.route ? parseCodingRemoteRoute(r.route) : null,
    });
  }
  return {
    account,
    tabs,
    telegramLinked: typeof d.telegram_linked === 'boolean' ? d.telegram_linked : null,
    placesAvailable: parsePlacesAvailable(d.places_available),
  };
}

/**
 * Builds the STRICT `PUT /v1/me/coding-remote` payload matching Pydantic `MePatch(extra="forbid")`:
 * ONLY `{ enabled, mirror, steer }` plus optional `session_id`.
 */
export function buildCodingRemotePatchBody(
  route: { enabled: boolean; places: readonly string[] },
  sessionId?: string
): {
  enabled: boolean;
  mirror: Array<'panel' | 'telegram' | 'ios' | 'desktop'>;
  steer: Array<'panel' | 'telegram' | 'ios' | 'desktop'>;
  session_id?: string;
} {
  const mapped: Array<'panel' | 'telegram' | 'ios' | 'desktop'> = [];
  if (route.enabled) {
    for (const p of route.places) {
      const gw = toGatewayRemotePlace(p);
      if (gw && !mapped.includes(gw)) {
        mapped.push(gw);
      }
    }
  }
  const enabled = route.enabled && mapped.length > 0;
  const body: {
    enabled: boolean;
    mirror: Array<'panel' | 'telegram' | 'ios' | 'desktop'>;
    steer: Array<'panel' | 'telegram' | 'ios' | 'desktop'>;
    session_id?: string;
  } = {
    enabled,
    mirror: enabled ? mapped : [],
    steer: enabled ? mapped : [],
  };
  if (sessionId && sessionId.trim()) {
    body.session_id = sessionId.trim();
  }
  return body;
}

export function buildRemotePlaceOptions(status: CodingRemoteStatus | null): RemoteControlPlaceOption[] {
  return CANONICAL_REMOTE_PLACE_ORDER.map((id) => {
    const entry = status?.placesAvailable?.[id];
    let available = entry ? entry.ok : true;
    let unavailableReason = entry?.reason;
    if (id === 'tg' && status?.telegramLinked === false) {
      available = false;
      unavailableReason = unavailableReason || 'Telegram not linked';
    }
    return {
      id,
      available,
      unavailableReason,
    };
  });
}

export function buildRemoteNodeItems(
  status: CodingRemoteStatus | null,
  formatSummary: (enabled: boolean, places: readonly string[]) => string
): RemoteControlNodeItem[] {
  if (!status) return [];
  return status.tabs.map((tab) => {
    const effective = tab.route ?? status.account;
    return {
      id: tab.sessionId,
      name: tab.title,
      status: tab.live ? 'online' : 'offline',
      enabled: effective.enabled,
      routeSummary: formatSummary(effective.enabled, effective.places),
    };
  });
}

export async function getCodingRemoteStatus(): Promise<CodingRemoteStatus> {
  const raw = await api.gateway<unknown>('/v1/me/coding-remote', {
    method: 'GET',
    silent: true,
  });
  return parseCodingRemoteStatus(raw);
}

export async function saveCodingRemoteRoute(
  route: { enabled: boolean; places: readonly string[] },
  sessionId?: string
): Promise<CodingRemoteStatus> {
  const body = buildCodingRemotePatchBody(route, sessionId);
  const raw = await api.gateway<unknown>('/v1/me/coding-remote', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseCodingRemoteStatus(raw);
}

export async function turnOffCodingRemoteEverywhere(): Promise<CodingRemoteStatus> {
  const raw = await api.gateway<unknown>('/v1/me/coding-remote/off', {
    method: 'POST',
  });
  return parseCodingRemoteStatus(raw);
}
