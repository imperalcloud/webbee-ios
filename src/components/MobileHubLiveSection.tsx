import React from 'react';
import {
  AlertTriangle,
  Brain,
  ChevronRight,
  Compass,
  Cpu,
  MessageSquare,
  Mic,
  ShieldAlert,
  Sparkles,
  Zap,
} from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import type { ConfirmationGate, GateDecision } from '@imperal/ui-kit/work';
import {
  buildDynamicIslandPayload,
  setFocusedLiveActivityId,
  type DynamicIslandBeat,
  type LiveActivityAlert,
  type LiveActivityFeed,
  type LiveActivityItem,
} from '../lib/liveActivityStream';
import { resolveCrossAccountOwnerId } from '../lib/access';
import type { LiveAgentSession } from '../features/verification/verificationApi';
import {
  MobileRemoteAgentBar,
  type LiveAgentStreamLine,
} from './MobileRemoteAgentBar';

export interface MobileHubLiveSectionProps {
  feed: LiveActivityFeed;
  agents: LiveAgentSession[];
  isRu: boolean;
  /** Suppress approval alerts when HiveHome already renders full DecisionCards right above. */
  hideApprovalAlerts?: boolean;
  pokingAgentId?: string | null;
  pendingGateId?: string | null;
  findGateForAgent: (agent: LiveAgentSession) => ConfirmationGate | null;
  getAgentStreamLines: (agent: LiveAgentSession) => LiveAgentStreamLine[];
  onOpenWebbeeThread?: (conversationId?: string) => void;
  onOpenAgentThread: (agent: LiveAgentSession) => void;
  onWakeAgent: (sessionId: string, ownerId?: string | null) => Promise<void> | void;
  onShareAgent: (agent: LiveAgentSession) => void;
  onDecideGate?: (
    confirmationId: string,
    decision: GateDecision,
    answerText?: string
  ) => Promise<void> | void;
  onOpenSecurityCenter?: () => void;
  onOpenVoice?: () => void;
}

function itemBeatsToLines(item: LiveActivityItem): LiveAgentStreamLine[] {
  return item.beats.slice(-4).map((b) => ({
    id: b.id,
    kind:
      b.actor === 'guide'
        ? 'guide'
        : b.actor === 'tool'
          ? 'tool'
          : b.actor === 'webbee'
            ? 'thinking'
            : 'step',
    text: b.text,
    ok: b.ok,
  }));
}

function alertIcon(alert: LiveActivityAlert) {
  if (alert.severity === 'danger') {
    return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-danger" />;
  }
  return <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-warning" />;
}

function islandModeBadge(mode: string, activeCount: number, isRu: boolean): string {
  switch (mode.toLowerCase()) {
    case 'live':
      return 'LIVE VOICE';
    case 'push':
      return isRu ? 'ДИКТОВКА' : 'DICTATE';
    case 'approval':
      return isRu ? 'ВНИМАНИЕ' : 'ALERT';
    case 'agents':
      return activeCount > 1
        ? isRu
          ? `${activeCount} АГЕНТА`
          : `${activeCount} AGENTS`
        : isRu
          ? 'АГЕНТ'
          : 'AGENT';
    case 'chat':
      return 'LIVE';
    default:
      return 'WEBBEE';
  }
}

function islandPhaseRingClass(phase: string, waitingCount: number): string {
  if (waitingCount > 0 || phase === 'attention') {
    return 'imp-hub-island-badge-ring--attention';
  }
  if (phase === 'error') return 'imp-hub-island-badge-ring--error';
  if (phase === 'guide') return 'imp-hub-island-badge-ring--guide';
  if (phase === 'speaking' || phase === 'drafting') return 'imp-hub-island-badge-ring--success';
  return '';
}

function islandModePillClass(phase: string, waitingCount: number): string {
  if (waitingCount > 0 || phase === 'attention') {
    return 'imp-hub-island-mode-pill--attention';
  }
  if (phase === 'error') return 'imp-hub-island-mode-pill--error';
  if (phase === 'speaking' || phase === 'drafting') return 'imp-hub-island-mode-pill--success';
  return '';
}

