/**
 * Canonical Coworking & Sharing v2 Access Helpers (SSOT for webbee-ios).
 *
 * Implements `phase0/coworking-share-canonical-v2.md`:
 * - Single right enum: `owner | manage | decide | work | view`
 * - UI role enum: `owner | manager | decider | editor | viewer`
 * - Capability-driven UI gating via server `access.capabilities` with safe fallback.
 */

import type {
  CentralShareRight,
  ResourceAccess,
  ResourceAccessKind,
  ResourceAccessRight,
  ResourceAccessRole,
  ResourceAccessVia,
  ResourceCapability,
} from '../types';

export const CANONICAL_SHARE_RIGHTS: readonly CentralShareRight[] = [
  'view',
  'work',
  'decide',
  'manage',
] as const;

export const CANONICAL_CAPABILITIES: readonly ResourceCapability[] = [
  'read',
  'write',
  'run',
  'steer',
  'poke',
  'approve',
  'manage_shares',
  'rename',
  'delete',
  'invite_agent',
] as const;

const CAPABILITY_SET: ReadonlySet<string> = new Set(CANONICAL_CAPABILITIES);

const CAPS_BY_RIGHT: Record<ResourceAccessRight, readonly ResourceCapability[]> = {
  owner: [
    'read',
    'write',
    'run',
    'steer',
    'poke',
    'approve',
    'manage_shares',
    'rename',
    'delete',
    'invite_agent',
  ],
  manage: [
    'read',
    'write',
    'run',
    'steer',
    'poke',
    'approve',
    'manage_shares',
    'rename',
    'invite_agent',
  ],
  decide: ['read', 'write', 'run', 'steer', 'poke', 'approve'],
  work: ['read', 'write', 'run', 'steer', 'poke'],
  view: ['read'],
};

export function normalizeAccessRight(
  raw: unknown,
  fallback: ResourceAccessRight = 'view'
): ResourceAccessRight {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (s) {
    case 'owner':
      return 'owner';
    case 'manage':
    case 'manager':
    case 'admin':
      return 'manage';
    case 'decide':
    case 'decider':
    case 'approve':
      return 'decide';
    case 'work':
    case 'editor':
    case 'write':
    case 'participate':
    case 'steer':
    case 'control':
    case 'comment':
    case 'commenter':
      return 'work';
    case 'view':
    case 'viewer':
    case 'read':
      return 'view';
    default:
      return fallback;
  }
}

export function normalizeShareRight(raw: unknown): CentralShareRight {
  const r = normalizeAccessRight(raw, 'view');
  return r === 'owner' ? 'manage' : r;
}

export function rightToRole(right: ResourceAccessRight): ResourceAccessRole {
  switch (right) {
    case 'owner':
      return 'owner';
    case 'manage':
      return 'manager';
    case 'decide':
      return 'decider';
    case 'work':
      return 'editor';
    default:
      return 'viewer';
  }
}

export function normalizeAccessRole(
  raw: unknown,
  fallbackRight: ResourceAccessRight = 'view'
): ResourceAccessRole {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (s) {
    case 'owner':
      return 'owner';
    case 'manager':
    case 'manage':
    case 'admin':
      return 'manager';
    case 'decider':
    case 'decide':
      return 'decider';
    case 'editor':
    case 'work':
    case 'write':
      return 'editor';
    case 'viewer':
    case 'view':
    case 'read':
      return 'viewer';
    default:
      return rightToRole(fallbackRight);
  }
}

export function capabilitiesForRight(right: ResourceAccessRight): ResourceCapability[] {
  return [...(CAPS_BY_RIGHT[right] ?? CAPS_BY_RIGHT.view)];
}

function normalizeCapabilities(
  raw: unknown,
  fallbackRight: ResourceAccessRight
): ResourceCapability[] {
  if (!Array.isArray(raw)) {
    return capabilitiesForRight(fallbackRight);
  }
  const out: ResourceCapability[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cap = item.trim().toLowerCase();
    if (CAPABILITY_SET.has(cap) && !seen.has(cap)) {
      seen.add(cap);
      out.push(cap as ResourceCapability);
    }
  }
  return out;
}

function normalizeKind(raw: unknown, fallback: ResourceAccessKind): ResourceAccessKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'own' || s === 'shared_in' || s === 'shared_out') return s;
  if (s === 'incoming' || s === 'shared') return 'shared_in';
  if (s === 'outgoing') return 'shared_out';
  return fallback;
}

