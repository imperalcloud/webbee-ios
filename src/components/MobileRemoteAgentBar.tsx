import React from 'react';
import {
  AlertCircle,
  ChevronRight,
  Clock,
  Cloud,
  Cpu,
  Laptop,
  Loader2,
  RefreshCw,
  Share2,
  ShieldAlert,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import {
  gateOptions,
  needsDeviceRelease,
  type ConfirmationGate,
  type GateDecision,
} from '@imperal/ui-kit/work';
import {
  formatAccessRoleLabel,
  hasCapability,
  isSharedInResource,
  resolveCrossAccountOwnerId,
  resolveResourceAccess,
} from '../lib/access';
import { canReleaseOnThisDevice } from '../lib/deviceRelease';
import { formatSurfaceBadge } from '../lib/channelGroups';
import {
  canApproveConfirmationGate,
  resolveDesktopAgentName,
  type LiveAgentSession,
} from '../features/verification/verificationApi';
import type { LiveActivityItem } from '../lib/liveActivityStream';

export interface LiveAgentStreamLine {
  id: string;
  kind: 'guide' | 'tool' | 'step' | 'thinking' | 'text';
  text: string;
  ok?: boolean;
}

export interface MobileRemoteAgentBarProps {
  agent: LiveAgentSession;
  isRu: boolean;
  /** 'bar' = compact banner above composer; 'home-card' = live card on Home (Hub). */
  variant?: 'bar' | 'home-card';
  /** Latest live stream steps/guide beats for this agent (mirror/Channel B). */
  liveLines?: LiveAgentStreamLine[];
  /** Unified live stream item shared with iOS Dynamic Island (thinking, Guide, progress, beats). */
  liveItem?: LiveActivityItem | null;
  pendingGate?: ConfirmationGate | null;
  poking?: boolean;
  decidingGate?: boolean;
  onOpenThread?: (agent: LiveAgentSession) => void;
  onWake?: (sessionId: string, ownerId?: string | null) => Promise<void> | void;
  onRefresh?: () => void;
  onShareAgent?: (agent: LiveAgentSession) => void;
  onClose?: () => void;
  onDecideGate?: (
    confirmationId: string,
    decision: GateDecision,
    answerText?: string
  ) => Promise<void> | void;
  onOpenSecurityCenter?: () => void;
}

function getAgentStateLabel(state: LiveAgentSession['state'], isRu: boolean): string {
  switch (state) {
    case 'work':
      return isRu ? 'Работает' : 'Working';
    case 'wait':
      return isRu ? 'Ждёт ответа' : 'Waiting for answer';
    case 'fail':
      return isRu ? 'Ошибка' : 'Failed';
    default:
      return isRu ? 'Простаивает' : 'Idle';
  }
}

function getAgentKindMeta(
  agent: LiveAgentSession,
  isRu: boolean
): { kind: 'cloud' | 'local' | 'mcp'; label: string } {
  const surf = (agent.surface || '').toLowerCase();
  if (agent.category === 'mcp' || surf.includes('mcp') || agent.id.startsWith('mcp-')) {
    return { kind: 'mcp', label: isRu ? 'MCP-агент' : 'MCP Agent' };
  }
  if (agent.locality === 'cloud' || agent.is_local_device === false) {
    return { kind: 'cloud', label: isRu ? 'Облачный агент' : 'Cloud Agent' };
  }
  if (
    agent.is_local_device === true ||
    agent.locality === 'local' ||
    agent.category === 'desktop' ||
    agent.category === 'terminal'
  ) {
    return { kind: 'local', label: isRu ? 'Локальный агент' : 'Local Agent' };
  }
  return { kind: 'cloud', label: isRu ? 'Облачный агент' : 'Cloud Agent' };
}

function getAgentMachineLabel(agent: LiveAgentSession, isRu: boolean): string {
  const segments: string[] = [];
  if (agent.location_label) {
    segments.push(agent.location_label);
  } else if (agent.device) {
    segments.push(agent.device);
  }
  const surfaceBadge = formatSurfaceBadge(agent.surface, isRu);
  if (
    surfaceBadge &&
    !segments.some((s) => s.toLowerCase().includes(surfaceBadge.toLowerCase()))
  ) {
    segments.push(surfaceBadge);
  }
  if (agent.project) {
    const folder = agent.project.split(/[\\/]/).filter(Boolean).pop() || agent.project;
    if (!segments.some((s) => s.toLowerCase() === folder.toLowerCase())) {
      segments.push(folder);
    }
  }
  return segments.join(' · ');
}

export const MobileRemoteAgentBar: React.FC<MobileRemoteAgentBarProps> = ({
  agent,
  isRu,
  variant = 'bar',
  liveLines = [],
  liveItem = null,
  pendingGate = null,
  poking = false,
  decidingGate = false,
  onOpenThread,
  onWake,
  onRefresh,
  onShareAgent,
  onClose,
  onDecideGate,
  onOpenSecurityCenter,
}) => {
  const isHomeCard = variant === 'home-card';
  const title = resolveDesktopAgentName(agent);
  const kindMeta = getAgentKindMeta(agent, isRu);
  const machineLabel = getAgentMachineLabel(agent, isRu);
  const statusText = liveItem?.phaseLabel || getAgentStateLabel(agent.state, isRu);
  const agentAccess = resolveResourceAccess(agent);
  const isSharedAgent = isSharedInResource(agentAccess);
  const sharedOwnerId = resolveCrossAccountOwnerId(agentAccess);
  const sharedOwnerLabel = agentAccess.owner_label || agent.owner_label || '';
  const sharedRoleLabel = formatAccessRoleLabel(agentAccess.role, isRu);
  const canPokeAgent = hasCapability(agentAccess, 'poke') && agent.can_poke !== false;
  const canShareAgent = hasCapability(agentAccess, 'manage_shares');
  const canApproveGate =
    hasCapability(agentAccess, 'approve') &&
    (!pendingGate || canApproveConfirmationGate(pendingGate));
  const gateChoices = pendingGate ? gateOptions(pendingGate).slice(0, 6) : [];
  const agentChoices = Array.isArray(agent.options) ? agent.options.slice(0, 6) : [];
  const choices = gateChoices.length > 0 ? gateChoices : agentChoices;
  const gateQuestion = pendingGate
    ? String(
        pendingGate.summary ||
          (pendingGate.params && typeof pendingGate.params.question === 'string'
            ? pendingGate.params.question
            : '') ||
          pendingGate.action ||
          ''
      ).trim()
    : '';
  const liveGuideLine = (liveItem?.guideLine || '').trim();
  const liveThinkingLine = (liveItem?.thinkingLine || '').trim();
  const activeDetail =
    gateQuestion ||
    liveItem?.actionLine ||
    agent.question ||
    agent.need ||
    agent.error ||
    agent.step ||
    agent.summary ||
    agent.task ||
    '';
  const recentLiveLines = liveLines.slice(-4);
  const displayLiveLines =
    recentLiveLines.length === 1 &&
    activeDetail &&
    recentLiveLines[0].text.trim() === activeDetail.trim()
      ? []
      : recentLiveLines;
  const rawProgressPct =
    typeof liveItem?.progress === 'number' && Number.isFinite(liveItem.progress) && liveItem.progress > 0
      ? Math.max(5, Math.min(100, Math.round(liveItem.progress * 100)))
      : typeof agent.progress === 'number' && Number.isFinite(agent.progress)
        ? Math.max(0, Math.min(100, Math.round(agent.progress)))
        : null;
  const progressPct =
    rawProgressPct !== null && (agent.state === 'work' || (liveItem && liveItem.phase !== 'idle'))
      ? rawProgressPct
      : null;
  const progressLabel = liveItem?.stepLabel || (progressPct !== null ? `${progressPct}%` : '');
  const canReleaseHere = canReleaseOnThisDevice();
  const isPersonOnlyGate = Boolean(pendingGate && needsDeviceRelease(pendingGate));

  const statusToneClass =
    agent.state === 'fail'
      ? 'text-danger'
      : agent.state === 'wait'
        ? 'text-warning'
        : agent.state === 'work'
          ? 'text-primary'
          : 'text-muted';

  const statusDotClass =
    agent.state === 'fail'
      ? 'status-dot status-dot-fail'
      : agent.state === 'wait'
        ? 'status-dot status-dot-wait'
        : agent.state === 'work'
          ? 'status-dot status-dot-work'
          : 'status-dot status-dot-idle';

  return (
    <section
      data-testid={isHomeCard ? `home-live-agent-card-${agent.id}` : 'mobile-remote-agent-bar'}
      aria-label={title}
      className={
        isHomeCard
          ? 'imp-remote-agent-bar--home p-3 text-left'
          : 'imp-remote-agent-bar mx-3 mt-2 mb-1 p-2.5 shrink-0'
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div
          className={`min-w-0 flex-1 ${onOpenThread ? 'cursor-pointer' : ''}`}
          onClick={onOpenThread ? () => onOpenThread(agent) : undefined}
          role={onOpenThread ? 'button' : undefined}
          tabIndex={onOpenThread ? 0 : undefined}
          onKeyDown={
            onOpenThread
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenThread(agent);
                  }
                }
              : undefined
          }
        >
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className={`${statusDotClass} shrink-0`} aria-hidden="true" />
            <span className="truncate text-xs font-semibold text-body">{title}</span>
            <span
              data-testid="remote-agent-kind-pill"
              className={`imp-mobile-status-pill shrink-0 inline-flex items-center gap-1 ${
                kindMeta.kind === 'cloud'
                  ? 'imp-mobile-status-pill--primary'
                  : 'imp-mobile-status-pill--muted'
              }`}
            >
              {kindMeta.kind === 'cloud' ? (
                <Cloud className="h-2.5 w-2.5 shrink-0" />
              ) : kindMeta.kind === 'mcp' ? (
                <Cpu className="h-2.5 w-2.5 shrink-0" />
              ) : (
                <Laptop className="h-2.5 w-2.5 shrink-0" />
              )}
              <span>{kindMeta.label}</span>
            </span>
            <span
              data-testid="remote-agent-state-label"
              className={`shrink-0 text-2xs font-medium ${statusToneClass}`}
            >
              {statusText}
            </span>
            {isSharedAgent && (
              <span
                data-testid="remote-agent-shared-pill"
                className="imp-mobile-status-pill imp-mobile-status-pill--muted shrink-0"
              >
                {[
                  isRu ? 'Общий' : 'Shared',
                  sharedOwnerLabel || null,
                  sharedRoleLabel,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </div>
          {machineLabel && (
            <div className="mt-0.5 flex items-center gap-1 text-2xs text-muted min-w-0">
              {kindMeta.kind === 'cloud' ? (
                <Cloud className="h-3 w-3 shrink-0" />
              ) : (
                <Laptop className="h-3 w-3 shrink-0" />
              )}
              <span className="truncate">{machineLabel}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {onWake && canPokeAgent && (
            <IconButton
              size="sm"
              label={isRu ? 'Разбудить агента' : 'Wake agent'}
              data-testid="remote-agent-wake-btn"
              disabled={poking}
              onClick={() => void onWake(agent.id, sharedOwnerId)}
              icon={
                poking ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="h-3.5 w-3.5" />
                )
              }
            />
          )}
          {onRefresh && (
            <IconButton
              size="sm"
              label={isRu ? 'Обновить статус' : 'Refresh status'}
              onClick={onRefresh}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            />
          )}
          {onShareAgent && canShareAgent && (
            <IconButton
              size="sm"
              label={isRu ? 'Доступ и шаринг' : 'Sharing & access'}
              data-testid="remote-agent-share-btn"
              onClick={() => onShareAgent(agent)}
              icon={<Share2 className="h-3.5 w-3.5" />}
            />
          )}
          {onClose && (
            <IconButton
              size="sm"
              label={isRu ? 'Скрыть панель агента' : 'Dismiss agent bar'}
              data-testid="remote-agent-close-btn"
              onClick={onClose}
              icon={<X className="h-3.5 w-3.5" />}
            />
          )}
        </div>
      </div>

      {activeDetail && (
        <div className="imp-remote-agent-detail mt-1.5 flex items-start gap-1.5 px-2.5 py-1.5 text-xs text-body/90">
          {agent.state === 'fail' ? (
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
          ) : agent.state === 'wait' || pendingGate ? (
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
          ) : agent.state === 'work' ? (
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          ) : (
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
          )}
          <span className="line-clamp-2 min-w-0 flex-1 leading-snug">{activeDetail}</span>
        </div>
      )}

      {liveGuideLine && liveGuideLine !== activeDetail && (
        <div
          data-testid="remote-agent-guide-line"
          className="imp-remote-agent-guide mt-1.5 flex items-start gap-1.5 px-2.5 py-1.5 text-2xs leading-snug"
        >
          <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 text-body line-clamp-2">
            <strong className="font-semibold">Webbee: </strong>
            {liveGuideLine}
          </span>
        </div>
      )}

      {liveThinkingLine && liveThinkingLine !== activeDetail && liveThinkingLine !== liveGuideLine && (
        <div
          data-testid="remote-agent-thinking-line"
          className="imp-remote-agent-thinking mt-1.5 flex items-start gap-1.5 px-2.5 py-1.5 text-2xs leading-snug"
        >
          <Cpu className="mt-0.5 h-3 w-3 shrink-0 text-muted" />
          <span className="min-w-0 flex-1 text-muted line-clamp-2">{liveThinkingLine}</span>
        </div>
      )}

      {displayLiveLines.length > 0 && (
        <div
          data-testid="remote-agent-live-stream"
          className="imp-remote-agent-stream mt-1.5 px-2.5 py-1.5 space-y-1"
        >
          {displayLiveLines.map((line) => (
            <div
              key={line.id}
              className="flex items-start gap-1.5 text-2xs leading-snug min-w-0"
            >
              <span
                aria-hidden="true"
                className={`mt-1 h-1.5 w-1.5 shrink-0 imp-remote-agent-stream-dot ${
                  line.ok === false
                    ? 'imp-remote-agent-stream-dot--danger'
                    : line.kind === 'guide'
                      ? 'imp-remote-agent-stream-dot--primary'
                      : ''
                }`}
              />
              <span
                className={`min-w-0 flex-1 truncate ${
                  line.kind === 'guide'
                    ? 'text-body font-medium'
                    : line.kind === 'tool'
                      ? 'font-mono text-muted'
                      : 'text-muted'
                }`}
              >
                {line.text}
              </span>
            </div>
          ))}
        </div>
      )}

      {progressPct !== null && (
        <div className="mt-1.5 flex items-center gap-2">
          <div className="imp-remote-agent-progress-track h-1.5 flex-1 overflow-hidden">
            <div
              className="imp-remote-agent-progress-fill h-full"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <span className="font-mono text-2xs text-muted tabular-nums">{progressLabel}</span>
        </div>
      )}

      {(pendingGate || choices.length > 0 || (isHomeCard && onOpenThread)) && (
        <div
          data-testid={pendingGate || choices.length > 0 ? 'remote-agent-pending-gate' : undefined}
          className={
            pendingGate || choices.length > 0
              ? 'imp-remote-agent-gate mt-2 p-2 space-y-1.5'
              : 'mt-2 flex items-center justify-end'
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5 w-full">
            <div className="flex flex-wrap items-center gap-1.5">
              {pendingGate && onDecideGate && canApproveGate && choices.length > 0 ? (
                choices.map((choice) => (
                  <Button
                    key={choice}
                    size="xs"
                    variant="primary"
                    disabled={decidingGate}
                    onClick={() => void onDecideGate(pendingGate.confirmation_id, 'answer', choice)}
                  >
                    {choice}
                  </Button>
                ))
              ) : pendingGate && onDecideGate && canApproveGate ? (
                <>
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={decidingGate || (isPersonOnlyGate && !canReleaseHere)}
                    onClick={() => void onDecideGate(pendingGate.confirmation_id, 'approve')}
                  >
                    {isRu ? 'Подтвердить' : 'Approve'}
                  </Button>
                  <Button
                    size="xs"
                    variant="danger"
                    disabled={decidingGate}
                    onClick={() => void onDecideGate(pendingGate.confirmation_id, 'reject')}
                  >
                    {isRu ? 'Отклонить' : 'Reject'}
                  </Button>
                </>
              ) : null}
              {onOpenSecurityCenter && pendingGate && (
                <Button size="xs" variant="ghost" onClick={onOpenSecurityCenter}>
                  Security Center
                </Button>
              )}
            </div>
            {isHomeCard && onOpenThread && (
              <button
                type="button"
                data-testid={`home-open-agent-thread-${agent.id}`}
                onClick={() => onOpenThread(agent)}
                className="imp-remote-agent-open-btn inline-flex items-center gap-1 px-2.5 py-1 text-2xs font-medium transition-opacity active:opacity-80 shrink-0"
              >
                <span>{isRu ? 'Открыть тред' : 'Open thread'}</span>
                <ChevronRight className="h-3 w-3 shrink-0" />
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