function displayIslandProgress(progress: number, phase: string): number | null {
  if (Number.isFinite(progress) && progress > 0.01 && progress <= 1) {
    return Math.max(1, Math.min(100, Math.round(progress * 100)));
  }
  switch (phase.toLowerCase()) {
    case 'context':
      return 14;
    case 'thinking':
      return 30;
    case 'guide':
      return 48;
    case 'tools':
    case 'working':
      return 62;
    case 'drafting':
      return 86;
    case 'speaking':
      return 96;
    default:
      return null;
  }
}

function beatDotClass(beat: DynamicIslandBeat): string {
  if (beat.ok === false || beat.actor === 'alert') {
    return 'imp-remote-agent-stream-dot--danger';
  }
  if (beat.ok === true && beat.actor === 'tool') {
    return 'imp-remote-agent-stream-dot--success';
  }
  if (beat.actor === 'guide') {
    return 'imp-remote-agent-stream-dot--primary';
  }
  return '';
}

function beatPrefixLabel(actor: DynamicIslandBeat['actor'], isRu: boolean): string {
  switch (actor) {
    case 'guide':
      return 'Webbee';
    case 'webbee':
      return isRu ? 'Мысль' : 'Thought';
    case 'tool':
      return isRu ? 'Шаг' : 'Step';
    case 'alert':
      return isRu ? 'Алерт' : 'Alert';
    default:
      return isRu ? 'Агент' : 'Agent';
  }
}