function normalizeVia(raw: unknown, fallback: ResourceAccessVia): ResourceAccessVia {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (
    s === 'owner' ||
    s === 'direct' ||
    s === 'project' ||
    s === 'conversation' ||
    s === 'account'
  ) {
    return s;
  }
  return fallback;
}

function strVal(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Parses a server `access` block into canonical `ResourceAccess`, or returns `null`
 * if `raw` is not a structured access object.
 */
export function normalizeResourceAccess(
  raw: unknown,
  flatFallback?: {
    owner_id?: string | null;
    owner_label?: string | null;
    my_right?: string | null;
    my_role?: string | null;
    role?: string | null;
    shared?: boolean | null;
    direction?: string | null;
    share_id?: string | null;
    via?: string | null;
  }
): ResourceAccess | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const hasAnySignal =
    'kind' in obj ||
    'right' in obj ||
    'role' in obj ||
    'capabilities' in obj ||
    'owner_id' in obj ||
    'share_id' in obj;
  if (!hasAnySignal) return null;

  const flatShared = Boolean(flatFallback?.shared);
  const rawRight = obj.right ?? obj.role ?? flatFallback?.my_right ?? flatFallback?.my_role ?? flatFallback?.role;
  const inferredKindFallback: ResourceAccessKind =
    flatFallback?.direction === 'shared_in' || flatFallback?.direction === 'incoming'
      ? 'shared_in'
      : flatFallback?.direction === 'shared_out' || flatFallback?.direction === 'outgoing'
        ? 'shared_out'
        : flatShared
          ? 'shared_in'
          : 'own';
  const kind = normalizeKind(obj.kind, inferredKindFallback);
  const defaultRight: ResourceAccessRight = kind === 'shared_in' ? 'view' : 'owner';
  const right = normalizeAccessRight(rawRight, defaultRight);
  const role = normalizeAccessRole(obj.role, right);
  const ownerId = strVal(obj.owner_id) || strVal(flatFallback?.owner_id);
  const ownerLabel = strVal(obj.owner_label) || strVal(flatFallback?.owner_label) || ownerId;
  const shareId = strVal(obj.share_id) || strVal(flatFallback?.share_id) || null;
  const via = normalizeVia(obj.via ?? flatFallback?.via, kind === 'shared_in' ? 'direct' : 'owner');
  const capabilities = normalizeCapabilities(obj.capabilities, right);

  return {
    kind,
    owner_id: ownerId,
    owner_label: ownerLabel,
    right,
    role,
    share_id: shareId,
    via,
    capabilities,
  };
}

export interface AccessLikeResource {
  access?: ResourceAccess | string | null;
  /** Structured access on LiveAgentSession (whose legacy `access` field is a display summary string). */
  resource_access?: ResourceAccess | null;
  access_kind?: string | null;
  access_right?: string | null;
  access_role?: string | null;
  access_via?: string | null;
  access_capabilities?: ResourceCapability[] | null;
  owner_id?: string | null;
  owner_label?: string | null;
  my_right?: string | null;
  my_role?: string | null;
  role?: string | null;
  right?: string | null;
  shared?: boolean | null;
  direction?: string | null;
  share_id?: string | null;
  via?: string | null;
}

/**
 * Resolves effective `ResourceAccess` for any resource (project, conversation, agent, file).
 * - If server provided `resource.access` (or `resource.resource_access`), uses it verbatim (preserving server capabilities).
 * - Otherwise derives a safe fallback from flat compatibility fields (`shared`, `my_right`,
 *   `my_role`, `role`, `share_id`, `direction`, `owner_id`, `access_kind`, `access_right`).
 */
