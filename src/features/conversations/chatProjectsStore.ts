// Cloud-first Chat Projects (Groups) & Pinned Mirror Store for Webbee Mobile (iOS / Android)
// Canonical gateway contract (1-to-1 with webbee-code-desktop & auth.imperal.io):
// - GET    /v1/chat/projects?include_archived=false -> { projects: ChatProject[], version: 1 }
// - POST   /v1/chat/projects { name, description?, icon?, color? } -> 201 ChatProject
// - PATCH  /v1/chat/projects/{project_id} { name?, description?, icon?, color?, archived? } -> 200 ChatProject
// - DELETE /v1/chat/projects/{project_id} -> 200 { ok, deleted_id, unassigned_conversations }
// - GET/POST/PATCH /v1/conversations -> project_id: string | null + pinned: boolean
//
// Behaviour:
// - Cloud (/v1/chat/projects + conversation.project_id) is source of truth when supported.
// - localStorage (`webbee_chat_projects_v1`) acts as optimistic/offline cache.
// - On first HTTP 200 from GET /v1/chat/projects, performs one-time migration (`migrated_v1`)
//   of any locally created projects (deduped by lowercased name) & thread assignments.
// - While gateway returns 404/405/501 (`unsupported: true`), works smoothly on cache without errors.

import { api } from '../../lib/api';
import { normalizeResourceAccess } from '../../lib/access';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import type {
  ChatProject as CanonicalChatProject,
  ChatProjectDeleteApiResult,
  ChatProjectMutationApiResult,
  ChatProjectsListApiResult,
} from '../../types';

export type ChatProject = CanonicalChatProject;

export interface ChatProjectsState {
  projects: ChatProject[];
  /** Maps conversationId -> projectId */
  convProjectMap: Record<string, string>;
  /** Local mirror of pinned conversation ids (synced with PATCH /v1/conversations/{id}) */
  pinnedIds: string[];
  /** True once local-only projects/assignments have been migrated to cloud */
  migrated_v1?: boolean;
  /** Cloud contract availability observed on this session */
  cloudStatus?: 'unknown' | 'synced' | 'unsupported';
  /** Monotonic cloud projects version from GET /v1/chat/projects */
  cloudVersion?: number;
}

export interface ChatProjectsTransport {
  listProjects: (opts?: { include_archived?: boolean }) => Promise<ChatProjectsListApiResult>;
  createProject: (input: {
    name: string;
    description?: string | null;
    icon?: string | null;
    color?: string | null;
  }) => Promise<ChatProjectMutationApiResult>;
  updateProject: (
    projectId: string,
    patch: {
      name?: string;
      description?: string | null;
      icon?: string | null;
      color?: string | null;
      archived?: boolean;
    }
  ) => Promise<ChatProjectMutationApiResult>;
  deleteProject: (projectId: string) => Promise<ChatProjectDeleteApiResult>;
  updateConversationProject: (
    conversationId: string,
    projectId: string | null
  ) => Promise<{ ok: boolean; unsupported?: boolean; error?: string }>;
}

const STORAGE_KEY = 'webbee_chat_projects_v1';
const MIGRATED_KEY = 'webbee_chat_projects_migrated_v1';
const DEFAULT_COLORS = [
  'var(--imp-ws-byo-1)',
  'var(--imp-ws-byo-2)',
  'var(--imp-ws-byo-3)',
  'var(--imp-ws-byo-4)',
  'var(--imp-ws-byo-5)',
  'var(--imp-ws-byo-6)',
];

function parseCreatedAtMs(iso?: string | null, fallback?: number): number {
  if (typeof fallback === 'number' && Number.isFinite(fallback)) return fallback;
  if (iso) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return ms;
  }
  return Date.now();
}

