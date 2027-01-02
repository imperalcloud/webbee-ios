import { applyBrowserAuthHeader, gatewayFetch } from '../bridge';
import { getClientSurface } from '../../features/mobile/platform';
import { normalizeResourceAccess } from '../access';
import type {
  ConversationSummary,
  ProjectMember,
  ProjectMembersResponse,
} from '../../types';
import { ApiRequestError, isDoorMissing, type ApiTransport } from './types';

export function createProjectsRoomsApi(t: ApiTransport) {
  const api = {
    async listSharedConversations(limit = 100): Promise<ConversationSummary[]> {
      const lim = Math.max(1, Math.min(200, Math.round(limit)));
      try {
        const body = await t.request<Record<string, unknown> | unknown[]>(
          `/v1/conversations/shared?limit=${lim}`,
          { method: 'GET', silent: true }
        );
        const rawList = Array.isArray(body)
          ? body
          : Array.isArray(body?.conversations)
            ? body.conversations
            : Array.isArray(body?.items)
              ? body.items
              : Array.isArray(body?.data)
                ? body.data
                : [];
        const out: ConversationSummary[] = [];
        for (const item of rawList) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
          const id = str(r.id) || str(r.conversation_id);
          if (!id) continue;
          const access = normalizeResourceAccess(r.access, {
            owner_id: str(r.owner_id) || null,
            owner_label: str(r.owner_label) || str(r.owner_email) || null,
            my_role: str(r.my_role) || str(r.role) || null,
            my_right: str(r.my_right) || str(r.right) || null,
            shared: true,
            direction: str(r.direction) || 'incoming',
            share_id: str(r.share_id) || null,
            via: str(r.via) || 'direct',
          });
          out.push({
            id,
            title: str(r.title) || str(r.name) || `Conversation ${id.slice(0, 8)}`,
            room_id: str(r.room_id),
            room_name: str(r.room_name),
            surface: str(r.surface) || str(r.primary_surface) || 'shared',
            updated_at: str(r.updated_at) || str(r.last_message_at) || new Date().toISOString(),
            message_count: typeof r.message_count === 'number' ? r.message_count : 0,
            last_message_preview: str(r.preview) || str(r.last_message_preview) || null,
            pinned: Boolean(r.pinned),
            archived: Boolean(r.archived),
            project_id: str(r.project_id) || null,
            owner_id: str(r.owner_id) || access?.owner_id || null,
            owner_label: str(r.owner_label) || str(r.owner_email) || access?.owner_label || null,
            my_role: str(r.my_role) || str(r.role) || access?.role || null,
            my_right: str(r.my_right) || str(r.right) || access?.right || null,
            direction: str(r.direction) || 'incoming',
            via: str(r.via) || access?.via || null,
            share_id: str(r.share_id) || access?.share_id || null,
            shared: true,
            access: access ?? null,
          });
        }
        return out;
      } catch (err) {
        if (err instanceof ApiRequestError && isDoorMissing(err)) return [];
        return [];
      }
    },

    async createConversation(
      title: string,
      _roomId?: string,
      projectId?: string | null
    ): Promise<Record<string, unknown>> {
      const cleanPid = typeof projectId === 'string' && projectId.trim() ? projectId.trim() : null;
      const body: Record<string, unknown> = { title, primary_surface: getClientSurface() };
      if (cleanPid) {
        body.project_id = cleanPid;
      }
      try {
        return await t.request('/v1/conversations', {
          method: 'POST',
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (cleanPid && err instanceof ApiRequestError && err.status === 422) {
          return t.request('/v1/conversations', {
            method: 'POST',
            body: JSON.stringify({ title, primary_surface: getClientSurface() }),
          });
        }
        throw err;
      }
    },

    async getAgentsRoom(): Promise<unknown> {
      return t.request('/v1/agents');
    },

    async renameConversation(conversationId: string, title: string): Promise<unknown> {
      return api.updateConversation(conversationId, { title });
    },

    async updateConversation(
      conversationId: string,
      patch: { title?: string; pinned?: boolean; archived?: boolean; project_id?: string | null }
    ): Promise<unknown> {
      const body: Record<string, unknown> = {};
      if (typeof patch.title === 'string') body.title = patch.title;
      if (typeof patch.pinned === 'boolean') body.pinned = patch.pinned;
      if (typeof patch.archived === 'boolean') body.archived = patch.archived;
      if (patch.project_id !== undefined) {
        body.project_id =
          patch.project_id === null
            ? null
            : typeof patch.project_id === 'string' && patch.project_id.trim()
              ? patch.project_id.trim()
              : null;
      }
      return t.request(`/v1/conversations/${encodeURIComponent(conversationId)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },

    async listChatProjects(opts?: {
      include_archived?: boolean;
      silent?: boolean;
    }): Promise<{
      ok: boolean;
      status: number;
      unsupported: boolean;
      version: number;
      projects: Array<Record<string, unknown>>;
      error?: string | null;
    }> {
      const qs = opts?.include_archived ? '?include_archived=true' : '?include_archived=false';
      try {
        const body = await t.request<Record<string, unknown>>(`/v1/chat/projects${qs}`, {
          method: 'GET',
        });
        const projects = Array.isArray(body?.projects)
          ? (body.projects as Array<Record<string, unknown>>)
          : Array.isArray(body)
            ? (body as Array<Record<string, unknown>>)
            : [];
        return {
          ok: true,
          status: 200,
          unsupported: false,
          version: typeof body?.version === 'number' ? body.version : 1,
          projects,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            version: 0,
            projects: [],
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          version: 0,
          projects: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async createChatProject(input: {
      name: string;
      description?: string | null;
      icon?: string | null;
      color?: string | null;
    }): Promise<{
      ok: boolean;
      status: number;
      unsupported: boolean;
      project: Record<string, unknown> | null;
      error?: string | null;
    }> {
      const payload: Record<string, unknown> = { name: input.name.trim() };
      if (input.description !== undefined) payload.description = input.description;
      if (input.icon !== undefined) payload.icon = input.icon;
      if (input.color !== undefined) payload.color = input.color;
      try {
        const body = await t.request<Record<string, unknown>>('/v1/chat/projects', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const proj =
          body && typeof body.project === 'object' && body.project !== null
            ? (body.project as Record<string, unknown>)
            : body;
        return { ok: true, status: 201, unsupported: false, project: proj, error: null };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            project: null,
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          project: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async updateChatProject(
      projectId: string,
      patch: {
        name?: string;
        description?: string | null;
        icon?: string | null;
        color?: string | null;
        archived?: boolean;
      }
    ): Promise<{
      ok: boolean;
      status: number;
      unsupported: boolean;
      project: Record<string, unknown> | null;
      error?: string | null;
    }> {
      try {
        const body = await t.request<Record<string, unknown>>(
          `/v1/chat/projects/${encodeURIComponent(projectId)}`,
          {
            method: 'PATCH',
            body: JSON.stringify(patch),
          }
        );
        const proj =
          body && typeof body.project === 'object' && body.project !== null
            ? (body.project as Record<string, unknown>)
            : body;
        return { ok: true, status: 200, unsupported: false, project: proj, error: null };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            project: null,
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          project: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async deleteChatProject(projectId: string): Promise<{
      ok: boolean;
      status: number;
      unsupported: boolean;
      deleted_id?: string | null;
      unassigned_conversations?: number;
      error?: string | null;
    }> {
      try {
        const body = await t.request<Record<string, unknown>>(
          `/v1/chat/projects/${encodeURIComponent(projectId)}`,
          { method: 'DELETE' }
        );
        return {
          ok: true,
          status: 200,
          unsupported: false,
          deleted_id: typeof body?.deleted_id === 'string' ? body.deleted_id : projectId,
          unassigned_conversations:
            typeof body?.unassigned_conversations === 'number'
              ? body.unassigned_conversations
              : 0,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async getProjectMembers(projectId: string): Promise<ProjectMembersResponse> {
      const cleanId = projectId.trim();
      try {
        const body = await t.request<Record<string, unknown>>(
          `/v1/chat/projects/${encodeURIComponent(cleanId)}/members`,
          { method: 'GET', silent: true }
        );
        const rawList = Array.isArray(body?.members) ? body.members : [];
        const members: ProjectMember[] = [];
        for (const item of rawList) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
          const label = str(r.label) || str(r.email) || str(r.user_id) || str(r.share_id);
          if (!label) continue;
          const surfaces = Array.isArray(r.surfaces)
            ? r.surfaces.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            : undefined;
          members.push({
            share_id: str(r.share_id) || null,
            kind: str(r.kind) || 'user',
            label,
            role: str(r.role) || str(r.right) || 'view',
            right: str(r.right) || str(r.role) || null,
            status: str(r.status) || 'active',
            is_you: Boolean(r.is_you),
            user_id: str(r.user_id) || null,
            online: typeof r.online === 'boolean' ? r.online : undefined,
            surfaces,
            surface: str(r.surface) || surfaces?.[0] || null,
          });
        }
        const ownerId =
          typeof body?.owner_id === 'string' && body.owner_id.trim() ? body.owner_id.trim() : null;
        const ownerLabel =
          typeof body?.owner_label === 'string' && body.owner_label.trim()
            ? body.owner_label.trim()
            : null;
        const myRole =
          typeof body?.my_role === 'string' && body.my_role.trim() ? body.my_role.trim() : null;
        const myRight =
          typeof body?.my_right === 'string' && body.my_right.trim() ? body.my_right.trim() : null;
        const access = normalizeResourceAccess(body?.access, {
          owner_id: ownerId,
          owner_label: ownerLabel,
          my_role: myRole,
          my_right: myRight,
          shared: members.length > 1 || (myRole !== null && myRole !== 'owner'),
        });
        return {
          ok: true,
          status: 200,
          unsupported: false,
          project_id:
            typeof body?.project_id === 'string' && body.project_id.trim()
              ? body.project_id.trim()
              : cleanId,
          owner_id: ownerId ?? access?.owner_id ?? null,
          owner_label: ownerLabel ?? access?.owner_label ?? null,
          my_role: myRole ?? access?.role ?? null,
          my_right: myRight ?? access?.right ?? null,
          access: access ?? null,
          members,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return {
            ok: false,
            status: err.status,
            unsupported: err.status === 404 || err.status === 405 || err.status === 501,
            project_id: cleanId,
            members: [],
            error: err.detail,
          };
        }
        return {
          ok: false,
          status: 0,
          unsupported: false,
          project_id: cleanId,
          members: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async deleteConversation(conversationId: string): Promise<{ ok: boolean }> {
      await t.request(`/v1/conversations/${encodeURIComponent(conversationId)}`, {
        method: 'DELETE',
      });
      return { ok: true };
    },

    async activateConversation(conversationId: string): Promise<unknown> {
      return t.request(`/v1/conversations/${encodeURIComponent(conversationId)}/activate`, {
        method: 'POST',
      });
    },

    async getOrchestraRooms(): Promise<{
      status: number;
      ok: boolean;
      version: number;
      rooms: Array<Record<string, unknown>>;
      detail?: unknown;
      error?: string | null;
    }> {
      const headers: Record<string, string> = { Accept: 'application/json' };
      applyBrowserAuthHeader(headers, t.getToken());
      const response = await gatewayFetch(`${t.getBaseUrl()}/v1/agents/rooms`, {
        method: 'GET',
        headers,
      });
      const status = response.status;
      let body: Record<string, unknown> = {};
      try {
        body = (await response.json()) as Record<string, unknown>;
      } catch {
        body = {};
      }
      if (response.ok) {
        return {
          status,
          ok: Boolean(body.ok ?? true),
          version: Number(body.version ?? 0) || 0,
          rooms: Array.isArray(body.rooms) ? (body.rooms as Array<Record<string, unknown>>) : [],
          detail: body.detail,
          error: null,
        };
      }
      const detail = body.detail;
      const error =
        typeof detail === 'string' && detail.trim()
          ? detail.trim()
          : detail &&
              typeof detail === 'object' &&
              typeof (detail as Record<string, unknown>).message === 'string'
            ? String((detail as Record<string, unknown>).message)
            : typeof body.error === 'string' && body.error.trim()
              ? body.error.trim()
              : status === 502
                ? 'kernel did not respond (502)'
                : status === 403
                  ? "a role is given with the user's own sign-in only (403)"
                  : `HTTP ${status}`;
      return { status, ok: false, version: 0, rooms: [], detail, error };
    },

    async getOrchestraSessionRooms(sessionId: string): Promise<{
      status: number;
      ok: boolean;
      version: number;
      in: Array<Record<string, unknown>>;
      detail?: unknown;
      error?: string | null;
    }> {
      const sid = (sessionId || '').trim();
      if (!sid) {
        return { status: 200, ok: true, version: 0, in: [], error: null };
      }
      const headers: Record<string, string> = { Accept: 'application/json' };
      applyBrowserAuthHeader(headers, t.getToken());
      const response = await gatewayFetch(
        `${t.getBaseUrl()}/v1/agents/rooms/of/${encodeURIComponent(sid)}`,
        {
          method: 'GET',
          headers,
        }
      );
      const status = response.status;
      let body: Record<string, unknown> = {};
      try {
        body = (await response.json()) as Record<string, unknown>;
      } catch {
        body = {};
      }
      if (response.ok) {
        return {
          status,
          ok: Boolean(body.ok ?? true),
          version: Number(body.version ?? 0) || 0,
          in: Array.isArray(body.in) ? (body.in as Array<Record<string, unknown>>) : [],
          detail: body.detail,
          error: null,
        };
      }
      const detail = body.detail;
      const error =
        typeof detail === 'string' && detail.trim()
          ? detail.trim()
          : detail &&
              typeof detail === 'object' &&
              typeof (detail as Record<string, unknown>).message === 'string'
            ? String((detail as Record<string, unknown>).message)
            : typeof body.error === 'string' && body.error.trim()
              ? body.error.trim()
              : status === 502
                ? 'kernel did not respond (502)'
                : status === 403
                  ? "a role is given with the user's own sign-in only (403)"
                  : `HTTP ${status}`;
      return { status, ok: false, version: 0, in: [], detail, error };
    },

    async actOrchestraRoom(params: {
      op: 'open' | 'join' | 'leave' | 'order';
      room: string;
      version: number;
      name?: string;
      goal?: string;
      board?: string;
      session?: string;
      role?: string;
      order?: string[];
    }): Promise<{
      status: number;
      ok: boolean;
      version: number;
      rooms: Array<Record<string, unknown>>;
      conflict: boolean;
      detail?: unknown;
      error?: string | null;
    }> {
      const body: Record<string, unknown> = {
        op: params.op,
        room: params.room,
        version: Math.trunc(params.version),
      };
      if (params.name !== undefined) body.name = params.name;
      if (params.goal !== undefined) body.goal = params.goal;
      if (params.board !== undefined) body.board = params.board;
      if (params.session !== undefined) body.session = params.session;
      if (params.role !== undefined) body.role = params.role;
      if (params.order !== undefined) body.order = params.order;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      applyBrowserAuthHeader(headers, t.getToken());
      const response = await gatewayFetch(`${t.getBaseUrl()}/v1/agents/rooms/act`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const status = response.status;
      let respBody: Record<string, unknown> = {};
      try {
        respBody = (await response.json()) as Record<string, unknown>;
      } catch {
        respBody = {};
      }
      const detail = respBody.detail;
      const detailObj =
        detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : null;
      if (response.ok) {
        return {
          status,
          ok: Boolean(respBody.ok ?? true),
          version: Number(respBody.version ?? 0) || 0,
          rooms: Array.isArray(respBody.rooms)
            ? (respBody.rooms as Array<Record<string, unknown>>)
            : [],
          conflict: false,
          detail,
          error: null,
        };
      }
      const conflict = status === 409 || Boolean(detailObj?.conflict);
      const conflictVersion = Number(detailObj?.version ?? respBody.version ?? 0) || 0;
      const conflictRooms = Array.isArray(detailObj?.rooms)
        ? (detailObj!.rooms as Array<Record<string, unknown>>)
        : Array.isArray(respBody.rooms)
          ? (respBody.rooms as Array<Record<string, unknown>>)
          : [];
      const error =
        typeof detail === 'string' && detail.trim()
          ? detail.trim()
          : detailObj && typeof detailObj.message === 'string' && detailObj.message.trim()
            ? detailObj.message.trim()
            : detailObj && typeof detailObj.error === 'string' && detailObj.error.trim()
              ? detailObj.error.trim()
              : typeof respBody.error === 'string' && respBody.error.trim()
                ? respBody.error.trim()
                : status === 409
                  ? 'version conflict (409)'
                  : status === 502
                    ? 'kernel did not respond (502)'
                    : status === 403
                      ? "a role is given with the user's own sign-in only (403)"
                      : `HTTP ${status}`;
      return {
        status,
        ok: false,
        version: conflictVersion,
        rooms: conflictRooms,
        conflict,
        detail,
        error,
      };
    },
  };

  return api;
}
