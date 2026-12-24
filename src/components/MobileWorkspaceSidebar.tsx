import React, { useMemo, useRef, useState } from 'react';
import {
  Cloud,
  Cpu,
  FolderInput,
  Laptop,
  MessageSquare,
  Monitor,
  Pencil,
  Pin,
  Plus,
  Share2,
  ShieldAlert,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  WorkspaceItemRow,
  WorkspaceProjectRow,
  WorkspaceSearchModal,
  WorkspaceSidebarHeader,
  WorkspaceSidebarScroll,
  WorkspaceSidebarSection,
  WorkspaceSubgroupHeader,
  type WorkspaceItemStatus,
  type WorkspaceSearchItem,
} from '@imperal/ui-kit/workspace';
import { Button } from '@imperal/ui-kit/controls';
import { PortalPopover } from './PortalPopover';
import { tx } from '../lib/i18n';
import type { ChatProject, ConversationSummary } from '../types';
import {
  resolveDesktopAgentName,
  type LiveAgentSession,
} from '../features/verification/verificationApi';

export interface MobileWorkspaceSidebarProps {
  open: boolean;
  onClose: () => void;
  isRu: boolean;
  conversations: ConversationSummary[];
  selectedConversationId: string | null;
  projects: ChatProject[];
  convProjectMap: Record<string, string>;
  pinnedIds: string[];
  liveAgents: LiveAgentSession[];
  agentProjectMap?: Record<string, string>;
  projectShareCounts?: Record<string, number>;
  selectedAgentId?: string | null;
  pokingAgentId?: string | null;
  focusAgentId?: string | null;
  onSelectConversation: (conv: ConversationSummary) => void;
  onNewChat: (projectId?: string | null) => void;
  onRenameConversation: (convId: string, nextTitle: string) => void | Promise<void>;
  onDeleteConversation: (convId: string) => void | Promise<void>;
  onTogglePinConversation: (convId: string) => void;
  onAssignConversationProject: (convId: string, projectId: string | null) => void;
  onAssignAgentProject?: (agent: LiveAgentSession, projectId: string | null) => void | Promise<void>;
  onCreateProject: () => void;
  onRenameProject: (projectId: string, nextName: string) => void;
  onDeleteProject: (projectId: string) => void;
  onSelectAgent?: (agent: LiveAgentSession) => void;
  onOpenAgentConversation?: (conversationId: string) => void;
  onPokeAgent?: (sessionId: string) => void;
  onShareConversation?: (conv: ConversationSummary) => void;
  onShareProject?: (project: ChatProject) => void;
  onShareAgent?: (agent: LiveAgentSession) => void;
  onOpenSecurityCenter?: () => void;
}

type SettingsMenuState =
  | { kind: 'chat'; conv: ConversationSummary }
  | { kind: 'project'; project: ChatProject }
  | { kind: 'agent'; agent: LiveAgentSession }
  | null;

function agentStatus(agent: LiveAgentSession): WorkspaceItemStatus {
  if (agent.state === 'fail') return 'error';
  if (agent.state === 'wait') return 'unseen';
  if (agent.state === 'work') return 'working';
  return 'idle';
}

function agentDisplayName(agent: LiveAgentSession): string {
  return resolveDesktopAgentName(agent);
}

/**
 * Canonical Mobile Workspace Sidebar (1:1 parity with Webbee Desktop's DesktopWorkspaceSidebar
 * Vlad v4 using `@imperal/ui-kit/workspace` primitives):
 *   Header: Start new + Search (opens WorkspaceSearchModal)
 *   3 Core Mobile Sections: Chats, Agents (strictly unassigned), Projects (with nested agent & chat subgroups)
 *   (Routines/Automations and Orchestra intentionally hidden on mobile until mobile rollout)
 */
