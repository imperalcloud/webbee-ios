import { applyBrowserAuthHeader, gatewayFetch } from '../../lib/bridge';
/**
 * Verification Center API client.
 *
 * Talks directly to the Imperal Auth Gateway (`https://auth.imperal.io`) using
 * the user's authenticated gateway session — works identically across Desktop (macOS/Linux/Windows),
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

import { isPersonChat } from '@imperal/ui-kit/work';
import type {
  ActiveSession,
  CloudShareRecord,
  SessionDeviceKey,
  ShareGranteeKind,
  ShareResourceType,
  ShareRight,
  SignInRequest,
  CanonicalAgentState,
  ConfirmationDecideResponse,
  ConfirmationGate,
  DecisionRequestOptions,
  DeviceApproveResponse,
  DeviceDenyResponse,
  GateDecision,
  OrchestraAgentSession,
  OrchestraRoomSummary,
  SessionRevokeResponse,
  VerificationSnapshot,
} from '@imperal/ui-kit/work';
// these are the kit's (one implementation on every surface)
import { normalizeDeviceUserCode } from '@imperal/ui-kit/work';
export { DEFAULT_PANEL_URL, normalizeDeviceUserCode, normalizeDeviceCode, formatDeviceCodeInput } from '@imperal/ui-kit/work';

import { DEFAULT_GATEWAY_URL } from '../../lib/imperalConfig';
import { getCurrentAccessUserId, hasCapability, normalizeResourceAccess } from '../../lib/access';
import type { ResourceAccess, ResourceCapability } from '../../types';

/**
 * ConfirmationGate enriched with Variant B shared-confirmation metadata
 * (`owner_id`, `owner_label`, `access`) returned by `GET /v1/confirmations/active?include_shared=true`
 * and `GET /v1/confirmations/{id}`.
 */
export interface SharedConfirmationGate extends ConfirmationGate {
  owner_id?: string;
  owner_label?: string;
  access?: ResourceAccess | null;
}

export interface ExtendedDecisionRequestOptions extends DecisionRequestOptions {
  /** Required/recommended for shared confirmations (`POST /v1/confirmations/{id}/decide`). */
  ownerId?: string | null;
}

/**
 * Capability gate for approving/deciding a confirmation card (Variant B):
 * - Own confirmations (no shared_in access) are approvable by owner.
 * - Shared confirmations (`access.kind === 'shared_in'`) require `approve` capability
 *   AND are never approvable when high-risk / money-release (`requires_panel_release`, `human_only`, `kind === 'money'`).
 */
export function canApproveConfirmationGate(
  gate: (ConfirmationGate & { owner_id?: string; access?: ResourceAccess | null }) | null | undefined
): boolean {
  if (!gate) return false;
  const access = gate.access;
  if (!access) return true;
  if (access.kind === 'shared_in') {
    if (gate.requires_panel_release || gate.human_only || gate.kind === 'money') {
      return false;
    }
    return hasCapability(access, 'approve');
  }
  return hasCapability(access, 'approve');
}

/** Returns owner_id to include in `POST /v1/confirmations/{id}/decide` for shared confirmations. */
export function resolveConfirmationOwnerId(
  gate: (ConfirmationGate & { owner_id?: string; access?: ResourceAccess | null }) | null | undefined
): string | null {
  if (!gate) return null;
  if (gate.access?.kind === 'shared_in') {
    const id = gate.access.owner_id || gate.owner_id || gate.user_id || '';
    return id.trim() || null;
  }
  if (gate.owner_id && gate.owner_id.trim()) {
    return gate.owner_id.trim();
  }
  return null;
}

export const DEFAULT_VERIFICATION_GATEWAY_URL = DEFAULT_GATEWAY_URL;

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

export function isValidDeviceUserCode(code: string): boolean {
  const normalized = normalizeDeviceUserCode(code);
  const compact = normalized.replace(/-/g, '');
  return compact.length >= 4 && compact.length <= 16 && /^[A-Z0-9-]+$/.test(normalized);
}

function normalizeShareResourceType(raw: unknown): ShareResourceType | null {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (s) {
    case 'conversation':
    case 'chat':
    case 'history':
    case 'thread':
      return 'conversation';
    case 'project':
    case 'chat_project':
    case 'folder':
      return 'project';
    case 'agent':
    case 'session':
    case 'agent_session':
      return 'agent';
    case 'account':
    case 'workspace':
    case 'agency':
      return 'account';
    case 'file':
    case 'attachment':
    case 'document':
      return 'file' as ShareResourceType;
    default:
      return null;
  }
}

function normalizeShareGranteeKind(raw: unknown): ShareGranteeKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return s === 'agent' || s === 'bot' ? 'agent' : 'user';
}

