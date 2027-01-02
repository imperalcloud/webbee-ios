import { getClientSurface } from '../../features/mobile/platform';
import { normalizeResourceAccess, resolveResourceAccess } from '../access';
import type {
  CentralShareCreatePayload,
  CentralShareGrant,
  CentralShareGranteeKind,
  CentralShareListResult,
  CentralShareMutationResult,
  CentralShareRevokeResult,
  CentralShareRight,
  CentralShareRole,
  PresenceHeartbeatPayload,
  PresenceParticipant,
  PresenceSnapshot,
  ResourceAccess,
  SharedWithMeItem,
  SharedWithMeResponse,
  ShareOpenResponse,
  ShareResendResponse,
} from '../../types';
import { ApiRequestError, type ApiTransport } from './types';

function normalizeShareRight(raw: unknown): CentralShareRight {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (s) {
    case 'view':
    case 'read':
    case 'viewer':
      return 'view';
    case 'work':
    case 'write':
    case 'commenter':
    case 'editor':
      return 'work';
    case 'decide':
    case 'approve':
      return 'decide';
    case 'manage':
    case 'admin':
    case 'owner':
      return 'manage';
    default:
      return 'view';
  }
}

function normalizeCentralShare(raw: unknown): CentralShareGrant | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const str = (v: unknown): string | undefined =>
    typeof v === 'string' && v.trim() ? v.trim() : undefined;
  const id = str(obj.id) ?? str(obj.share_id) ?? str(obj.grant_id);
  const resourceId = str(obj.resource_id) ?? str(obj.target_id) ?? '';
  if (!id) return null;
  const right = normalizeShareRight(obj.right ?? obj.role ?? obj.permission);
  const rawKind = (
    str(obj.grantee_kind) ??
    str(obj.grantee_type) ??
    str(obj.subject_type) ??
    'user'
  ).toLowerCase();
  const granteeKind: CentralShareGranteeKind =
    rawKind === 'agent' || rawKind === 'bot' ? 'agent' : 'user';
  const inviteEmail = str(obj.invite_email) ?? str(obj.grantee_email) ?? str(obj.email) ?? null;
  const granteeId = str(obj.grantee_id) ?? str(obj.subject_id) ?? inviteEmail ?? null;
  const resourceLabel =
    str(obj.resource_label) ?? str(obj.resource_title) ?? str(obj.title) ?? str(obj.label) ?? null;
  const status = str(obj.status) ?? (obj.revoked ? 'revoked' : 'active');
  const ownerId = str(obj.owner_id) ?? str(obj.granted_by) ?? null;
  const ownerLabel =
    str(obj.owner_label) ?? str(obj.granted_by_label) ?? str(obj.owner_email) ?? null;
  const direction = str(obj.direction) ?? 'outgoing';
  const access = normalizeResourceAccess(obj.access, {
    owner_id: ownerId,
    owner_label: ownerLabel,
    my_right: right,
    my_role: right,
    direction,
    share_id: id,
    shared: true,
    via: str(obj.via) ?? 'direct',
  });
  return {
    id,
    resource_type: str(obj.resource_type) ?? str(obj.kind) ?? 'conversation',
    resource_id: resourceId,
    resource_label: resourceLabel,
    resource_title: resourceLabel,
    right,
    role: right,
    grantee_kind: granteeKind,
    grantee_type: str(obj.grantee_type) ?? granteeKind,
    grantee_id: granteeId,
    invite_email: inviteEmail,
    grantee_email: inviteEmail,
    grantee_label: str(obj.grantee_label) ?? inviteEmail ?? granteeId ?? null,
    owner_id: ownerId ?? access?.owner_id ?? null,
    owner_label: ownerLabel ?? access?.owner_label ?? null,
    granted_by: str(obj.granted_by) ?? ownerId ?? null,
    granted_by_label: ownerLabel,
    direction,
    status,
    surface: str(obj.surface) ?? null,
    constraints:
      obj.constraints && typeof obj.constraints === 'object' && !Array.isArray(obj.constraints)
        ? (obj.constraints as Record<string, unknown>)
        : null,
    share_url: str(obj.share_url) ?? str(obj.url) ?? str(obj.link) ?? null,
    expires_at:
      typeof obj.expires_at === 'string' || typeof obj.expires_at === 'number'
        ? obj.expires_at
        : null,
    created_at: str(obj.created_at) ?? null,
    updated_at: str(obj.updated_at) ?? null,
    revoked: Boolean(obj.revoked || status === 'revoked' || status === 'expired'),
    access: access ?? null,
  };
}

