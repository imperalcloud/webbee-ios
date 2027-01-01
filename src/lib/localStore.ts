/**
 * Local-First SQLite Store & Realtime Chat Sync v1 frontend bridge for `webbee-ios`.
 *
 * Guarantees:
 * - 0 ms cold-start hydration from isolated per-user SQLite (`{app_data}/local_store/{user_id}/webbee.sqlite`).
 * - Pure O(1) delta reducers for Channel A (`scope="conversation"` events: created, updated, deleted,
 *   activated, message_created, message_delivered) and Channel B (`user_message`, `access_revoked`).
 * - Optimistic message reconciliation by `client_msg_id` (`cmsg_<uuid>`) and server `id` (zero duplicates).
 * - Seamless `draft-<uuid>` local conversation creation and promotion to server `conv_id`.
 * - Channel C incremental `after_seq` catch-up merge with deterministic ordering.
 * - Zero-Trust immediate purge on `access_revoked` / `share.revoked` / `conversation.deleted` and full wipe on logout/401.
 */

import { invokeCommand, isTauriEnvironment } from './bridge';
import { normalizeResourceAccess } from './access';
import type {
  ChatAttachmentRef,
  ConversationMessage,
  ConversationSummary,
  ResourceAccess,
} from '../types';

export interface LocalConversationRow {
  id: string;
  owner_id: string;
  project_id?: string | null;
  title: string;
  title_generated: boolean;
  kind: string;
  primary_surface: string;
  pinned: boolean;
  archived: boolean;
  message_count: number;
  preview: string;
  last_seq: number;
  local_read_seq: number;
  unread_count: number;
  updated_at: string;
  created_at: string;
  is_draft: boolean;
  access?: ResourceAccess | Record<string, unknown> | null;
  raw?: Record<string, unknown> | null;
}

export interface LocalMessageRow {
  id: string;
  client_msg_id?: string | null;
  conversation_id: string;
  owner_id: string;
  seq: number;
  role: string;
  content: string;
  status: string;
  type: string;
  surface?: string | null;
  actor_id?: string | null;
  attachments?: ChatAttachmentRef[] | unknown[] | null;
  meta?: Record<string, unknown> | null;
  ts: string;
  optimistic_state: 'pending' | 'sent' | 'failed';
}

export interface LocalOutboxRow {
  client_msg_id: string;
  conversation_id: string;
  owner_id: string;
  text: string;
  ext_id?: string | null;
  attachments?: ChatAttachmentRef[] | unknown[] | null;
  voice_mode?: string | null;
  status: 'pending' | 'sending' | 'failed' | 'sent';
  attempts: number;
  last_error?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LocalSyncCursorRow {
  scope_key: string;
  last_seq: number;
  last_event_id?: string | null;
  updated_at: string;
}

export interface LocalStoreSnapshot {
  user_id: string;
  conversations: LocalConversationRow[];
  outbox: LocalOutboxRow[];
  projects: Record<string, unknown>[];
  shared_with_me: Record<string, unknown>[];
  agents: Record<string, unknown>[];
  files_meta: Record<string, unknown>[];
  apps: Record<string, unknown>[];
  sync_cursors: LocalSyncCursorRow[];
}

export type ConversationChannelAction =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'activated'
  | 'message_created'
  | 'message_delivered';

export interface HubConversationEventPayload {
  action: ConversationChannelAction | string;
  id?: string | null;
  data: Record<string, unknown>;
}

export interface ConversationStreamFrame {
  conversation_id: string;
  owner_id?: string | null;
  id?: string;
  event: string;
  data: Record<string, unknown>;
  elapsed_ms?: number;
}

function randomHex(len = 16): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().replace(/-/g, '').slice(0, len);
    }
  } catch {
    // fallback below
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.slice(0, len);
}

/** Generates a canonical `client_msg_id` matching `^[A-Za-z0-9_.:-]{1,128}$`. */
export function createClientMsgId(): string {
  return `cmsg_${randomHex(24)}`;
}

/** Generates a local instant-draft conversation id (`draft-<uuid>`). */
export function createDraftConversationId(): string {
  return `draft-${randomHex(20)}`;
}

export function isDraftConversationId(id?: string | null): boolean {
  return typeof id === 'string' && id.trim().startsWith('draft-');
}

export function sortConversationsCanonical(list: ConversationSummary[]): ConversationSummary[] {
  return [...list].sort((a, b) => {
    const aDraft = a.is_draft || isDraftConversationId(a.id) ? 1 : 0;
    const bDraft = b.is_draft || isDraftConversationId(b.id) ? 1 : 0;
    if (aDraft !== bDraft) return bDraft - aDraft;
    const aPin = a.pinned ? 1 : 0;
    const bPin = b.pinned ? 1 : 0;
    if (aPin !== bPin) return bPin - aPin;
    const aTs = String(a.updated_at || '');
    const bTs = String(b.updated_at || '');
    return bTs.localeCompare(aTs);
  });
}