export const MobileWorkspaceSidebar: React.FC<MobileWorkspaceSidebarProps> = ({
  open,
  onClose,
  isRu,
  conversations,
  selectedConversationId,
  projects,
  convProjectMap,
  pinnedIds,
  liveAgents,
  agentProjectMap = {},
  projectShareCounts = {},
  selectedAgentId = null,
  pokingAgentId = null,
  focusAgentId = null,
  onSelectConversation,
  onNewChat,
  onRenameConversation,
  onDeleteConversation,
  onTogglePinConversation,
  onAssignConversationProject,
  onAssignAgentProject,
  onCreateProject,
  onRenameProject,
  onDeleteProject,
  onSelectAgent,
  onOpenAgentConversation,
  onPokeAgent,
  onShareConversation,
  onShareProject,
  onShareAgent,
  onOpenSecurityCenter,
}) => {
  const [sectionsOpen, setSectionsOpen] = useState<Record<'chats' | 'agents' | 'projects', boolean>>({
    chats: true,
    agents: true,
    projects: true,
  });
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [movingChatId, setMovingChatId] = useState<string | null>(null);
  const [movingAgentId, setMovingAgentId] = useState<string | null>(null);

  const settingsAnchorRef = useRef<HTMLElement | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<SettingsMenuState>(null);

  const validProjectIds = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);

  // Deduplicate live agents by id and conversation_id so the same agent never renders twice
  const uniqueLiveAgents = useMemo(() => {
    const out: LiveAgentSession[] = [];
    const seenIds = new Set<string>();
    const seenConvIds = new Set<string>();
    for (const ag of liveAgents) {
      if (!ag?.id || seenIds.has(ag.id)) continue;
      if (ag.conversation_id && seenConvIds.has(ag.conversation_id)) continue;
      seenIds.add(ag.id);
      if (ag.conversation_id) seenConvIds.add(ag.conversation_id);
      out.push(ag);
    }
    return out;
  }, [liveAgents]);

  // Collect conversation IDs owned by active agents so agents are never duplicated as Chats
  const agentConversationIds = useMemo(() => {
    const set = new Set<string>();
    for (const ag of uniqueLiveAgents) {
      set.add(ag.id);
      if (ag.conversation_id) set.add(ag.conversation_id);
    }
    return set;
  }, [uniqueLiveAgents]);

  const sortedConversations = useMemo(() => {
    const pinSet = new Set(pinnedIds);
    return [...conversations]
      .filter((c) => !agentConversationIds.has(c.id))
      .sort((a, b) => {
        const aPin = Boolean(a.pinned) || pinSet.has(a.id) ? 1 : 0;
        const bPin = Boolean(b.pinned) || pinSet.has(b.id) ? 1 : 0;
        if (aPin !== bPin) return bPin - aPin;
        const ta = Date.parse(a.updated_at || '') || 0;
        const tb = Date.parse(b.updated_at || '') || 0;
        return tb - ta;
      });
  }, [conversations, pinnedIds, agentConversationIds]);

  const conversationsByProject = useMemo(() => {
    const map = new Map<string, ConversationSummary[]>();
    for (const conv of sortedConversations) {
      const pid = convProjectMap[conv.id] || conv.project_id || null;
      if (pid && validProjectIds.has(pid)) {
        const list = map.get(pid);
        if (list) list.push(conv);
        else map.set(pid, [conv]);
      }
    }
    return map;
  }, [sortedConversations, convProjectMap, validProjectIds]);

  const unassignedConversations = useMemo(() => {
    return sortedConversations.filter((c) => {
      const pid = convProjectMap[c.id] || c.project_id || null;
      return !pid || !validProjectIds.has(pid);
    });
  }, [sortedConversations, convProjectMap, validProjectIds]);

  // 1:1 Desktop detectLiveAgentProjectId precedence:
  // (1) explicit project->agent share map, (2) live.project_id, (3) conversation project map,
  // (4) exact normalized project/room name match.
  const { agentsByProject, agentAssignedProjectById } = useMemo(() => {
    const normalizeKey = (raw: string | null | undefined): string => {
      if (!raw) return '';
      const trimmed = raw.trim();
      const tail = trimmed.split(/[\\/]/).filter(Boolean).pop() || trimmed;
      return tail.toLowerCase().replace(/[\s_-]+/g, '');
    };

    const byProject = new Map<string, LiveAgentSession[]>();
    const assignedMap = new Map<string, string>();
    for (const ag of uniqueLiveAgents) {
      let matchedProjectId: string | null = null;

      // 1. Server project->agent shares (agentProjectMap)
      const directSharePid = agentProjectMap[ag.id] || (ag.conversation_id ? agentProjectMap[ag.conversation_id] : undefined);
      if (directSharePid && validProjectIds.has(directSharePid)) {
        matchedProjectId = directSharePid;
      }

      // 2. Explicit server project_id on live session
      if (!matchedProjectId && ag.project_id && validProjectIds.has(ag.project_id)) {
        matchedProjectId = ag.project_id;
      }

      // 3. Conversation project assignment
      if (!matchedProjectId && ag.conversation_id) {
        const mapped = convProjectMap[ag.conversation_id];
        if (mapped && validProjectIds.has(mapped)) {
          matchedProjectId = mapped;
        }
      }

      // 4. Exact normalized project name match (repo folder / roomName)
      if (!matchedProjectId) {
        const candidates = [ag.project, ag.roomName]
          .map((v) => normalizeKey(v))
          .filter(Boolean);
        if (candidates.length > 0) {
          const matchProj = projects.find((p) => {
            const pNorm = normalizeKey(p.name);
            const idNorm = normalizeKey(p.id);
            if (!pNorm && !idNorm) return false;
            return candidates.some((c) => c === pNorm || c === idNorm);
          });
          if (matchProj) matchedProjectId = matchProj.id;
        }
      }

      if (matchedProjectId) {
        assignedMap.set(ag.id, matchedProjectId);
        const list = byProject.get(matchedProjectId);
        if (list) list.push(ag);
        else byProject.set(matchedProjectId, [ag]);
      }
    }
    return { agentsByProject: byProject, agentAssignedProjectById: assignedMap };
  }, [uniqueLiveAgents, projects, convProjectMap, agentProjectMap, validProjectIds]);

  // Strictly ONLY unassigned agents appear in the top-level Agents section (zero duplicates with Projects)
  const unassignedAgents = useMemo(() => {
    return uniqueLiveAgents.filter((ag) => !agentAssignedProjectById.has(ag.id));
  }, [uniqueLiveAgents, agentAssignedProjectById]);

  const searchItems = useMemo<WorkspaceSearchItem[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const out: WorkspaceSearchItem[] = [];
    for (const p of projects) {
      if (!q || p.name.toLowerCase().includes(q)) {
        out.push({
          id: `project:${p.id}`,
          name: p.name,
          kind: 'project',
          source: tx('workspace.sidebar.section.projects'),
        });
      }
    }
    for (const conv of sortedConversations) {
      const title = (conv.title || '').trim() || (isRu ? 'Новый чат' : 'New chat');
      if (!q || title.toLowerCase().includes(q)) {
        const pid = convProjectMap[conv.id];
        const projName = pid ? projects.find((p) => p.id === pid)?.name : undefined;
        out.push({
          id: `chat:${conv.id}`,
          name: title,
          kind: 'chat',
          source: projName || tx('workspace.sidebar.section.chats'),
        });
      }
    }
    for (const ag of uniqueLiveAgents) {
      const name = agentDisplayName(ag);
      const sub = ag.summary || ag.task || ag.device || '';
      if (!q || name.toLowerCase().includes(q) || sub.toLowerCase().includes(q)) {
        const pid = agentAssignedProjectById.get(ag.id);
        const projName = pid ? projects.find((p) => p.id === pid)?.name : undefined;
        out.push({
          id: `agent:${ag.id}`,
          name,
          kind: 'agent',
          source: projName || tx('workspace.sidebar.section.agents'),
          subtitle: sub || undefined,
        });
      }
    }
    return out;
  }, [searchQuery, projects, sortedConversations, convProjectMap, uniqueLiveAgents, agentAssignedProjectById, isRu]);

  const toggleSection = (key: 'chats' | 'agents' | 'projects') => {
    setSectionsOpen((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const closeMenu = () => {
    setSettingsMenu(null);
    setConfirmDeleteId(null);
    setMovingChatId(null);
    setMovingAgentId(null);
  };

  const handleSelectAgent = (agent: LiveAgentSession) => {
    if (onSelectAgent) {
      onSelectAgent(agent);
      onClose();
      return;
    }
    if (agent.conversation_id && onOpenAgentConversation) {
      onOpenAgentConversation(agent.conversation_id);
      onClose();
      return;
    }
    if (agent.state === 'wait' && onOpenSecurityCenter) {
      onClose();
      onOpenSecurityCenter();
      return;
    }
    if (agent.can_poke && onPokeAgent) {
      onPokeAgent(agent.id);
    }
  };

  const renderChatRow = (conv: ConversationSummary) => {
    const title = (conv.title || '').trim() || (isRu ? 'Новый чат' : 'New chat');
    return (
      <WorkspaceItemRow
        key={conv.id}
        id={conv.id}
        kind="chat"
        name={title}
        active={selectedConversationId === conv.id}
        status="idle"
        onSelect={() => {
          onSelectConversation(conv);
          onClose();
        }}
        onOpenSettings={(e) => {
          e.stopPropagation();
          settingsAnchorRef.current = e.currentTarget;
          setConfirmDeleteId(null);
          setMovingChatId(null);
          setSettingsMenu({ kind: 'chat', conv });
        }}
        editing={editingChatId === conv.id}
        onStartRename={() => setEditingChatId(conv.id)}
        onCommitRename={(nextName) => {
          setEditingChatId(null);
          if (nextName.trim()) void onRenameConversation(conv.id, nextName.trim());
        }}
        onCancelRename={() => setEditingChatId(null)}
        typeTooltip={tx('workspace.sidebar.type_chat')}
        settingsLabel={tx('workspace.sidebar.settings')}
        renameLabel={tx('workspace.sidebar.rename')}
        data-testid={`conv-row-${conv.id}`}
      />
    );
  };

  const renderAgentRow = (agent: LiveAgentSession) => {
    const displayName = agentDisplayName(agent);
    const isMcp =
      agent.category === 'mcp' ||
      agent.surface === 'mcp' ||
      agent.id.startsWith('mcp-');
    const isLocal = Boolean(agent.is_local_device && agent.locality === 'local');
    const agentIcon = isMcp ? (
      <Cpu size={14} />
    ) : isLocal ? (
      <Monitor size={14} />
    ) : (
      <Cloud size={14} />
    );
    const envLabel = isMcp
      ? 'MCP'
      : isLocal
        ? tx('workspace.sidebar.env_local')
        : tx('workspace.sidebar.env_cloud');
    const stateLabel =
      agent.state === 'work'
        ? isRu
          ? 'Работает'
          : 'Working'
        : agent.state === 'wait'
          ? isRu
            ? 'Ждёт ответа'
            : 'Waiting for answer'
          : agent.state === 'fail'
            ? isRu
              ? 'Ошибка'
              : 'Error'
            : isRu
              ? 'Простаивает'
              : 'Idle';
    const detailTooltip = [
      envLabel,
      stateLabel,
      agent.device,
      agent.task || agent.summary,
      agent.need,
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <WorkspaceItemRow
        key={agent.id}
        id={agent.id}
        kind="agent"
        icon={agentIcon}
        name={displayName}
        active={selectedAgentId === agent.id || focusAgentId === agent.id}
        status={agentStatus(agent)}
        working={agent.state === 'work'}
        onSelect={() => handleSelectAgent(agent)}
        onOpenSettings={(e) => {
          e.stopPropagation();
          settingsAnchorRef.current = e.currentTarget;
          setConfirmDeleteId(null);
          setMovingChatId(null);
          setSettingsMenu({ kind: 'agent', agent });
        }}
        typeTooltip={detailTooltip || tx('workspace.sidebar.type_agent')}
        settingsLabel={tx('workspace.sidebar.settings')}
        workingLabel={tx('workspace.sidebar.status_working')}
        unseenTooltip={agent.need || tx('workspace.sidebar.status_unseen')}
        errorTooltip={agent.summary || tx('workspace.sidebar.status_error')}
        data-testid={`sidebar-agent-row-${agent.id}`}
      />
    );
  };

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-30 imp-drawer-scrim lg:hidden"
          aria-hidden="true"
          onClick={onClose}
        />
      )}

      <aside
        data-testid="conversations-sidebar-drawer"
        aria-label={tx('workspace.sidebar.aria')}
        className={`imp-ws-mobile-drawer ${open ? 'is-open' : ''}`}
      >
        <div className="imp-ws-mobile-drawer-inner">
          <div className="imp-ws-mobile-drawer-head">
            <WorkspaceSidebarHeader
              onStartNew={() => {
                onNewChat(null);
                onClose();
              }}
              onSearch={() => setSearchOpen(true)}
              startLabel={tx('workspace.sidebar.start_new')}
              searchLabel={tx('workspace.sidebar.search')}
              searchTooltip={tx('workspace.sidebar.search')}
              data-testid="ws-sidebar-header"
            />
          </div>

          <WorkspaceSidebarScroll data-testid="ws-sidebar-scroll">
            {/* 1. Chats */}
            <WorkspaceSidebarSection
              id="chats"
              title={tx('workspace.sidebar.section.chats')}
              open={sectionsOpen.chats}
              onToggle={() => toggleSection('chats')}
              onAdd={() => {
                onNewChat(null);
                onClose();
              }}
              addLabel={tx('workspace.sidebar.add_chat')}
              emptyLabel={tx('workspace.sidebar.empty_section')}
              data-testid="chat-history-section"
            >
              {unassignedConversations.map((conv) => renderChatRow(conv))}
            </WorkspaceSidebarSection>

            {/* 2. Agents */}
            <WorkspaceSidebarSection
              id="agents"
              title={tx('workspace.sidebar.section.agents')}
              open={sectionsOpen.agents}
              onToggle={() => toggleSection('agents')}
              divider
              emptyLabel={tx('workspace.sidebar.empty_section')}
              data-testid="sidebar-live-agents-section"
            >
              {unassignedAgents.map((ag) => renderAgentRow(ag))}
            </WorkspaceSidebarSection>

            {/* 3. Projects */}
            <WorkspaceSidebarSection
              id="projects"
              title={tx('workspace.sidebar.section.projects')}
              open={sectionsOpen.projects}
              onToggle={() => toggleSection('projects')}
              onAdd={onCreateProject}
              addLabel={tx('workspace.sidebar.add_project')}
              divider
              emptyLabel={tx('workspace.sidebar.empty_projects')}
              data-testid="chat-projects-bar"
            >
              {projects.map((proj) => {
                const projConvs = conversationsByProject.get(proj.id) || [];
                const projAgents = agentsByProject.get(proj.id) || [];
                const hasUrgentAgent = projAgents.some((a) => a.state === 'work' || a.state === 'wait');
                const isExpanded = expandedProjects[proj.id] ?? hasUrgentAgent;
                return (
                  <WorkspaceProjectRow
                    key={proj.id}
                    id={proj.id}
                    name={proj.name}
                    open={isExpanded}
                    onToggle={() =>
                      setExpandedProjects((prev) => ({ ...prev, [proj.id]: !isExpanded }))
                    }
                    environment="cloud"
                    environmentTooltip={tx('workspace.sidebar.env_cloud')}
                    accessCount={
                      projectShareCounts?.[proj.id] ||
                      (proj.shared ? proj.member_count || 1 : undefined)
                    }
                    accessTooltip={tx('workspace.sidebar.access_shared')}
                    onOpenAccess={
                      onShareProject
                        ? (e) => {
                            e.stopPropagation();
                            onClose();
                            onShareProject(proj);
                          }
                        : undefined
                    }
                    onAdd={() => {
                      setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                      onNewChat(proj.id);
                      onClose();
                    }}
                    onOpenSettings={(e) => {
                      e.stopPropagation();
                      settingsAnchorRef.current = e.currentTarget;
                      setConfirmDeleteId(null);
                      setMovingChatId(null);
                      setMovingAgentId(null);
                      setSettingsMenu({ kind: 'project', project: proj });
                    }}
                    editing={editingProjectId === proj.id}
                    onStartRename={() => setEditingProjectId(proj.id)}
                    onCommitRename={(nextName) => {
                      setEditingProjectId(null);
                      if (nextName.trim()) onRenameProject(proj.id, nextName.trim());
                    }}
                    onCancelRename={() => setEditingProjectId(null)}
                    settingsLabel={tx('workspace.sidebar.settings')}
                    addLabel={tx('workspace.sidebar.add_to_project')}
                    renameLabel={tx('workspace.sidebar.rename')}
                    data-testid={`project-tree-${proj.id}`}
                  >
                    {projAgents.length > 0 && (
                      <>
                        <WorkspaceSubgroupHeader label={tx('workspace.sidebar.subgroup.agent')} />
                        {projAgents.map((ag) => renderAgentRow(ag))}
                      </>
                    )}
                    {projConvs.length > 0 && (
                      <>
                        <WorkspaceSubgroupHeader label={tx('workspace.sidebar.subgroup.chat')} />
                        {projConvs.map((conv) => renderChatRow(conv))}
                      </>
                    )}
                    {projAgents.length === 0 && projConvs.length === 0 && (
                      <div className="imp-ws-empty">{tx('workspace.sidebar.empty_section')}</div>
                    )}
                  </WorkspaceProjectRow>
                );
              })}
            </WorkspaceSidebarSection>
          </WorkspaceSidebarScroll>
        </div>
      </aside>

      {/* Canonical Workspace Search Modal */}
      <WorkspaceSearchModal
        open={searchOpen}
        onClose={() => {
          setSearchOpen(false);
          setSearchQuery('');
        }}
        title={tx('workspace.sidebar.search')}
        placeholder={tx('workspace.sidebar.search_placeholder')}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        items={searchItems}
        emptyLabel={tx('workspace.sidebar.search_empty')}
        noMatchesLabel={tx('workspace.sidebar.search_no_matches')}
        onSelectItem={(item) => {
          setSearchOpen(false);
          setSearchQuery('');
          if (item.id.startsWith('chat:')) {
            const cid = item.id.slice(5);
            const conv = conversations.find((c) => c.id === cid);
            if (conv) {
              onSelectConversation(conv);
              onClose();
            }
          } else if (item.id.startsWith('project:')) {
            const pid = item.id.slice(8);
            setSectionsOpen((prev) => ({ ...prev, projects: true }));
            setExpandedProjects((prev) => ({ ...prev, [pid]: true }));
          } else if (item.id.startsWith('agent:')) {
            const aid = item.id.slice(6);
            const ag = liveAgents.find((a) => a.id === aid);
            if (ag) handleSelectAgent(ag);
          }
        }}
        data-testid="ws-sidebar-search-modal"
      />

      {/* Row Contextual Settings Popover */}
      <PortalPopover
        open={Boolean(settingsMenu)}
        onOpenChange={(next) => {
          if (!next) closeMenu();
        }}
        anchorRef={settingsAnchorRef}
        side="bottom"
        align="end"
        widthClass="w-56"
        label={tx('workspace.sidebar.settings')}
        testId="ws-sidebar-row-menu"
      >
        {settingsMenu?.kind === 'chat' && (
          <div className="flex flex-col gap-0.5 p-1">
            {confirmDeleteId === settingsMenu.conv.id ? (
              <div className="flex flex-col gap-2 p-1.5">
                <span className="text-xs font-medium text-danger">
                  {isRu ? 'Удалить этот чат?' : 'Delete this chat?'}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="danger"
                    onClick={() => {
                      const cid = settingsMenu.conv.id;
                      closeMenu();
                      void onDeleteConversation(cid);
                    }}
                  >
                    {isRu ? 'Удалить' : 'Delete'}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setConfirmDeleteId(null)}>
                    {isRu ? 'Отмена' : 'Cancel'}
                  </Button>
                </div>
              </div>
            ) : movingChatId === settingsMenu.conv.id ? (
              <div className="flex flex-col gap-0.5">
                <div className="px-2 py-1 text-2xs font-semibold uppercase text-muted">
                  {isRu ? 'Перенести в проект' : 'Move to project'}
                </div>
                <button
                  type="button"
                  className="imp-ws-mobile-menu-item"
                  onClick={() => {
                    onAssignConversationProject(settingsMenu.conv.id, null);
                    closeMenu();
                  }}
                >
                  <span>{isRu ? 'Без проекта' : 'No project'}</span>
                </button>
                {projects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      onAssignConversationProject(settingsMenu.conv.id, p.id);
                      setExpandedProjects((prev) => ({ ...prev, [p.id]: true }));
                      closeMenu();
                    }}
                  >
                    <span className="truncate">{p.name}</span>
                  </button>
                ))}
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="imp-ws-mobile-menu-item"
                  onClick={() => {
                    setEditingChatId(settingsMenu.conv.id);
                    closeMenu();
                  }}
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0" />
                  <span>{tx('workspace.sidebar.rename')}</span>
                </button>
                <button
                  type="button"
                  className="imp-ws-mobile-menu-item"
                  onClick={() => {
                    onTogglePinConversation(settingsMenu.conv.id);
                    closeMenu();
                  }}
                >
                  <Pin className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {Boolean(settingsMenu.conv.pinned) || pinnedIds.includes(settingsMenu.conv.id)
                      ? isRu
                        ? 'Открепить'
                        : 'Unpin'
                      : isRu
                        ? 'Закрепить'
                        : 'Pin'}
                  </span>
                </button>
                {projects.length > 0 && (
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => setMovingChatId(settingsMenu.conv.id)}
                  >
                    <FolderInput className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'В проект…' : 'Move to project…'}</span>
                  </button>
                )}
                {onShareConversation && (
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      const conv = settingsMenu.conv;
                      closeMenu();
                      onClose();
                      onShareConversation(conv);
                    }}
                  >
                    <Share2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'Доступ и шаринг' : 'Sharing & access'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="imp-ws-mobile-menu-item text-danger"
                  onClick={() => setConfirmDeleteId(settingsMenu.conv.id)}
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{isRu ? 'Удалить' : 'Delete'}</span>
                </button>
              </>
            )}
          </div>
        )}

        {settingsMenu?.kind === 'project' && (
          <div className="flex flex-col gap-0.5 p-1">
            {confirmDeleteId === settingsMenu.project.id ? (
              <div className="flex flex-col gap-2 p-1.5">
                <span className="text-xs font-medium text-danger">
                  {isRu ? 'Удалить проект?' : 'Delete project?'}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="danger"
                    onClick={() => {
                      const pid = settingsMenu.project.id;
                      closeMenu();
                      onDeleteProject(pid);
                    }}
                  >
                    {isRu ? 'Удалить' : 'Delete'}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setConfirmDeleteId(null)}>
                    {isRu ? 'Отмена' : 'Cancel'}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="imp-ws-mobile-menu-item"
                  onClick={() => {
                    const pid = settingsMenu.project.id;
                    closeMenu();
                    setExpandedProjects((prev) => ({ ...prev, [pid]: true }));
                    onNewChat(pid);
                    onClose();
                  }}
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>{tx('workspace.sidebar.add_chat')}</span>
                </button>
                <button
                  type="button"
                  className="imp-ws-mobile-menu-item"
                  onClick={() => {
                    setEditingProjectId(settingsMenu.project.id);
                    closeMenu();
                  }}
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0" />
                  <span>{tx('workspace.sidebar.rename')}</span>
                </button>
                {onShareProject && (
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      const proj = settingsMenu.project;
                      closeMenu();
                      onClose();
                      onShareProject(proj);
                    }}
                  >
                    <Share2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'Доступ и шаринг' : 'Sharing & access'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="imp-ws-mobile-menu-item text-danger"
                  onClick={() => setConfirmDeleteId(settingsMenu.project.id)}
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{isRu ? 'Удалить' : 'Delete'}</span>
                </button>
              </>
            )}
          </div>
        )}

        {settingsMenu?.kind === 'agent' && (
          <div className="flex flex-col gap-1 p-1.5">
            {movingAgentId === settingsMenu.agent.id && onAssignAgentProject ? (
              <div className="flex flex-col gap-0.5">
                <div className="px-2 py-1 text-2xs font-semibold uppercase text-muted">
                  {isRu ? 'Назначить агента в проект' : 'Assign agent to project'}
                </div>
                <button
                  type="button"
                  className="imp-ws-mobile-menu-item"
                  onClick={() => {
                    const ag = settingsMenu.agent;
                    closeMenu();
                    void onAssignAgentProject(ag, null);
                  }}
                >
                  <span>{isRu ? 'Без проекта (в Agents)' : 'Unassigned (in Agents)'}</span>
                </button>
                {projects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      const ag = settingsMenu.agent;
                      setExpandedProjects((prev) => ({ ...prev, [p.id]: true }));
                      closeMenu();
                      void onAssignAgentProject(ag, p.id);
                    }}
                  >
                    <span className="truncate">{p.name}</span>
                  </button>
                ))}
              </div>
            ) : (
              <>
                <div className="px-1 text-xs font-semibold text-body truncate">
                  {agentDisplayName(settingsMenu.agent)}
                </div>
                {settingsMenu.agent.device && (
                  <div className="px-1 flex items-center gap-1 text-2xs text-muted">
                    <Laptop className="h-3 w-3 shrink-0" />
                    <span className="truncate">{settingsMenu.agent.device}</span>
                  </div>
                )}
                {(settingsMenu.agent.summary || settingsMenu.agent.task || settingsMenu.agent.need) && (
                  <div className="px-1 text-2xs text-muted">
                    {settingsMenu.agent.need || settingsMenu.agent.summary || settingsMenu.agent.task}
                  </div>
                )}
                {onSelectAgent && (
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      const ag = settingsMenu.agent;
                      closeMenu();
                      onClose();
                      onSelectAgent(ag);
                    }}
                  >
                    <Laptop className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'Управлять агентом' : 'Inspect & steer'}</span>
                  </button>
                )}
                {settingsMenu.agent.conversation_id && onOpenAgentConversation && (
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      const cid = settingsMenu.agent.conversation_id!;
                      closeMenu();
                      onOpenAgentConversation(cid);
                      onClose();
                    }}
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'Открыть историю' : 'Open history'}</span>
                  </button>
                )}
                {onAssignAgentProject && projects.length > 0 && (
                  <button
                    type="button"
                    data-testid="ws-sidebar-agent-move-project"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => setMovingAgentId(settingsMenu.agent.id)}
                  >
                    <FolderInput className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'Проект агента…' : 'Assign to project…'}</span>
                  </button>
                )}
                {onShareAgent && (
                  <button
                    type="button"
                    data-testid="ws-sidebar-agent-share"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      const ag = settingsMenu.agent;
                      closeMenu();
                      onClose();
                      onShareAgent(ag);
                    }}
                  >
                    <Share2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'Доступ и шаринг' : 'Sharing & access'}</span>
                  </button>
                )}
                {settingsMenu.agent.can_poke && onPokeAgent && (
                  <button
                    type="button"
                    disabled={pokingAgentId === settingsMenu.agent.id}
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      const aid = settingsMenu.agent.id;
                      closeMenu();
                      onPokeAgent(aid);
                    }}
                  >
                    <Zap className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {pokingAgentId === settingsMenu.agent.id
                        ? isRu
                          ? 'Бужу…'
                          : 'Waking…'
                        : isRu
                          ? 'Разбудить'
                          : 'Poke'}
                    </span>
                  </button>
                )}
                {settingsMenu.agent.state === 'wait' && onOpenSecurityCenter && (
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      closeMenu();
                      onClose();
                      onOpenSecurityCenter();
                    }}
                  >
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'Проверить' : 'Review'}</span>
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </PortalPopover>
    </>
  );
};