export const MobileHubLiveSection: React.FC<MobileHubLiveSectionProps> = ({
  feed,
  agents,
  isRu,
  hideApprovalAlerts = false,
  pokingAgentId = null,
  pendingGateId = null,
  findGateForAgent,
  getAgentStreamLines,
  onOpenWebbeeThread,
  onOpenAgentThread,
  onWakeAgent,
  onShareAgent,
  onDecideGate,
  onOpenSecurityCenter,
  onOpenVoice,
}) => {
  const [showAllCards, setShowAllCards] = React.useState(false);
  const visibleAlerts = hideApprovalAlerts
    ? feed.alerts.filter((a) => a.kind !== 'approval')
    : feed.alerts;

  const island = React.useMemo(
    () => buildDynamicIslandPayload(feed, { isRu }),
    [feed, isRu]
  );

  if (!feed.hasLiveActivity && feed.items.length === 0 && visibleAlerts.length === 0) {
    return null;
  }

  const agentById = new Map<string, LiveAgentSession>();
  for (const ag of agents) {
    agentById.set(ag.id, ag);
  }

  const focusedItem = feed.focusedItem;
  const focusedAgent =
    focusedItem && focusedItem.kind === 'agent' ? agentById.get(focusedItem.id) ?? null : null;
  const leadName = focusedItem?.name || island.deviceLabel || 'Webbee';
  const progressPct = displayIslandProgress(island.progress, island.phase);

  // Merge chronological beats from the unified Dynamic Island payload with any local agent stream lines
  const fallbackLines: DynamicIslandBeat[] =
    island.recentBeats.length === 0 && focusedAgent
      ? getAgentStreamLines(focusedAgent)
          .slice(-5)
          .map((l) => ({
            id: l.id,
            actor:
              l.kind === 'guide'
                ? 'guide'
                : l.kind === 'tool'
                  ? 'tool'
                  : l.kind === 'thinking'
                    ? 'webbee'
                    : 'agent',
            text: l.text,
            ok: l.ok,
          }))
      : [];
  const streamBeats = (island.recentBeats.length > 0 ? island.recentBeats : fallbackLines).slice(-5);

  const liveAction = (island.actionLine || island.transcript || '').trim();
  const liveGuide = (island.guideLine || '').trim();
  const liveThinking =
    (island.thinkingLine || '').trim() && island.thinkingLine.trim() !== liveAction
      ? island.thinkingLine.trim()
      : '';
  const alertBannerText =
    hideApprovalAlerts && feed.alerts.length > 0 && feed.alerts[0].kind === 'approval'
      ? visibleAlerts[0]
        ? visibleAlerts[0].detail
          ? `${visibleAlerts[0].title} - ${visibleAlerts[0].detail}`
          : visibleAlerts[0].title
        : ''
      : island.alertText.trim();

  const handleOpenPrimary = () => {
    if (focusedItem?.kind === 'agent' && focusedAgent) {
      onOpenAgentThread(focusedAgent);
      return;
    }
    if (focusedItem?.kind === 'webbee' && onOpenWebbeeThread) {
      onOpenWebbeeThread(focusedItem.conversationId);
      return;
    }
    if (island.waitingCount > 0 && onOpenSecurityCenter) {
      onOpenSecurityCenter();
    }
  };

  // Show detailed remote-agent control cards below the hero thought stream for actionable agents
  const secondaryAgents = feed.items
    .filter((item) => item.kind === 'agent')
    .map((item) => ({ item, agent: agentById.get(item.id) }))
    .filter((entry): entry is { item: LiveActivityItem; agent: LiveAgentSession } => Boolean(entry.agent));

  const cardToneClass =
    island.waitingCount > 0 || island.phase === 'attention'
      ? 'imp-hub-island-card--attention'
      : island.phase === 'error'
        ? 'imp-hub-island-card--error'
        : '';

  return (
    <div
      data-testid="home-live-agents-section"
      className="imp-home-live-agents w-full mx-auto mt-4 px-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="imp-home-section-label">
          {isRu
            ? `Поток мыслей · ${Math.max(feed.activeCount, feed.items.length)}`
            : `Live thought stream · ${Math.max(feed.activeCount, feed.items.length)}`}
        </span>
        {secondaryAgents.length > 0 && (
          <button
            type="button"
            data-testid="home-live-view-toggle"
            onClick={() => setShowAllCards((v) => !v)}
            className="imp-hub-live-toggle text-2xs font-medium px-2.5 py-0.5"
          >
            {showAllCards
              ? isRu
                ? 'Свернуть карточки'
                : 'Compact'
              : isRu
                ? `Агенты (${secondaryAgents.length})`
                : `Agents (${secondaryAgents.length})`}
          </button>
        )}
      </div>

      {/* 1:1 Mirror of iOS Dynamic Island / Lock Screen Live Thought Stream */}
      {island.active && (
        <section
          data-testid="home-live-thought-stream"
          aria-label={isRu ? 'Поток мыслей Webbee' : 'Webbee live thought stream'}
          className={`imp-hub-island-card p-3.5 text-left space-y-2.5 ${cardToneClass}`}
        >
          {/* Header row: Webbee brand badge + lead agent name + mode pill + step + progress % */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`imp-hub-island-badge-ring shrink-0 ${islandPhaseRingClass(
                island.phase,
                island.waitingCount
              )}`}
            >
              <img
                src="/icons/webbee.png"
                alt="Webbee"
                className="imp-hub-webbee-icon h-9 w-9 object-cover block"
              />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="truncate text-xs font-semibold text-body">{leadName}</span>
                <span
                  data-testid="home-island-mode-pill"
                  className={`imp-hub-island-mode-pill shrink-0 px-2 py-0.5 text-2xs font-bold uppercase ${islandModePillClass(
                    island.phase,
                    island.waitingCount
                  )}`}
                >
                  {islandModeBadge(island.mode, island.activeAgentsCount, isRu)}
                </span>
                {island.stepLabel && (
                  <span className="truncate text-2xs font-medium text-muted">
                    {island.stepLabel}
                  </span>
                )}
                <span className="flex-1" />
                {progressPct !== null && (
                  <span
                    data-testid="home-island-progress-pct"
                    className="font-mono text-xs font-bold text-primary tabular-nums shrink-0"
                  >
                    {progressPct}%
                  </span>
                )}
              </div>

              <div
                data-testid="home-island-task-title"
                className="mt-0.5 truncate text-xs font-semibold text-body/95"
              >
                {island.taskTitle ||
                  island.subtitle ||
                  (isRu ? 'Webbee работает над задачей...' : 'Webbee is working...')}
              </div>
            </div>
          </div>

          {/* Live progress bar (identical semantics to Dynamic Island ProgressView) */}
          {progressPct !== null && (
            <div className="imp-remote-agent-progress-track h-1.5 w-full overflow-hidden">
              <div
                data-testid="home-island-progress-bar"
                className="imp-remote-agent-progress-fill h-full"
                style={{ width: `${Math.max(6, progressPct)}%` }}
              />
            </div>
          )}

          {/* Alert banner inside the thought stream */}
          {alertBannerText && (
            <div
              data-testid="home-island-alert-strip"
              className="imp-hub-alert-card flex items-start gap-2 px-2.5 py-1.5"
            >
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
              <span className="min-w-0 flex-1 text-2xs font-semibold text-warning line-clamp-2 leading-snug">
                {alertBannerText}
              </span>
            </div>
          )}

          {/* Dynamic Island live triad: Current Action + Guide + Thinking */}
          <div className="space-y-1.5">
            {liveAction && (
              <div
                data-testid="home-island-action-line"
                className="imp-remote-agent-detail flex items-start gap-1.5 px-2.5 py-1.5 text-xs text-body/95"
              >
                <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 line-clamp-2 leading-snug">{liveAction}</span>
              </div>
            )}

            {liveGuide && (
              <div
                data-testid="home-island-guide-line"
                className="imp-remote-agent-guide flex items-start gap-1.5 px-2.5 py-1.5 text-2xs leading-snug"
              >
                <Compass className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 text-body">
                  <strong className="font-semibold">Webbee: </strong>
                  {liveGuide}
                </span>
              </div>
            )}

            {liveThinking && liveThinking !== liveGuide && (
              <div
                data-testid="home-island-thinking-line"
                className="imp-remote-agent-thinking flex items-start gap-1.5 px-2.5 py-1.5 text-2xs leading-snug"
              >
                <Brain className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                <span className="min-w-0 flex-1 text-muted line-clamp-2">{liveThinking}</span>
              </div>
            )}
          </div>

          {/* Live chronological thought stream beats (Webbee thoughts, Guide, tools) */}
          {streamBeats.length > 0 && (
            <div
              data-testid="home-island-beats-feed"
              className="imp-hub-island-beats px-2.5 py-2 space-y-1.5"
            >
              {streamBeats.map((beat) => (
                <div
                  key={beat.id}
                  className="flex items-start gap-2 text-2xs leading-snug min-w-0"
                >
                  <span
                    aria-hidden="true"
                    className={`mt-1 h-1.5 w-1.5 shrink-0 imp-remote-agent-stream-dot ${beatDotClass(
                      beat
                    )}`}
                  />
                  <span className="shrink-0 font-semibold text-muted">
                    {beatPrefixLabel(beat.actor, isRu)}:
                  </span>
                  <span
                    className={`min-w-0 flex-1 line-clamp-2 ${
                      beat.actor === 'guide'
                        ? 'text-body font-medium'
                        : beat.actor === 'tool'
                          ? 'text-body/90'
                          : 'text-muted'
                    }`}
                  >
                    {beat.text}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Interactive multi-agent slot switcher (synced 1:1 with Dynamic Island & Apple Watch) */}
          {feed.items.length > 1 && (
            <div
              data-testid="home-live-agent-switcher"
              className="flex items-center gap-1.5 overflow-x-auto pt-0.5"
            >
              {feed.items.map((item) => {
                const isFocused = item.id === feed.focusedId;
                const pct = Math.round(item.progress * 100);
                const dotClass =
                  item.phase === 'error'
                    ? 'status-dot status-dot-fail'
                    : item.phase === 'attention'
                      ? 'status-dot status-dot-wait'
                      : 'status-dot status-dot-work';
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`home-live-pill-${item.id}`}
                    onClick={() => setFocusedLiveActivityId(item.id)}
                    className={`imp-hub-agent-pill shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 text-2xs font-medium ${
                      isFocused ? 'is-focused' : ''
                    }`}
                  >
                    <span className={dotClass} aria-hidden="true" />
                    {item.kind === 'webbee' ? (
                      <Sparkles className="h-3 w-3 shrink-0 text-primary" />
                    ) : (
                      <Cpu className="h-3 w-3 shrink-0 text-muted" />
                    )}
                    <span className="imp-hub-agent-pill-name truncate">{item.name}</span>
                    {pct > 0 && item.phase !== 'idle' && (
                      <span className="font-mono opacity-80 tabular-nums">{pct}%</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Action footer matching Dynamic Island quick buttons */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {island.waitingCount > 0 && onOpenSecurityCenter && (
              <button
                type="button"
                data-testid="home-island-review-btn"
                onClick={onOpenSecurityCenter}
                className="imp-hub-island-action-btn imp-hub-island-action-btn--warning inline-flex items-center gap-1.5 px-3 py-1 text-2xs font-semibold"
              >
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {isRu ? `Проверить (${island.waitingCount})` : `Review (${island.waitingCount})`}
                </span>
              </button>
            )}

            <button
              type="button"
              data-testid="home-island-open-btn"
              onClick={handleOpenPrimary}
              className="imp-hub-island-action-btn inline-flex items-center gap-1.5 px-3 py-1 text-2xs font-semibold"
            >
              {focusedItem?.kind === 'agent' ? (
                <Cpu className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <MessageSquare className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {focusedItem?.kind === 'agent'
                  ? isRu
                    ? 'Открыть агента'
                    : 'Open Agent'
                  : isRu
                    ? 'Открыть чат'
                    : 'Open Chat'}
              </span>
              <ChevronRight className="h-3 w-3 shrink-0" />
            </button>

            <span className="flex-1" />

            {onOpenVoice && (
              <button
                type="button"
                data-testid="home-island-voice-btn"
                onClick={onOpenVoice}
                className="imp-hub-island-action-btn imp-hub-island-action-btn--neutral inline-flex items-center gap-1.5 px-3 py-1 text-2xs font-semibold"
              >
                <Mic className="h-3.5 w-3.5 shrink-0" />
                <span>{isRu ? 'Голос' : 'Voice'}</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Additional non-approval alerts if not already shown inside HiveHome */}
      {visibleAlerts.length > 0 && (
        <div data-testid="home-live-alerts" className="space-y-1.5">
          {visibleAlerts.slice(0, 3).map((alert) => (
            <div
              key={alert.id}
              data-testid={`home-live-alert-${alert.kind}`}
              className={`imp-hub-alert-card flex items-start justify-between gap-2 px-2.5 py-2 ${
                alert.severity === 'danger' ? 'imp-hub-alert-card--danger' : ''
              }`}
            >
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <span className="mt-0.5">{alertIcon(alert)}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-body truncate">{alert.title}</div>
                  {alert.detail && (
                    <div className="text-2xs text-muted line-clamp-2 leading-snug mt-0.5">
                      {alert.detail}
                    </div>
                  )}
                </div>
              </div>
              {onOpenSecurityCenter &&
                (alert.kind === 'approval' ||
                  alert.kind === 'signin' ||
                  alert.kind === 'share') && (
                  <Button size="xs" variant="secondary" onClick={onOpenSecurityCenter}>
                    {isRu ? 'Открыть' : 'Open'}
                  </Button>
                )}
            </div>
          ))}
        </div>
      )}

      {/* Detailed remote-agent control cards (inline gate decisions, wake, share) */}
      {(showAllCards ||
        secondaryAgents.some(({ agent }) => Boolean(findGateForAgent(agent)))) &&
        secondaryAgents.length > 0 && (
          <div className="space-y-2.5">
            {secondaryAgents
              .filter(({ agent }) => showAllCards || Boolean(findGateForAgent(agent)))
              .map(({ item, agent }) => {
                const agentGate = findGateForAgent(agent);
                const mergedLines =
                  item.beats.length > 0 ? itemBeatsToLines(item) : getAgentStreamLines(agent);
                return (
                  <MobileRemoteAgentBar
                    key={agent.id}
                    variant="home-card"
                    agent={agent}
                    liveItem={item}
                    isRu={isRu}
                    liveLines={mergedLines}
                    pendingGate={agentGate}
                    poking={pokingAgentId === agent.id}
                    decidingGate={Boolean(
                      agentGate && pendingGateId === agentGate.confirmation_id
                    )}
                    onOpenThread={onOpenAgentThread}
                    onWake={(sessionId) =>
                      onWakeAgent(sessionId, resolveCrossAccountOwnerId(agent))
                    }
                    onShareAgent={onShareAgent}
                    onDecideGate={onDecideGate}
                    onOpenSecurityCenter={onOpenSecurityCenter}
                  />
                );
              })}
          </div>
        )}
    </div>
  );
};