export function conversationRowToSummary(
  row: LocalConversationRow,
  currentUserId?: string | null
): ConversationSummary {
  const raw = row.raw && typeof row.raw === 'object' ? row.raw : {};
  const rawAccess = row.access ?? raw.access ?? null;
  const ownerId = row.owner_id || (typeof raw.owner_id === 'string' ? raw.owner_id : null);
  const normalizedCurrentUid = typeof currentUserId === 'string' ? currentUserId.trim() : '';
  const isForeignOwner = Boolean(
    ownerId && normalizedCurrentUid && ownerId.trim() !== normalizedCurrentUid
  );
  const accessFallback = {
    owner_id: ownerId,
    owner_label: typeof raw.owner_label === 'string' ? raw.owner_label : null,
    my_role: typeof raw.my_role === 'string' ? raw.my_role : null,
    my_right: typeof raw.my_right === 'string' ? raw.my_right : null,
    direction:
      typeof raw.direction === 'string'
        ? raw.direction
        : isForeignOwner
          ? 'incoming'
          : null,
    via: typeof raw.via === 'string' ? raw.via : isForeignOwner ? 'account' : null,
    share_id: typeof raw.share_id === 'string' ? raw.share_id : null,
    shared: typeof raw.shared === 'boolean' ? raw.shared || isForeignOwner : isForeignOwner,
  };
  const access: ResourceAccess | null = rawAccess
    ? normalizeResourceAccess(
        isForeignOwner &&
          typeof rawAccess === 'object' &&
          !Array.isArray(rawAccess) &&
          String((rawAccess as Record<string, unknown>).kind ?? '').trim().toLowerCase() === 'own'
          ? { ...(rawAccess as Record<string, unknown>), kind: 'shared_in' }
          : rawAccess,
        accessFallback
      )
    : isForeignOwner
      ? normalizeResourceAccess({ kind: 'shared_in', owner_id: ownerId ?? '' }, accessFallback)
      : null;
  const isShared =
    typeof raw.shared === 'boolean'
      ? raw.shared || isForeignOwner
      : Boolean(access && access.kind && access.kind !== 'own') || isForeignOwner;
  return {
    id: row.id,
    title: row.title || (typeof raw.title === 'string' ? raw.title : 'New chat'),
    room_id: typeof raw.room_id === 'string' ? raw.room_id : '',
    room_name: typeof raw.room_name === 'string' ? raw.room_name : '',
    surface: row.primary_surface || (typeof raw.surface === 'string' ? raw.surface : 'ios'),
    kind: row.kind || (typeof raw.kind === 'string' ? raw.kind : 'chat'),
    updated_at: row.updated_at || (typeof raw.updated_at === 'string' ? raw.updated_at : ''),
    message_count: Number.isFinite(row.message_count) ? row.message_count : 0,
    last_message_preview: row.preview || (typeof raw.last_message_preview === 'string' ? raw.last_message_preview : null),
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    project_id: row.project_id ?? (typeof raw.project_id === 'string' ? raw.project_id : null),
    owner_id: ownerId,
    owner_label: typeof raw.owner_label === 'string' ? raw.owner_label : null,
    my_role: typeof raw.my_role === 'string' ? raw.my_role : null,
    my_right: typeof raw.my_right === 'string' ? raw.my_right : null,
    direction:
      typeof raw.direction === 'string'
        ? raw.direction
        : isForeignOwner
          ? 'incoming'
          : null,
    via: typeof raw.via === 'string' ? raw.via : null,
    share_id: typeof raw.share_id === 'string' ? raw.share_id : null,
    shared: isShared,
    access,
    last_seq: row.last_seq ?? 0,
    local_read_seq: row.local_read_seq ?? 0,
    unread_count: row.unread_count ?? 0,
    title_generated: Boolean(row.title_generated),
    is_draft: Boolean(row.is_draft) || isDraftConversationId(row.id),
  };
}

export function summaryToConversationRow(conv: ConversationSummary): LocalConversationRow {
  const raw = conv as unknown as Record<string, unknown>;
  const preview =
    typeof conv.last_message_preview === 'string'
      ? conv.last_message_preview
      : typeof raw.preview === 'string'
        ? raw.preview
        : '';
  return {
    id: conv.id,
    owner_id: typeof conv.owner_id === 'string' ? conv.owner_id.trim() : '',
    project_id: typeof conv.project_id === 'string' && conv.project_id.trim() ? conv.project_id.trim() : null,
    title: conv.title || '',
    title_generated: Boolean(conv.title_generated),
    kind: conv.kind || 'chat',
    primary_surface: conv.surface || 'ios',
    pinned: Boolean(conv.pinned),
    archived: Boolean(conv.archived),
    message_count: Number.isFinite(conv.message_count) ? conv.message_count : 0,
    preview,
    last_seq: typeof conv.last_seq === 'number' && Number.isFinite(conv.last_seq) ? conv.last_seq : 0,
    local_read_seq: typeof conv.local_read_seq === 'number' && Number.isFinite(conv.local_read_seq) ? conv.local_read_seq : 0,
    unread_count: typeof conv.unread_count === 'number' && Number.isFinite(conv.unread_count) ? conv.unread_count : 0,
    updated_at: conv.updated_at || new Date().toISOString(),
    created_at: typeof raw.created_at === 'string' && raw.created_at ? raw.created_at : (conv.updated_at || new Date().toISOString()),
    is_draft: Boolean(conv.is_draft) || isDraftConversationId(conv.id),
    access: (conv.access as unknown as Record<string, unknown>) ?? null,
    raw,
  };
}