export function normalizeIncomingShareRecord(raw: unknown): CloudShareRecord | null {
  const obj = asRecord(raw);
  const id = asString(obj.id) ?? asString(obj.share_id) ?? asString(obj.grant_id);
  const resourceType = normalizeShareResourceType(obj.resource_type ?? obj.kind);
  const resourceId = asString(obj.resource_id) ?? asString(obj.target_id) ?? '';
  if (!id || !resourceType || !resourceId) return null;
  const granteeId =
    asString(obj.grantee_id) ??
    asString(obj.subject_id) ??
    asString(obj.grantee_email) ??
    asString(obj.email) ??
    '';
  const rightRaw = asString(obj.right) ?? asString(obj.role) ?? asString(obj.permission) ?? 'read';
  const statusRaw = asString(obj.status) ?? (obj.revoked ? 'revoked' : 'active');
  return {
    id,
    resource_type: resourceType,
    resource_id: resourceId,
    resource_label:
      asString(obj.resource_label) ?? asString(obj.resource_title) ?? asString(obj.title) ?? null,
    grantee_kind: normalizeShareGranteeKind(obj.grantee_kind ?? obj.grantee_type ?? obj.subject_type),
    grantee_id: granteeId,
    grantee_label:
      asString(obj.grantee_label) ??
      asString(obj.grantee_email) ??
      asString(obj.email) ??
      (granteeId || null),
    right: rightRaw as ShareRight,
    constraints:
      obj.constraints && typeof obj.constraints === 'object' && !Array.isArray(obj.constraints)
        ? (obj.constraints as Record<string, unknown>)
        : null,
    expires_at: asString(obj.expires_at) ?? null,
    granted_by: asString(obj.granted_by) ?? asString(obj.owner_id) ?? null,
    granted_by_label:
      asString(obj.granted_by_label) ?? asString(obj.owner_email) ?? asString(obj.owner_label) ?? null,
    responsible_user: asString(obj.responsible_user) ?? null,
    direction: asString(obj.direction) ?? 'incoming',
    status: statusRaw,
    created_at: asString(obj.created_at) ?? null,
    updated_at: asString(obj.updated_at) ?? null,
  };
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
  if (val === 'work' || val === 'working' || val === 'executing' || val === 'thinking') {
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

/**
 * Resolve a human-readable agent name matching Webbee Desktop 1:1:
 * prefer gateway `label` / `title` / `name` (skipping generic fallback strings),
 * cleaned of raw session/MCP IDs and XML tags.
 */
export function resolveDesktopAgentName(agent: {
  id?: string;
  label?: string;
  name?: string;
  title?: string;
  task?: string;
  summary?: string;
}): string {
  const isGeneric = (s: string): boolean => {
    const low = s.trim().toLowerCase();
    return (
      !low ||
      low === 'agent' ||
      low === 'агент' ||
      low === 'session' ||
      low === 'сессия' ||
      low === 'webbee' ||
      low === 'untitled' ||
      /^(mcp|agent|marathon|conv|sess|run)[-_][0-9a-z_-]{6,}$/i.test(low)
    );
  };
  const clean = (raw?: string): string => {
    if (!raw) return '';
    return raw
      .replace(/<[^>]*>?/g, ' ')
      .replace(/\b(agent|mcp)[-_][0-9a-z_-]{8,}\b\s*[·:-]?\s*/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .filter((tok) => !/^[0-9a-f]{8,}[:.,;]*$/i.test(tok))
      .slice(0, 10)
      .join(' ')
      .replace(/[\s:;,.\-–—(]+$/, '')
      .trim();
  };

  for (const candidate of [agent.label, agent.title, agent.name]) {
    const cleaned = clean(candidate);
    if (cleaned && !isGeneric(cleaned)) {
      return cleaned;
    }
  }
  for (const fallback of [agent.task, agent.summary, agent.label, agent.title, agent.name]) {
    const cleaned = clean(fallback);
    if (cleaned) return cleaned;
  }
  return agent.id ? agent.id.slice(0, 16) : 'Agent';
}

export function normalizeConfirmationGate(raw: unknown): SharedConfirmationGate | null {
  const obj = asRecord(raw);
  const confirmationId =
    asString(obj.confirmation_id) ?? asString(obj.id);
  if (!confirmationId) return null;

  const requiresPanelRelease = Boolean(obj.requires_panel_release);
  const kind = asString(obj.kind);
  const level = asNumber(obj.level);
  const codeGate = Boolean(obj.code_gate) || kind === 'code_gate';
  const requiresDeviceAssertion =
    Boolean(obj.requires_device_assertion) ||
    codeGate ||
    (typeof level === 'number' && level >= 2) ||
    kind === 'money' ||
    requiresPanelRelease;
  const paramsRaw = obj.params;
  const params =
    paramsRaw && typeof paramsRaw === 'object' && !Array.isArray(paramsRaw)
      ? (paramsRaw as Record<string, unknown>)
      : undefined;

  const accessObj =
    obj.access && typeof obj.access === 'object' && !Array.isArray(obj.access)
      ? (obj.access as Record<string, unknown>)
      : null;
  const ownerId =
    asString(obj.owner_id) ??
    asString(accessObj?.owner_id);
  const ownerLabel =
    asString(obj.owner_label) ??
    asString(accessObj?.owner_label);
  const access = normalizeResourceAccess(accessObj, {
    owner_id: ownerId ?? null,
    owner_label: ownerLabel ?? null,
    share_id: asString(obj.share_id) ?? asString(accessObj?.share_id) ?? null,
    via: asString(accessObj?.via) ?? asString(obj.via) ?? null,
    shared:
      asString(accessObj?.kind)?.toLowerCase() === 'shared_in' ||
      asString(accessObj?.kind)?.toLowerCase() === 'shared' ||
      Boolean(ownerId && accessObj),
  });

  return {
    confirmation_id: confirmationId,
    action_id: asString(obj.action_id),
    action: asString(obj.action) ?? 'action',
    kind,
    level,
    code_gate: codeGate || undefined,
    app_id: asString(obj.app_id),
    params,
    user_id: asString(obj.user_id) ?? ownerId ?? '',
    owner_id: ownerId,
    owner_label: ownerLabel,
    access,
    status: asString(obj.status) ?? 'pending',
    created_at:
      typeof obj.created_at === 'number' || typeof obj.created_at === 'string'
        ? obj.created_at
        : undefined,
    ttl: asNumber(obj.ttl),
    requires_panel_release: requiresPanelRelease,
    requires_device_assertion: requiresDeviceAssertion || undefined,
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

/** the kit's ActiveSession carries device_key since 0.10.0 (owner 12-17: a second Mac must show up in Security) */
export type SessionWithDeviceKey = ActiveSession;

/** a pending device key lives this long on the gateway (PENDING_S in device_keys.py; not returned) */
const PENDING_DEVICE_KEY_S = 600;

/** seconds left of a pending key that asked at createdAt (epoch s/ms or ISO); undefined when unknown */
export function pendingDeviceKeyExpiresIn(createdAt: number | string | undefined, nowMs = Date.now()): number | undefined {
  if (createdAt === undefined) return undefined;
  const ms = typeof createdAt === 'number' ? (createdAt < 1e12 ? createdAt * 1000 : createdAt) : Date.parse(createdAt);
  if (!Number.isFinite(ms)) return undefined;
  return Math.max(0, Math.round(PENDING_DEVICE_KEY_S - (nowMs - ms) / 1000));
}

/** GET /v1/auth/sessions/device-key/pending/{id}: when the waiting key asked (it expires 600 s after). */
export interface PendingDeviceKeyView {
  pending_id: string;
  device_name?: string;
  key_kind?: string;
  created_at?: number | string;
  /** the waiting key itself (SPKI, base64): what an approving device signs (gateway 3675742) */
  public_key?: string;
  expires_in?: number;
}

/** A new computer's sign-in addressed to this account (gateway contract v1.1, the kit's type). Never the code. */
export type { SignInRequest } from '@imperal/ui-kit/work';

export function normalizeSignInRequest(raw: unknown): SignInRequest | null {
  const obj = asRecord(raw);
  const id = asString(obj.request_id);
  if (!id) return null;
  return {
    request_id: id,
    client_kind: asString(obj.client_kind),
    device_name: asString(obj.device_name),
    os_name: asString(obj.os_name),
    os_version: asString(obj.os_version),
    app_version: asString(obj.app_version),
    ip: asString(obj.ip),
    created_at: asString(obj.created_at),
    expires_in: asNumber(obj.expires_in),
  };
}

function normalizeDeviceKey(raw: unknown): SessionDeviceKey | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    has_key: typeof obj.has_key === 'boolean' ? obj.has_key : undefined,
    key_kind: asString(obj.key_kind),
    device_name: asString(obj.device_name),
    pending_id: asString(obj.pending_id) ?? null,
  };
}

export function normalizeActiveSession(raw: unknown): SessionWithDeviceKey | null {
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
    surface: asString(obj.surface) ?? asString(obj.client_kind) ?? asString(obj.client_type),
    platform: asString(obj.platform) ?? asString(obj.os_name) ?? asString(obj.os),
    ip_address: asString(obj.ip_address) ?? asString(obj.ip),
    user_agent: asString(obj.user_agent),
    created_at:
      typeof obj.created_at === 'number' || typeof obj.created_at === 'string'
        ? obj.created_at
        : typeof obj.started_at === 'number' || typeof obj.started_at === 'string'
          ? obj.started_at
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
    device_key: normalizeDeviceKey(obj.device_key),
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

export type LiveAgentCategory = 'mcp' | 'terminal' | 'desktop' | 'cloud' | 'shared';

export interface LiveAgentSession extends OrchestraAgentSession {
  category?: LiveAgentCategory;
  label?: string;
  device?: string;
  location_label?: string;
  locality?: string;
  is_local_device?: boolean;
  owner_label?: string;
  access?: string;
  /** Canonical Coworking & Sharing v2 structured server access object. */
  resource_access?: ResourceAccess | null;
  access_kind?: string;
  access_right?: string;
  access_role?: string;
  access_via?: string;
  access_capabilities?: ResourceCapability[];
  share_id?: string;
  shared?: boolean;
  session_kind?: string;
  limits?: string;
  status?: string;
  activity_state?: string;
  busy?: boolean;
  current_action?: string;
  tandem?: string;
  can_poke?: boolean;
  can_reply?: boolean;
  conversation_id?: string;
  summary?: string;
  project_id?: string;
  owner_id?: string;
  step?: string;
  question?: string;
  options?: string[];
  pending_consent?: Record<string, unknown> | null;
  usage?: {
    turns?: number;
    tokens?: number;
    credits?: number;
    cost_usd?: number;
  };
}

export interface AgentPokeResponse {
  ok: boolean;
  session_id: string;
  status?: string;
  attach_hint?: string;
}

const EXPLICIT_AGENT_ID_RE = /^(coding|marathon|mcp|agent|orchestra|subagent)[-_]/i;
const REGULAR_CHAT_ID_RE = /^(conv|chat)[-_]/i;
const EXPLICIT_AGENT_KINDS = new Set([
  'mcp',
  'terminal',
  'cli',
  'agent',
  'marathon',
  'coding',
  'orchestra',
  'external-agent',
  'subagent',
]);
const EXPLICIT_AGENT_SURFACES = new Set([
  'terminal',
  'cli',
  'mcp',
  'webbee-code',
  'webbee_code',
  'agent',
  'external-agent',
]);

/**
 * True iff a live-sessions row represents a session genuinely shared from another user
 * (never true for the current user's own `access: { kind: "own", right: "owner" }` sessions).
 */
export function isSharedLiveAgent(
  session: Partial<LiveAgentSession> | null | undefined
): boolean {
  if (!session) return false;
  const kind = (
    session.resource_access?.kind ||
    session.access_kind ||
    ''
  )
    .trim()
    .toLowerCase();
  if (kind === 'shared_in' || kind === 'shared') return true;
  if (kind === 'own' || kind === 'shared_out') return false;
  if (session.shared === true || session.category === 'shared') return true;
  if ((session.share_id || '').trim().length > 0) return true;
  const right = (
    session.resource_access?.right ||
    session.access_right ||
    ''
  )
    .trim()
    .toLowerCase();
  if (right && right !== 'owner') {
    return Boolean((session.owner_id || session.owner_label || '').trim());
  }
  return false;
}

/**
 * True when a live-sessions row is a regular 1-on-1 personal Webbee chat
 * (created from iOS, Desktop, Web Panel, Telegram, Android — accessible identically on all surfaces)
 * rather than a standalone coding/terminal/MCP/marathon/tandem/shared agent.
 *
 * Parity with `webbee-code-desktop` v0.2.33 (`isPersonalWebbeeChat`):
 * - Honors structured `access.kind` / `access.right` so `{ kind: 'own', right: 'owner' }`
 *   NEVER turns a regular chat into a Cloud Agent.
 * - Regular `conv_*` chats stay regular chats across all surfaces (including project chats).
 * - Real agents (`coding-*`, `marathon-*`, `mcp-*`, `agent-*`, tandem, shared agents) stay agents.
 */
export function isPersonalWebbeeChat(
  session: Partial<LiveAgentSession> | null | undefined
): boolean {
  if (!session) return false;
  if (Boolean((session.tandem || '').trim())) return false;

  const id = (session.id || '').trim();
  const kind = (session.session_kind || session.mode || '').trim().toLowerCase();
  const surface = (session.surface || '').trim().toLowerCase();

  if (EXPLICIT_AGENT_ID_RE.test(id)) return false;
  if (EXPLICIT_AGENT_KINDS.has(kind)) return false;
  if (EXPLICIT_AGENT_SURFACES.has(surface)) return false;
  if (session.category === 'mcp' || session.category === 'terminal') return false;

  // Canonical regular chat conversation ID (`conv_*` / `chat_*`) or explicit chat kind
  // is ALWAYS a regular chat across every surface (never a Cloud Agent).
  if (REGULAR_CHAT_ID_RE.test(id) || kind === 'chat' || kind === 'conversation') {
    return true;
  }

  if (isSharedLiveAgent(session)) return false;

  // Desktop coding agents keep category='desktop' -> stay agents.
  if (session.category === 'desktop') return false;

  return isPersonChat(session as Parameters<typeof isPersonChat>[0]);
}

/**
 * Canonical SSoT predicate for whether a `GET /v1/agents/live-sessions` row is a real agent
 * (eligible for the Agents list, Remote Agent Bar, instruction/steer mode, and Live Activity).
 */
export function isRealLiveAgent(
  session: Partial<LiveAgentSession> | null | undefined
): boolean {
  if (!session) return false;
  return !isPersonalWebbeeChat(session);
}

function normalizeAgentCategory(
  rawCategory: unknown,
  surface: string | undefined,
  kind: string | undefined,
  id: string,
  shared: unknown
): LiveAgentCategory {
  const c = String(rawCategory ?? '').toLowerCase().trim();
  if (c === 'mcp' || c === 'terminal' || c === 'desktop' || c === 'cloud' || c === 'shared') {
    return c;
  }
  if (shared === true) return 'shared';
  const s = (surface || kind || '').toLowerCase();
  if (s.includes('mcp') || id.startsWith('mcp-')) return 'mcp';
  if (s.includes('terminal') || s.includes('cli') || s.includes('ssh')) return 'terminal';
  if (s.includes('desktop') || s.includes('mac') || s.includes('win')) return 'desktop';
  return 'cloud';
}

function summarizeMetaField(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (Array.isArray(v)) {
    const items = v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    return items.length > 0 ? items.join(', ') : undefined;
  }
  if (v && typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    const named =
      asString(obj.device_name) ??
      asString(obj.label) ??
      asString(obj.name) ??
      asString(obj.client_name) ??
      asString(obj.title) ??
      asString(obj.hostname) ??
      asString(obj.host) ??
      asString(obj.repo) ??
      asString(obj.workspace) ??
      asString(obj.path) ??
      asString(obj.mode) ??
      asString(obj.scope) ??
      asString(obj.platform) ??
      asString(obj.kind);
    if (named) return named;
  }
  return undefined;
}

function summarizeTandemField(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (Array.isArray(v)) {
    const names = v
      .map((item) => (typeof item === 'string' ? item.trim() : summarizeMetaField(item)))
      .filter((s): s is string => Boolean(s));
    return names.length > 0 ? names.join(', ') : undefined;
  }
  if (v && typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    const parts: string[] = [];
    const room = asString(obj.room_name) ?? asString(obj.room) ?? asString(obj.name);
    if (room) parts.push(room);
    if (Array.isArray(obj.rooms) && obj.rooms.length > 0) {
      const roomNames = obj.rooms
        .map((r) => (typeof r === 'string' ? r.trim() : summarizeMetaField(r)))
        .filter((s): s is string => Boolean(s));
      if (roomNames.length > 0) parts.push(roomNames.slice(0, 2).join(', '));
    }
    if (Array.isArray(obj.peers) && obj.peers.length > 0) {
      parts.push(`${obj.peers.length} peers`);
    } else if (typeof obj.peer_count === 'number' && obj.peer_count > 0) {
      parts.push(`${obj.peer_count} peers`);
    }
    const role = asString(obj.role);
    if (role) parts.push(role);
    if (parts.length > 0) return parts.join(' · ');
    return summarizeMetaField(obj);
  }
  return undefined;
}

export function normalizeLiveSessionsPayload(payload: unknown): LiveAgentSession[] {
  const root = asRecord(payload);
  // the list under any of the names the gateway uses (owner 12-13: AI agents were sent and not read)
  const named = ['sessions', 'items', 'rows', 'live_sessions', 'live', 'agents', 'data'].map((k) => root[k]);
  const rawList: unknown[] = Array.isArray(payload)
    ? payload
    : ((named.find((v) => Array.isArray(v)) as unknown[] | undefined) ??
      (Object.values(root).find(
        (v) => Array.isArray(v) && v.some((x) => x && typeof x === 'object' && ('session_id' in x || 'id' in x))
      ) as unknown[] | undefined) ??
      []);

  const out: LiveAgentSession[] = [];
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
    // epoch seconds, epoch ms or an ISO date (the gateway gives MCP sessions' moved_at as ISO, 12-13)
    const when = (v: unknown): number | undefined => {
      const n = asNumber(v);
      if (n !== undefined) return n > 1e12 ? Math.floor(n / 1000) : n;
      if (typeof v === 'string' && v.trim()) {
        const t = Date.parse(v);
        if (Number.isFinite(t)) return Math.floor(t / 1000);
      }
      return undefined;
    };
    const updatedAt = when(obj.moved_at) ?? when(obj.updated_at) ?? when(obj.last_activity_at);
    const kind = asString(obj.kind);
    const surface = asString(obj.surface) ?? (kind === 'mcp' ? 'mcp' : undefined);
    const actingAs = asString(obj.acting_as)?.toLowerCase();
    const isMemberActing = actingAs === 'member';
    const category = normalizeAgentCategory(
      isMemberActing ? 'shared' : obj.category,
      surface,
      kind,
      id,
      isMemberActing ? true : obj.shared
    );
    const summary = asString(obj.summary);
    const statusStr = asString(obj.status);
    const activityStateStr = asString(obj.activity_state);
    const busy = typeof obj.busy === 'boolean' ? obj.busy : undefined;
    const currentAction = asString(obj.current_action) ?? asString(obj.action);

    const projectObj =
      obj.project && typeof obj.project === 'object' && !Array.isArray(obj.project)
        ? (obj.project as Record<string, unknown>)
        : null;
    const projectId =
      asString(obj.project_id) ??
      (projectObj ? asString(projectObj.id) ?? asString(projectObj.project_id) : undefined);
    const accessObj =
      obj.access && typeof obj.access === 'object' && !Array.isArray(obj.access)
        ? (obj.access as Record<string, unknown>)
        : null;
    const rawAccessKind =
      asString(accessObj?.kind) ??
      asString(obj.access_kind) ??
      (isMemberActing ? 'shared_in' : undefined);
    const rawAccessRight =
      asString(accessObj?.right) ?? asString(accessObj?.role) ?? asString(obj.access_right);
    const shareId = asString(obj.share_id) ?? asString(accessObj?.share_id);
    const ownerId =
      asString(obj.owner_id) ??
      asString(obj.owner_user_id) ??
      asString(accessObj?.owner_id) ??
      asString(obj.shared_by);
    const ownerLabel =
      asString(obj.owner_label) ??
      asString(obj.owner_email) ??
      asString(accessObj?.owner_label) ??
      asString(obj.shared_by_label);
    const currentUid = getCurrentAccessUserId();
    const isSameOwner = Boolean(currentUid && ownerId && ownerId.trim() === currentUid);
    const resourceAccess = normalizeResourceAccess(
      accessObj,
      {
        owner_id: ownerId ?? null,
        owner_label: ownerLabel ?? null,
        my_right: rawAccessRight ?? null,
        my_role: asString(accessObj?.role) ?? asString(obj.my_role) ?? rawAccessRight ?? null,
        share_id: shareId ?? null,
        via: asString(accessObj?.via) ?? asString(obj.via) ?? null,
        shared:
          typeof obj.shared === 'boolean'
            ? obj.shared
            : !isSameOwner &&
              (isMemberActing ||
                rawAccessKind?.toLowerCase() === 'shared_in' ||
                rawAccessKind?.toLowerCase() === 'shared' ||
                Boolean(shareId)),
        direction:
          rawAccessKind?.toLowerCase() === 'shared_out'
            ? 'outgoing'
            : !isSameOwner &&
                (isMemberActing ||
                  rawAccessKind?.toLowerCase() === 'shared_in' ||
                  rawAccessKind?.toLowerCase() === 'shared')
              ? 'incoming'
              : null,
      },
      currentUid
    );
    const accessKind = resourceAccess?.kind ?? rawAccessKind;
    const accessRight = resourceAccess?.right ?? rawAccessRight;
    const accessRole = resourceAccess?.role ?? asString(accessObj?.role);
    const accessVia = resourceAccess?.via ?? asString(accessObj?.via);
    const accessCapabilities = resourceAccess?.capabilities;
    const sharedFlag =
      typeof obj.shared === 'boolean'
        ? obj.shared
        : !isSameOwner &&
          (isMemberActing ||
            accessKind === 'shared_in' ||
            rawAccessKind?.toLowerCase() === 'shared' ||
            Boolean(shareId));
    const pendingConsent =
      obj.pending_consent &&
      typeof obj.pending_consent === 'object' &&
      !Array.isArray(obj.pending_consent)
        ? (obj.pending_consent as Record<string, unknown>)
        : null;
    const rawOptions = Array.isArray(obj.options)
      ? obj.options
      : Array.isArray(pendingConsent?.options)
        ? (pendingConsent.options as unknown[])
        : Array.isArray(pendingConsent?.choices)
          ? (pendingConsent.choices as unknown[])
          : [];
    const options = rawOptions
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          return asString(rec.label) ?? asString(rec.title) ?? asString(rec.value) ?? '';
        }
        return '';
      })
      .filter((s) => s.length > 0);
    const question =
      asString(obj.question) ??
      (pendingConsent ? asString(pendingConsent.question) ?? asString(pendingConsent.summary) : undefined);
    const needStr = asString(obj.need);

    // Honest activity state matching Desktop 1:1:
    // Generic workflow `status: "running"` / `"open"` / `"active"` means the session is open, NOT actively working!
    // Show 'work' ONLY when busy===true, activity_state is working, or state explicitly says work/working.
    // Show 'wait' when waiting for user answer/confirmation (need, question, pending_consent, wait/needs_user).
    // Otherwise 'idle' (session is standing idle / простаивает).
    const rawStateLower = (asString(obj.state) ?? '').toLowerCase();
    const rawStatusLower = (statusStr ?? '').toLowerCase();
    const rawActivityLower = (activityStateStr ?? '').toLowerCase();
    const isFailed =
      rawStateLower === 'fail' ||
      rawStateLower === 'failed' ||
      rawStateLower === 'error' ||
      rawStateLower === 'crashed' ||
      rawStatusLower === 'fail' ||
      rawStatusLower === 'failed' ||
      rawStatusLower === 'error' ||
      rawStatusLower === 'crashed' ||
      rawActivityLower === 'fail' ||
      rawActivityLower === 'failed' ||
      rawActivityLower === 'error';
    const isWaiting =
      !isFailed &&
      (rawStateLower === 'wait' ||
        rawStateLower === 'waiting' ||
        rawStateLower === 'blocked' ||
        rawStateLower === 'needs_user' ||
        rawStatusLower === 'wait' ||
        rawStatusLower === 'waiting' ||
        rawStatusLower === 'blocked' ||
        rawStatusLower === 'needs_user' ||
        rawActivityLower === 'wait' ||
        rawActivityLower === 'waiting' ||
        rawActivityLower === 'blocked' ||
        rawActivityLower === 'needs_user' ||
        obj.needs_user === true ||
        Boolean(pendingConsent) ||
        Boolean(needStr) ||
        Boolean(question));
    const isActivelyWorking =
      !isFailed &&
      !isWaiting &&
      (busy === true ||
        rawActivityLower === 'work' ||
        rawActivityLower === 'working' ||
        rawActivityLower === 'executing' ||
        rawActivityLower === 'thinking' ||
        (busy !== false &&
          (rawStateLower === 'work' ||
            rawStateLower === 'working' ||
            rawStateLower === 'executing' ||
            rawStateLower === 'thinking')));
    const effectiveState: CanonicalAgentState = isFailed
      ? 'fail'
      : isWaiting
        ? 'wait'
        : isActivelyWorking
          ? 'work'
          : 'idle';

    const usageObj =
      obj.usage && typeof obj.usage === 'object' && !Array.isArray(obj.usage)
        ? (obj.usage as Record<string, unknown>)
        : null;
    const usage = usageObj
      ? {
          turns: asNumber(usageObj.turns),
          tokens: asNumber(usageObj.tokens) ?? asNumber(usageObj.total_tokens),
          credits: asNumber(usageObj.credits),
          cost_usd: asNumber(usageObj.cost_usd),
        }
      : undefined;

    const labelStr = asString(obj.label);
    const titleStr = asString(obj.title) ?? labelStr ?? asString(obj.about);
    const rawNameStr = asString(obj.name) ?? asString(obj.agent_name);
    const preferredName = labelStr ?? titleStr ?? rawNameStr;

    out.push({
      id,
      label: labelStr,
      name: preferredName,
      title: titleStr,
      surface,
      state: effectiveState,
      task:
        currentAction ??
        asString(obj.task) ??
        summary ??
        asString(obj.last_request),
      project: summarizeMetaField(obj.project) ?? asString(obj.workspace) ?? asString(obj.repo),
      project_id: projectId,
      owner_id: ownerId,
      owner_label: ownerLabel,
      roomName: asString(obj.room_name) ?? asString(obj.roomName),
      done,
      all,
      progress:
        asNumber(obj.progress) ??
        (done !== undefined && all && all > 0 ? Math.round((done / all) * 100) : undefined),
      need: needStr,
      needs: asNumber(obj.needs),
      error: asString(obj.error),
      moved_at: updatedAt,
      updatedAt,
      online: typeof obj.online === 'boolean' ? obj.online : true,
      mode: asString(obj.mode) ?? asString(obj.role) ?? kind,
      source: 'live-sessions',
      category,
      device: summarizeMetaField(obj.device) ?? asString(obj.device_name),
      location_label: asString(obj.location_label),
      locality: asString(obj.locality),
      is_local_device: typeof obj.is_local_device === 'boolean' ? obj.is_local_device : undefined,
      access: summarizeMetaField(obj.access),
      resource_access: resourceAccess,
      access_kind: accessKind,
      access_right: accessRight,
      access_role: accessRole,
      access_via: accessVia,
      access_capabilities: accessCapabilities,
      share_id: shareId,
      shared: sharedFlag,
      session_kind: kind,
      limits: summarizeMetaField(obj.limits),
      status: statusStr,
      activity_state: activityStateStr,
      busy,
      current_action: currentAction,
      step: asString(obj.step) ?? currentAction,
      question,
      options: options.length > 0 ? options : undefined,
      pending_consent: pendingConsent,
      usage,
      tandem: summarizeTandemField(obj.tandem),
      can_poke: typeof obj.can_poke === 'boolean' ? obj.can_poke : undefined,
      can_reply: typeof obj.can_reply === 'boolean' ? obj.can_reply : undefined,
      conversation_id: asString(obj.conversation_id),
      summary,
    });
  }
  return out;
}

export function mergeAgentSessions(
  baseAgents: OrchestraAgentSession[],
  liveAgents: LiveAgentSession[]
): LiveAgentSession[] {
  const byId = new Map<string, LiveAgentSession>();

  for (const agent of baseAgents) {
    const existing = agent as LiveAgentSession;
    byId.set(agent.id, {
      ...existing,
      category:
        existing.category ??
        normalizeAgentCategory(undefined, existing.surface, existing.mode, existing.id, false),
      source: agent.source ?? "rooms",
    });
  }

  for (const live of liveAgents) {
    const existing = byId.get(live.id);
    if (!existing) {
      byId.set(live.id, { ...live, source: "live-sessions" });
      continue;
    }

    const mergedUpdatedAt = Math.max(existing.updatedAt ?? 0, live.updatedAt ?? 0) || undefined;
    // The live-sessions row is the fresher real-time truth:
    // - if live explicitly reports busy===false or activity_state==='idle', it is idle (unless it waits on user)
    // - otherwise live's state takes precedence over stale room records
    const liveHasExplicitActivity =
      typeof live.busy === 'boolean' || Boolean(live.activity_state);
    const mergedState: CanonicalAgentState = liveHasExplicitActivity
      ? live.state === 'idle' && existing.state === 'wait' && Boolean(existing.need)
        ? 'wait'
        : live.state
      : live.state !== 'idle'
        ? live.state
        : existing.state;

    byId.set(live.id, {
      ...existing,
      label: live.label ?? existing.label,
      name: live.label ?? live.title ?? existing.name ?? live.name,
      title: live.title ?? live.label ?? existing.title,
      surface: existing.surface ?? live.surface,
      state: mergedState,
      task: live.summary ?? existing.task ?? live.task,
      project: existing.project ?? live.project,
      roomName: existing.roomName ?? live.roomName,
      done: existing.done ?? live.done,
      all: existing.all ?? live.all,
      progress: existing.progress ?? live.progress,
      need: live.need ?? existing.need,
      needs: existing.needs ?? live.needs,
      error: live.error ?? existing.error,
      moved_at: mergedUpdatedAt,
      updatedAt: mergedUpdatedAt,
      online: live.online ?? existing.online,
      mode: existing.mode ?? live.mode,
      category: live.category ?? existing.category,
      device: live.device ?? existing.device,
      location_label: live.location_label ?? existing.location_label,
      locality: live.locality ?? existing.locality,
      is_local_device: live.is_local_device ?? existing.is_local_device,
      project_id: live.project_id ?? existing.project_id,
      owner_id: live.owner_id ?? existing.owner_id,
      owner_label: live.owner_label ?? existing.owner_label,
      access: live.access ?? existing.access,
      resource_access: live.resource_access ?? existing.resource_access,
      access_kind: live.access_kind ?? existing.access_kind,
      access_right: live.access_right ?? existing.access_right,
      access_role: live.access_role ?? existing.access_role,
      access_via: live.access_via ?? existing.access_via,
      access_capabilities: live.access_capabilities ?? existing.access_capabilities,
      share_id: live.share_id ?? existing.share_id,
      shared: live.shared ?? existing.shared,
      session_kind: live.session_kind ?? existing.session_kind,
      limits: live.limits ?? existing.limits,
      status: live.status ?? existing.status,
      activity_state: live.activity_state ?? existing.activity_state,
      busy: live.busy ?? existing.busy,
      current_action: live.current_action ?? existing.current_action,
      tandem: live.tandem ?? existing.tandem,
      can_poke: live.can_poke ?? existing.can_poke,
      can_reply: live.can_reply ?? existing.can_reply,
      conversation_id: live.conversation_id ?? existing.conversation_id,
      summary: live.summary ?? existing.summary,
      step: live.step ?? existing.step,
      question: live.question ?? existing.question,
      options: live.options ?? existing.options,
      pending_consent: live.pending_consent ?? existing.pending_consent,
      usage: live.usage ?? existing.usage,
      source: 'merged',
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

export interface RevokeAllSessionsResult {
  ok: boolean;
  sessions_revoked?: number;
  api_keys_revoked?: number;
  oauth_tokens_revoked?: number;
  connectors_disconnected?: number;
  device_keys_revoked?: number;
}

export class VerificationApiClient {
  private readonly baseUrl: string;
  private readonly accessToken: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: VerificationClientOptions);
  constructor(baseUrl: string, accessToken?: string, fetchImpl?: FetchLike);
  constructor(
    optionsOrBaseUrl: VerificationClientOptions | string,
    _accessTokenArg?: string,
    fetchImplArg?: FetchLike
  ) {
    if (typeof optionsOrBaseUrl === 'string') {
      this.baseUrl = (optionsOrBaseUrl || DEFAULT_VERIFICATION_GATEWAY_URL).replace(/\/+$/, '');
      this.accessToken = _accessTokenArg ?? '';
      this.fetchImpl = fetchImplArg ?? gatewayFetch;
    } else {
      this.baseUrl = (optionsOrBaseUrl.baseUrl || optionsOrBaseUrl.gatewayUrl || DEFAULT_VERIFICATION_GATEWAY_URL).replace(/\/+$/, '');
      this.accessToken = optionsOrBaseUrl.accessToken ?? optionsOrBaseUrl.token ?? '';
      this.fetchImpl = optionsOrBaseUrl.fetchImpl ?? gatewayFetch;
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    applyBrowserAuthHeader(headers, this.accessToken);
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
        // the gateway sends detail as text or as an object {error|code, message} (spec 5.4: the reason in words)
        const inner = body.detail && typeof body.detail === 'object' ? asRecord(body.detail) : null;
        const d = inner ? inner.message ?? inner.detail ?? inner.error : body.detail ?? body.message ?? body.error;
        if (typeof d === 'string' && d.trim()) {
          detail = d.trim();
        }
        const c = (inner ? inner.code ?? inner.error : undefined) ?? body.code ?? body.error;
        if (typeof c === 'string' && c.trim()) {
          code = c.trim();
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
  async listActiveConfirmations(options?: {
    includeShared?: boolean;
    ownerId?: string | null;
  }): Promise<SharedConfirmationGate[]> {
    const includeShared = options?.includeShared ?? true;
    const params = new URLSearchParams();
    if (includeShared) {
      params.set('include_shared', 'true');
    }
    const cleanOwner = options?.ownerId?.trim();
    if (cleanOwner) {
      params.set('owner_id', cleanOwner);
    }
    const qs = params.toString();
    const raw = await this.request<unknown>(
      `/v1/confirmations/active${qs ? `?${qs}` : ''}`,
      { method: 'GET' }
    );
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
      .filter((item): item is SharedConfirmationGate => item !== null);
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
   * Decision v1: POST /v1/confirmations/{confirmation_id}/decide
   *
   * Canonical contract:
   * - Idempotency/binding key uses ONLY confirmation_id + action_id/decision (strictly NO `step`).
   * - Supports `approve`, `reject`, and `answer` (with optional `answer` text and `device_assertion`).
   * - Soft fallback to legacy `/v1/confirmations/{id}/{confirm|reject}` when gateway returns 404/405.
   * - Preserves 409 `already_resolved` and 403 `panel_release_required` semantics cleanly.
   */
  async decideConfirmation(
    confirmationId: string,
    decision: GateDecision,
    options?: ExtendedDecisionRequestOptions
  ): Promise<ConfirmationDecideResponse & { owner_id?: string; decided_by?: string }> {
    const id = confirmationId.trim();
    const canonicalDecision: 'approve' | 'reject' | 'answer' =
      decision === 'answer'
        ? 'answer'
        : decision === 'approve' || decision === 'confirm' || decision === 'accept'
          ? 'approve'
          : 'reject';

    const payload: Record<string, unknown> = {
      decision: canonicalDecision,
    };
    if (options?.actionId?.trim()) {
      payload.action_id = options.actionId.trim();
    }
    if (options?.ownerId?.trim()) {
      payload.owner_id = options.ownerId.trim();
    }
    if (options?.answer?.trim()) {
      payload.text = options.answer.trim();
    }
    if (options?.deviceAssertion?.trim()) {
      payload.device_assertion = options.deviceAssertion.trim();
      if (options.deviceNonce) payload.device_nonce = options.deviceNonce;
      if (typeof options.deviceTs === 'number') payload.device_ts = options.deviceTs;
      if (options.deviceKeyKind) payload.device_key_kind = options.deviceKeyKind;
    }

    let raw: unknown;
    try {
      raw = await this.request<unknown>(
        `/v1/confirmations/${encodeURIComponent(id)}/decide`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
    } catch (err) {
      if (
        err instanceof VerificationApiError &&
        (err.status === 404 || err.status === 405) &&
        canonicalDecision !== 'answer'
      ) {
        const legacyActionPath = canonicalDecision === 'approve' ? 'confirm' : 'reject';
        raw = await this.request<unknown>(
          `/v1/confirmations/${encodeURIComponent(id)}/${legacyActionPath}`,
          {
            method: 'POST',
            body: JSON.stringify({}),
          }
        );
      } else {
        throw err;
      }
    }

    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      confirmation_id: asString(obj.confirmation_id) ?? id,
      status:
        asString(obj.status) ??
        (canonicalDecision === 'approve'
          ? 'confirmed'
          : canonicalDecision === 'answer'
            ? 'answered'
            : 'cancelled'),
      decision: canonicalDecision,
      released_via: asString(obj.released_via),
      released_at:
        typeof obj.released_at === 'number' || typeof obj.released_at === 'string'
          ? obj.released_at
          : undefined,
      owner_id: asString(obj.owner_id),
      decided_by: asString(obj.decided_by),
    };
  }

  /** POST /v1/auth/cli/device/approve; with requestId the gateway takes the code only for THAT sign-in request
   *  (409 code_for_another_request otherwise, gateway 8c6e5e5) */
  async approveDeviceCode(rawUserCode: string, requestId?: string): Promise<DeviceApproveResponse> {
    const userCode = normalizeDeviceUserCode(rawUserCode);
    if (!isValidDeviceUserCode(userCode)) {
      throw new VerificationApiError(422, 'Invalid device code format', 'invalid_user_code');
    }

    const raw = await this.request<unknown>('/v1/auth/cli/device/approve', {
      method: 'POST',
      body: JSON.stringify(requestId ? { user_code: userCode, request_id: requestId } : { user_code: userCode }),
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
  async listSessions(): Promise<SessionWithDeviceKey[]> {
    const raw = await this.request<unknown>('/v1/auth/sessions', { method: 'GET' });
    const root = asRecord(raw);
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(root.sessions)
        ? root.sessions
        : Array.isArray(root.items)
          ? root.items
          : [];
    const sessions = list
      .map(normalizeActiveSession)
      .filter((item): item is SessionWithDeviceKey => item !== null)
      .sort((a, b) => Number(b.is_current) - Number(a.is_current));
    // a waiting key's expiry is only in its own view: read it, so the card can say how long is left
    return Promise.all(
      sessions.map(async (s) => {
        const pendingId = s.device_key?.pending_id;
        if (!pendingId) return s;
        const view = await this.getPendingDeviceKey(pendingId).catch(() => null);
        const expiresIn = pendingDeviceKeyExpiresIn(view?.created_at);
        return expiresIn === undefined ? s : { ...s, device_key: { ...s.device_key, expires_in: expiresIn } };
      })
    );
  }

  /** GET /v1/auth/sessions/device-key/pending/{pending_id}: the waiting key's own view (when it asked). */
  async getPendingDeviceKey(pendingId: string): Promise<PendingDeviceKeyView | null> {
    const id = pendingId.trim();
    if (!id) return null;
    const raw = asRecord(await this.request<unknown>(`/v1/auth/sessions/device-key/pending/${encodeURIComponent(id)}`, { method: 'GET' }));
    const created = raw.created_at;
    return {
      pending_id: asString(raw.pending_id) ?? id,
      device_name: asString(raw.device_name),
      key_kind: asString(raw.key_kind),
      created_at: typeof created === 'number' || typeof created === 'string' ? created : undefined,
      public_key: asString(raw.public_key),
      expires_in: asNumber(raw.expires_in),
    };
  }

  /** POST /v1/auth/sessions/device-key/pending/{id}/approve: this device's signature over the waiting key. */
  async approvePendingDeviceKey(
    pendingId: string,
    signed: { device_assertion: string; nonce: string; ts: number }
  ): Promise<void> {
    await this.request<unknown>(`/v1/auth/sessions/device-key/pending/${encodeURIComponent(pendingId.trim())}/approve`, {
      method: 'POST',
      body: JSON.stringify({ device_assertion: signed.device_assertion, device_nonce: signed.nonce, device_ts: signed.ts }),
    });
  }

  /** POST /v1/auth/sessions/device-key/pending/{id}/deny: any sign-in of the account may refuse a waiting key. */
  async denyPendingDeviceKey(pendingId: string): Promise<void> {
    await this.request<unknown>(`/v1/auth/sessions/device-key/pending/${encodeURIComponent(pendingId.trim())}/deny`, {
      method: 'POST',
    });
  }

  /** GET /v1/auth/cli/device/requests: new computers' sign-ins addressed to this account, still open. */
  async listSignInRequests(): Promise<SignInRequest[]> {
    const raw = asRecord(await this.request<unknown>('/v1/auth/cli/device/requests', { method: 'GET' }));
    const list = Array.isArray(raw.requests) ? raw.requests : [];
    return list.map(normalizeSignInRequest).filter((r): r is SignInRequest => r !== null);
  }

  /** POST /v1/auth/cli/device/requests/{id}/approve: canonical approval for an incoming sign-in request (gateway aab2116). */
  async approveSignInRequest(requestId: string, rawUserCode?: string): Promise<DeviceApproveResponse> {
    const id = requestId.trim();
    if (!id) {
      throw new VerificationApiError(422, 'Missing request id', 'invalid_request_id');
    }
    const cleanCode = rawUserCode?.trim() ? normalizeDeviceUserCode(rawUserCode) : '';
    if (cleanCode && !isValidDeviceUserCode(cleanCode)) {
      throw new VerificationApiError(422, 'Invalid device code format', 'invalid_user_code');
    }
    try {
      const raw = await this.request<unknown>(
        `/v1/auth/cli/device/requests/${encodeURIComponent(id)}/approve`,
        {
          method: 'POST',
          body: JSON.stringify(cleanCode ? { user_code: cleanCode } : {}),
        }
      );
      const obj = asRecord(raw);
      return {
        ok: obj.ok !== false,
        status: asString(obj.status) ?? 'approved',
        user_code: asString(obj.user_code) ?? cleanCode,
        message: asString(obj.message),
        client_name: asString(obj.client_name) ?? asString(obj.device_name),
      };
    } catch (err) {
      if (
        cleanCode &&
        err instanceof VerificationApiError &&
        (err.status === 404 || err.status === 405)
      ) {
        return this.approveDeviceCode(cleanCode, id);
      }
      throw err;
    }
  }

  /** POST /v1/auth/cli/device/requests/{id}/deny: refuse a sign-in without its code. */
  async denySignInRequest(requestId: string): Promise<void> {
    await this.request<unknown>(`/v1/auth/cli/device/requests/${encodeURIComponent(requestId.trim())}/deny`, {
      method: 'POST',
    });
  }

  /** GET /v1/shares?direction=incoming: pending incoming share invitations for Security Center. */
  async listIncomingPendingShares(): Promise<CloudShareRecord[]> {
    try {
      const raw = asRecord(
        await this.request<unknown>('/v1/shares?direction=incoming', { method: 'GET' })
      );
      const rawList = Array.isArray(raw.shares)
        ? raw.shares
        : Array.isArray(raw.items)
          ? raw.items
          : [];
      const out: CloudShareRecord[] = [];
      for (const item of rawList) {
        const norm = normalizeIncomingShareRecord(item);
        if (norm && norm.status === 'pending') {
          out.push({ ...norm, direction: 'incoming' });
        }
      }
      return out;
    } catch (err) {
      if (
        err instanceof VerificationApiError &&
        (err.status === 404 || err.status === 405 || err.status === 501)
      ) {
        return [];
      }
      return [];
    }
  }

  /** POST /v1/shares/{id}/accept | /decline: recipient's answer to a pending share invitation. */
  async answerIncomingShare(
    shareId: string,
    answer: 'accept' | 'decline'
  ): Promise<{ ok: boolean; share: CloudShareRecord | null; error?: string | null }> {
    try {
      const body = await this.request<unknown>(
        `/v1/shares/${encodeURIComponent(shareId.trim())}/${answer}`,
        { method: 'POST' }
      );
      const obj = asRecord(body);
      const rawShare = 'share' in obj ? obj.share : body;
      return { ok: true, share: normalizeIncomingShareRecord(rawShare), error: null };
    } catch (err) {
      return {
        ok: false,
        share: null,
        error:
          err instanceof VerificationApiError
            ? err.detail
            : err instanceof Error
              ? err.message
              : String(err),
      };
    }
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

  /** POST /v1/auth/sessions/revoke-all — global Zero-Trust kill-switch (revokes ALL sessions including current). */
  async revokeAllSessions(): Promise<RevokeAllSessionsResult> {
    const raw = await this.request<unknown>('/v1/auth/sessions/revoke-all', {
      method: 'POST',
    });
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      sessions_revoked: asNumber(obj.sessions_revoked) ?? asNumber(obj.revoked_count) ?? asNumber(obj.revoked),
      api_keys_revoked: asNumber(obj.api_keys_revoked),
      oauth_tokens_revoked: asNumber(obj.oauth_tokens_revoked),
      connectors_disconnected: asNumber(obj.connectors_disconnected),
      device_keys_revoked: asNumber(obj.device_keys_revoked),
    };
  }

  /**
   * GET /v1/agents/live-sessions
   *
   * Returns merged active Temporal agent sessions + open tab sessions for the
   * authenticated user. Gracefully returns [] on 404/405 pre-deploy.
   */
  async listLiveAgentSessions(): Promise<LiveAgentSession[]> {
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
   * Canonical wake / poke / reply for a live agent session (live gateway `auth.imperal.io` / Desktop AgentReplyBox):
   * 1. `POST /v1/agents/{session_id}/poke` with `{ reason: "user_poke", iid, text?, owner_id? }`.
   * 2. On 404/405 with text, falls back to `POST /v1/agent/sessions/{session_id}/inject`.
   * 3. If `/inject` also returns 404/405 (e.g. `chat not found` for conversation-backed remote agents),
   *    falls back to `POST /v1/conversations/{conversation_id || session_id}/steer`.
   * Passes `owner_id` for cross-account shared agents so gateway verifies `run`/`steer` capability.
   */
  async pokeAgentSession(
    sessionId: string,
    prompt?: string,
    ownerId?: string | null,
    conversationId?: string | null
  ): Promise<AgentPokeResponse> {
    const id = sessionId.trim();
    if (!id) {
      throw new VerificationApiError(422, 'Session id is required', 'invalid_session_id');
    }
    const iid =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const trimmed = prompt?.trim() || '';
    const cleanOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
    const validOwner = cleanOwner && /^[A-Za-z0-9_-]{1,128}$/.test(cleanOwner) ? cleanOwner : '';
    const cleanConvId = typeof conversationId === 'string' ? conversationId.trim() : '';
    const steerTargetId = cleanConvId || id;
    const payload: Record<string, unknown> = {
      reason: 'user_poke',
      iid,
    };
    if (trimmed) {
      payload.text = trimmed;
    }
    if (validOwner) {
      payload.owner_id = validOwner;
    }
    const isRouteOrNotFound = (err: unknown): boolean =>
      err instanceof VerificationApiError &&
      (err.status === 404 || err.status === 405 || /not\s*found/i.test(err.message));

    const tryPoke = (targetId: string) =>
      this.request<unknown>(`/v1/agents/${encodeURIComponent(targetId)}/poke`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

    const tryInject = (targetId: string) =>
      this.request<unknown>(`/v1/agent/sessions/${encodeURIComponent(targetId)}/inject`, {
        method: 'POST',
        body: JSON.stringify({
          text: trimmed,
          steer_iid: iid,
          ...(validOwner ? { owner_id: validOwner } : {}),
        }),
      });

    let raw: unknown;
    try {
      raw = await tryPoke(id);
    } catch (pokeErr) {
      if (!isRouteOrNotFound(pokeErr)) {
        throw pokeErr;
      }
      let resolvedViaConvPoke = false;
      if (cleanConvId && cleanConvId !== id) {
        try {
          raw = await tryPoke(cleanConvId);
          resolvedViaConvPoke = true;
        } catch (convPokeErr) {
          if (!isRouteOrNotFound(convPokeErr)) {
            throw convPokeErr;
          }
        }
      }
      if (!resolvedViaConvPoke) {
        if (trimmed) {
          let resolvedViaInject = false;
          try {
            raw = await tryInject(id);
            resolvedViaInject = true;
          } catch (injectErr) {
            if (!isRouteOrNotFound(injectErr)) {
              throw injectErr;
            }
            if (cleanConvId && cleanConvId !== id) {
              try {
                raw = await tryInject(cleanConvId);
                resolvedViaInject = true;
              } catch (convInjectErr) {
                if (!isRouteOrNotFound(convInjectErr)) {
                  throw convInjectErr;
                }
              }
            }
          }
          if (!resolvedViaInject) {
            const qs = validOwner ? `?owner_id=${encodeURIComponent(validOwner)}` : '';
            try {
              raw = await this.request<unknown>(
                `/v1/conversations/${encodeURIComponent(steerTargetId)}/steer${qs}`,
                {
                  method: 'POST',
                  body: JSON.stringify({
                    text: trimmed,
                    ...(validOwner ? { owner_id: validOwner } : {}),
                  }),
                }
              );
            } catch (steerErr) {
              const canFallbackToChatSend =
                Boolean(cleanConvId) &&
                steerErr instanceof VerificationApiError &&
                (steerErr.status === 404 || steerErr.status === 405 || steerErr.status === 409);
              if (!canFallbackToChatSend) {
                throw steerErr;
              }
              raw = await this.request<unknown>('/v1/chat/send', {
                method: 'POST',
                body: JSON.stringify({
                  text: trimmed,
                  conversation_id: cleanConvId,
                  ...(validOwner ? { owner_id: validOwner } : {}),
                }),
              });
            }
          }
        } else {
          throw pokeErr;
        }
      }
    }
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      session_id: asString(obj.session_id) ?? asString(obj.conversation_id) ?? id,
      status: asString(obj.status) ?? (asString(obj.action) === 'steer' ? 'steered' : undefined),
      attach_hint: asString(obj.attach_hint) ?? asString(obj.hint),
    };
  }

  /**
   * Fetches full agent graph (GET /v1/agents, falling back to GET /v1/agents/rooms)
   * and merges live user sessions from GET /v1/agents/live-sessions.
   */
  async getAgentsOverview(): Promise<{
    agents: LiveAgentSession[];
    rooms: OrchestraRoomSummary[];
  }> {
    // The rooms come from their own door (/v1/agents/rooms); /v1/agents is the live graph of agents and has no
    // rooms list - reading rooms from it left the Rooms tab always empty. Each room is joined with the graph so it
    // shows who is in it and what they are doing (owner 12-12).
    const loadGraph = async (): Promise<{
      agents: OrchestraAgentSession[];
      rooms: OrchestraRoomSummary[];
    }> => {
      const [graphRaw, roomsRaw] = await Promise.all([
        this.request<unknown>('/v1/agents', { method: 'GET' }).catch((err) => {
          if (err instanceof VerificationApiError && (err.status === 404 || err.status === 405)) return null;
          throw err;
        }),
        this.request<unknown>('/v1/agents/rooms', { method: 'GET' }).catch(() => null),
      ]);
      // no graph (older gateway): the agents come from the rooms payload, as before
      const graph = graphRaw
        ? normalizeAgentsRoomPayload(graphRaw)
        : roomsRaw
          ? normalizeAgentsRoomPayload(roomsRaw)
          : { agents: [], rooms: [] };
      const nodes =
        graphRaw && typeof graphRaw === 'object' && Array.isArray((graphRaw as { nodes?: unknown[] }).nodes)
          ? ((graphRaw as { nodes: unknown[] }).nodes as Array<Record<string, unknown>>)
          : [];
      const roomList =
        roomsRaw && typeof roomsRaw === 'object' && Array.isArray((roomsRaw as { rooms?: unknown[] }).rooms)
          ? ((roomsRaw as { rooms: unknown[] }).rooms as Array<Record<string, unknown>>)
          : null;
      const rooms = roomList ? buildLiveRooms(roomList, nodes) : graph.rooms;
      return { agents: withRoomMembers(graph.agents, rooms), rooms };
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
      agents: withLiveState(mergeAgentSessions(graph.agents, live)),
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
        id: 'mcp-imp_u_demo-a9daefbf4340',
        name: 'Master · Webbee Desktop',
        surface: 'mcp',
        state: 'work',
        task: 'Tasks, servers in the tray, Touch ID approvals',
        project: 'webbee-code-desktop',
        moved_at: nowSec - 20,
        updatedAt: nowSec - 20,
        online: true,
        source: 'live',
      },
      {
        id: 'mcp-imp_u_demo-dfeb3ba7a280',
        name: 'Executor · gateway & panel',
        surface: 'mcp',
        state: 'wait',
        task: 'Waiting for the owner’s code to deploy “connections & tasks”',
        project: 'imperal-auth-gateway',
        need: 'CONFIRM code for the deploy script',
        moved_at: nowSec - 90,
        updatedAt: nowSec - 90,
        online: true,
        source: 'live',
      },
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
        state: 'idle',
        task: 'Idle after completing /opt/gw-w3 pytest suite',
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

/** Rooms joined with the live agent graph: members with their role and state, how many work, how many wait or
 * failed, and the last moment anyone in the room moved. Pure; unknown shapes are skipped, never thrown. */
/**
 * Everyone in a room is an agent of the Agents list too (owner 12-13: "in the Agents Room I see you two, in Agents I
 * do not"): a room member the live graph does not hold - an AI agent working through imperal-mcp - joins the list
 * with its name, role, task and state; its kind is told by its id (mcp-...).
 */
/**
 * An agent that moved in the last two minutes is working (owner 12-13: "I do not see you two in Working"): the
 * stored state of an AI agent session lags while its steps go on; the last move is the fact.
 */
export function withLiveState(agents: OrchestraAgentSession[], _nowSec = Date.now() / 1000): OrchestraAgentSession[] {
  // Never promote an idle session to 'work' solely because its heartbeat/updated_at is recent.
  // A session is 'work' ONLY when Webbee is genuinely working (busy / active turn), and 'wait'
  // when waiting for user input or approval (canonical gateway activity_state === 'waiting');
  // idle sessions remain 'idle'.
  return agents.map((a) => {
    const live = a as LiveAgentSession;
    const act = String(live.activity_state || '').trim().toLowerCase();
    if (act === 'fail' || act === 'failed' || act === 'error' || a.state === 'fail') {
      return a.state === 'fail' ? a : { ...a, state: 'fail' };
    }
    if (
      act === 'wait' ||
      act === 'waiting' ||
      act === 'blocked' ||
      act === 'needs_user' ||
      live.pending_consent ||
      (typeof a.need === 'string' && a.need.trim().length > 0) ||
      (typeof live.question === 'string' && live.question.trim().length > 0)
    ) {
      return a.state === 'wait' ? a : { ...a, state: 'wait' };
    }
    if (live.busy === true || act === 'working' || act === 'work' || act === 'busy' || act === 'active' || act === 'streaming') {
      return a.state === 'work' ? a : { ...a, state: 'work' };
    }
    if (live.busy === false || act === 'idle' || act === 'ready' || act === 'standby') {
      return a.state === 'idle' ? a : { ...a, state: 'idle' };
    }
    return a;
  });
}

export function withRoomMembers(agents: OrchestraAgentSession[], rooms: OrchestraRoomSummary[]): OrchestraAgentSession[] {
  const out = [...agents];
  const seen = new Set(agents.map((a) => a.id));
  for (const room of rooms) {
    for (const m of room.members ?? []) {
      if (!m.session || seen.has(m.session)) continue;
      seen.add(m.session);
      out.push({
        id: m.session,
        name: m.role && m.role !== 'member' ? `${m.name} · ${m.role}` : m.name,
        surface: m.session.startsWith('mcp-') ? 'mcp' : undefined,
        state: normalizeAgentState(m.state),
        task: m.task,
        roomName: room.name,
        moved_at: m.moved_at,
        updatedAt: m.moved_at,
        mode: m.role,
        source: 'rooms',
      });
    }
  }
  return out;
}

export function buildLiveRooms(
  rooms: Array<Record<string, unknown>>,
  nodes: Array<Record<string, unknown>>
): OrchestraRoomSummary[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const n of nodes) if (n && typeof n.id === 'string') byId.set(n.id, n);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const out: OrchestraRoomSummary[] = [];
  for (const r of rooms) {
    const roomId = str(r.id) || str(r.room_id);
    if (!r || !roomId) continue;
    const members = (Array.isArray(r.members) ? r.members : [])
      .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
      .map((m) => {
        const session = str(m.session) || str(m.session_id) || str(m.id);
        const node = byId.get(session);
        // the session's own last move: from the graph, else from the room member itself (gateway may give it)
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
        const moved = num(node?.moved_at) ?? num(m.moved_at) ?? num(m.updated_at) ?? num(m.last_seen) ?? num(m.last_activity);
        return {
          session,
          name: str(node?.title) || str(node?.name) || str(m.title) || str(m.name) || session,
          role: str(m.role) || 'member',
          state: str(node?.state) || str(m.state) || 'idle',
          ...(str(node?.task) || str(m.task) ? { task: str(node?.task) || str(m.task) } : {}),
          ...(moved != null ? { moved_at: moved } : {}),
        };
      })
      .filter((m) => m.session);
    const last = members.reduce((acc, m) => Math.max(acc, m.moved_at ?? 0), 0);
    out.push({
      id: roomId,
      name: str(r.name) || roomId,
      ...(str(r.goal) ? { goal: str(r.goal) } : {}),
      member_count: members.length,
      members,
      working: members.filter((m) => m.state === 'work').length,
      attention: members.filter((m) => m.state === 'wait' || m.state === 'fail').length,
      ...(last ? { last_activity: last } : {}),
    });
  }
  return out;
}
