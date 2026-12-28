import React, { useMemo } from 'react';
import {
  AgentActivityGroup,
  GuideDialogueMessage,
  type ActivityGroupEntry as UiKitActivityGroupEntry,
} from '@imperal/ui-kit/work';
import {
  formatTurnPhaseLabel,
  type ActivityGroupEntry,
} from '../../lib/turnActivity';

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

/**
 * Maps local `ActivityGroupEntry` items (`src/lib/turnActivity.ts`) into the canonical
 * `@imperal/ui-kit/work` `ActivityGroupEntry` format so Panel, Desktop, and iOS render
 * identical collapsible tool calls, steps, and thoughts with zero surface drift.
 */
export function toUiKitActivityEntries(
  entries: ActivityGroupEntry[],
  opts?: { live?: boolean; phase?: string | null; isRu?: boolean }
): UiKitActivityGroupEntry[] {
  const mapped: UiKitActivityGroupEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'guide') continue;
    if (entry.kind === 'thinking') {
      const text = (entry.text || '').trim();
      if (!text) continue;
      mapped.push({
        id: entry.id,
        kind: 'thinking',
        text,
      });
      continue;
    }
    if (entry.kind === 'step') {
      const text = (entry.text || entry.summary || '').trim();
      if (!text) continue;
      mapped.push({
        id: entry.id,
        stepId: entry.id,
        kind: 'status',
        text,
        summary: entry.summary && entry.summary !== text ? entry.summary : undefined,
        ok: entry.ok,
        durationMs: entry.durationMs,
        phase: entry.phase,
      });
      continue;
    }
    mapped.push({
      id: entry.id,
      callId: entry.id,
      kind: 'tool',
      tool: entry.tool || 'action',
      args: entry.args,
      ok: entry.ok,
      summary: entry.summary,
      output: entry.output,
      diff: entry.diff,
      reasoning: entry.reasoning,
      durationMs: entry.durationMs,
    });
  }

  if (opts?.live && mapped.length === 0 && opts.phase) {
    mapped.push({
      id: `live_phase_${opts.phase}`,
      kind: 'status',
      phase: opts.phase,
      text: formatTurnPhaseLabel(opts.phase, Boolean(opts.isRu)),
    });
  }

  return mapped;
}

/**
 * First-class Guide dialogue bubble rendered directly in the main chat flow via
 * canonical `@imperal/ui-kit/work` `GuideDialogueMessage`.
 */
export const GuideMessageBubble: React.FC<{
  text: string;
  isRu: boolean;
  phase?: string | null;
  live?: boolean;
}> = ({ text, phase, live = false }) => {
  const clean = text.trim();
  if (!clean) return null;
  return (
    <div data-testid={live ? 'turn-guide-live-bubble' : 'turn-guide-bubble'}>
      <GuideDialogueMessage
        text={clean}
        phase={phase ?? undefined}
        live={live}
        compact
      />
    </div>
  );
};

/**
 * Canonical collapsible activity timeline for tool calls, steps, and thinking notes
 * powered by `@imperal/ui-kit/work` `AgentActivityGroup` (1:1 with Panel & Desktop).
 * Guide messages are rendered separately in the main dialogue flow via `GuideMessageBubble`.
 */
export const TurnActivityBlock: React.FC<TurnActivityBlockProps> = ({
  entries,
  isRu,
  live = false,
  phase,
  defaultOpen = false,
}) => {
  const uiKitEntries = useMemo(
    () => toUiKitActivityEntries(entries, { live, phase, isRu }),
    [entries, live, phase, isRu]
  );

  if (!live && uiKitEntries.length === 0) return null;

  return (
    <div
      data-testid={live ? 'turn-activity-live' : 'turn-activity-history'}
      className="min-w-0 max-w-full"
    >
      <AgentActivityGroup
        entries={uiKitEntries}
        running={live}
        defaultOpen={defaultOpen || live}
        compact
      />
    </div>
  );
};