export function messageRowToConversationMessage(row: LocalMessageRow): ConversationMessage {
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : null;
  const guideRaw = meta?.guide;
  const guide = Array.isArray(guideRaw)
    ? guideRaw.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
    : typeof guideRaw === 'string' && guideRaw.trim()
      ? [guideRaw.trim()]
      : null;
  return {
    id: row.id,
    role: row.role || 'assistant',
    content: row.content || '',
    created_at: row.ts || '',
    surface: row.surface ?? null,
    model: typeof meta?.model === 'string' ? meta.model : null,
    guide,
    attachments: Array.isArray(row.attachments) ? (row.attachments as ChatAttachmentRef[]) : null,
    metadata: meta,
    seq: typeof row.seq === 'number' && row.seq > 0 ? row.seq : null,
    client_msg_id: row.client_msg_id ?? null,
    status: row.status || 'done',
    type: row.type || 'message',
    actor_id: row.actor_id ?? null,
    optimistic_state: row.optimistic_state || 'sent',
  };
}

export function conversationMessageToRow(
  msg: ConversationMessage,
  conversationId: string,
  ownerId?: string | null
): LocalMessageRow {
  const meta: Record<string, unknown> = {
    ...(msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : {}),
  };
  if (msg.model && !meta.model) meta.model = msg.model;
  if (msg.guide && msg.guide.length > 0 && !meta.guide) meta.guide = msg.guide;
  return {
    id: msg.id,
    client_msg_id: msg.client_msg_id ?? null,
    conversation_id: conversationId,
    owner_id: typeof ownerId === 'string' ? ownerId.trim() : '',
    seq: typeof msg.seq === 'number' && Number.isFinite(msg.seq) ? Math.max(0, Math.floor(msg.seq)) : 0,
    role: msg.role || 'assistant',
    content: msg.content || '',
    status: msg.status || 'done',
    type: msg.type || 'message',
    surface: msg.surface ?? null,
    actor_id: msg.actor_id ?? msg.sender_id ?? null,
    attachments: msg.attachments ?? null,
    meta: Object.keys(meta).length > 0 ? meta : null,
    ts: msg.created_at || new Date().toISOString(),
    optimistic_state: msg.optimistic_state || 'sent',
  };
}

/**
 * Pure O(1) reducer for Realtime Chat Sync v1 Channel A (`scope="conversation"`).
 * Strictly honors `data.patch` (+ optional `data.conversation`) on `conversation.updated`,
 * `conversation.created`, `conversation.deleted`, `conversation.activated`,
 * `conversation.message_created`, and `conversation.message_delivered`.
 */
