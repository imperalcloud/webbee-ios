import React, { useMemo, useRef, useState } from 'react';
import {
  Cloud,
  Cpu,
  FileText,
  FolderInput,
  Inbox,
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
import {
  formatAccessRoleLabel,
  hasCapability,
  isSharedInResource,
  resolveResourceAccess,
} from '../lib/access';
import { formatSurfaceBadge } from '../lib/channelGroups';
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
  onOpenProjectFiles?: (project: ChatProject) => void;
  onOpenSharedWithMe?: () => void;
  sharedWithMeCount?: number;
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
 * Canonical Mobile Workspace Sidebar (1:1 parity with Webbee Desktop):
 *   Header: Start new + Search (opens WorkspaceSearchModal)
 *   2 Core Mobile Sections: Projects (on top, with nested chats & agents) -> Unified Chats
 *   (regular chats + unassigned agents distinguished by icon & live status, zero duplicates).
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
  onOpenProjectFiles,
  onOpenSharedWithMe,
  sharedWithMeCount = 0,
  onOpenSecurityCenter,
}) => {
  const [sectionsOpen, setSectionsOpen] = useState<Record<'chats' | 'projects', boolean>>({
    projects: true,
    chats: true,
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

      // 3. Conversation project assignment (local convProjectMap OR server conv.project_id)
      if (!matchedProjectId && ag.conversation_id) {
        const matchedConv = conversations.find((c) => c.id === ag.conversation_id);
        const mapped = convProjectMap[ag.conversation_id] || matchedConv?.project_id || null;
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
  }, [uniqueLiveAgents, projects, conversations, convProjectMap, agentProjectMap, validProjectIds]);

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
          source: projName || tx('workspace.sidebar.section.chats'),
          subtitle: sub || undefined,
        });
      }
    }
    return out;
  }, [searchQuery, projects, sortedConversations, convProjectMap, uniqueLiveAgents, agentAssignedProjectById, isRu]);

  const toggleSection = (key: 'chats' | 'projects') => {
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

  const renderSharedMeta = (
    ownerLabel: string,
    right: string,
    surface?: string | null,
    testId?: string
  ) => {
    const roleLabel = formatAccessRoleLabel(right, isRu);
    const surfLabel = surface ? formatSurfaceBadge(surface, isRu) : '';
    return (
      <div
        data-testid={testId}
        className="pl-7 pr-2 pb-1 -mt-0.5 flex flex-wrap items-center gap-1 leading-tight text-muted imp-sidebar-shared-row"
      >
        <span className="px-1 py-0.5 text-primary font-medium imp-sidebar-shared-badge">
          {isRu ? 'Общий' : 'Shared'}
        </span>
        {ownerLabel && <span className="truncate imp-sidebar-shared-owner">{ownerLabel}</span>}
        <span className="px-1 py-0.5 imp-sidebar-shared-tag">{roleLabel}</span>
        {surfLabel && (
          <span className="px-1 py-0.5 opacity-80 imp-sidebar-shared-tag">
            {surfLabel}
          </span>
        )}
      </div>
    );
  };

  const renderChatRow = (conv: ConversationSummary) => {
    const title = (conv.title || '').trim() || (isRu ? 'Новый чат' : 'New chat');
    const access = resolveResourceAccess(conv);
    const sharedIn = access.kind === 'shared_in';
    const canRename = hasCapability(conv, 'rename');
    const ownerLabel = access.owner_label || conv.owner_label || conv.owner_id || '';
    const tooltipParts = [
      tx('workspace.sidebar.type_chat'),
      sharedIn ? `${isRu ? 'Общий' : 'Shared'} · ${ownerLabel || 'owner'} · ${formatAccessRoleLabel(access.right, isRu)}` : '',
    ].filter(Boolean);
    return (
      <div key={conv.id} data-shared-kind={access.kind}>
        <WorkspaceItemRow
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
          editing={canRename && editingChatId === conv.id}
          onStartRename={canRename ? () => setEditingChatId(conv.id) : undefined}
          onCommitRename={(nextName) => {
            setEditingChatId(null);
            if (canRename && nextName.trim()) void onRenameConversation(conv.id, nextName.trim());
          }}
          onCancelRename={() => setEditingChatId(null)}
          typeTooltip={tooltipParts.join(' · ')}
          settingsLabel={tx('workspace.sidebar.settings')}
          renameLabel={tx('workspace.sidebar.rename')}
          data-testid={`conv-row-${conv.id}`}
        />
        {sharedIn &&
          renderSharedMeta(ownerLabel, access.right, conv.surface, `conv-shared-meta-${conv.id}`)}
      </div>
    );
  };

  const renderAgentRow = (agent: LiveAgentSession) => {
    const displayName = agentDisplayName(agent);
    const access = resolveResourceAccess(agent);
    const sharedIn = access.kind === 'shared_in';
    const ownerLabel = access.owner_label || agent.owner_label || agent.owner_id || '';
    const isMcp =
      agent.category === 'mcp' ||
      agent.surface === 'mcp' ||
      agent.id.startsWith('mcp-');
    const isLocal = !sharedIn && Boolean(agent.is_local_device && agent.locality === 'local');
    const agentIcon = isMcp ? (
      <Cpu size={14} />
    ) : isLocal ? (
      <Monitor size={14} />
    ) : (
      <Cloud size={14} />
    );
    const envLabel = sharedIn
      ? `${isRu ? 'Общий' : 'Shared'} · ${ownerLabel || 'owner'} · ${formatAccessRoleLabel(access.right, isRu)}`
      : isMcp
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
      <div key={agent.id} data-shared-kind={access.kind}>
        <WorkspaceItemRow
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
        {sharedIn &&
          renderSharedMeta(ownerLabel, access.right, agent.surface, `agent-shared-meta-${agent.id}`)}
      </div>
    );
  };

  type UnifiedChatRowItem =
    | { kind: 'chat'; sortKey: number; pinned: boolean; conv: ConversationSummary }
    | { kind: 'agent'; sortKey: number; pinned: boolean; agent: LiveAgentSession };

  const mergeUnifiedChatItems = (
    convs: ConversationSummary[],
    agents: LiveAgentSession[],
    pinSet: Set<string>
  ): UnifiedChatRowItem[] => {
    const items: UnifiedChatRowItem[] = [];
    for (const conv of convs) {
      const ts = Date.parse(conv.updated_at || '') || 0;
      items.push({
        kind: 'chat',
        sortKey: ts,
        pinned: Boolean(conv.pinned) || pinSet.has(conv.id),
        conv,
      });
    }
    for (const agent of agents) {
      const rawSec = agent.moved_at ?? agent.updatedAt ?? 0;
      const ts = rawSec > 1e12 ? rawSec : rawSec * 1000;
      const isUrgent = agent.state === 'work' || agent.state === 'wait';
      items.push({
        kind: 'agent',
        sortKey: ts,
        pinned: isUrgent,
        agent,
      });
    }
    return items.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.sortKey - a.sortKey;
    });
  };

  const ownUnifiedChats = useMemo(() => {
    const pinSet = new Set(pinnedIds);
    return mergeUnifiedChatItems(
      unassignedConversations.filter((c) => !isSharedInResource(c)),
      unassignedAgents.filter((ag) => !isSharedInResource(ag)),
      pinSet
    );
  }, [unassignedConversations, unassignedAgents, pinnedIds]);

  const sharedUnifiedChats = useMemo(() => {
    const pinSet = new Set(pinnedIds);
    return mergeUnifiedChatItems(
      unassignedConversations.filter((c) => isSharedInResource(c)),
      unassignedAgents.filter((ag) => isSharedInResource(ag)),
      pinSet
    );
  }, [unassignedConversations, unassignedAgents, pinnedIds]);
  const ownProjects = useMemo(
    () => projects.filter((p) => !isSharedInResource(p)),
    [projects]
  );
  const sharedProjects = useMemo(
    () => projects.filter((p) => isSharedInResource(p)),
    [projects]
  );
  const writableProjects = useMemo(
    () => projects.filter((p) => hasCapability(p, 'write')),
    [projects]
  );

  const renderProjectRow = (proj: ChatProject) => {
    const projConvs = conversationsByProject.get(proj.id) || [];
    const projAgents = agentsByProject.get(proj.id) || [];
    const projAccess = resolveResourceAccess(proj);
    const isSharedIn = projAccess.kind === 'shared_in';
    const ownerLabel = projAccess.owner_label || proj.owner_label || proj.owner_id || '';
    const canAddChat = hasCapability(proj, 'write');
    const canRenameProj = hasCapability(proj, 'rename');
    const hasLocalAgent =
      !isSharedIn && projAgents.some((a) => Boolean(a.is_local_device && a.locality === 'local'));
    const hasUrgentAgent = projAgents.some((a) => a.state === 'work' || a.state === 'wait');
    const isExpanded = expandedProjects[proj.id] ?? hasUrgentAgent;
    const envTooltip = isSharedIn
      ? `${isRu ? 'Общий проект' : 'Shared project'} · ${ownerLabel || 'owner'} · ${formatAccessRoleLabel(projAccess.right, isRu)}`
      : hasLocalAgent
        ? tx('workspace.sidebar.env_local')
        : tx('workspace.sidebar.env_cloud');
    return (
      <div key={proj.id} data-shared-kind={projAccess.kind}>
        <WorkspaceProjectRow
          id={proj.id}
          name={proj.name}
          open={isExpanded}
          onToggle={() =>
            setExpandedProjects((prev) => ({ ...prev, [proj.id]: !isExpanded }))
          }
          environment={hasLocalAgent ? 'local' : 'cloud'}
          environmentTooltip={envTooltip}
          accessCount={
            projectShareCounts?.[proj.id] ||
            (proj.shared || isSharedIn ? proj.member_count || 1 : undefined)
          }
          accessTooltip={
            isSharedIn
              ? `${ownerLabel || tx('workspace.sidebar.access_shared')} · ${formatAccessRoleLabel(projAccess.right, isRu)}`
              : tx('workspace.sidebar.access_shared')
          }
          onOpenAccess={
            onShareProject
              ? (e) => {
                  e.stopPropagation();
                  onClose();
                  onShareProject(proj);
                }
              : undefined
          }
          onAdd={
            canAddChat
              ? () => {
                  setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                  onNewChat(proj.id);
                  onClose();
                }
              : undefined
          }
          onOpenSettings={(e) => {
            e.stopPropagation();
            settingsAnchorRef.current = e.currentTarget;
            setConfirmDeleteId(null);
            setMovingChatId(null);
            setMovingAgentId(null);
            setSettingsMenu({ kind: 'project', project: proj });
          }}
          editing={canRenameProj && editingProjectId === proj.id}
          onStartRename={canRenameProj ? () => setEditingProjectId(proj.id) : undefined}
          onCommitRename={(nextName) => {
            setEditingProjectId(null);
            if (canRenameProj && nextName.trim()) onRenameProject(proj.id, nextName.trim());
          }}
          onCancelRename={() => setEditingProjectId(null)}
          settingsLabel={tx('workspace.sidebar.settings')}
          addLabel={tx('workspace.sidebar.add_to_project')}
          renameLabel={tx('workspace.sidebar.rename')}
          data-testid={`project-tree-${proj.id}`}
        >
          {isSharedIn &&
            renderSharedMeta(ownerLabel, projAccess.right, null, `project-shared-meta-${proj.id}`)}
          {onOpenProjectFiles && hasCapability(proj, 'read') && (
            <button
              type="button"
              data-testid={`project-files-btn-${proj.id}`}
              className="imp-ws-mobile-menu-item text-xs text-muted hover:text-body"
              onClick={() => {
                onClose();
                onOpenProjectFiles(proj);
              }}
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span>{isRu ? 'Файлы проекта' : 'Project files'}</span>
            </button>
          )}
          {(() => {
            const projItems = mergeUnifiedChatItems(projConvs, projAgents, new Set(pinnedIds));
            if (projItems.length === 0) {
              return <div className="imp-ws-empty">{tx('workspace.sidebar.empty_section')}</div>;
            }
            return projItems.map((item) =>
              item.kind === 'agent' ? renderAgentRow(item.agent) : renderChatRow(item.conv)
            );
          })()}
        </WorkspaceProjectRow>
      </div>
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
            {onOpenSharedWithMe && (
              <div className="px-2 pt-1 pb-2">
                <button
                  type="button"
                  data-testid="sidebar-shared-with-me-btn"
                  onClick={() => {
                    onClose();
                    onOpenSharedWithMe();
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 text-xs font-medium text-body transition-colors imp-sidebar-inbox-btn"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Inbox className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="truncate">
                      {isRu ? 'Расшарено мне' : 'Shared with me'}
                    </span>
                  </span>
                  {sharedWithMeCount > 0 && (
                    <span className="px-1.5 py-0.5 text-primary font-mono font-semibold shrink-0 imp-sidebar-inbox-count">
                      {sharedWithMeCount}
                    </span>
                  )}
                </button>
              </div>
            )}

            {/* 1. Projects (always on top, canonical parity with Webbee Desktop) */}
            <WorkspaceSidebarSection
              id="projects"
              title={tx('workspace.sidebar.section.projects')}
              open={sectionsOpen.projects}
              onToggle={() => toggleSection('projects')}
              onAdd={onCreateProject}
              addLabel={tx('workspace.sidebar.add_project')}
              emptyLabel={tx('workspace.sidebar.empty_projects')}
              data-testid="chat-projects-bar"
            >
              {ownProjects.map((proj) => renderProjectRow(proj))}
              {sharedProjects.length > 0 && (
                <>
                  <WorkspaceSubgroupHeader
                    label={isRu ? 'Общие проекты' : 'Shared projects'}
                  />
                  {sharedProjects.map((proj) => renderProjectRow(proj))}
                </>
              )}
            </WorkspaceSidebarSection>

            {/* 2. Unified Chats (regular chats + unassigned agents distinguished by icon & live status) */}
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
              divider
              emptyLabel={tx('workspace.sidebar.empty_section')}
              data-testid="chat-history-section"
            >
              {ownUnifiedChats.map((item) =>
                item.kind === 'agent' ? renderAgentRow(item.agent) : renderChatRow(item.conv)
              )}
              {sharedUnifiedChats.length > 0 && (
                <>
                  <WorkspaceSubgroupHeader
                    label={isRu ? 'Расшарены мне' : 'Shared with me'}
                  />
                  {sharedUnifiedChats.map((item) =>
                    item.kind === 'agent' ? renderAgentRow(item.agent) : renderChatRow(item.conv)
                  )}
                </>
              )}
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
        {settingsMenu?.kind === 'chat' && (() => {
          const conv = settingsMenu.conv;
          const convAccess = resolveResourceAccess(conv);
          const convSharedIn = convAccess.kind === 'shared_in';
          const canRenameConv = hasCapability(conv, 'rename');
          const canMoveConv = !convSharedIn && hasCapability(conv, 'write') && writableProjects.length > 0;
          const canShareConv = Boolean(onShareConversation) && hasCapability(conv, 'manage_shares');
          const canDeleteConv = hasCapability(conv, 'delete');
          return (
            <div className="flex flex-col gap-0.5 p-1">
              {convSharedIn && (
                <div className="px-2 py-1 text-2xs text-muted mb-0.5 imp-sidebar-menu-meta">
                  {convAccess.owner_label || conv.owner_label || conv.owner_id} ·{' '}
                  {formatAccessRoleLabel(convAccess.right, isRu)}
                </div>
              )}
              {confirmDeleteId === conv.id && canDeleteConv ? (
                <div className="flex flex-col gap-2 p-1.5">
                  <span className="text-xs font-medium text-danger">
                    {isRu ? 'Удалить этот чат?' : 'Delete this chat?'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="danger"
                      onClick={() => {
                        const cid = conv.id;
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
              ) : movingChatId === conv.id && canMoveConv ? (
                <div className="flex flex-col gap-0.5">
                  <div className="px-2 py-1 text-2xs font-semibold uppercase text-muted">
                    {isRu ? 'Перенести в проект' : 'Move to project'}
                  </div>
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      onAssignConversationProject(conv.id, null);
                      closeMenu();
                    }}
                  >
                    <span>{isRu ? 'Без проекта' : 'No project'}</span>
                  </button>
                  {writableProjects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        onAssignConversationProject(conv.id, p.id);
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
                  {canRenameConv && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-chat-rename"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        setEditingChatId(conv.id);
                        closeMenu();
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5 shrink-0" />
                      <span>{tx('workspace.sidebar.rename')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      onTogglePinConversation(conv.id);
                      closeMenu();
                    }}
                  >
                    <Pin className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {Boolean(conv.pinned) || pinnedIds.includes(conv.id)
                        ? isRu
                          ? 'Открепить'
                          : 'Unpin'
                        : isRu
                          ? 'Закрепить'
                          : 'Pin'}
                    </span>
                  </button>
                  {canMoveConv && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-chat-move"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => setMovingChatId(conv.id)}
                    >
                      <FolderInput className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'В проект…' : 'Move to project…'}</span>
                    </button>
                  )}
                  {canShareConv && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-chat-share"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        closeMenu();
                        onClose();
                        onShareConversation?.(conv);
                      }}
                    >
                      <Share2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'Доступ и шаринг' : 'Sharing & access'}</span>
                    </button>
                  )}
                  {canDeleteConv && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-chat-delete"
                      className="imp-ws-mobile-menu-item text-danger"
                      onClick={() => setConfirmDeleteId(conv.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'Удалить' : 'Delete'}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })()}

        {settingsMenu?.kind === 'project' && (() => {
          const proj = settingsMenu.project;
          const projAccess = resolveResourceAccess(proj);
          const projSharedIn = projAccess.kind === 'shared_in';
          const canAddProjChat = hasCapability(proj, 'write');
          const canRenameProj = hasCapability(proj, 'rename');
          const canShareProj = Boolean(onShareProject) && hasCapability(proj, 'manage_shares');
          const canDeleteProj = hasCapability(proj, 'delete');
          return (
            <div className="flex flex-col gap-0.5 p-1">
              {projSharedIn && (
                <div className="px-2 py-1 text-2xs text-muted mb-0.5 imp-sidebar-menu-meta">
                  {projAccess.owner_label || proj.owner_label || proj.owner_id} ·{' '}
                  {formatAccessRoleLabel(projAccess.right, isRu)}
                </div>
              )}
              {confirmDeleteId === proj.id && canDeleteProj ? (
                <div className="flex flex-col gap-2 p-1.5">
                  <span className="text-xs font-medium text-danger">
                    {isRu ? 'Удалить проект?' : 'Delete project?'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="danger"
                      onClick={() => {
                        const pid = proj.id;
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
                  {canAddProjChat && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-project-add-chat"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        const pid = proj.id;
                        closeMenu();
                        setExpandedProjects((prev) => ({ ...prev, [pid]: true }));
                        onNewChat(pid);
                        onClose();
                      }}
                    >
                      <Plus className="h-3.5 w-3.5 shrink-0" />
                      <span>{tx('workspace.sidebar.add_chat')}</span>
                    </button>
                  )}
                  {onOpenProjectFiles && hasCapability(proj, 'read') && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-project-files"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        closeMenu();
                        onClose();
                        onOpenProjectFiles(proj);
                      }}
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'Файлы проекта' : 'Project files'}</span>
                    </button>
                  )}
                  {canRenameProj && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-project-rename"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        setEditingProjectId(proj.id);
                        closeMenu();
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5 shrink-0" />
                      <span>{tx('workspace.sidebar.rename')}</span>
                    </button>
                  )}
                  {canShareProj && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-project-share"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        closeMenu();
                        onClose();
                        onShareProject?.(proj);
                      }}
                    >
                      <Share2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'Доступ и шаринг' : 'Sharing & access'}</span>
                    </button>
                  )}
                  {canDeleteProj && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-project-delete"
                      className="imp-ws-mobile-menu-item text-danger"
                      onClick={() => setConfirmDeleteId(proj.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'Удалить' : 'Delete'}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })()}

        {settingsMenu?.kind === 'agent' && (() => {
          const ag = settingsMenu.agent;
          const agAccess = resolveResourceAccess(ag);
          const agSharedIn = agAccess.kind === 'shared_in';
          const canMoveAgent =
            Boolean(onAssignAgentProject) &&
            !agSharedIn &&
            hasCapability(ag, 'write') &&
            writableProjects.length > 0;
          const canShareAgent = Boolean(onShareAgent) && hasCapability(ag, 'manage_shares');
          const canPokeAgent =
            Boolean(onPokeAgent) && hasCapability(ag, 'poke') && ag.can_poke !== false;
          return (
            <div className="flex flex-col gap-1 p-1.5">
              {movingAgentId === ag.id && canMoveAgent && onAssignAgentProject ? (
                <div className="flex flex-col gap-0.5">
                  <div className="px-2 py-1 text-2xs font-semibold uppercase text-muted">
                    {isRu ? 'Назначить агента в проект' : 'Assign agent to project'}
                  </div>
                  <button
                    type="button"
                    className="imp-ws-mobile-menu-item"
                    onClick={() => {
                      closeMenu();
                      void onAssignAgentProject(ag, null);
                    }}
                  >
                    <span>{isRu ? 'Без проекта (в Чатах)' : 'Unassigned (in Chats)'}</span>
                  </button>
                  {writableProjects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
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
                    {agentDisplayName(ag)}
                  </div>
                  {agSharedIn && (
                    <div className="px-1 text-2xs text-primary">
                      {isRu ? 'Общий' : 'Shared'} · {agAccess.owner_label || ag.owner_label || ag.owner_id} ·{' '}
                      {formatAccessRoleLabel(agAccess.right, isRu)}
                    </div>
                  )}
                  {ag.device && (
                    <div className="px-1 flex items-center gap-1 text-2xs text-muted">
                      <Laptop className="h-3 w-3 shrink-0" />
                      <span className="truncate">{ag.device}</span>
                    </div>
                  )}
                  {(ag.summary || ag.task || ag.need) && (
                    <div className="px-1 text-2xs text-muted">
                      {ag.need || ag.summary || ag.task}
                    </div>
                  )}
                  {onSelectAgent && (
                    <button
                      type="button"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        closeMenu();
                        onClose();
                        onSelectAgent(ag);
                      }}
                    >
                      <Laptop className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {canPokeAgent
                          ? isRu
                            ? 'Управлять агентом'
                            : 'Inspect & steer'
                          : isRu
                            ? 'Открыть агента'
                            : 'Inspect agent'}
                      </span>
                    </button>
                  )}
                  {ag.conversation_id && onOpenAgentConversation && (
                    <button
                      type="button"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        const cid = ag.conversation_id!;
                        closeMenu();
                        onOpenAgentConversation(cid);
                        onClose();
                      }}
                    >
                      <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'Открыть историю' : 'Open history'}</span>
                    </button>
                  )}
                  {canMoveAgent && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-agent-move-project"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => setMovingAgentId(ag.id)}
                    >
                      <FolderInput className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'Проект агента…' : 'Assign to project…'}</span>
                    </button>
                  )}
                  {canShareAgent && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-agent-share"
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        closeMenu();
                        onClose();
                        onShareAgent?.(ag);
                      }}
                    >
                      <Share2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{isRu ? 'Доступ и шаринг' : 'Sharing & access'}</span>
                    </button>
                  )}
                  {canPokeAgent && (
                    <button
                      type="button"
                      data-testid="ws-sidebar-agent-poke"
                      disabled={pokingAgentId === ag.id}
                      className="imp-ws-mobile-menu-item"
                      onClick={() => {
                        const aid = ag.id;
                        closeMenu();
                        onPokeAgent?.(aid);
                      }}
                    >
                      <Zap className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {pokingAgentId === ag.id
                          ? isRu
                            ? 'Бужу…'
                            : 'Waking…'
                          : isRu
                            ? 'Разбудить'
                            : 'Poke'}
                      </span>
                    </button>
                  )}
                  {ag.state === 'wait' && onOpenSecurityCenter && (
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
          );
        })()}
      </PortalPopover>
    </>
  );
};
