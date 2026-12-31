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
  return out.length > 0 ? out : capabilitiesForRight(fallbackRight);
}

function normalizeKind(raw: unknown, fallback: ResourceAccessKind): ResourceAccessKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'own' || s === 'self' || s === 'owner') return 'own';
  if (s === 'shared_in' || s === 'incoming' || s === 'shared' || s === 'delegated' || s === 'team') {
    return 'shared_in';
  }
  if (s === 'shared_out' || s === 'outgoing') return 'shared_out';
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

function isCanonicalAccessRightToken(raw: unknown): boolean {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (
    s === 'owner' ||
    s === 'manage' ||
    s === 'manager' ||
    s === 'admin' ||
    s === 'decide' ||
    s === 'decider' ||
    s === 'approve' ||
    s === 'work' ||
    s === 'editor' ||
    s === 'write' ||
    s === 'participate' ||
    s === 'steer' ||
    s === 'control' ||
    s === 'comment' ||
    s === 'commenter' ||
    s === 'view' ||
    s === 'viewer' ||
    s === 'read'
  );
}

let activeAccessUserId: string | null = null;

/**
 * Syncs the authenticated user's canonical id (`user_id` / `imperal_id`) so access resolution
 * across all components knows when `owner_id` belongs to the current user (never `shared_in`/view-only).
 */
export function setCurrentAccessUserId(userId: string | null | undefined): void {
  const clean = typeof userId === 'string' ? userId.trim() : '';
  activeAccessUserId = clean || null;
}

export function getCurrentAccessUserId(): string | null {
  return activeAccessUserId;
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
  },
  currentUserId?: string | null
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
  const rawRightCandidate =
    obj.right ?? obj.role ?? flatFallback?.my_right ?? flatFallback?.my_role ?? flatFallback?.role;
  const hasCanonicalRight = isCanonicalAccessRightToken(rawRightCandidate);
  const rawRight = hasCanonicalRight ? rawRightCandidate : undefined;
  const ownerId = strVal(obj.owner_id) || strVal(flatFallback?.owner_id);
  const ownerLabel = strVal(obj.owner_label) || strVal(flatFallback?.owner_label) || ownerId;
  const shareId = strVal(obj.share_id) || strVal(flatFallback?.share_id) || null;
  const normalizedCurrentUid = strVal(currentUserId) || activeAccessUserId || '';
  const isSameOwner = Boolean(normalizedCurrentUid && ownerId && ownerId === normalizedCurrentUid);
  const normalizedExplicitRight = hasCanonicalRight ? normalizeAccessRight(rawRight, 'owner') : undefined;
  const flatDirection = strVal(flatFallback?.direction).toLowerCase();

  const inferredKindFallback: ResourceAccessKind = isSameOwner
    ? flatShared || flatDirection === 'shared_out' || flatDirection === 'outgoing'
      ? 'shared_out'
      : 'own'
    : flatDirection === 'shared_in' || flatDirection === 'incoming'
      ? 'shared_in'
      : flatDirection === 'shared_out' || flatDirection === 'outgoing'
        ? 'shared_out'
        : normalizedExplicitRight && normalizedExplicitRight !== 'owner' && (Boolean(shareId) || Boolean(ownerId) || flatShared)
          ? 'shared_in'
          : flatShared && Boolean(shareId)
            ? 'shared_in'
            : flatShared
              ? 'shared_out'
              : 'own';

  let kind = normalizeKind(obj.kind, inferredKindFallback);
  if (isSameOwner && kind === 'shared_in') {
    kind = flatShared ? 'shared_out' : 'own';
  }
  const defaultRight: ResourceAccessRight = kind === 'shared_in' ? 'view' : 'owner';
  const right: ResourceAccessRight = isSameOwner
    ? 'owner'
    : normalizeAccessRight(rawRight, defaultRight);
  const role = isSameOwner ? 'owner' : normalizeAccessRole(obj.role, right);
  const via = normalizeVia(obj.via ?? flatFallback?.via, kind === 'shared_in' ? 'direct' : 'owner');
  const capabilities = isSameOwner
    ? capabilitiesForRight('owner')
    : normalizeCapabilities(obj.capabilities, right);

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
  /** Direct ResourceAccess fields when a caller passes an already-resolved ResourceAccess object. */
  kind?: string | null;
  capabilities?: readonly ResourceCapability[] | null;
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
 * Resolves effective `ResourceAccess` for any resource (project, conversation, agent, file)
 * or an already-structured `ResourceAccess` object.
 * - If server provided `resource.access` (or `resource.resource_access`), uses it verbatim (preserving server capabilities).
 * - If `owner_id` matches the authenticated user (`currentUserId` or `getCurrentAccessUserId()`),
 *   the resource is NEVER misclassified as `shared_in` or downgraded to view-only.
 * - Otherwise derives a safe fallback from flat compatibility fields matching Desktop `accessContract.ts`.
 */
