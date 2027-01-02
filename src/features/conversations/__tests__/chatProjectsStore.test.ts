import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetClientKvMemory } from '../../../lib/clientKv';
import {
  assignCloudConversationProject,
  assignConversationToProject,
  createCloudChatProject,
  createEmptyProjectsState,
  createProject,
  deleteCloudChatProject,
  deleteProject,
  loadChatProjectsState,
  mergeServerPinnedIds,
  removeConversationFromProjects,
  renameCloudChatProject,
  renameProject,
  saveChatProjectsState,
  setConversationPinnedLocal,
  syncCloudChatProjects,
  type ChatProjectsTransport,
} from '../chatProjectsStore';

describe('chatProjectsStore', () => {
  beforeEach(() => {
    resetClientKvMemory({ includeDeviceScoped: true });
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, v),
          removeItem: (k: string) => store.delete(k),
        },
      },
      configurable: true,
      writable: true,
    });
  });

  it('creates, renames, assigns and deletes local chat groups cleanly', () => {
    let state = createEmptyProjectsState();
    const created = createProject(state, '  Infrastructure  ');
    expect(created.project).not.toBeNull();
    expect(created.project?.name).toBe('Infrastructure');
    state = created.state;

    const projectId = created.project!.id;
    state = assignConversationToProject(state, 'conv_1', projectId);
    expect(state.convProjectMap['conv_1']).toBe(projectId);

    state = renameProject(state, projectId, 'Production Ops');
    expect(state.projects[0].name).toBe('Production Ops');

    saveChatProjectsState(state);
    const reloaded = loadChatProjectsState();
    expect(reloaded.projects).toHaveLength(1);
    expect(reloaded.projects[0].name).toBe('Production Ops');
    expect(reloaded.convProjectMap['conv_1']).toBe(projectId);

    state = deleteProject(reloaded, projectId);
    expect(state.projects).toHaveLength(0);
    expect(state.convProjectMap['conv_1']).toBeUndefined();
  });

  it('mirrors and merges server pinned state and cleans up deleted conversations', () => {
    let state = createEmptyProjectsState();
    const { state: s1, project } = createProject(state, 'Work');
    state = assignConversationToProject(s1, 'conv_a', project!.id);
    state = setConversationPinnedLocal(state, 'conv_a', true);
    expect(state.pinnedIds).toContain('conv_a');

    state = mergeServerPinnedIds(state, [
      { id: 'conv_a', pinned: false },
      { id: 'conv_b', pinned: true },
    ]);
    expect(state.pinnedIds).not.toContain('conv_a');
    expect(state.pinnedIds).toContain('conv_b');

    state = removeConversationFromProjects(state, 'conv_a');
    expect(state.convProjectMap['conv_a']).toBeUndefined();
  });

  it('syncs cloud projects, performs one-time migrated_v1 upload, and reflects cloud project_id', async () => {
    let local = createEmptyProjectsState();
    const createdLocal = createProject(local, 'Mobile Ops');
    local = assignConversationToProject(createdLocal.state, 'conv_local_1', createdLocal.project!.id);

    const createSpy = vi.fn(async (input: { name: string; color?: string | null }) => ({
      ok: true,
      status: 201,
      unsupported: false,
      project: {
        id: 'cproj_mobile_ops',
        name: input.name,
        color: input.color ?? '#6366f1',
        archived: false,
        role: 'owner',
        shared: false,
        member_count: 1,
      },
    }));
    const updateConvSpy = vi.fn(async () => ({ ok: true }));

    const transport: ChatProjectsTransport = {
      listProjects: vi.fn(async () => ({
        ok: true,
        status: 200,
        unsupported: false,
        version: 3,
        projects: [
          {
            id: 'cproj_desktop',
            name: 'Desktop Work',
            color: '#10b981',
            archived: false,
            role: 'owner',
            shared: false,
            member_count: 1,
          },
        ],
      })),
      createProject: createSpy,
      updateProject: vi.fn(async (id, patch) => ({
        ok: true,
        status: 200,
        unsupported: false,
        project: { id, name: patch.name || 'Renamed', archived: false, role: 'owner', shared: false, member_count: 1 },
      })),
      deleteProject: vi.fn(async (id) => ({
        ok: true,
        status: 200,
        unsupported: false,
        deleted_id: id,
        unassigned_conversations: 1,
      })),
      updateConversationProject: updateConvSpy,
    };

    const synced = await syncCloudChatProjects(
      local,
      [
        { id: 'conv_desktop_1', pinned: true, project_id: 'cproj_desktop' },
        { id: 'conv_local_1', pinned: false, project_id: null },
      ],
      transport
    );

    expect(synced.cloudStatus).toBe('synced');
    expect(synced.migrated_v1).toBe(true);
    expect(synced.projects.map((p) => p.id)).toEqual(['cproj_desktop', 'cproj_mobile_ops']);
    expect(synced.convProjectMap['conv_desktop_1']).toBe('cproj_desktop');
    expect(synced.convProjectMap['conv_local_1']).toBe('cproj_mobile_ops');
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(updateConvSpy).toHaveBeenCalledWith('conv_local_1', 'cproj_mobile_ops');

    // Second sync must NOT re-migrate
    const syncedAgain = await syncCloudChatProjects(
      synced,
      [{ id: 'conv_desktop_1', pinned: true, project_id: 'cproj_desktop' }],
      transport
    );
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(syncedAgain.cloudStatus).toBe('synced');

    // Cloud mutations
    const createdCloud = await createCloudChatProject(syncedAgain, 'Release', transport);
    expect(createdCloud.synced).toBe(true);
    const renamed = await renameCloudChatProject(createdCloud.state, 'cproj_desktop', 'Desktop HQ', transport);
    expect(renamed.synced).toBe(true);
    expect(renamed.state.projects.find((p) => p.id === 'cproj_desktop')?.name).toBe('Desktop HQ');

    const reassigned = await assignCloudConversationProject(renamed.state, 'conv_desktop_1', null, transport);
    expect(reassigned.synced).toBe(true);
    expect(reassigned.state.convProjectMap['conv_desktop_1']).toBeUndefined();

    const deleted = await deleteCloudChatProject(reassigned.state, 'cproj_desktop', transport);
    expect(deleted.synced).toBe(true);
    expect(deleted.state.projects.some((p) => p.id === 'cproj_desktop')).toBe(false);
  });

  it('falls back gracefully to local cache when gateway returns 404/405/501', async () => {
    let local = createEmptyProjectsState();
    const { state: s1, project } = createProject(local, 'Offline Group');
    local = assignConversationToProject(s1, 'conv_off', project!.id);

    const transport: ChatProjectsTransport = {
      listProjects: vi.fn(async () => ({
        ok: false,
        status: 404,
        unsupported: true,
        projects: [],
        version: 0,
        error: 'Not Found',
      })),
      createProject: vi.fn(async () => ({ ok: false, status: 404, unsupported: true, project: null })),
      updateProject: vi.fn(async () => ({ ok: false, status: 404, unsupported: true, project: null })),
      deleteProject: vi.fn(async () => ({ ok: false, status: 404, unsupported: true })),
      updateConversationProject: vi.fn(async () => ({ ok: false, unsupported: true })),
    };

    const synced = await syncCloudChatProjects(local, [{ id: 'conv_off', pinned: true }], transport);
    expect(synced.cloudStatus).toBe('unsupported');
    expect(synced.projects).toHaveLength(1);
    expect(synced.convProjectMap['conv_off']).toBe(project!.id);
    expect(synced.pinnedIds).toContain('conv_off');
  });
});