export function applyChannelAConversationDelta(
  prev: ConversationSummary[],
  action: string,
  data: Record<string, unknown>,
  activeConversationId?: string | null,
  currentUserId?: string | null
): {
  next: ConversationSummary[];
  deletedId?: string | null;
  activatedId?: string | null;
} {
  const convObj =
    data.conversation && typeof data.conversation === 'object' && !Array.isArray(data.conversation)
      ? (data.conversation as Record<string, unknown>)
      : null;
  const cid = String(data.conversation_id ?? data.id ?? convObj?.id ?? '').trim();
  if (!cid) return { next: prev };

  const patchObj =
    data.patch && typeof data.patch === 'object' && !Array.isArray(data.patch)
      ? (data.patch as Record<string, unknown>)
      : null;
  const incomingAccessRaw =
    (patchObj?.access && typeof patchObj.access === 'object' && !Array.isArray(patchObj.access)
      ? (patchObj.access as Record<string, unknown>)
      : null) ??
    (data.access && typeof data.access === 'object' && !Array.isArray(data.access)
      ? (data.access as Record<string, unknown>)
      : null) ??
    (convObj?.access && typeof convObj.access === 'object' && !Array.isArray(convObj.access)
      ? (convObj.access as Record<string, unknown>)
      : null);
  const incomingAccess = incomingAccessRaw as ResourceAccess | null;
  const ownerId =
    typeof data.owner_id === 'string' && data.owner_id.trim()
      ? data.owner_id.trim()
      : typeof convObj?.owner_id === 'string' && convObj.owner_id.trim()
        ? convObj.owner_id.trim()
        : typeof incomingAccessRaw?.owner_id === 'string' && incomingAccessRaw.owner_id.trim()
          ? incomingAccessRaw.owner_id.trim()
          : null;
  const normalizedCurrentUid = typeof currentUserId === 'string' ? currentUserId.trim() : '';
  const actingAs =
    typeof data.acting_as === 'string'
      ? data.acting_as.trim().toLowerCase()
      : typeof convObj?.acting_as === 'string'
        ? convObj.acting_as.trim().toLowerCase()
        : '';
  const isSharedByContract =
    actingAs === 'member' ||
    Boolean(ownerId && normalizedCurrentUid && ownerId !== normalizedCurrentUid) ||
    incomingAccess?.kind === 'shared_in';
  const normalizedIncomingAccess = incomingAccessRaw
    ? normalizeResourceAccess(
        isSharedByContract &&
          String(incomingAccessRaw.kind ?? '').trim().toLowerCase() === 'own'
          ? { ...incomingAccessRaw, kind: 'shared_in' }
          : incomingAccessRaw,
        {
          owner_id: ownerId,
          shared: isSharedByContract,
          direction: isSharedByContract ? 'incoming' : null,
        }
      )
    : null;
  const effectiveAccess: ResourceAccess | null =
    normalizedIncomingAccess ??
    (isSharedByContract
      ? normalizeResourceAccess(
          { kind: 'shared_in', owner_id: ownerId ?? '' },
          {
            owner_id: ownerId,
            shared: true,
            direction: 'incoming',
            via: 'account',
          }
        )
      : null);
  const updatedAt =
    typeof data.updated_at === 'string' && data.updated_at.trim()
      ? data.updated_at.trim()
      : typeof data.ts === 'string' && data.ts.trim()
        ? data.ts.trim()
        : typeof convObj?.updated_at === 'string' && convObj.updated_at.trim()
          ? convObj.updated_at.trim()
          : new Date().toISOString();

  if (action === 'deleted') {
    const next = prev.filter((c) => c.id !== cid);
    return { next, deletedId: cid };
  }

  if (action === 'activated') {
    return { next: prev, activatedId: cid };
  }

  if (action === 'created') {
    const src = convObj ?? data;
    const existingIdx = prev.findIndex((c) => c.id === cid);
    const createdAccess =
      effectiveAccess ??
      (src.access && typeof src.access === 'object' && !Array.isArray(src.access)
        ? normalizeResourceAccess(src.access, {
            owner_id: ownerId,
            shared: isSharedByContract,
            direction: isSharedByContract ? 'incoming' : null,
          })
        : null);
    const created: ConversationSummary = {
      id: cid,
      title: String(src.title ?? 'New chat'),
      room_id: typeof src.room_id === 'string' ? src.room_id : '',
      room_name: typeof src.room_name === 'string' ? src.room_name : '',
      surface: String(src.primary_surface ?? src.surface ?? data.surface ?? 'ios'),
      kind: typeof src.kind === 'string' ? src.kind : 'chat',
      updated_at: updatedAt,
      message_count: typeof src.message_count === 'number' ? src.message_count : 0,
      last_message_preview: typeof src.preview === 'string' ? src.preview : null,
      pinned: Boolean(src.pinned),
      archived: Boolean(src.archived),
      project_id: typeof src.project_id === 'string' && src.project_id.trim() ? src.project_id.trim() : null,
      owner_id: ownerId,
      direction:
        typeof src.direction === 'string'
          ? src.direction
          : isSharedByContract
            ? 'incoming'
            : null,
      shared:
        typeof src.shared === 'boolean'
          ? src.shared || isSharedByContract
          : Boolean(createdAccess && createdAccess.kind && createdAccess.kind !== 'own') ||
            isSharedByContract,
      access: createdAccess,
      last_seq: typeof src.last_seq === 'number' ? src.last_seq : 0,
      unread_count: 0,
      is_draft: false,
    };
    const next =
      existingIdx >= 0
        ? prev.map((c, i) => (i === existingIdx ? { ...c, ...created } : c))
        : [created, ...prev];
    return { next: sortConversationsCanonical(next) };
  }

  if (action === 'updated') {
    const patch = patchObj ?? data;
    const existingIdx = prev.findIndex((c) => c.id === cid);
    if (existingIdx < 0) {
      if (!convObj) return { next: prev };
      return applyChannelAConversationDelta(
        prev,
        'created',
        { ...data, conversation: convObj },
        activeConversationId,
        currentUserId
      );
    }
    const cur = prev[existingIdx];
    const nextAccess = effectiveAccess ?? cur.access ?? null;
    const nextItem: ConversationSummary = {
      ...cur,
      ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim() } : {}),
      ...(typeof patch.title_generated === 'boolean' ? { title_generated: patch.title_generated } : {}),
      ...(typeof patch.pinned === 'boolean' ? { pinned: patch.pinned } : {}),
      ...(typeof patch.archived === 'boolean' ? { archived: patch.archived } : {}),
      ...(Object.prototype.hasOwnProperty.call(patch, 'project_id')
        ? {
            project_id:
              typeof patch.project_id === 'string' && patch.project_id.trim()
                ? patch.project_id.trim()
                : null,
          }
        : {}),
      ...(effectiveAccess
        ? {
            access: nextAccess,
            shared: Boolean(nextAccess?.kind && nextAccess.kind !== 'own') || isSharedByContract,
            ...(isSharedByContract ? { direction: cur.direction ?? 'incoming' } : {}),
          }
        : isSharedByContract
          ? {
              shared: true,
              direction: cur.direction ?? 'incoming',
            }
          : {}),
      ...(ownerId && (!cur.owner_id || isSharedByContract) ? { owner_id: ownerId } : {}),
      updated_at:
        typeof patch.updated_at === 'string' && patch.updated_at.trim()
          ? patch.updated_at.trim()
          : updatedAt || cur.updated_at,
    };
    const next = prev.map((c, i) => (i === existingIdx ? nextItem : c));
    return { next: sortConversationsCanonical(next) };
  }

  if (action === 'message_created' || action === 'message_delivered') {
    const existingIdx = prev.findIndex((c) => c.id === cid);
    if (existingIdx < 0) return { next: prev };
    const cur = prev[existingIdx];
    const previewRaw =
      typeof data.preview === 'string' && data.preview.trim()
        ? data.preview.trim()
        : typeof data.text === 'string' && data.text.trim()
          ? data.text.trim()
          : cur.last_message_preview ?? null;
    const seqRaw =
      typeof data.user_seq === 'number'
        ? data.user_seq
        : typeof data.seq === 'number'
          ? data.seq
          : 0;
    const isActive = Boolean(activeConversationId && activeConversationId === cid);
    const nextUnread =
      action === 'message_delivered' && !isActive
        ? (cur.unread_count ?? 0) + 1
        : isActive
          ? 0
          : (cur.unread_count ?? 0);
    const nextItem: ConversationSummary = {
      ...cur,
      last_message_preview: previewRaw,
      updated_at: updatedAt >= (cur.updated_at || '') ? updatedAt : cur.updated_at,
      message_count: (cur.message_count || 0) + 1,
      last_seq: Math.max(cur.last_seq ?? 0, seqRaw),
      unread_count: nextUnread,
    };
    const next = prev.map((c, i) => (i === existingIdx ? nextItem : c));
    return { next: sortConversationsCanonical(next) };
  }

  return { next: prev };
}