export function resolveResourceAccess(
  resource: AccessLikeResource | null | undefined,
  currentUserId?: string | null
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
    const normalized = normalizeResourceAccess(structuredAccess, resource, currentUserId);
    if (normalized) return normalized;
  }

  // Handle callers passing a resolved ResourceAccess directly (e.g. hasCapability(agentAccess, 'poke'))
  const directKind = strVal(resource.kind).toLowerCase();
  const isDirectResourceAccess =
    (directKind === 'own' || directKind === 'shared_in' || directKind === 'shared_out') &&
    (Array.isArray(resource.capabilities) || isCanonicalAccessRightToken(resource.right));
  if (isDirectResourceAccess) {
    const normalized = normalizeResourceAccess(resource, undefined, currentUserId);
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
  const hasCanonicalRight = isCanonicalAccessRightToken(rawRightStr);
  const explicitNonOwnerRight =
    hasCanonicalRight && normalizeAccessRight(rawRightStr, 'owner') !== 'owner';
  const rawAccessKind = strVal(resource.access_kind).toLowerCase();
  const normalizedDir = strVal(resource.direction).toLowerCase();
  const ownerId = strVal(resource.owner_id);
  const normalizedCurrentUid = strVal(currentUserId) || activeAccessUserId || '';
  const isSameOwner = Boolean(normalizedCurrentUid && ownerId && ownerId === normalizedCurrentUid);
  const hasShareId = Boolean(strVal(resource.share_id));
  const explicitOwnOrSharedOut =
    rawAccessKind === 'own' ||
    rawAccessKind === 'shared_out' ||
    normalizedDir === 'shared_out' ||
    normalizedDir === 'outgoing';
  const explicitSharedIn =
    !isSameOwner &&
    !explicitOwnOrSharedOut &&
    (rawAccessKind === 'shared_in' ||
      rawAccessKind === 'shared' ||
      normalizedDir === 'shared_in' ||
      normalizedDir === 'incoming' ||
      (explicitNonOwnerRight && (hasShareId || Boolean(ownerId) || Boolean(resource.shared))) ||
      (Boolean(resource.shared) && hasShareId));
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
  const right: ResourceAccessRight = isSameOwner
    ? 'owner'
    : kind === 'shared_in'
      ? normalizeAccessRight(hasCanonicalRight ? rawRightStr : undefined, 'view')
      : 'owner';
  const ownerLabel = strVal(resource.owner_label) || ownerId;
  const shareId = strVal(resource.share_id) || null;
  const via = normalizeVia(resource.access_via ?? resource.via, kind === 'shared_in' ? 'direct' : 'owner');
  const capabilities = isSameOwner
    ? capabilitiesForRight('owner')
    : Array.isArray(resource.access_capabilities)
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
  capability: ResourceCapability,
  currentUserId?: string | null
): boolean {
  const access = resolveResourceAccess(resource, currentUserId);
  return access.capabilities.includes(capability);
}

/** True iff `resource` belongs to another account and is shared INTO the current user's workspace. */
export function isSharedInResource(
  resource: AccessLikeResource | null | undefined,
  currentUserId?: string | null
): boolean {
  if (!resource) return false;
  return resolveResourceAccess(resource, currentUserId).kind === 'shared_in';
}

/** True iff `resource` belongs to the current user and is shared OUT with collaborators/agents. */
export function isSharedOutResource(
  resource: AccessLikeResource | null | undefined,
  currentUserId?: string | null
): boolean {
  if (!resource) return false;
  return resolveResourceAccess(resource, currentUserId).kind === 'shared_out';
}

/** Returns owner_id to pass on cross-account gateway requests (strictly only when `shared_in`). */
export function resolveCrossAccountOwnerId(
  resource: AccessLikeResource | null | undefined,
  currentUserId?: string | null
): string | null {
  if (!resource) return null;
  const access = resolveResourceAccess(resource, currentUserId);
  const id = access.owner_id || strVal(resource.owner_id);
  if (!id) return null;
  if (access.kind === 'shared_in') return id;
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
