import React, { useMemo } from 'react';
import { DeclarativeRenderer, ImperalUIProvider, type UINode } from '@imperal/ui-kit';
import { Bot, Layers } from 'lucide-react';
import { UiBadge, UiEmpty, formatUnixRelative, type ResolvedLocale } from '../../../lib/ui-helpers';
import type { VerificationCopy } from '../i18n';
import type { OrchestraAgentSession, OrchestraRoomSummary } from '../types';

export interface AgentsPanelProps {
  agents: OrchestraAgentSession[];
  rooms: OrchestraRoomSummary[];
  locale: ResolvedLocale;
  copy: VerificationCopy['agents'];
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
}) => {
  const sortedAgents = useMemo(
    () =>
      [...agents].sort((a, b) => {
        const diff = STATE_ORDER[a.state] - STATE_ORDER[b.state];
        if (diff !== 0) return diff;
        return (a.title || a.name || a.id).localeCompare(b.title || b.name || b.id);
      }),
    [agents]
  );

  const attentionCount = useMemo(
    () => agents.filter((a) => a.state === 'wait' || a.state === 'fail').length,
    [agents]
  );

  return (
    <section
      aria-labelledby="verification-agents-title"
      data-testid="agents-panel"
      className="rounded-[var(--imp-radius-lg)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-4 sm:p-5"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--imp-radius-md)] bg-[var(--imp-status-work-bg)] text-[var(--imp-status-work-ink)]"
            aria-hidden="true"
          >
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <h2
              id="verification-agents-title"
              className="text-sm font-semibold text-[var(--imp-color-text)]"
            >
              {copy.title}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--imp-color-text-muted)]">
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
          <ImperalUIProvider locale={locale} contained>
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
                    className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-2)]/60 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="truncate text-sm font-semibold text-[var(--imp-color-text)]">
                            {agent.title}
                          </h3>
                          <UiBadge
                            label={stateLabel}
                            variant={STATE_BADGE_VARIANT[agent.state]}
                            size="sm"
                            dot
                          />
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--imp-color-text-muted)]">
                          {agent.source === 'live-session' && !agent.roomName && (
                            <span
                              data-testid="agent-live-session-badge"
                              className="inline-flex items-center gap-1 rounded bg-[var(--imp-color-surface-2)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--imp-color-text-muted)]"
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
                          {agent.surface && <span>{agent.surface}</span>}
                          {agent.project && (
                            <span className="font-mono text-[var(--imp-color-text-subtle)]">
                              {agent.project}
                            </span>
                          )}
                          {agent.updatedAt && (
                            <span>{formatUnixRelative(agent.updatedAt, locale)}</span>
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