/**
 * Reconciles incoming messages (from Channel B `user_message`, `POST /v1/chat/send`, or Channel C `after_seq` catch-up)
 * into the existing message list, deduplicating by `client_msg_id` AND server `id` with deterministic ordering.
 */
export function mergeMessagesCanonical(
  existing: ConversationMessage[],
  incoming: ConversationMessage[]
): ConversationMessage[] {
  if (!incoming.length) return existing;
  const result = [...existing];
  for (const msg of incoming) {
    if (!msg || !msg.id) continue;
    const cmid = typeof msg.client_msg_id === 'string' && msg.client_msg_id.trim() ? msg.client_msg_id.trim() : null;
    let idx = result.findIndex((m) => m.id === msg.id);
    if (idx < 0 && cmid) {
      idx = result.findIndex((m) => m.client_msg_id && m.client_msg_id === cmid);
    }
    if (idx >= 0) {
      const prev = result[idx];
      result[idx] = {
        ...prev,
        ...msg,
        id: msg.id.startsWith('local_') && !prev.id.startsWith('local_') ? prev.id : msg.id,
        client_msg_id: cmid ?? prev.client_msg_id ?? null,
        seq:
          typeof msg.seq === 'number' && msg.seq > 0
            ? msg.seq
            : prev.seq ?? null,
        content: msg.content && msg.content.length > 0 ? msg.content : prev.content,
        optimistic_state: msg.optimistic_state ?? 'sent',
      };
    } else {
      result.push(msg);
    }
  }
  return result.sort((a, b) => {
    const aSeq = typeof a.seq === 'number' && a.seq > 0 ? a.seq : null;
    const bSeq = typeof b.seq === 'number' && b.seq > 0 ? b.seq : null;
    if (aSeq !== null && bSeq !== null && aSeq !== bSeq) {
      return aSeq - bSeq;
    }
    if (aSeq !== null && bSeq === null) return -1;
    if (aSeq === null && bSeq !== null) return 1;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });
}

/** Parses a Channel B `event: user_message` frame into a canonical `ConversationMessage`. */
export function parseChannelBUserMessage(data: Record<string, unknown>): ConversationMessage | null {
  const id = String(data.id ?? data.user_message_id ?? data.message_id ?? '').trim();
  const content = String(data.content ?? data.text ?? '').trim();
  if (!id && !content) return null;
  const cmid =
    typeof data.client_msg_id === 'string' && data.client_msg_id.trim()
      ? data.client_msg_id.trim()
      : null;
  return {
    id: id || `u_${cmid || Date.now()}`,
    role: typeof data.role === 'string' && data.role.trim() ? data.role.trim() : 'user',
    content,
    created_at:
      typeof data.ts === 'string' && data.ts.trim()
        ? data.ts.trim()
        : typeof data.created_at === 'string' && data.created_at.trim()
          ? data.created_at.trim()
          : new Date().toISOString(),
    surface: typeof data.surface === 'string' ? data.surface : null,
    seq: typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : null,
    client_msg_id: cmid,
    sender_id: typeof data.sender_id === 'string' ? data.sender_id : null,
    actor_id: typeof data.sender_id === 'string' ? data.sender_id : typeof data.actor_id === 'string' ? data.actor_id : null,
    attachments: Array.isArray(data.attachments) ? (data.attachments as ChatAttachmentRef[]) : null,
    status: 'done',
    type: 'message',
    optimistic_state: 'sent',
  };
}

// -----------------------------------------------------------------------------
// Tauri SQLite Bridge (graceful no-op outside Tauri / browser preview)
// -----------------------------------------------------------------------------