export function createSharingApi(t: ApiTransport) {
  async function answerCentralShare(
    shareId: string,
    action: 'accept' | 'decline'
  ): Promise<CentralShareMutationResult> {
    const cleanId = shareId.trim();
    try {
      const body = await t.request<Record<string, unknown>>(
        `/v1/shares/${encodeURIComponent(cleanId)}/${action}`,
        { method: 'POST' }
      );
      const rawShare =
        body && typeof body.share === 'object' && body.share !== null ? body.share : body;
      return {
        ok: true,
        status: 200,
        unsupported: false,
        share: normalizeCentralShare(rawShare),
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: err.status === 404 || err.status === 405 || err.status === 501,
          share: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        share: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const api = {
    async listCentralShares(params?: {
      resource_type?: string;
      resource_id?: string;
      direction?: 'all' | 'outgoing' | 'incoming';
      scope?: 'owned' | 'shared_with_me' | 'all';
    }): Promise<CentralShareListResult> {
      const qs = new URLSearchParams();
      if (params?.resource_type) qs.set('resource_type', params.resource_type);
      if (params?.resource_id) qs.set('resource_id', params.resource_id);
      const direction =
        params?.direction ??
        (params?.scope === 'owned'
          ? 'outgoing'
          : params?.scope === 'shared_with_me'
            ? 'incoming'
            : 'all');
      if (direction) qs.set('direction', direction);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      try {
        const body = await t.request<Record<string, unknown> | unknown[]>(`/v1/shares${suffix}`, {
          method: 'GET',
        });
        const rawList = Array.isArray(body)
          ? body
          : Array.isArray(body?.shares)
            ? body.shares
            : Array.isArray(body?.items)
              ? body.items
              : Array.isArray(body?.grants)
                ? body.grants
                : [];
        const shares = rawList
          .map((item) => normalizeCentralShare(item))
          .filter((s): s is CentralShareGrant => s !== null);
        const version =
          !Array.isArray(body) && typeof body?.version === 'number' ? body.version : undefined;
        return { ok: true, status: 200, unsupported: false, shares, version, error: null };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            shares: [],
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          shares: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async createCentralShare(
      payload: CentralShareCreatePayload
    ): Promise<CentralShareMutationResult> {
      const right = normalizeShareRight(payload.right ?? payload.role ?? 'view');
      const granteeKind: CentralShareGranteeKind =
        payload.grantee_kind === 'agent' || payload.grantee_type === 'agent' ? 'agent' : 'user';
      const granteeId = (payload.grantee_id || payload.grantee_email || '').trim();
      const bodyPayload: Record<string, unknown> = {
        resource_type: payload.resource_type,
        resource_id: payload.resource_id,
        grantee_kind: granteeKind,
        grantee_id: granteeId,
        right,
      };
      const resLabel = (payload.resource_label ?? payload.label ?? '').trim();
      if (resLabel) bodyPayload.resource_label = resLabel;
      const gLabel = (payload.grantee_label ?? '').trim();
      if (gLabel) bodyPayload.grantee_label = gLabel;
      if (payload.constraints && typeof payload.constraints === 'object') {
        bodyPayload.constraints = payload.constraints;
      }
      if (payload.expires_at) {
        bodyPayload.expires_at = payload.expires_at;
      }
      try {
        const body = await t.request<Record<string, unknown>>('/v1/shares', {
          method: 'POST',
          body: JSON.stringify(bodyPayload),
        });
        const rawShare =
          body && typeof body.share === 'object' && body.share !== null
            ? body.share
            : body && typeof body.grant === 'object' && body.grant !== null
              ? body.grant
              : body;
        return {
          ok: true,
          status: 201,
          unsupported: false,
          share: normalizeCentralShare(rawShare),
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            share: null,
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          share: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async updateCentralShare(
      shareId: string,
      patch: {
        right?: CentralShareRight;
        role?: CentralShareRole;
        constraints?: Record<string, unknown> | null;
        expires_at?: string | null;
        label?: string;
      }
    ): Promise<CentralShareMutationResult> {
      const bodyPatch: Record<string, unknown> = {};
      if (patch.right !== undefined || patch.role !== undefined) {
        bodyPatch.right = normalizeShareRight(patch.right ?? patch.role);
      }
      if (patch.constraints !== undefined) bodyPatch.constraints = patch.constraints;
      if (patch.expires_at !== undefined) bodyPatch.expires_at = patch.expires_at;
      try {
        const body = await t.request<Record<string, unknown>>(
          `/v1/shares/${encodeURIComponent(shareId.trim())}`,
          {
            method: 'PATCH',
            body: JSON.stringify(bodyPatch),
          }
        );
        const rawShare =
          body && typeof body.share === 'object' && body.share !== null
            ? body.share
            : body && typeof body.grant === 'object' && body.grant !== null
              ? body.grant
              : body;
        return {
          ok: true,
          status: 200,
          unsupported: false,
          share: normalizeCentralShare(rawShare),
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            share: null,
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          share: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async createCentralShareLink(
      shareId: string
    ): Promise<{ ok: boolean; url: string | null; error: string | null }> {
      const cleanId = shareId.trim();
      try {
        const body = await t.request<{ url?: string; link?: string; share_url?: string }>(
          `/v1/shares/${encodeURIComponent(cleanId)}/link`,
          { method: 'POST' }
        );
        const url = (body?.url || body?.link || body?.share_url || '').trim() || null;
        return { ok: Boolean(url), url, error: url ? null : 'Empty share link response' };
      } catch (err) {
        return {
          ok: false,
          url: null,
          error:
            err instanceof ApiRequestError
              ? err.detail
              : err instanceof Error
                ? err.message
                : String(err),
        };
      }
    },

    /**
     * GET /v1/shared-with-me — unified fast incoming shared inbox across projects, conversations, agents, files, accounts.
     * Gracefully falls back to GET /v1/shares?direction=incoming on 404/405/501 so older gateways continue working.
     */
    async listSharedWithMe(resourceType?: string): Promise<SharedWithMeResponse> {
      const cleanType = typeof resourceType === 'string' ? resourceType.trim() : '';
      const suffix = cleanType ? `?resource_type=${encodeURIComponent(cleanType)}` : '';
      const mapShareToItem = (raw: Record<string, unknown>): SharedWithMeItem | null => {
        const str = (v: unknown): string | undefined =>
          typeof v === 'string' && v.trim() ? v.trim() : undefined;
        const shareId = str(raw.share_id) ?? str(raw.id);
        const resourceId = str(raw.resource_id) ?? str(raw.target_id);
        const rType = str(raw.resource_type) ?? str(raw.kind);
        if (!shareId || !resourceId || !rType) return null;
        const right = normalizeShareRight(raw.right ?? raw.my_right ?? raw.role);
        const ownerId = str(raw.owner_id) ?? str(raw.granted_by) ?? '';
        const ownerLabel =
          str(raw.owner_label) ?? str(raw.granted_by_label) ?? str(raw.owner_email) ?? ownerId;
        const access = resolveResourceAccess({
          access: raw.access as ResourceAccess | null | undefined,
          owner_id: ownerId,
          owner_label: ownerLabel,
          my_right: right,
          my_role: str(raw.role) ?? str(raw.my_role) ?? right,
          direction: 'incoming',
          share_id: shareId,
          via: str(raw.via) ?? 'direct',
          shared: true,
        });
        return {
          share_id: shareId,
          resource_type: rType,
          resource_id: resourceId,
          resource_title:
            str(raw.resource_title) ??
            str(raw.resource_label) ??
            str(raw.title) ??
            str(raw.name) ??
            resourceId,
          owner_id: access.owner_id || ownerId,
          owner_label: access.owner_label || ownerLabel,
          right,
          role: access.role,
          status: str(raw.status) ?? (raw.revoked ? 'revoked' : 'active'),
          surface: str(raw.surface) ?? null,
          via: access.via,
          created_at: str(raw.created_at) ?? null,
          updated_at: str(raw.updated_at) ?? null,
          access,
        };
      };

      try {
        const body = await t.request<Record<string, unknown> | unknown[]>(
          `/v1/shared-with-me${suffix}`,
          { method: 'GET', silent: true }
        );
        const rawList = Array.isArray(body)
          ? body
          : Array.isArray(body?.items)
            ? body.items
            : Array.isArray(body?.shares)
              ? body.shares
              : Array.isArray(body?.data)
                ? body.data
                : [];
        const items = rawList
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          .map(mapShareToItem)
          .filter((x): x is SharedWithMeItem => x !== null);
        const counts =
          !Array.isArray(body) && body?.counts && typeof body.counts === 'object'
            ? (body.counts as SharedWithMeResponse['counts'])
            : undefined;
        return { ok: true, status: 200, unsupported: false, items, counts, error: null };
      } catch (err) {
        if (
          err instanceof ApiRequestError &&
          (err.status === 404 || err.status === 405 || err.status === 501)
        ) {
          const fallback = await api.listCentralShares({
            direction: 'incoming',
            ...(cleanType ? { resource_type: cleanType } : {}),
          });
          if (fallback.ok) {
            const items = fallback.shares
              .filter((s) => !s.revoked && s.status !== 'revoked' && s.status !== 'expired')
              .map((s) =>
                mapShareToItem({
                  share_id: s.id,
                  resource_type: s.resource_type,
                  resource_id: s.resource_id,
                  resource_title: s.resource_title ?? s.resource_label,
                  owner_id: s.owner_id ?? s.granted_by,
                  owner_label: s.owner_label ?? s.granted_by_label,
                  right: s.right,
                  role: s.role,
                  status: s.status,
                  surface: s.surface,
                  created_at: s.created_at,
                  updated_at: s.updated_at,
                  access: s.access,
                })
              )
              .filter((x): x is SharedWithMeItem => x !== null);
            return { ok: true, status: 200, unsupported: false, items, error: null };
          }
          return {
            ok: false,
            status: err.status,
            unsupported: true,
            items: [],
            error: err.detail,
          };
        }
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: false,
            items: [],
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          items: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async acceptCentralShare(shareId: string): Promise<CentralShareMutationResult> {
      return answerCentralShare(shareId, 'accept');
    },

    async declineCentralShare(shareId: string): Promise<CentralShareMutationResult> {
      return answerCentralShare(shareId, 'decline');
    },

    async resendCentralShare(shareId: string): Promise<ShareResendResponse> {
      const cleanId = shareId.trim();
      try {
        const body = await t.request<Record<string, unknown>>(
          `/v1/shares/${encodeURIComponent(cleanId)}/resend`,
          { method: 'POST' }
        );
        return {
          ok: body?.ok !== false,
          status: 200,
          share_id: cleanId,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return { ok: false, status: err.status, share_id: cleanId, error: err.detail };
        }
        return {
          ok: false,
          status: 0,
          share_id: cleanId,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async openCentralShare(shareId: string, ownerId?: string | null): Promise<ShareOpenResponse> {
      const cleanId = shareId.trim();
      const cleanOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
      const qs = cleanOwner ? `?owner=${encodeURIComponent(cleanOwner)}` : '';
      try {
        const body = await t.request<Record<string, unknown>>(
          `/v1/shares/${encodeURIComponent(cleanId)}/open${qs}`,
          { method: 'GET' }
        );
        const rawShare =
          body && typeof body.share === 'object' && body.share !== null ? body.share : body;
        const share = normalizeCentralShare(rawShare);
        const access = normalizeResourceAccess(body?.access ?? share?.access, {
          owner_id: share?.owner_id,
          owner_label: share?.owner_label,
          my_right: share?.right,
          share_id: cleanId,
          direction: 'incoming',
          shared: true,
        });
        return {
          ok: true,
          status: 200,
          share,
          resource_type:
            (typeof body?.resource_type === 'string' && body.resource_type.trim()) ||
            share?.resource_type ||
            null,
          resource_id:
            (typeof body?.resource_id === 'string' && body.resource_id.trim()) ||
            share?.resource_id ||
            null,
          owner_id:
            (typeof body?.owner_id === 'string' && body.owner_id.trim()) ||
            access?.owner_id ||
            share?.owner_id ||
            null,
          owner_label:
            (typeof body?.owner_label === 'string' && body.owner_label.trim()) ||
            access?.owner_label ||
            share?.owner_label ||
            null,
          access: access ?? null,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return { ok: false, status: err.status, error: err.detail };
        }
        return {
          ok: false,
          status: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async revokeCentralShare(shareId: string): Promise<CentralShareRevokeResult> {
      const cleanId = shareId.trim();
      try {
        await t.request(`/v1/shares/${encodeURIComponent(cleanId)}`, {
          method: 'DELETE',
        });
        return {
          ok: true,
          status: 200,
          unsupported: false,
          share_id: cleanId,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            share_id: cleanId,
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          share_id: cleanId,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async sendPresenceHeartbeat(
      payload: PresenceHeartbeatPayload
    ): Promise<{ ok: boolean; status: number; error?: string | null }> {
      const resourceType = payload.resource_type.trim();
      const resourceId = payload.resource_id.trim();
      if (!resourceType || !resourceId) {
        return { ok: false, status: 400, error: 'Missing resource_type or resource_id' };
      }
      const body: Record<string, string> = {
        resource_type: resourceType,
        resource_id: resourceId,
        surface: (payload.surface || getClientSurface()).trim(),
      };
      if (payload.owner_id?.trim()) body.owner_id = payload.owner_id.trim();
      if (payload.session_id?.trim()) body.session_id = payload.session_id.trim();
      if (payload.device_id?.trim()) body.device_id = payload.device_id.trim();
      if (payload.status?.trim()) body.status = payload.status.trim();
      try {
        await t.request('/v1/presence/heartbeat', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        return { ok: true, status: 200, error: null };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return { ok: false, status: err.status, error: err.detail };
        }
        return {
          ok: false,
          status: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async getResourcePresence(
      resourceType: string,
      resourceId: string,
      ownerId?: string | null
    ): Promise<PresenceSnapshot> {
      const cleanType = resourceType.trim();
      const cleanId = resourceId.trim();
      const cleanOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
      const qs = cleanOwner ? `?owner_id=${encodeURIComponent(cleanOwner)}` : '';
      try {
        const body = await t.request<Record<string, unknown>>(
          `/v1/presence/${encodeURIComponent(cleanType)}/${encodeURIComponent(cleanId)}${qs}`,
          { method: 'GET' }
        );
        const rawList = Array.isArray(body?.participants)
          ? body.participants
          : Array.isArray(body?.presence)
            ? body.presence
            : Array.isArray(body?.items)
              ? body.items
              : Array.isArray(body?.viewers)
                ? body.viewers
                : [];
        const participants: PresenceParticipant[] = [];
        for (const item of rawList) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
          participants.push({
            user_id: str(r.user_id) ?? str(r.uid) ?? str(r.actor_id),
            session_id: str(r.session_id),
            label:
              str(r.label) ??
              str(r.display_name) ??
              str(r.name) ??
              str(r.email) ??
              str(r.user_id),
            kind: str(r.kind) ?? (str(r.session_id) && !str(r.user_id) ? 'agent' : 'user'),
            surface: str(r.surface),
            status: str(r.status) ?? 'active',
            device_id: str(r.device_id),
            last_seen: str(r.last_seen) ?? str(r.updated_at),
          });
        }
        return {
          ok: true,
          status: 200,
          resource_type: cleanType,
          resource_id: cleanId,
          participants,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            resource_type: cleanType,
            resource_id: cleanId,
            participants: [],
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          resource_type: cleanType,
          resource_id: cleanId,
          participants: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };

  return api;
}