export function normalizeChatProject(raw: Record<string, unknown>, fallbackIdx = 0): ChatProject | null {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!id || !name) return null;
  const createdAtIso = typeof raw.created_at === 'string' ? raw.created_at : null;
  const updatedAtIso = typeof raw.updated_at === 'string' ? raw.updated_at : createdAtIso;
  const legacyCreatedAt = typeof raw.createdAt === 'number' ? raw.createdAt : undefined;
  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() ? v.trim() : null;
  const access = normalizeResourceAccess(raw.access, {
    owner_id: str(raw.owner_id),
    owner_label: str(raw.owner_label),
    my_role: str(raw.my_role) ?? str(raw.role),
    my_right: str(raw.my_right) ?? str(raw.right),
    role: str(raw.role),
    shared: typeof raw.shared === 'boolean' ? raw.shared : undefined,
    direction: str(raw.direction),
    share_id: str(raw.share_id),
    via: str(raw.via),
  });
  const shared =
    typeof raw.shared === 'boolean'
      ? raw.shared
      : access
        ? access.kind !== 'own'
        : false;
  return {
    id,
    name,
    description: typeof raw.description === 'string' ? raw.description : null,
    icon: typeof raw.icon === 'string' ? raw.icon : null,
    color:
      typeof raw.color === 'string' && raw.color.trim()
        ? raw.color.trim()
        : DEFAULT_COLORS[fallbackIdx % DEFAULT_COLORS.length],
    archived: Boolean(raw.archived),
    owner_id: str(raw.owner_id) ?? access?.owner_id ?? null,
    owner_label: str(raw.owner_label) ?? access?.owner_label ?? null,
    role: str(raw.role) ?? str(raw.my_role) ?? access?.role ?? 'owner',
    my_role: str(raw.my_role) ?? str(raw.role) ?? access?.role ?? null,
    my_right: str(raw.my_right) ?? str(raw.right) ?? access?.right ?? null,
    direction:
      str(raw.direction) ??
      (access?.kind === 'shared_in'
        ? 'incoming'
        : access?.kind === 'shared_out'
          ? 'outgoing'
          : null),
    via: str(raw.via) ?? access?.via ?? null,
    share_id: str(raw.share_id) ?? access?.share_id ?? null,
    shared,
    member_count: typeof raw.member_count === 'number' && raw.member_count > 0 ? raw.member_count : 1,
    access: access ?? null,
    created_at: createdAtIso,
    updated_at: updatedAtIso,
    createdAt: parseCreatedAtMs(createdAtIso, legacyCreatedAt),
  };
}

export function createEmptyProjectsState(): ChatProjectsState {
  return {
    projects: [],
    convProjectMap: {},
    pinnedIds: [],
    migrated_v1: false,
    cloudStatus: 'unknown',
    cloudVersion: 0,
  };
}