export function resolveResourceAccess(
  resource: AccessLikeResource | null | undefined
): ResourceAccess {
  if (!resource) {
    return {
      kind: 'own',
      owner_id: '',
      owner_label: '',
      right: 'owner',
      role: 'owner',
      share_id: null,
      via: 'owner',
      capabilities: capabilitiesForRight('owner'),
    };
  }
  const structuredAccess =
    resource.resource_access && typeof resource.resource_access === 'object'
      ? resource.resource_access
      : resource.access && typeof resource.access === 'object'
        ? resource.access
        : null;
  if (structuredAccess) {
    const normalized = normalizeResourceAccess(structuredAccess, resource);
    if (normalized) return normalized;
  }

  const rawRightStr = strVal(
    resource.access_right ??
      resource.my_right ??
      resource.access_role ??
      resource.my_role ??
      resource.role ??
      resource.right
  );
  const rawAccessKind = strVal(resource.access_kind).toLowerCase();
  const normalizedDir = strVal(resource.direction).toLowerCase();
  const hasShareId = Boolean(strVal(resource.share_id));
  const explicitSharedIn =
    rawAccessKind === 'shared_in' ||
    rawAccessKind === 'shared' ||
    normalizedDir === 'shared_in' ||
    normalizedDir === 'incoming' ||
    (Boolean(rawRightStr) && normalizeAccessRight(rawRightStr, 'owner') !== 'owner') ||
    (Boolean(resource.shared) && (hasShareId || Boolean(strVal(resource.owner_id))));
  const explicitSharedOut =
    rawAccessKind === 'shared_out' ||
    normalizedDir === 'shared_out' ||
    normalizedDir === 'outgoing' ||
    (Boolean(resource.shared) && !explicitSharedIn);

  const kind: ResourceAccessKind = explicitSharedIn
    ? 'shared_in'
    : explicitSharedOut
      ? 'shared_out'
      : 'own';
  const right: ResourceAccessRight =
    kind === 'shared_in'
      ? normalizeAccessRight(rawRightStr, 'view')
      : 'owner';
  const ownerId = strVal(resource.owner_id);
  const ownerLabel = strVal(resource.owner_label) || ownerId;
  const shareId = strVal(resource.share_id) || null;
  const via = normalizeVia(resource.access_via ?? resource.via, kind === 'shared_in' ? 'direct' : 'owner');
  const capabilities = Array.isArray(resource.access_capabilities)
    ? normalizeCapabilities(resource.access_capabilities, right)
    : capabilitiesForRight(right);

  return {
    kind,
    owner_id: ownerId,
    owner_label: ownerLabel,
    right,
    role: rightToRole(right),
    share_id: shareId,
    via,
    capabilities,
  };
}

/** True iff the current user has `capability` on `resource` per server `access.capabilities`. */
export function hasCapability(
  resource: AccessLikeResource | null | undefined,
  capability: ResourceCapability
): boolean {
  const access = resolveResourceAccess(resource);
  return access.capabilities.includes(capability);
}

/** True iff `resource` belongs to another account and is shared INTO the current user's workspace. */
export function isSharedInResource(resource: AccessLikeResource | null | undefined): boolean {
  if (!resource) return false;
  return resolveResourceAccess(resource).kind === 'shared_in';
}

/** True iff `resource` belongs to the current user and is shared OUT with collaborators/agents. */
export function isSharedOutResource(resource: AccessLikeResource | null | undefined): boolean {
  if (!resource) return false;
  return resolveResourceAccess(resource).kind === 'shared_out';
}

/** Returns owner_id to pass on cross-account gateway requests (only when `shared_in` or explicitly set). */
export function resolveCrossAccountOwnerId(
  resource: AccessLikeResource | null | undefined
): string | null {
  if (!resource) return null;
  const access = resolveResourceAccess(resource);
  const id = access.owner_id || strVal(resource.owner_id);
  if (!id) return null;
  if (access.kind === 'shared_in') return id;
  // Legacy fallback: flat owner_id on a shared conversation/agent
  if (resource.shared && id) return id;
  return null;
}

export function formatAccessRoleLabel(
  rightOrRole: string | null | undefined,
  isRu: boolean
): string {
  const right = normalizeAccessRight(rightOrRole, 'view');
  switch (right) {
    case 'owner':
      return isRu ? 'Владелец' : 'Owner';
    case 'manage':
      return isRu ? 'Управление' : 'Manager';
    case 'decide':
      return isRu ? 'Решения' : 'Decider';
    case 'work':
      return isRu ? 'Работа' : 'Editor';
    default:
      return isRu ? 'Просмотр' : 'Viewer';
  }
}

export function formatAccessViaLabel(
  via: string | null | undefined,
  isRu: boolean
): string {
  const v = (via || '').trim().toLowerCase();
  switch (v) {
    case 'project':
      return isRu ? 'через проект' : 'via project';
    case 'conversation':
      return isRu ? 'через чат' : 'via chat';
    case 'account':
      return isRu ? 'через аккаунт' : 'via account';
    case 'direct':
      return isRu ? 'напрямую' : 'direct';
    default:
      return '';
  }
}