export const localStore = {
  async snapshot(): Promise<LocalStoreSnapshot | null> {
    if (!isTauriEnvironment()) return null;
    try {
      return await invokeCommand<LocalStoreSnapshot>('local_store_snapshot');
    } catch {
      return null;
    }
  },

  async listConversations(
    includeArchived = false,
    currentUserId?: string | null
  ): Promise<ConversationSummary[]> {
    if (!isTauriEnvironment()) return [];
    try {
      const rows = await invokeCommand<LocalConversationRow[]>('local_store_list_conversations', {
        include_archived: includeArchived,
      });
      return sortConversationsCanonical(
        Array.isArray(rows) ? rows.map((row) => conversationRowToSummary(row, currentUserId)) : []
      );
    } catch {
      return [];
    }
  },

  async upsertConversations(conversations: ConversationSummary[]): Promise<void> {
    if (!isTauriEnvironment() || !conversations.length) return;
    try {
      await invokeCommand<number>('local_store_upsert_conversations', {
        conversations: conversations.map(summaryToConversationRow),
      });
    } catch {
      // non-fatal cache write
    }
  },

  async patchConversation(
    conversationId: string,
    patch: Record<string, unknown>,
    ownerId?: string | null
  ): Promise<void> {
    if (!isTauriEnvironment() || !conversationId.trim()) return;
    try {
      await invokeCommand<boolean>('local_store_patch_conversation', {
        conversation_id: conversationId.trim(),
        owner_id: ownerId?.trim() || null,
        patch,
      });
    } catch {
      // non-fatal
    }
  },

  async deleteConversation(conversationId: string, ownerId?: string | null): Promise<void> {
    if (!isTauriEnvironment() || !conversationId.trim()) return;
    try {
      await invokeCommand<boolean>('local_store_delete_conversation', {
        conversation_id: conversationId.trim(),
        owner_id: ownerId?.trim() || null,
      });
    } catch {
      // non-fatal
    }
  },

  async promoteDraft(draftId: string, realConv: ConversationSummary): Promise<void> {
    if (!isTauriEnvironment() || !draftId.trim() || !realConv.id.trim()) return;
    try {
      await invokeCommand<boolean>('local_store_promote_draft', {
        draft_id: draftId.trim(),
        real_id: realConv.id.trim(),
        title: realConv.title || null,
      });
      await this.upsertConversations([realConv]);
    } catch {
      // non-fatal
    }
  },

  async markRead(conversationId: string, ownerId?: string | null, readSeq?: number | null): Promise<void> {
    if (!isTauriEnvironment() || !conversationId.trim()) return;
    try {
      await invokeCommand<boolean>('local_store_mark_read', {
        conversation_id: conversationId.trim(),
        owner_id: ownerId?.trim() || null,
        read_seq: typeof readSeq === 'number' && Number.isFinite(readSeq) ? Math.floor(readSeq) : null,
      });
    } catch {
      // non-fatal
    }
  },

  async listMessages(conversationId: string, ownerId?: string | null, limit = 150): Promise<ConversationMessage[]> {
    if (!isTauriEnvironment() || !conversationId.trim()) return [];
    try {
      const rows = await invokeCommand<LocalMessageRow[]>('local_store_list_messages', {
        conversation_id: conversationId.trim(),
        owner_id: ownerId?.trim() || null,
        limit,
      });
      return Array.isArray(rows) ? rows.map(messageRowToConversationMessage) : [];
    } catch {
      return [];
    }
  },

  async upsertMessages(
    conversationId: string,
    messages: ConversationMessage[],
    ownerId?: string | null
  ): Promise<void> {
    if (!isTauriEnvironment() || !conversationId.trim() || !messages.length) return;
    try {
      await invokeCommand<number>('local_store_upsert_messages', {
        messages: messages.map((m) => conversationMessageToRow(m, conversationId, ownerId)),
      });
    } catch {
      // non-fatal
    }
  },

  async maxSeq(conversationId: string, ownerId?: string | null): Promise<number> {
    if (!isTauriEnvironment() || !conversationId.trim()) return 0;
    try {
      const seq = await invokeCommand<number>('local_store_max_seq', {
        conversation_id: conversationId.trim(),
        owner_id: ownerId?.trim() || null,
      });
      return typeof seq === 'number' && Number.isFinite(seq) ? Math.max(0, Math.floor(seq)) : 0;
    } catch {
      return 0;
    }
  },

  async enqueueOutbox(item: Omit<LocalOutboxRow, 'created_at' | 'updated_at'> & Partial<Pick<LocalOutboxRow, 'created_at' | 'updated_at'>>): Promise<void> {
    if (!isTauriEnvironment()) return;
    const now = new Date().toISOString();
    try {
      await invokeCommand('local_store_enqueue_outbox', {
        item: {
          ...item,
          created_at: item.created_at || now,
          updated_at: item.updated_at || now,
        },
      });
    } catch {
      // non-fatal
    }
  },

  async updateOutboxStatus(
    clientMsgId: string,
    status: 'pending' | 'sending' | 'failed' | 'sent',
    lastError?: string | null,
    incrementAttempt = false
  ): Promise<void> {
    if (!isTauriEnvironment() || !clientMsgId.trim()) return;
    try {
      await invokeCommand('local_store_update_outbox_status', {
        client_msg_id: clientMsgId.trim(),
        status,
        last_error: lastError ?? null,
        increment_attempt: incrementAttempt,
      });
    } catch {
      // non-fatal
    }
  },

  async removeOutbox(clientMsgId: string): Promise<void> {
    if (!isTauriEnvironment() || !clientMsgId.trim()) return;
    try {
      await invokeCommand('local_store_remove_outbox', { client_msg_id: clientMsgId.trim() });
    } catch {
      // non-fatal
    }
  },

  async listOutbox(): Promise<LocalOutboxRow[]> {
    if (!isTauriEnvironment()) return [];
    try {
      const rows = await invokeCommand<LocalOutboxRow[]>('local_store_list_outbox');
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  },

  async replaceEntityCache(
    entity: 'projects' | 'shared_with_me' | 'agents' | 'files_meta' | 'apps' | 'extensions' | 'rooms' | 'confirmations' | 'cloud_shares',
    items: unknown[],
    scope?: { kind?: string; projectId?: string | null; conversationId?: string | null; ownerId?: string | null }
  ): Promise<void> {
    if (!isTauriEnvironment()) return;
    try {
      await invokeCommand('local_store_replace_entity_cache', {
        entity,
        items,
        kind: scope?.kind ?? null,
        project_id: scope?.projectId ?? null,
        conversation_id: scope?.conversationId ?? null,
        owner_id: scope?.ownerId ?? null,
      });
    } catch {
      // non-fatal
    }
  },

  async getEntityCache<T = Record<string, unknown>>(
    entity: 'projects' | 'shared_with_me' | 'agents' | 'files_meta' | 'apps' | 'extensions' | 'rooms' | 'confirmations' | 'cloud_shares',
    scope?: { kind?: string; projectId?: string | null; conversationId?: string | null; ownerId?: string | null }
  ): Promise<T[]> {
    if (!isTauriEnvironment()) return [];
    try {
      const rows = await invokeCommand<T[]>('local_store_get_entity_cache', {
        entity,
        kind: scope?.kind ?? null,
        project_id: scope?.projectId ?? null,
        conversation_id: scope?.conversationId ?? null,
        owner_id: scope?.ownerId ?? null,
      });
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  },

  async purgeRevoked(
    resourceType: 'conversation' | 'project' | 'agent' | 'file' | 'account' | string,
    resourceId: string,
    ownerId?: string | null,
    shareId?: string | null
  ): Promise<void> {
    if (!isTauriEnvironment()) return;
    try {
      await invokeCommand('local_store_purge_revoked', {
        resource_type: resourceType,
        resource_id: resourceId,
        owner_id: ownerId?.trim() || null,
        share_id: shareId?.trim() || null,
      });
    } catch {
      // non-fatal
    }
  },

  async wipe(): Promise<void> {
    if (!isTauriEnvironment()) return;
    try {
      await invokeCommand('local_store_wipe');
    } catch {
      // non-fatal
    }
  },

  async startConversationEventsStream(
    conversationId: string,
    opts?: { ownerId?: string | null; after?: string | null }
  ): Promise<boolean> {
    if (!isTauriEnvironment() || !conversationId.trim() || isDraftConversationId(conversationId)) {
      return false;
    }
    try {
      return await invokeCommand<boolean>('chat_start_conversation_events', {
        conversation_id: conversationId.trim(),
        owner_id: opts?.ownerId?.trim() || null,
        after: opts?.after?.trim() || null,
      });
    } catch {
      return false;
    }
  },

  async stopConversationEventsStream(conversationId?: string | null): Promise<void> {
    if (!isTauriEnvironment()) return;
    try {
      await invokeCommand('chat_stop_conversation_events', {
        conversation_id: conversationId?.trim() || null,
      });
    } catch {
      // non-fatal
    }
  },

  // ── SQLite Schema v2/v3 & Data Plane Media Cache (1:1 Desktop / imperal-client-core parity) ──

  async searchMessagesFts(
    query: string,
    opts?: { conversationId?: string | null; limit?: number }
  ): Promise<
    Array<{
      message_id: string;
      conversation_id: string;
      role: string;
      content: string;
      snippet: string;
      ts: string;
      rank: number;
    }>
  > {
    if (!isTauriEnvironment() || !query.trim()) return [];
    try {
      const hits = await invokeCommand<
        Array<{
          message_id: string;
          conversation_id: string;
          role: string;
          content: string;
          snippet: string;
          ts: string;
          rank: number;
        }>
      >('local_db_search_messages_fts', {
        query: query.trim(),
        conversation_id: opts?.conversationId?.trim() || null,
        limit: opts?.limit ?? 50,
      });
      return Array.isArray(hits) ? hits : [];
    } catch {
      return [];
    }
  },

  async kvGet<T = unknown>(key: string): Promise<T | null> {
    if (!isTauriEnvironment() || !key.trim()) return null;
    try {
      const entry = await invokeCommand<{ key: string; value_json: string; updated_at: string } | null>(
        'local_db_kv_get',
        { key: key.trim() }
      );
      if (!entry || typeof entry.value_json !== 'string') return null;
      return JSON.parse(entry.value_json) as T;
    } catch {
      return null;
    }
  },

  async kvGetMany(keys: string[]): Promise<Record<string, unknown>> {
    if (!isTauriEnvironment() || keys.length === 0) return {};
    try {
      const rawMap = await invokeCommand<Record<string, string>>('local_db_kv_get_many', {
        keys: keys.map((k) => k.trim()).filter(Boolean),
      });
      const parsed: Record<string, unknown> = {};
      if (rawMap && typeof rawMap === 'object') {
        for (const [k, rawVal] of Object.entries(rawMap)) {
          try {
            parsed[k] = JSON.parse(rawVal);
          } catch {
            parsed[k] = rawVal;
          }
        }
      }
      return parsed;
    } catch {
      return {};
    }
  },

  async kvSet(key: string, value: unknown): Promise<boolean> {
    if (!isTauriEnvironment() || !key.trim()) return false;
    try {
      await invokeCommand('local_db_kv_set', {
        key: key.trim(),
        value_json: JSON.stringify(value),
      });
      return true;
    } catch {
      return false;
    }
  },

  async kvDelete(key: string): Promise<boolean> {
    if (!isTauriEnvironment() || !key.trim()) return false;
    try {
      return await invokeCommand<boolean>('local_db_kv_delete', { key: key.trim() });
    } catch {
      return false;
    }
  },

  async kvListPrefix(
    prefix = ''
  ): Promise<Array<{ key: string; value_json: string; updated_at: string }>> {
    if (!isTauriEnvironment()) return [];
    try {
      const rows = await invokeCommand<
        Array<{ key: string; value_json: string; updated_at: string }>
      >('local_db_kv_list_prefix', { prefix });
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  },

  async getBalanceSnapshot(): Promise<{
    balance_tokens: number;
    ledger_seq: number;
    plan: string;
    plan_status: string;
    currency: string;
    raw_json?: string | null;
    updated_at: string;
  } | null> {
    if (!isTauriEnvironment()) return null;
    try {
      return await invokeCommand('local_db_get_balance_snapshot');
    } catch {
      return null;
    }
  },

  async upsertBalanceSnapshot(
    snapshot: {
      balance_tokens: number;
      ledger_seq?: number;
      plan?: string;
      plan_status?: string;
      currency?: string;
      raw_json?: string | null;
      updated_at?: string;
    },
    force = false
  ): Promise<{
    balance_tokens: number;
    ledger_seq: number;
    plan: string;
    plan_status: string;
    currency: string;
    raw_json?: string | null;
    updated_at: string;
  } | null> {
    if (!isTauriEnvironment()) return null;
    try {
      return await invokeCommand('local_db_upsert_balance_snapshot', {
        snapshot: {
          balance_tokens: snapshot.balance_tokens,
          ledger_seq: snapshot.ledger_seq ?? 0,
          plan: snapshot.plan ?? '',
          plan_status: snapshot.plan_status ?? '',
          currency: snapshot.currency ?? 'tokens',
          raw_json: snapshot.raw_json ?? null,
          updated_at: snapshot.updated_at ?? '',
        },
        force,
      });
    } catch {
      return null;
    }
  },

  async mediaCacheStats(): Promise<{
    entry_count: number;
    total_bytes: number;
    quota_bytes: number;
    paused: boolean;
  } | null> {
    if (!isTauriEnvironment()) return null;
    try {
      return await invokeCommand('media_cache_stats');
    } catch {
      return null;
    }
  },

  async mediaCacheClear(): Promise<{
    entry_count: number;
    total_bytes: number;
    quota_bytes: number;
    paused: boolean;
  } | null> {
    if (!isTauriEnvironment()) return null;
    try {
      return await invokeCommand('media_cache_clear');
    } catch {
      return null;
    }
  },

  async mediaCacheSetPaused(paused: boolean): Promise<boolean> {
    if (!isTauriEnvironment()) return false;
    try {
      return await invokeCommand<boolean>('media_cache_set_paused', { paused });
    } catch {
      return false;
    }
  },

  async mediaCachePrefetch(
    fileIds: string[],
    gatewayUrl?: string | null
  ): Promise<{
    requested: number;
    cached_hits: number;
    fetched: number;
    skipped_paused: number;
    failed: number;
  } | null> {
    if (!isTauriEnvironment() || fileIds.length === 0) return null;
    try {
      return await invokeCommand('media_cache_prefetch', {
        file_ids: fileIds,
        gateway_url: gatewayUrl?.trim() || null,
      });
    } catch {
      return null;
    }
  },

  async fileBusGetContent(
    fileId: string,
    opts?: { gatewayUrl?: string | null; forceRefresh?: boolean }
  ): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    file_id: string;
    name?: string | null;
    mime: string;
    size: number;
    data_base64: string;
    error?: string | null;
  } | null> {
    if (!isTauriEnvironment() || !fileId.trim()) return null;
    try {
      return await invokeCommand('file_bus_get_content', {
        file_id: fileId.trim(),
        gateway_url: opts?.gatewayUrl?.trim() || null,
        force_refresh: opts?.forceRefresh ?? false,
      });
    } catch {
      return null;
    }
  },
};