function readMigratedFlag(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    return window.localStorage.getItem(MIGRATED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeMigratedFlag(value: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (value) {
      window.localStorage.setItem(MIGRATED_KEY, '1');
    } else {
      window.localStorage.removeItem(MIGRATED_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function loadChatProjectsState(): ChatProjectsState {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createEmptyProjectsState();
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const migratedFlag = readMigratedFlag();
    if (!raw) {
      return { ...createEmptyProjectsState(), migrated_v1: migratedFlag };
    }
    const parsed = JSON.parse(raw) as Partial<ChatProjectsState>;
    const projects: ChatProject[] = Array.isArray(parsed.projects)
      ? parsed.projects
          .map((p, idx) =>
            p && typeof p === 'object' ? normalizeChatProject(p as unknown as Record<string, unknown>, idx) : null
          )
          .filter((p): p is ChatProject => p !== null)
      : [];
    const validProjectIds = new Set(projects.map((p) => p.id));
    const convProjectMap: Record<string, string> = {};
    if (parsed.convProjectMap && typeof parsed.convProjectMap === 'object') {
      for (const [convId, projId] of Object.entries(parsed.convProjectMap)) {
        if (typeof projId === 'string' && validProjectIds.has(projId)) {
          convProjectMap[convId] = projId;
        }
      }
    }
    const pinnedIds = Array.isArray(parsed.pinnedIds)
      ? Array.from(new Set(parsed.pinnedIds.filter((id): id is string => typeof id === 'string' && id.length > 0)))
      : [];
    return {
      projects,
      convProjectMap,
      pinnedIds,
      migrated_v1: Boolean(parsed.migrated_v1) || migratedFlag,
      cloudStatus:
        parsed.cloudStatus === 'synced' || parsed.cloudStatus === 'unsupported'
          ? parsed.cloudStatus
          : 'unknown',
      cloudVersion: typeof parsed.cloudVersion === 'number' ? parsed.cloudVersion : 0,
    };
  } catch {
    return createEmptyProjectsState();
  }
}

export function saveChatProjectsState(state: ChatProjectsState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (state.migrated_v1) {
      writeMigratedFlag(true);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function createProject(state: ChatProjectsState, name: string): {
  state: ChatProjectsState;
  project: ChatProject | null;
} {
  const trimmed = name.trim();
  if (!trimmed) return { state, project: null };
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const id = `proj_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const color = DEFAULT_COLORS[state.projects.length % DEFAULT_COLORS.length];
  const project: ChatProject = {
    id,
    name: trimmed,
    description: null,
    icon: null,
    color,
    archived: false,
    role: 'owner',
    shared: false,
    member_count: 1,
    created_at: nowIso,
    updated_at: nowIso,
    createdAt: now,
  };
  return {
    state: {
      ...state,
      projects: [...state.projects, project],
    },
    project,
  };
}

export const addChatProject = (state: ChatProjectsState, name: string) => {
  const res = createProject(state, name);
  return { next: res.state, project: res.project };
};

export function renameProject(
  state: ChatProjectsState,
  projectId: string,
  newName: string
): ChatProjectsState {
  const trimmed = newName.trim();
  if (!trimmed) return state;
  const nowIso = new Date().toISOString();
  return {
    ...state,
    projects: state.projects.map((p) =>
      p.id === projectId ? { ...p, name: trimmed, updated_at: nowIso } : p
    ),
  };
}

export const renameChatProject = renameProject;

export function deleteProject(
  state: ChatProjectsState,
  projectId: string
): ChatProjectsState {
  const nextMap: Record<string, string> = {};
  for (const [convId, pid] of Object.entries(state.convProjectMap)) {
    if (pid !== projectId) {
      nextMap[convId] = pid;
    }
  }
  return {
    ...state,
    projects: state.projects.filter((p) => p.id !== projectId),
    convProjectMap: nextMap,
  };
}

export const deleteChatProject = deleteProject;

export function assignConversationToProject(
  state: ChatProjectsState,
  conversationId: string,
  projectId: string | null
): ChatProjectsState {
  if (!conversationId) return state;
  const nextMap = { ...state.convProjectMap };
  if (!projectId) {
    delete nextMap[conversationId];
  } else if (state.projects.some((p) => p.id === projectId)) {
    nextMap[conversationId] = projectId;
  }
  return {
    ...state,
    convProjectMap: nextMap,
  };
}

export function setConversationPinnedLocal(
  state: ChatProjectsState,
  conversationId: string,
  pinned: boolean
): ChatProjectsState {
  if (!conversationId) return state;
  const set = new Set(state.pinnedIds);
  if (pinned) {
    set.add(conversationId);
  } else {
    set.delete(conversationId);
  }
  return {
    ...state,
    pinnedIds: Array.from(set),
  };
}

export function mergeServerPinnedIds(
  state: ChatProjectsState,
  conversations: Array<{ id: string; pinned?: boolean; project_id?: string | null }>
): ChatProjectsState {
  let pinnedChanged = false;
  const set = new Set(state.pinnedIds);
  for (const conv of conversations) {
    if (typeof conv.pinned === 'boolean') {
      const has = set.has(conv.id);
      if (conv.pinned && !has) {
        set.add(conv.id);
        pinnedChanged = true;
      } else if (!conv.pinned && has) {
        set.delete(conv.id);
        pinnedChanged = true;
      }
    }
  }

  // If cloud projects are synced, also keep convProjectMap aligned with server conversation.project_id
  let mapChanged = false;
  const nextMap = { ...state.convProjectMap };
  if (state.cloudStatus === 'synced') {
    const validIds = new Set(state.projects.map((p) => p.id));
    for (const conv of conversations) {
      if (conv.project_id === undefined) continue;
      const serverPid =
        typeof conv.project_id === 'string' && conv.project_id.trim() && validIds.has(conv.project_id.trim())
          ? conv.project_id.trim()
          : null;
      const cur = nextMap[conv.id] ?? null;
      if (serverPid !== cur) {
        if (serverPid) {
          nextMap[conv.id] = serverPid;
        } else {
          delete nextMap[conv.id];
        }
        mapChanged = true;
      }
    }
  }

  if (!pinnedChanged && !mapChanged) return state;
  return {
    ...state,
    pinnedIds: pinnedChanged ? Array.from(set) : state.pinnedIds,
    convProjectMap: mapChanged ? nextMap : state.convProjectMap,
  };
}

export function removeConversationFromProjects(
  state: ChatProjectsState,
  conversationId: string
): ChatProjectsState {
  const nextMap = { ...state.convProjectMap };
  delete nextMap[conversationId];
  return {
    ...state,
    convProjectMap: nextMap,
    pinnedIds: state.pinnedIds.filter((id) => id !== conversationId),
  };
}

// ─── Cloud Transport (Tauri Rust IPC on iOS/Desktop, ApiClient in Browser) ───

export function getDefaultChatProjectsTransport(): ChatProjectsTransport {
  if (isTauriEnvironment()) {
    return {
      async listProjects(opts) {
        const res = await invokeCommand<ChatProjectsListApiResult>('list_chat_projects', {
          include_archived: Boolean(opts?.include_archived),
        });
        const projects = Array.isArray(res?.projects)
          ? res.projects
              .map((p, i) => normalizeChatProject(p as unknown as Record<string, unknown>, i))
              .filter((p): p is ChatProject => p !== null)
          : [];
        return {
          ok: Boolean(res?.ok),
          status: Number(res?.status ?? 0),
          unsupported: Boolean(res?.unsupported),
          projects,
          version: typeof res?.version === 'number' ? res.version : 1,
          error: res?.error ?? null,
        };
      },
      async createProject(input) {
        const res = await invokeCommand<ChatProjectMutationApiResult>('create_chat_project', {
          name: input.name,
          description: input.description ?? null,
          icon: input.icon ?? null,
          color: input.color ?? null,
        });
        return {
          ok: Boolean(res?.ok),
          status: Number(res?.status ?? 0),
          unsupported: Boolean(res?.unsupported),
          project: res?.project
            ? normalizeChatProject(res.project as unknown as Record<string, unknown>)
            : null,
          error: res?.error ?? null,
        };
      },
      async updateProject(projectId, patch) {
        const res = await invokeCommand<ChatProjectMutationApiResult>('update_chat_project', {
          project_id: projectId,
          name: patch.name,
          description: patch.description,
          icon: patch.icon,
          color: patch.color,
          archived: patch.archived,
        });
        return {
          ok: Boolean(res?.ok),
          status: Number(res?.status ?? 0),
          unsupported: Boolean(res?.unsupported),
          project: res?.project
            ? normalizeChatProject(res.project as unknown as Record<string, unknown>)
            : null,
          error: res?.error ?? null,
        };
      },
      async deleteProject(projectId) {
        const res = await invokeCommand<ChatProjectDeleteApiResult>('delete_chat_project', {
          project_id: projectId,
        });
        return {
          ok: Boolean(res?.ok),
          status: Number(res?.status ?? 0),
          unsupported: Boolean(res?.unsupported),
          deleted_id: res?.deleted_id ?? projectId,
          unassigned_conversations: res?.unassigned_conversations ?? 0,
          error: res?.error ?? null,
        };
      },
      async updateConversationProject(conversationId, projectId) {
        try {
          await invokeCommand('update_conversation', {
            conversation_id: conversationId,
            project_id: projectId ?? undefined,
            clear_project: projectId === null,
          });
          return { ok: true };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const unsupported = /HTTP 404|HTTP 405|HTTP 422|HTTP 501/i.test(msg);
          return { ok: false, unsupported, error: msg };
        }
      },
    };
  }

  return {
    async listProjects(opts) {
      const res = await api.listChatProjects({ include_archived: opts?.include_archived, silent: true });
      const projects = res.projects
        .map((p, i) => normalizeChatProject(p, i))
        .filter((p): p is ChatProject => p !== null);
      return {
        ok: res.ok,
        status: res.status,
        unsupported: res.unsupported,
        projects,
        version: res.version,
        error: res.error ?? null,
      };
    },
    async createProject(input) {
      const res = await api.createChatProject(input);
      return {
        ok: res.ok,
        status: res.status,
        unsupported: res.unsupported,
        project: res.project ? normalizeChatProject(res.project) : null,
        error: res.error ?? null,
      };
    },
    async updateProject(projectId, patch) {
      const res = await api.updateChatProject(projectId, patch);
      return {
        ok: res.ok,
        status: res.status,
        unsupported: res.unsupported,
        project: res.project ? normalizeChatProject(res.project) : null,
        error: res.error ?? null,
      };
    },
    async deleteProject(projectId) {
      return api.deleteChatProject(projectId);
    },
    async updateConversationProject(conversationId, projectId) {
      try {
        await api.updateConversation(conversationId, { project_id: projectId });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const unsupported = /404|405|422|501/.test(msg);
        return { ok: false, unsupported, error: msg };
      }
    },
  };
}

/**
 * Synchronizes local cache with cloud `GET /v1/chat/projects` + server `conversations[].project_id`.
 * - Performs one-time `migrated_v1` upload of local-only projects & thread mappings on first HTTP 200.
 * - Falls back gracefully to local cache when gateway responds 404/405/501 (`unsupported: true`).
 */
export async function syncCloudChatProjects(
  localState: ChatProjectsState,
  conversations: Array<{ id: string; pinned?: boolean; project_id?: string | null }>,
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport()
): Promise<ChatProjectsState> {
  const listRes = await transport.listProjects({ include_archived: false });

  if (!listRes.ok) {
    if (listRes.unsupported) {
      const next: ChatProjectsState = {
        ...mergeServerPinnedIds(localState, conversations),
        cloudStatus: 'unsupported',
      };
      saveChatProjectsState(next);
      return next;
    }
    return mergeServerPinnedIds(localState, conversations);
  }

  const cloudProjects = [...listRes.projects];
  const cloudByLowerName = new Map<string, ChatProject>();
  for (const cp of cloudProjects) {
    cloudByLowerName.set(cp.name.trim().toLowerCase(), cp);
  }

  const idRemap = new Map<string, string>();
  let migrated = Boolean(localState.migrated_v1);

  if (!migrated) {
    // Migrate local projects to cloud once (deduped by case-insensitive name)
    for (const lp of localState.projects) {
      const key = lp.name.trim().toLowerCase();
      if (!key) continue;
      const existing = cloudByLowerName.get(key);
      if (existing) {
        idRemap.set(lp.id, existing.id);
        continue;
      }
      const created = await transport.createProject({
        name: lp.name.trim(),
        description: lp.description ?? null,
        icon: lp.icon ?? null,
        color: lp.color ?? null,
      });
      if (created.ok && created.project) {
        cloudProjects.push(created.project);
        cloudByLowerName.set(created.project.name.trim().toLowerCase(), created.project);
        idRemap.set(lp.id, created.project.id);
      }
    }

    // Migrate local conversation->project assignments where server does not already hold one
    const convById = new Map(conversations.map((c) => [c.id, c]));
    for (const [convId, localPid] of Object.entries(localState.convProjectMap)) {
      const serverConv = convById.get(convId);
      if (!serverConv) continue;
      if (typeof serverConv.project_id === 'string' && serverConv.project_id.trim()) continue;
      const targetPid = idRemap.get(localPid) ?? (cloudProjects.some((p) => p.id === localPid) ? localPid : null);
      if (!targetPid) continue;
      await transport.updateConversationProject(convId, targetPid);
      serverConv.project_id = targetPid;
    }

    migrated = true;
    writeMigratedFlag(true);
  }

  const validCloudIds = new Set(cloudProjects.map((p) => p.id));
  const nextConvProjectMap: Record<string, string> = {};
  for (const conv of conversations) {
    if (typeof conv.project_id === 'string' && conv.project_id.trim() && validCloudIds.has(conv.project_id.trim())) {
      nextConvProjectMap[conv.id] = conv.project_id.trim();
    }
  }

  const baseSynced: ChatProjectsState = {
    ...localState,
    projects: cloudProjects,
    convProjectMap: nextConvProjectMap,
    migrated_v1: migrated,
    cloudStatus: 'synced',
    cloudVersion: listRes.version ?? 1,
  };
  const merged = mergeServerPinnedIds(baseSynced, conversations);
  saveChatProjectsState(merged);
  return merged;
}

export async function createCloudChatProject(
  state: ChatProjectsState,
  name: string,
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport()
): Promise<{ state: ChatProjectsState; project: ChatProject | null; synced: boolean }> {
  const trimmed = name.trim();
  if (!trimmed) return { state, project: null, synced: false };

  const color = DEFAULT_COLORS[state.projects.length % DEFAULT_COLORS.length];
  if (state.cloudStatus !== 'unsupported') {
    const res = await transport.createProject({ name: trimmed, color });
    if (res.ok && res.project) {
      const next: ChatProjectsState = {
        ...state,
        projects: [...state.projects.filter((p) => p.id !== res.project!.id), res.project],
        cloudStatus: 'synced',
      };
      saveChatProjectsState(next);
      return { state: next, project: res.project, synced: true };
    }
    if (res.unsupported) {
      const local = createProject({ ...state, cloudStatus: 'unsupported' }, trimmed);
      saveChatProjectsState(local.state);
      return { state: local.state, project: local.project, synced: false };
    }
  }

  const local = createProject(state, trimmed);
  saveChatProjectsState(local.state);
  return { state: local.state, project: local.project, synced: false };
}

export async function renameCloudChatProject(
  state: ChatProjectsState,
  projectId: string,
  newName: string,
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport()
): Promise<{ state: ChatProjectsState; synced: boolean }> {
  const trimmed = newName.trim();
  if (!trimmed) return { state, synced: false };

  const optimistic = renameProject(state, projectId, trimmed);
  saveChatProjectsState(optimistic);

  if (state.cloudStatus !== 'unsupported') {
    const res = await transport.updateProject(projectId, { name: trimmed });
    if (res.ok && res.project) {
      const confirmed: ChatProjectsState = {
        ...optimistic,
        projects: optimistic.projects.map((p) => (p.id === projectId ? res.project! : p)),
        cloudStatus: 'synced',
      };
      saveChatProjectsState(confirmed);
      return { state: confirmed, synced: true };
    }
    if (res.unsupported) {
      const next = { ...optimistic, cloudStatus: 'unsupported' as const };
      saveChatProjectsState(next);
      return { state: next, synced: false };
    }
  }

  return { state: optimistic, synced: false };
}

export async function deleteCloudChatProject(
  state: ChatProjectsState,
  projectId: string,
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport()
): Promise<{ state: ChatProjectsState; synced: boolean }> {
  const optimistic = deleteProject(state, projectId);
  saveChatProjectsState(optimistic);

  if (state.cloudStatus !== 'unsupported') {
    const res = await transport.deleteProject(projectId);
    if (res.ok) {
      const confirmed: ChatProjectsState = { ...optimistic, cloudStatus: 'synced' };
      saveChatProjectsState(confirmed);
      return { state: confirmed, synced: true };
    }
    if (res.unsupported) {
      const next = { ...optimistic, cloudStatus: 'unsupported' as const };
      saveChatProjectsState(next);
      return { state: next, synced: false };
    }
  }

  return { state: optimistic, synced: false };
}

export async function assignCloudConversationProject(
  state: ChatProjectsState,
  conversationId: string,
  projectId: string | null,
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport()
): Promise<{ state: ChatProjectsState; synced: boolean }> {
  const optimistic = assignConversationToProject(state, conversationId, projectId);
  saveChatProjectsState(optimistic);

  if (state.cloudStatus !== 'unsupported') {
    const res = await transport.updateConversationProject(conversationId, projectId);
    if (res.ok) {
      return { state: optimistic, synced: true };
    }
    if (res.unsupported) {
      const next = { ...optimistic, cloudStatus: 'unsupported' as const };
      saveChatProjectsState(next);
      return { state: next, synced: false };
    }
  }

  return { state: optimistic, synced: false };
}
