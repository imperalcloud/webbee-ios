import React, { useState } from 'react';
import {
  Brain,
  CheckCircle2,
  ChevronRight,
  Compass,
  Loader2,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  formatToolDisplayName,
  formatTurnPhaseLabel,
  type ActivityGroupEntry,
} from '../../lib/turnActivity';
import { UiMarkdown } from '../../lib/ui-helpers';

export type { ActivityGroupEntry };

interface TurnActivityBlockProps {
  entries: ActivityGroupEntry[];
  isRu: boolean;
  /** True while Webbee is actively working on this turn. */
  live?: boolean;
  /** Current turn phase from gateway SSE (context, guide, tools, drafting...). */
  phase?: string | null;
  defaultOpen?: boolean;
}

function extractArgPreview(args?: Record<string, unknown>): string {
  if (!args) return '';
  const keys = ['command', 'cmd', 'path', 'file', 'url', 'query', 'pattern', 'target', 'title'];
  for (const k of keys) {
    const val = args[k];
    if (typeof val === 'string' && val.trim()) {
      const s = val.trim();
      return s.length > 56 ? `${s.slice(0, 53)}…` : s;
    }
  }
  return '';
}

function formatDuration(ms?: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/**
 * First-class Guide dialogue bubble rendered directly in the main chat flow
 * (never hidden inside collapsible tool/step activity blocks).
 */
export const GuideMessageBubble: React.FC<{
  text: string;
  isRu: boolean;
  phase?: string | null;
  live?: boolean;
}> = ({ text, isRu, phase, live = false }) => {
  const clean = text.trim();
  if (!clean) return null;
  const phaseTag =
    phase === 'opening'
      ? isRu
        ? 'включился'
        : 'on it'
      : phase === 'beat'
        ? isRu
          ? 'по ходу работы'
          : 'update'
        : null;

  return (
    <div
      data-testid={live ? 'turn-guide-live-bubble' : 'turn-guide-bubble'}
      className="rounded-2xl rounded-bl-sm border border-[var(--imp-color-primary)]/30 bg-[var(--imp-color-primary)]/10 px-3.5 py-2.5 text-sm leading-relaxed text-body shadow-xs"
    >
      <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-primary">
        <Compass className="h-3.5 w-3.5 shrink-0" />
        <span>✧ {isRu ? 'Гид' : 'Guide'}</span>
        {phaseTag && (
          <span className="font-normal normal-case tracking-normal text-muted">
            · {phaseTag}
          </span>
        )}
        {live && <Loader2 className="ml-auto h-3 w-3 animate-spin text-primary shrink-0" />}
      </div>
      <div className="mt-1 text-[13.5px] leading-relaxed text-body">
        <UiMarkdown content={clean} />
      </div>
    </div>
  );
};

/**
 * Compact, mobile-first collapsible activity timeline for tool calls, steps,
 * and thinking notes. Guide messages are intentionally excluded here and rendered
 * directly in the main dialogue flow via `GuideMessageBubble`.
 */
export const TurnActivityBlock: React.FC<TurnActivityBlockProps> = ({
  entries,
  isRu,
  live = false,
  phase,
  defaultOpen = false,
}) => {
  const [expanded, setExpanded] = useState(defaultOpen || live);

  const nonGuideEntries = entries.filter((e) => e.kind !== 'guide');
  const actionEntries = nonGuideEntries.filter((e) => e.kind === 'tool' || e.kind === 'step');
  const thoughtEntries = nonGuideEntries.filter((e) => e.kind === 'thinking' && e.text?.trim());
  const activeStep = [...actionEntries].reverse().find((e) => e.ok === undefined);
  const completedCount = actionEntries.filter((e) => e.ok !== undefined).length;
  const hasFailures = actionEntries.some((e) => e.ok === false);

  const summaryParts: string[] = [];
  if (actionEntries.length > 0) {
    const n = actionEntries.length;
    summaryParts.push(
      isRu
        ? `${n} ${n === 1 ? 'ход' : n < 5 ? 'хода' : 'ходов'}`
        : `${n} ${n === 1 ? 'step' : 'steps'}`
    );
  }
  if (thoughtEntries.length > 0 && actionEntries.length === 0) {
    const n = thoughtEntries.length;
    summaryParts.push(
      isRu
        ? `${n} ${n === 1 ? 'мысль' : n < 5 ? 'мысли' : 'мыслей'}`
        : `${n} ${n === 1 ? 'thought' : 'thoughts'}`
    );
  }

  const headerLabel = live
    ? activeStep
      ? activeStep.kind === 'tool' && activeStep.tool
        ? `${formatToolDisplayName(activeStep.tool, isRu)}…`
        : `${activeStep.text || formatTurnPhaseLabel(phase, isRu)}`
      : formatTurnPhaseLabel(phase, isRu)
    : summaryParts.join(' · ') || (isRu ? 'Ход работы' : 'Activity');

  const showExpandedBody = expanded;
  const visibleRows = live ? nonGuideEntries.slice(-8) : nonGuideEntries;

  if (!live && nonGuideEntries.length === 0) return null;

  return (
    <div
      data-testid={live ? 'turn-activity-live' : 'turn-activity-history'}
      className="flex flex-col gap-1.5 min-w-0 max-w-full"
    >
      <div className="rounded-xl border border-hair/80 bg-app/60 px-2.5 py-1.5 min-w-0">
        <button
          type="button"
          data-testid="turn-activity-toggle"
          onClick={() => setExpanded((v) => !v)}
          className="w-full flex items-center gap-1.5 text-left text-[11px] text-muted hover:text-body transition-colors min-h-[26px]"
        >
          {live ? (
            <Loader2 className="h-3 w-3 text-primary animate-spin shrink-0" />
          ) : hasFailures ? (
            <XCircle className="h-3 w-3 text-[var(--imp-color-danger)] shrink-0" />
          ) : (
            <Sparkles className="h-3 w-3 text-primary shrink-0" />
          )}
          <span className="truncate font-medium text-body/90">{headerLabel}</span>
          {live && completedCount > 0 && (
            <span className="shrink-0 rounded-full bg-card px-1.5 py-0.5 text-[10px] font-mono text-muted">
              {completedCount}/{actionEntries.length}
            </span>
          )}
          {nonGuideEntries.length > 0 && (
            <ChevronRight
              className={`ml-auto h-3.5 w-3.5 shrink-0 text-subtle transition-transform ${
                showExpandedBody ? 'rotate-90' : ''
              }`}
            />
          )}
        </button>

        {showExpandedBody && visibleRows.length > 0 && (
          <div className="mt-1.5 pt-1.5 border-t border-hair/60 flex flex-col gap-1.5">
            {visibleRows.map((entry) => {
              if (entry.kind === 'thinking') {
                return (
                  <div
                    key={entry.id}
                    className="flex items-start gap-2 text-[11px] leading-snug text-muted"
                  >
                    <Brain className="h-3 w-3 text-subtle shrink-0 mt-0.5" />
                    <span className="min-w-0 flex-1 break-words">{entry.text}</span>
                  </div>
                );
              }

              if (entry.kind === 'step') {
                const dur = formatDuration(entry.durationMs);
                return (
                  <div
                    key={entry.id}
                    className="flex items-start gap-2 text-[11.5px] leading-snug text-body/90"
                  >
                    {entry.ok === undefined ? (
                      <Loader2 className="h-3 w-3 text-primary animate-spin shrink-0 mt-0.5" />
                    ) : entry.ok ? (
                      <CheckCircle2 className="h-3 w-3 text-[var(--imp-color-success)] shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="h-3 w-3 text-[var(--imp-color-danger)] shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 flex-1">
                      <span className="break-words">{entry.text}</span>
                      {entry.summary && (
                        <span className="block text-[10.5px] text-muted truncate">
                          {entry.summary}
                        </span>
                      )}
                    </div>
                    {dur && (
                      <span className="shrink-0 text-[10px] font-mono text-subtle">{dur}</span>
                    )}
                  </div>
                );
              }

              const preview = extractArgPreview(entry.args) || entry.summary || '';
              const dur = formatDuration(entry.durationMs);
              const displayTool = formatToolDisplayName(entry.tool || 'action', isRu);
              return (
                <div
                  key={entry.id}
                  className="flex items-start gap-2 text-[11.5px] leading-snug text-body/90"
                >
                  {entry.ok === undefined ? (
                    <Loader2 className="h-3 w-3 text-primary animate-spin shrink-0 mt-0.5" />
                  ) : entry.ok ? (
                    <CheckCircle2 className="h-3 w-3 text-[var(--imp-color-success)] shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="h-3 w-3 text-[var(--imp-color-danger)] shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="inline-flex items-center gap-1 font-medium text-body">
                        <Wrench className="h-2.5 w-2.5 text-primary shrink-0" />
                        <span>{displayTool}</span>
                      </span>
                      {preview && (
                        <span className="text-[10.5px] font-mono text-muted truncate max-w-[190px]">
                          {preview}
                        </span>
                      )}
                    </div>
                    {entry.reasoning && (
                      <p className="mt-0.5 text-[10.5px] text-muted break-words">
                        {entry.reasoning}
                      </p>
                    )}
                  </div>
                  {dur && (
                    <span className="shrink-0 text-[10px] font-mono text-subtle">{dur}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
