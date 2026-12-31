import React, { useMemo } from 'react';
import { DeclarativeRenderer, ImperalUIProvider, type UINode } from '@imperal/ui-kit';
import { Bot, Layers } from 'lucide-react';
import { UiBadge, UiEmpty, formatUnixRelative, type ResolvedLocale } from '../../../lib/ui-helpers';
import { formatSurfaceBadge } from '../../../lib/channelGroups';
import { isRealLiveAgent, resolveDesktopAgentName, type LiveAgentSession } from '../verificationApi';
import type { VerificationCopy } from '@imperal/ui-kit/work';
import type { OrchestraAgentSession, OrchestraRoomSummary } from '@imperal/ui-kit/work';

export interface AgentsPanelProps {
  agents: OrchestraAgentSession[];
  rooms: OrchestraRoomSummary[];
  locale: ResolvedLocale;
  copy: VerificationCopy['agents'];
  compact?: boolean;
}

const STATE_BADGE_VARIANT: Record<
  OrchestraAgentSession['state'],
  'primary' | 'warning' | 'danger' | 'default'
> = {
  work: 'primary',
  wait: 'warning',
  fail: 'danger',
  idle: 'default',
};

const STATE_ORDER: Record<OrchestraAgentSession['state'], number> = {
  wait: 0,
  fail: 1,
  work: 2,
  idle: 3,
};

export const AgentsPanel: React.FC<AgentsPanelProps> = ({
  agents,
  rooms,
  locale,
  copy,
  compact = false,
}) => {
  const visibleAgents = useMemo(
    () => agents.filter((a) => isRealLiveAgent(a as LiveAgentSession)),
    [agents]
  );

  const sortedAgents = useMemo(
    () =>
      [...visibleAgents].sort((a, b) => {
        const diff = STATE_ORDER[a.state] - STATE_ORDER[b.state];
        if (diff !== 0) return diff;
        return resolveDesktopAgentName(a).localeCompare(resolveDesktopAgentName(b));
      }),
    [visibleAgents]
  );

  const attentionCount = useMemo(
    () => visibleAgents.filter((a) => a.state === 'wait' || a.state === 'fail').length,
    [visibleAgents]
  );

  return (
    <section
      aria-labelledby="verification-agents-title"
      data-testid="agents-panel"
      className={`min-w-0 max-w-full overflow-hidden rounded-[var(--imp-radius-lg)] border border-hair bg-surface-card ${
 compact ? 'p-3' : 'p-4 sm:p-5'
 }`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className="icon-tile icon-tile-success"
            aria-hidden="true"
          >
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <h2
              id="verification-agents-title"
              className="text-sm font-semibold text-body"
            >
              {copy.title}
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              {copy.subtitle}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <UiBadge label={`${rooms.length} ${copy.roomsLabel}`} variant="default" size="sm" />
          {attentionCount > 0 && (
            <UiBadge
              label={`${attentionCount} ${copy.stateWait}`}
              variant="warning"
              size="sm"
              dot
            />
          )}
        </div>
      </header>

      <div className="mt-4 space-y-2.5">
        {sortedAgents.length === 0 ? (
          <UiEmpty title={copy.emptyTitle} description={copy.emptyDescription} icon="bot" />
        ) : (
          <ImperalUIProvider locale={locale} contained asChild>
            <div className="space-y-2.5">
              {sortedAgents.map((agent) => {
                const stateLabel =
                  agent.state === 'work'
                    ? copy.stateWork
                    : agent.state === 'wait'
                      ? copy.stateWait
                      : agent.state === 'fail'
                        ? copy.stateFail
                        : copy.stateIdle;

                const presenceNode: UINode = {
                  id: `presence-${agent.id}`,
                  type: 'agentpresence',
                  props: {
                    status: agent.state,
                    action: agent.task || agent.title,
                    need: agent.need,
                    needs: agent.need ? 1 : 0,
                    progress: agent.progress ?? null,
                  },
                };

                return (
                  <article
                    key={agent.id}
                    data-testid={`agent-row-${agent.id}`}
                    className="surface p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="truncate text-sm font-semibold text-body">
                            {resolveDesktopAgentName(agent)}
                          </h3>
                          <UiBadge
                            label={stateLabel}
                            variant={STATE_BADGE_VARIANT[agent.state]}
                            size="sm"
                            dot
                          />
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                          {agent.source === 'live-session' && !agent.roomName && (
                            <span
                              data-testid="agent-live-session-badge"
                              className="badge badge-neutral py-0.5"
                            >
                              Live
                            </span>
                          )}
                          {agent.roomName && (
                            <span className="inline-flex items-center gap-1">
                              <Layers className="h-3 w-3" aria-hidden="true" />
                              {agent.roomName}
                            </span>
                          )}
                          {agent.surface && (
                            <span>{formatSurfaceBadge(agent.surface, locale === 'ru')}</span>
                          )}
                          {agent.project && (
                            <span className="font-mono text-subtle">
                              {agent.project}
                            </span>
                          )}
                          {agent.updatedAt && (
                            <span>{formatUnixRelative(agent.updatedAt)}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2.5">
                      <DeclarativeRenderer node={presenceNode} />
                    </div>
                  </article>
                );
              })}
            </div>
          </ImperalUIProvider>
        )}
      </div>
    </section>
  );
};
