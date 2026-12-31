import { useSyncExternalStore } from 'react';
import type { CloudShareRecord, ConfirmationGate, SignInRequest } from '@imperal/ui-kit/work';
import {
  cleanHumanCommentary,
  formatToolDisplayName,
  formatTurnPhaseLabel,
  parseTurnStreamEvent,
} from './turnActivity';
import {
  isRealLiveAgent,
  resolveDesktopAgentName,
  type LiveAgentSession,
} from '../features/verification/verificationApi';

export type LiveBeatActor = 'webbee' | 'guide' | 'tool' | 'agent' | 'alert';

export interface LiveStreamBeat {
  id: string;
  actor: LiveBeatActor;
  text: string;
  ok?: boolean;
  ts: number;
}

export type LiveActivityItemKind = 'webbee' | 'agent';

export type LiveActivityPhase =
  | 'context'
  | 'guide'
  | 'thinking'
  | 'tools'
  | 'working'
  | 'drafting'
  | 'speaking'
  | 'attention'
  | 'error'
  | 'idle';

export interface LiveActivityItem {
  id: string;
  kind: LiveActivityItemKind;
  name: string;
  phase: LiveActivityPhase;
  phaseLabel: string;
  task: string;
  actionLine: string;
  thinkingLine: string;
  guideLine: string;
  progress: number;
  stepLabel: string;
  deviceLabel: string;
  deepLink: string;
  conversationId?: string;
  sessionId?: string;
  hasAlert: boolean;
  beats: LiveStreamBeat[];
  updatedAt: number;
}

export interface LiveActivityAlert {
  id: string;
  kind: 'approval' | 'signin' | 'agent_wait' | 'error' | 'share';
  severity: 'warning' | 'danger' | 'info';
  title: string;
  detail: string;
  deepLink: string;
  confirmationId?: string;
  requestId?: string;
  agentId?: string;
}

export interface AgentLiveStreamState {
  beats: LiveStreamBeat[];
  thinkingLine: string;
  guideLine: string;
  actionLine: string;
  task: string;
  phase: LiveActivityPhase;
  progress: number | null;
  completedSteps: number;
  runningSteps: number;
  updatedAt: number;
}

export interface WebbeeLiveTurnState {
  id: string;
  conversationId: string;
  name: string;
  task: string;
  phase: LiveActivityPhase;
  actionLine: string;
  thinkingLine: string;
  guideLine: string;
  progress: number;
  completedSteps: number;
  runningSteps: number;
  beats: LiveStreamBeat[];
  active: boolean;
  updatedAt: number;
}

export interface DynamicIslandBeat {
  id: string;
  actor: LiveBeatActor;
  text: string;
  ok?: boolean;
}

export interface DynamicIslandAgentSlot {
  id: string;
  kind: LiveActivityItemKind;
  name: string;
  phase: LiveActivityPhase;
  task: string;
  actionLine: string;
  thinkingLine: string;
  guideLine: string;
  progress: number;
  stepLabel: string;
  deviceLabel: string;
  deepLink: string;
  hasAlert: boolean;
  recentBeats: DynamicIslandBeat[];
}

export interface DynamicIslandPayload {
  active: boolean;
  phase: string;
  mode: string;
  subtitle: string;
  transcript: string;
  reply: string;
  taskTitle: string;
  actionLine: string;
  thinkingLine: string;
  guideLine: string;
  alertText: string;
  stepLabel: string;
  activeAgentsCount: number;
  waitingCount: number;
  progress: number;
  deviceLabel: string;
  deepLink: string;
  focusedAgentId: string;
  agentSlots: DynamicIslandAgentSlot[];
  recentBeats: DynamicIslandBeat[];
}

export interface LiveActivityFeed {
  items: LiveActivityItem[];
  alerts: LiveActivityAlert[];
  focusedItem: LiveActivityItem | null;
  focusedId: string;
  activeCount: number;
  waitingCount: number;
  hasLiveActivity: boolean;
}

export interface LiveActivityStoreSnapshot {
  webbeeTurn: WebbeeLiveTurnState | null;
  agentStreams: Record<string, AgentLiveStreamState>;
  focusedId: string | null;
  version: number;
}

export function truncateLiveLine(raw: string | null | undefined, maxLen = 110): string {
  const cleaned = cleanHumanCommentary(String(raw ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function normalizeLivePhase(raw: string | null | undefined): LiveActivityPhase {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'context' || s === 'loading' || s === 'bootstrap') return 'context';
  if (s === 'guide' || s === 'guide_review' || s === 'reviewing') return 'guide';
  if (s === 'thinking' || s === 'reasoning' || s === 'plan' || s === 'planning') return 'thinking';
  if (s === 'tools' || s === 'tool' || s === 'executing') return 'tools';
  if (s === 'working' || s === 'work' || s === 'running' || s === 'active') return 'working';
  if (s === 'drafting' || s === 'writing' || s === 'streaming') return 'drafting';
  if (s === 'speaking' || s === 'tts') return 'speaking';
  if (s === 'attention' || s === 'wait' || s === 'agent_wait' || s === 'approval') return 'attention';
  if (s === 'error' || s === 'fail' || s === 'failed') return 'error';
  return 'idle';
}

export function estimateLiveProgress(
  phase: LiveActivityPhase,
  completedSteps: number,
  runningSteps: number,
  explicitProgress?: number | null
): number {
  if (typeof explicitProgress === 'number' && Number.isFinite(explicitProgress)) {
    if (explicitProgress > 1 && explicitProgress <= 100) {
      return Math.max(0.05, Math.min(1, explicitProgress / 100));
    }
    if (explicitProgress > 0 && explicitProgress <= 1) {
      return Math.max(0.05, Math.min(1, explicitProgress));
    }
  }
  if (phase === 'idle') return 0;
  if (phase === 'error' || phase === 'attention') return Math.max(0.25, Math.min(0.92, 0.35 + completedSteps * 0.1));
  if (phase === 'speaking') return 0.96;
  if (phase === 'drafting') return 0.88;
  const total = completedSteps + runningSteps;
  if (total > 0) {
    const ratio = (completedSteps + runningSteps * 0.35) / (total + 1.2);
    return Math.max(0.18, Math.min(0.86, 0.18 + ratio * 0.68));
  }
  switch (phase) {
    case 'context':
      return 0.12;
    case 'thinking':
      return 0.28;
    case 'guide':
      return 0.44;
    case 'tools':
    case 'working':
      return 0.56;
    default:
      return 0.18;
  }
}

export function formatHumanToolAction(
  toolName: string,
  detail: string | undefined,
  ok: boolean | undefined,
  isRu: boolean
): string {
  const tool = (toolName || '').trim();
  const low = tool.toLowerCase();
  const target = truncateLiveLine(detail, 54);
  let verb: string;
  if (low.includes('read') || low.includes('outline') || low.includes('list_dir')) {
    verb = isRu ? 'Читаю' : 'Reading';
  } else if (low.includes('edit') || low.includes('write') || low.includes('append')) {
    verb = isRu ? 'Обновляю' : 'Updating';
  } else if (low.includes('grep') || low.includes('search') || low.includes('orient') || low.includes('glob')) {
    verb = isRu ? 'Ищу' : 'Searching';
  } else if (low.includes('bash') || low.includes('exec') || low.includes('shell') || low.includes('job')) {
    verb = isRu ? 'Запускаю' : 'Running';
  } else if (low.includes('test') || low.includes('check') || low.includes('build')) {
    verb = isRu ? 'Проверяю' : 'Checking';
  } else if (low.includes('web') || low.includes('url') || low.includes('fetch')) {
    verb = isRu ? 'Загружаю' : 'Fetching';
  } else {
    verb = formatToolDisplayName(tool, isRu);
  }
  if (ok === false) {
    return isRu
      ? `Ошибка: ${verb}${target ? ` ${target}` : ''}`
      : `Failed: ${verb}${target ? ` ${target}` : ''}`;
  }
  if (ok === true) {
    return isRu
      ? `Готово: ${verb}${target ? ` ${target}` : ''}`
      : `Done: ${verb}${target ? ` ${target}` : ''}`;
  }
  return target ? `${verb} ${target}` : `${verb}…`;
}

export function formatLivePhaseLabel(phase: LiveActivityPhase, isRu: boolean): string {
  if (phase === 'guide') return isRu ? 'Webbee проверяет ход' : 'Webbee reviewing';
  if (phase === 'attention') return isRu ? 'Ждёт подтверждения' : 'Needs your approval';
  if (phase === 'error') return isRu ? 'Нужно внимание' : 'Needs attention';
  if (phase === 'speaking') return isRu ? 'Отвечает голосом' : 'Speaking';
  if (phase === 'working') return isRu ? 'Выполняет задачу' : 'Working on task';
  if (phase === 'idle') return isRu ? 'Готово' : 'Ready';
  return formatTurnPhaseLabel(phase, isRu);
}

export function formatStepLabel(
  completedSteps: number,
  runningSteps: number,
  progress: number,
  isRu: boolean
): string {
  const total = completedSteps + runningSteps;
  if (total > 0) {
    const activeStep = runningSteps > 0 ? completedSteps + 1 : completedSteps;
    return isRu ? `Шаг ${activeStep}` : `Step ${activeStep}`;
  }
  const pct = Math.round(Math.max(0, Math.min(1, progress)) * 100);
  return pct > 0 ? `${pct}%` : '';
}

const MAX_BEATS_PER_STREAM = 16;

let storeState: LiveActivityStoreSnapshot = {
  webbeeTurn: null,
  agentStreams: {},
  focusedId: null,
  version: 0,
};

const listeners = new Set<() => void>();

function emitStoreChange(): void {
  storeState = {
    ...storeState,
    version: storeState.version + 1,
  };
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeLiveActivityStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLiveActivityStoreSnapshot(): LiveActivityStoreSnapshot {
  return storeState;
}

export function useLiveActivityStore(): LiveActivityStoreSnapshot {
  return useSyncExternalStore(
    subscribeLiveActivityStore,
    getLiveActivityStoreSnapshot,
    getLiveActivityStoreSnapshot
  );
}

export function resetLiveActivityStore(): void {
  storeState = {
    webbeeTurn: null,
    agentStreams: {},
    focusedId: null,
    version: storeState.version + 1,
  };
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore
    }
  }
}

export function setFocusedLiveActivityId(id: string | null): void {
  const normalized = id && id.trim() ? id.trim() : null;
  if (storeState.focusedId === normalized) return;
  storeState = {
    ...storeState,
    focusedId: normalized,
  };
  emitStoreChange();
}

function appendBeat(beats: LiveStreamBeat[], beat: LiveStreamBeat): LiveStreamBeat[] {
  const trimmed = beat.text.trim();
  if (!trimmed) return beats;
  const last = beats[beats.length - 1];
  if (last && last.actor === beat.actor && last.text === trimmed && last.ok === beat.ok) {
    return beats;
  }
  const next = [...beats, { ...beat, text: trimmed }];
  return next.length > MAX_BEATS_PER_STREAM ? next.slice(next.length - MAX_BEATS_PER_STREAM) : next;
}

function makeBeatId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function startWebbeeLiveTurn(params: {
  conversationId: string;
  task: string;
  isRu?: boolean;
}): void {
  const now = Date.now();
  const isRu = Boolean(params.isRu);
  const task = truncateLiveLine(params.task, 120) || (isRu ? 'Задача в чате' : 'Chat task');
  const actionLine = isRu ? 'Собираю контекст задачи…' : 'Gathering task context…';
  storeState = {
    ...storeState,
    webbeeTurn: {
      id: `webbee:${params.conversationId || 'active'}`,
      conversationId: params.conversationId,
      name: 'Webbee',
      task,
      phase: 'context',
      actionLine,
      thinkingLine: '',
      guideLine: '',
      progress: 0.12,
      completedSteps: 0,
      runningSteps: 0,
      beats: [{ id: makeBeatId('wb'), actor: 'webbee', text: actionLine, ts: now }],
      active: true,
      updatedAt: now,
    },
  };
  emitStoreChange();
}

function normalizeStreamEventName(eventName: string): string {
  const ev = (eventName || '').trim().toLowerCase();
  if (
    ev === 'guide_comment' ||
    ev === 'guide_note' ||
    ev === 'guide_review' ||
    ev === 'guide_thought'
  ) {
    return 'guide';
  }
  if (ev === 'tool_start' || ev === 'tool_started' || ev === 'tool_begin') {
    return 'tool_call';
  }
  if (
    ev === 'tool_done' ||
    ev === 'tool_finished' ||
    ev === 'tool_end' ||
    ev === 'tool_complete' ||
    ev === 'tool_error'
  ) {
    return 'tool_result';
  }
  return ev;
}

function extractToolDetail(
  toolUpdate: {
    summary?: string;
    reasoning?: string;
    args?: Record<string, unknown>;
  },
  rawRec?: Record<string, unknown>
): string | undefined {
  if (toolUpdate.summary && toolUpdate.summary.trim()) return toolUpdate.summary.trim();
  if (toolUpdate.reasoning && toolUpdate.reasoning.trim()) return toolUpdate.reasoning.trim();
  const args = toolUpdate.args;
  if (args) {
    const candidate =
      args.target ?? args.path ?? args.file ?? args.query ?? args.pattern ?? args.command ?? args.url ?? args.title;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  if (rawRec) {
    const topCandidate =
      rawRec.target ?? rawRec.path ?? rawRec.file ?? rawRec.command ?? rawRec.query ?? rawRec.url;
    if (typeof topCandidate === 'string' && topCandidate.trim()) {
      return topCandidate.trim();
    }
  }
  return undefined;
}

function extractNumericProgress(rec: Record<string, unknown>): number | null {
  const direct =
    typeof rec.progress === 'number'
      ? rec.progress
      : typeof rec.pct === 'number'
        ? rec.pct
        : typeof rec.percent === 'number'
          ? rec.percent
          : null;
  if (direct !== null && Number.isFinite(direct) && direct > 0) {
    return direct;
  }
  const done = typeof rec.done === 'number' && Number.isFinite(rec.done) ? rec.done : null;
  const all = typeof rec.all === 'number' && Number.isFinite(rec.all) ? rec.all : null;
  if (done !== null && all !== null && all > 0) {
    return Math.max(0.05, Math.min(1, done / all));
  }
  return null;
}

export function ingestWebbeeTurnEvent(
  eventName: string,
  payload: unknown,
  opts?: { conversationId?: string; isRu?: boolean }
): void {
  const isRu = Boolean(opts?.isRu);
  const rec = (payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload
    : {}) as Record<string, unknown>;
  const parsed = parseTurnStreamEvent(normalizeStreamEventName(eventName), rec);
  const hasParsedSignal = Boolean(
    parsed.phase ||
      parsed.guideText ||
      parsed.thinkingText ||
      parsed.thinkingDelta ||
      parsed.progressText ||
      parsed.toolUpdate ||
      parsed.stepUpdate
  );
  const numericPct = extractNumericProgress(rec);
  if (!hasParsedSignal && numericPct === null) return;

  const now = Date.now();
  const current: WebbeeLiveTurnState =
    storeState.webbeeTurn ?? {
      id: `webbee:${opts?.conversationId || 'active'}`,
      conversationId: opts?.conversationId || '',
      name: 'Webbee',
      task: isRu ? 'Задача Вебби' : 'Webbee task',
      phase: 'thinking',
      actionLine: formatLivePhaseLabel('thinking', isRu),
      thinkingLine: '',
      guideLine: '',
      progress: 0.2,
      completedSteps: 0,
      runningSteps: 0,
      beats: [],
      active: true,
      updatedAt: now,
    };

  const next: WebbeeLiveTurnState = { ...current, active: true, updatedAt: now };

  if (parsed.guideText) {
    const line = truncateLiveLine(parsed.guideText, 120);
    if (line) {
      next.phase = 'guide';
      next.guideLine = line;
      next.actionLine = `Webbee: ${line}`;
      next.beats = appendBeat(next.beats, { id: makeBeatId('gd'), actor: 'guide', text: line, ts: now });
    }
  }

  const thoughtRaw = parsed.thinkingText || parsed.thinkingDelta;
  if (thoughtRaw) {
    const combined =
      parsed.thinkingDelta && !parsed.thinkingText && current.thinkingLine
        ? `${current.thinkingLine}${parsed.thinkingDelta}`
        : thoughtRaw;
    const line = truncateLiveLine(combined, 120);
    if (line) {
      next.phase = next.runningSteps > 0 ? 'tools' : 'thinking';
      next.thinkingLine = line;
      next.actionLine = line;
      next.beats = appendBeat(next.beats, { id: makeBeatId('th'), actor: 'webbee', text: line, ts: now });
    }
  }

  if (parsed.toolUpdate) {
    const detail = extractToolDetail(parsed.toolUpdate, rec);
    if (parsed.toolUpdate.ok === undefined) {
      next.phase = 'tools';
      next.runningSteps += 1;
      const action = formatHumanToolAction(parsed.toolUpdate.tool, detail, undefined, isRu);
      next.actionLine = action;
      next.beats = appendBeat(next.beats, { id: makeBeatId('ts'), actor: 'tool', text: action, ts: now });
    } else {
      next.runningSteps = Math.max(0, next.runningSteps - 1);
      next.completedSteps += 1;
      next.phase =
        parsed.toolUpdate.ok === false ? 'error' : next.runningSteps > 0 ? 'tools' : 'thinking';
      const action = formatHumanToolAction(
        parsed.toolUpdate.tool,
        detail,
        parsed.toolUpdate.ok,
        isRu
      );
      next.actionLine = action;
      next.beats = appendBeat(next.beats, {
        id: makeBeatId('td'),
        actor: parsed.toolUpdate.ok === false ? 'alert' : 'tool',
        text: action,
        ok: parsed.toolUpdate.ok,
        ts: now,
      });
    }
  }

  if (parsed.stepUpdate) {
    const stepText = truncateLiveLine(parsed.stepUpdate.summary || parsed.stepUpdate.label, 110);
    if (parsed.stepUpdate.ok === undefined) {
      next.runningSteps += 1;
      if (next.phase === 'idle' || next.phase === 'context') next.phase = 'working';
    } else {
      next.runningSteps = Math.max(0, next.runningSteps - 1);
      next.completedSteps += 1;
      if (parsed.stepUpdate.ok === false) next.phase = 'error';
    }
    if (stepText) {
      next.actionLine = stepText;
      next.beats = appendBeat(next.beats, {
        id: makeBeatId('sp'),
        actor: parsed.stepUpdate.ok === false ? 'alert' : 'webbee',
        text: stepText,
        ok: parsed.stepUpdate.ok,
        ts: now,
      });
    }
  }

  if (parsed.progressText) {
    const line = truncateLiveLine(parsed.progressText, 110);
    if (line) {
      next.actionLine = line;
      next.beats = appendBeat(next.beats, { id: makeBeatId('pr'), actor: 'webbee', text: line, ts: now });
    }
  }

  if (parsed.phase && !parsed.guideText && !parsed.toolUpdate && !thoughtRaw) {
    const phase = normalizeLivePhase(parsed.phase);
    const label =
      truncateLiveLine(parsed.progressText || '', 110) || formatLivePhaseLabel(phase, isRu);
    next.phase = phase;
    if (label) {
      next.actionLine = label;
      next.beats = appendBeat(next.beats, { id: makeBeatId('ph'), actor: 'webbee', text: label, ts: now });
    }
  }

  next.progress = estimateLiveProgress(
    next.phase,
    next.completedSteps,
    next.runningSteps,
    numericPct
  );

  storeState = {
    ...storeState,
    webbeeTurn: next,
  };
  emitStoreChange();
}

export function updateWebbeeLivePhase(
  phase: LiveActivityPhase,
  detail?: string,
  opts?: { conversationId?: string; isRu?: boolean }
): void {
  const current = storeState.webbeeTurn;
  if (!current) return;
  const now = Date.now();
  const isRu = Boolean(opts?.isRu);
  const label = truncateLiveLine(detail, 110) || formatLivePhaseLabel(phase, isRu);
  const next: WebbeeLiveTurnState = {
    ...current,
    phase,
    actionLine: label,
    progress: estimateLiveProgress(phase, current.completedSteps, current.runningSteps),
    beats: appendBeat(current.beats, { id: makeBeatId('st'), actor: 'webbee', text: label, ts: now }),
    updatedAt: now,
  };
  storeState = {
    ...storeState,
    webbeeTurn: next,
  };
  emitStoreChange();
}

export function finishWebbeeLiveTurn(opts?: { error?: string; isRu?: boolean }): void {
  const current = storeState.webbeeTurn;
  if (!current) return;
  if (opts?.error) {
    const now = Date.now();
    const errText = truncateLiveLine(opts.error, 120);
    storeState = {
      ...storeState,
      webbeeTurn: {
        ...current,
        phase: 'error',
        actionLine: errText || (opts.isRu ? 'Ошибка выполнения' : 'Execution error'),
        active: false,
        updatedAt: now,
        beats: appendBeat(current.beats, {
          id: makeBeatId('er'),
          actor: 'alert',
          text: errText || (opts.isRu ? 'Ошибка выполнения' : 'Execution error'),
          ok: false,
          ts: now,
        }),
      },
    };
    emitStoreChange();
    return;
  }
  storeState = {
    ...storeState,
    webbeeTurn: null,
  };
  emitStoreChange();
}

export function ingestAgentLiveEvent(
  agentId: string,
  eventName: string,
  payload: unknown,
  opts?: { isRu?: boolean }
): void {
  const key = (agentId || '').trim();
  if (!key) return;
  const isRu = Boolean(opts?.isRu);
  const now = Date.now();
  const rec = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const existing: AgentLiveStreamState = storeState.agentStreams[key] ?? {
    beats: [],
    thinkingLine: '',
    guideLine: '',
    actionLine: '',
    task: '',
    phase: 'working',
    progress: null,
    completedSteps: 0,
    runningSteps: 0,
    updatedAt: now,
  };
  const next: AgentLiveStreamState = { ...existing, updatedAt: now };

  const taskCandidate = truncateLiveLine(
    String(rec.task ?? rec.goal ?? rec.title ?? rec.objective ?? ''),
    120
  );
  if (taskCandidate) {
    next.task = taskCandidate;
  }

  const parsed = parseTurnStreamEvent(normalizeStreamEventName(eventName), rec);
  const hasParsedSignal = Boolean(
    parsed.phase ||
      parsed.guideText ||
      parsed.thinkingText ||
      parsed.thinkingDelta ||
      parsed.progressText ||
      parsed.toolUpdate ||
      parsed.stepUpdate
  );

  if (hasParsedSignal) {
    if (parsed.guideText) {
      const line = truncateLiveLine(parsed.guideText, 120);
      if (line) {
        next.phase = 'guide';
        next.guideLine = line;
        next.actionLine = `Webbee: ${line}`;
        next.beats = appendBeat(next.beats, { id: makeBeatId('agd'), actor: 'guide', text: line, ts: now });
      }
    }
    const thoughtRaw = parsed.thinkingText || parsed.thinkingDelta;
    if (thoughtRaw) {
      const combined =
        parsed.thinkingDelta && !parsed.thinkingText && existing.thinkingLine
          ? `${existing.thinkingLine}${parsed.thinkingDelta}`
          : thoughtRaw;
      const line = truncateLiveLine(combined, 120);
      if (line) {
        next.phase = next.runningSteps > 0 ? 'tools' : 'thinking';
        next.thinkingLine = line;
        next.actionLine = line;
        next.beats = appendBeat(next.beats, { id: makeBeatId('ath'), actor: 'agent', text: line, ts: now });
      }
    }
    if (parsed.toolUpdate) {
      const detail = extractToolDetail(parsed.toolUpdate, rec);
      if (parsed.toolUpdate.ok === undefined) {
        next.phase = 'tools';
        next.runningSteps += 1;
        const action = formatHumanToolAction(parsed.toolUpdate.tool, detail, undefined, isRu);
        next.actionLine = action;
        next.beats = appendBeat(next.beats, { id: makeBeatId('ats'), actor: 'tool', text: action, ts: now });
      } else {
        next.runningSteps = Math.max(0, next.runningSteps - 1);
        next.completedSteps += 1;
        next.phase =
          parsed.toolUpdate.ok === false ? 'error' : next.runningSteps > 0 ? 'tools' : 'working';
        const action = formatHumanToolAction(
          parsed.toolUpdate.tool,
          detail,
          parsed.toolUpdate.ok,
          isRu
        );
        next.actionLine = action;
        next.beats = appendBeat(next.beats, {
          id: makeBeatId('atd'),
          actor: parsed.toolUpdate.ok === false ? 'alert' : 'tool',
          text: action,
          ok: parsed.toolUpdate.ok,
          ts: now,
        });
      }
    }
    if (parsed.stepUpdate) {
      const stepText = truncateLiveLine(parsed.stepUpdate.summary || parsed.stepUpdate.label, 110);
      if (parsed.stepUpdate.ok === undefined) {
        next.runningSteps += 1;
      } else {
        next.runningSteps = Math.max(0, next.runningSteps - 1);
        next.completedSteps += 1;
        if (parsed.stepUpdate.ok === false) next.phase = 'error';
      }
      if (stepText) {
        next.actionLine = stepText;
        next.beats = appendBeat(next.beats, {
          id: makeBeatId('asp'),
          actor: parsed.stepUpdate.ok === false ? 'alert' : 'agent',
          text: stepText,
          ok: parsed.stepUpdate.ok,
          ts: now,
        });
      }
    }
    if (parsed.progressText) {
      const line = truncateLiveLine(parsed.progressText, 110);
      if (line) {
        next.actionLine = line;
        next.beats = appendBeat(next.beats, { id: makeBeatId('apr'), actor: 'agent', text: line, ts: now });
      }
    }
    if (parsed.phase && !parsed.guideText && !parsed.toolUpdate && !thoughtRaw) {
      next.phase = normalizeLivePhase(parsed.phase);
      const label = truncateLiveLine(parsed.progressText || '', 110) || formatLivePhaseLabel(next.phase, isRu);
      if (label) {
        next.actionLine = label;
        next.beats = appendBeat(next.beats, { id: makeBeatId('aph'), actor: 'agent', text: label, ts: now });
      }
    }
    const rawPct = extractNumericProgress(rec);
    if (rawPct !== null) {
      next.progress = rawPct;
    }
  } else {
    // Fallback for custom agent_event / hub_event shapes (e.g. text/detail/status/waiting_for)
    const fallbackText = truncateLiveLine(
      String(
        rec.waiting_for ??
          rec.guide_note ??
          rec.thinking ??
          rec.thought ??
          rec.current_action ??
          rec.action ??
          rec.detail ??
          rec.message ??
          rec.text ??
          rec.summary ??
          ''
      ),
      120
    );
    const evLow = (eventName || '').toLowerCase();
    const stateLow = String(rec.state ?? rec.status ?? '').toLowerCase();
    if (evLow.includes('guide') || rec.guide_note) {
      next.phase = 'guide';
      if (fallbackText) {
        next.guideLine = fallbackText;
        next.actionLine = `Webbee: ${fallbackText}`;
        next.beats = appendBeat(next.beats, { id: makeBeatId('fgd'), actor: 'guide', text: fallbackText, ts: now });
      }
    } else if (stateLow === 'wait' || evLow.includes('wait') || evLow.includes('approval') || rec.waiting_for) {
      next.phase = 'attention';
      if (fallbackText) {
        next.actionLine = fallbackText;
        next.beats = appendBeat(next.beats, { id: makeBeatId('fwt'), actor: 'alert', text: fallbackText, ts: now });
      }
    } else if (stateLow === 'fail' || stateLow === 'error' || evLow.includes('error') || evLow.includes('fail')) {
      next.phase = 'error';
      if (fallbackText) {
        next.actionLine = fallbackText;
        next.beats = appendBeat(next.beats, {
          id: makeBeatId('fer'),
          actor: 'alert',
          text: fallbackText,
          ok: false,
          ts: now,
        });
      }
    } else if (fallbackText) {
      next.phase = stateLow ? normalizeLivePhase(stateLow) : next.phase === 'idle' ? 'working' : next.phase;
      next.actionLine = fallbackText;
      if (rec.thinking || rec.thought || evLow.includes('think') || evLow.includes('reason')) {
        next.thinkingLine = fallbackText;
      }
      next.beats = appendBeat(next.beats, { id: makeBeatId('fag'), actor: 'agent', text: fallbackText, ts: now });
    }
    const rawPct =
      typeof rec.progress === 'number'
        ? rec.progress
        : typeof rec.pct === 'number'
          ? rec.pct
          : typeof rec.percent === 'number'
            ? rec.percent
            : null;
    if (rawPct !== null && Number.isFinite(rawPct)) {
      next.progress = rawPct;
    }
  }

  storeState = {
    ...storeState,
    agentStreams: {
      ...storeState.agentStreams,
      [key]: next,
    },
  };
  emitStoreChange();
}

export function clearAgentLiveStream(agentId: string): void {
  if (!storeState.agentStreams[agentId]) return;
  const copy = { ...storeState.agentStreams };
  delete copy[agentId];
  storeState = {
    ...storeState,
    agentStreams: copy,
  };
  emitStoreChange();
}

function agentSessionToLivePhase(agent: LiveAgentSession, stream?: AgentLiveStreamState): LiveActivityPhase {
  if (agent.state === 'fail' || agent.error) return 'error';
  if (agent.state === 'wait' || agent.need || agent.question || agent.pending_consent) return 'attention';
  if (stream && stream.phase !== 'idle') return stream.phase;
  if (agent.state === 'work' || agent.busy) return 'working';
  return 'idle';
}

function priorityRank(item: LiveActivityItem): number {
  if (item.hasAlert || item.phase === 'attention') return 0;
  if (item.phase === 'error') return 1;
  if (item.kind === 'webbee' && item.phase !== 'idle') return 2;
  if (item.phase !== 'idle') return 3;
  return 4;
}

export interface BuildLiveActivityFeedInput {
  snapshot: LiveActivityStoreSnapshot;
  agents: LiveAgentSession[];
  confirmations?: ConfirmationGate[];
  signInRequests?: SignInRequest[];
  incomingShares?: CloudShareRecord[];
  isRu?: boolean;
}

export function buildLiveActivityFeed(input: BuildLiveActivityFeedInput): LiveActivityFeed {
  const isRu = Boolean(input.isRu);
  const items: LiveActivityItem[] = [];
  const alerts: LiveActivityAlert[] = [];

  for (const gate of input.confirmations ?? []) {
    const gateId = gate.confirmation_id;
    const title = truncateLiveLine(
      gate.action || (isRu ? 'Запрос подтверждения' : 'Approval requested'),
      90
    );
    const paramSummary =
      gate.params && typeof gate.params.command === 'string'
        ? gate.params.command
        : gate.app_id || '';
    const detail = truncateLiveLine(gate.summary || paramSummary, 110);
    const isHighRisk =
      gate.requires_panel_release ||
      gate.human_only ||
      gate.kind === 'money' ||
      (typeof gate.level === 'number' && gate.level >= 3);
    alerts.push({
      id: `approval:${gateId}`,
      kind: 'approval',
      severity: isHighRisk ? 'danger' : 'warning',
      title,
      detail,
      deepLink: 'webbee://security',
      confirmationId: gateId,
    });
  }

  for (const req of input.signInRequests ?? []) {
    const reqId = req.request_id;
    const title = truncateLiveLine(
      isRu
        ? `Вход: ${req.device_name || req.os_name || req.client_kind || 'Новое устройство'}`
        : `Sign-in: ${req.device_name || req.os_name || req.client_kind || 'New device'}`,
      90
    );
    const detail = truncateLiveLine(
      [req.os_name, req.ip].filter(Boolean).join(' - '),
      100
    );
    alerts.push({
      id: `signin:${reqId}`,
      kind: 'signin',
      severity: 'warning',
      title,
      detail,
      deepLink: 'webbee://security',
      requestId: reqId,
    });
  }

  for (const sh of input.incomingShares ?? []) {
    const shareRec = sh as unknown as Record<string, unknown>;
    const shareId = String(shareRec.id ?? shareRec.share_id ?? '');
    const resLabel = String(
      shareRec.resource_name ?? shareRec.resource_title ?? shareRec.resource_type ?? 'resource'
    );
    const ownerLabel = String(
      shareRec.owner_name ?? shareRec.owner_label ?? shareRec.owner_email ?? ''
    );
    alerts.push({
      id: `share:${shareId || resLabel}`,
      kind: 'share',
      severity: 'info',
      title: truncateLiveLine(
        isRu ? `Общий доступ: ${resLabel}` : `Shared: ${resLabel}`,
        90
      ),
      detail: truncateLiveLine(ownerLabel, 90),
      deepLink: 'webbee://security',
    });
  }

  const wb = input.snapshot.webbeeTurn;
  if (wb && (wb.active || wb.phase === 'error')) {
    const progress = estimateLiveProgress(wb.phase, wb.completedSteps, wb.runningSteps, wb.progress);
    const stepLabel = formatStepLabel(wb.completedSteps, wb.runningSteps, progress, isRu);
    items.push({
      id: wb.id,
      kind: 'webbee',
      name: wb.name || 'Webbee',
      phase: wb.phase,
      phaseLabel: formatLivePhaseLabel(wb.phase, isRu),
      task: wb.task,
      actionLine: wb.actionLine || formatLivePhaseLabel(wb.phase, isRu),
      thinkingLine: wb.thinkingLine,
      guideLine: wb.guideLine,
      progress,
      stepLabel,
      deviceLabel: 'Webbee',
      deepLink: wb.conversationId ? `webbee://chat/${wb.conversationId}` : 'webbee://chat',
      conversationId: wb.conversationId || undefined,
      hasAlert: wb.phase === 'error' || wb.phase === 'attention',
      beats: wb.beats,
      updatedAt: wb.updatedAt,
    });
    if (wb.phase === 'error') {
      alerts.push({
        id: `webbee_err:${wb.id}`,
        kind: 'error',
        severity: 'danger',
        title: isRu ? 'Вебби: ошибка хода' : 'Webbee: turn error',
        detail: wb.actionLine,
        deepLink: wb.conversationId ? `webbee://chat/${wb.conversationId}` : 'webbee://chat',
      });
    }
  }

  const realAgents = (input.agents ?? []).filter((a) => isRealLiveAgent(a));
  for (const agent of realAgents) {
    const stream =
      input.snapshot.agentStreams[agent.id] ||
      (agent.conversation_id ? input.snapshot.agentStreams[agent.conversation_id] : undefined);
    const phase = agentSessionToLivePhase(agent, stream);
    const isWorkingOrAttention = phase !== 'idle';
    if (!isWorkingOrAttention && !stream) {
      continue;
    }
    const name = resolveDesktopAgentName(agent);
    const task =
      truncateLiveLine(
        stream?.task || agent.task || agent.title || agent.project || agent.roomName || name,
        110
      ) || name;
    const rawDetail =
      stream?.actionLine ||
      truncateLiveLine(
        agent.need ||
          agent.question ||
          agent.current_action ||
          agent.step ||
          agent.error ||
          agent.summary ||
          '',
        110
      ) ||
      formatLivePhaseLabel(phase, isRu);
    const ratioFromCounts =
      typeof agent.done === 'number' && typeof agent.all === 'number' && agent.all > 0
        ? agent.done / agent.all
        : null;
    const explicitProgress =
      stream?.progress ??
      (typeof agent.progress === 'number' && Number.isFinite(agent.progress) && agent.progress > 0
        ? agent.progress
        : ratioFromCounts);
    const completedSteps =
      stream?.completedSteps ?? (typeof agent.done === 'number' ? Math.max(0, agent.done) : 0);
    const runningSteps =
      stream?.runningSteps ??
      (typeof agent.all === 'number' && typeof agent.done === 'number' && agent.all > agent.done
        ? agent.all - agent.done
        : phase === 'working' || phase === 'tools'
          ? 1
          : 0);
    const progress = estimateLiveProgress(phase, completedSteps, runningSteps, explicitProgress);
    const stepLabel =
      typeof agent.done === 'number' && typeof agent.all === 'number' && agent.all > 0
        ? `${agent.done}/${agent.all} · ${Math.round(progress * 100)}%`
        : formatStepLabel(completedSteps, runningSteps, progress, isRu);
    const hasAlert = phase === 'attention' || phase === 'error';
    const deviceLabel = truncateLiveLine(
      agent.device ||
        agent.location_label ||
        agent.surface ||
        (agent.locality === 'cloud' || agent.category === 'cloud' ? 'Cloud' : 'Local'),
      36
    );
    const item: LiveActivityItem = {
      id: agent.id,
      kind: 'agent',
      name,
      phase,
      phaseLabel: formatLivePhaseLabel(phase, isRu),
      task,
      actionLine: rawDetail,
      thinkingLine: stream?.thinkingLine || '',
      guideLine: stream?.guideLine || '',
      progress,
      stepLabel,
      deviceLabel,
      deepLink: `webbee://agent/${agent.id}`,
      conversationId: agent.conversation_id || undefined,
      sessionId: agent.id,
      hasAlert,
      beats:
        stream?.beats ??
        (rawDetail
          ? [
              {
                id: `ag_${agent.id}`,
                actor: hasAlert ? 'alert' : 'agent',
                text: rawDetail,
                ts: stream?.updatedAt ?? Date.now(),
              },
            ]
          : []),
      updatedAt: stream?.updatedAt ?? agent.updatedAt ?? agent.moved_at ?? Date.now(),
    };
    items.push(item);

    if (phase === 'attention') {
      alerts.push({
        id: `agent_wait:${agent.id}`,
        kind: 'agent_wait',
        severity: 'warning',
        title: isRu ? `${name} ждёт ответа` : `${name} needs input`,
        detail: truncateLiveLine(agent.need || agent.question || rawDetail, 110),
        deepLink: `webbee://agent/${agent.id}`,
        agentId: agent.id,
      });
    } else if (phase === 'error') {
      alerts.push({
        id: `agent_err:${agent.id}`,
        kind: 'error',
        severity: 'danger',
        title: isRu ? `${name}: ошибка` : `${name}: error`,
        detail: truncateLiveLine(agent.error || rawDetail, 110),
        deepLink: `webbee://agent/${agent.id}`,
        agentId: agent.id,
      });
    }
  }

  items.sort((a, b) => {
    const rankDiff = priorityRank(a) - priorityRank(b);
    if (rankDiff !== 0) return rankDiff;
    return b.updatedAt - a.updatedAt;
  });

  const focusedId =
    input.snapshot.focusedId && items.some((i) => i.id === input.snapshot.focusedId)
      ? input.snapshot.focusedId
      : items[0]?.id ?? '';
  const focusedItem = items.find((i) => i.id === focusedId) ?? items[0] ?? null;
  const activeCount = items.filter((i) => i.phase !== 'idle').length;
  const waitingCount = alerts.length;

  return {
    items,
    alerts,
    focusedItem,
    focusedId,
    activeCount,
    waitingCount,
    hasLiveActivity: activeCount > 0 || waitingCount > 0,
  };
}

export function buildDynamicIslandPayload(
  feed: LiveActivityFeed,
  opts?: { isRu?: boolean }
): DynamicIslandPayload {
  const isRu = Boolean(opts?.isRu);
  const topAlert = feed.alerts[0] ?? null;
  const focused = feed.focusedItem;

  if (!feed.hasLiveActivity) {
    return {
      active: false,
      phase: 'idle',
      mode: 'chat',
      subtitle: '',
      transcript: '',
      reply: '',
      taskTitle: '',
      actionLine: '',
      thinkingLine: '',
      guideLine: '',
      alertText: '',
      stepLabel: '',
      activeAgentsCount: 0,
      waitingCount: 0,
      progress: 0,
      deviceLabel: '',
      deepLink: 'webbee://chat',
      focusedAgentId: '',
      agentSlots: [],
      recentBeats: [],
    };
  }

  const alertText = topAlert
    ? topAlert.detail
      ? `${topAlert.title} - ${topAlert.detail}`
      : topAlert.title
    : '';

  const toSlotBeats = (beats: LiveStreamBeat[]): DynamicIslandBeat[] =>
    beats.slice(-5).map((b) => ({
      id: b.id,
      actor: b.actor,
      text: truncateLiveLine(b.text, 100),
      ...(typeof b.ok === 'boolean' ? { ok: b.ok } : {}),
    }));

  const agentSlots: DynamicIslandAgentSlot[] = feed.items.slice(0, 6).map((item) => ({
    id: item.id,
    kind: item.kind,
    name: item.name,
    phase: item.phase,
    task: item.task,
    actionLine: item.actionLine,
    thinkingLine: item.thinkingLine,
    guideLine: item.guideLine,
    progress: item.progress,
    stepLabel: item.stepLabel,
    deviceLabel: item.deviceLabel,
    deepLink: item.deepLink,
    hasAlert: item.hasAlert,
    recentBeats: toSlotBeats(item.beats),
  }));

  if (!focused && topAlert) {
    return {
      active: true,
      phase: 'attention',
      mode: 'approval',
      subtitle: topAlert.title,
      transcript: topAlert.detail,
      reply: '',
      taskTitle: topAlert.title,
      actionLine: topAlert.detail || (isRu ? 'Требуется ваше решение' : 'Needs your decision'),
      thinkingLine: '',
      guideLine: '',
      alertText,
      stepLabel: `${feed.waitingCount}`,
      activeAgentsCount: 0,
      waitingCount: feed.waitingCount,
      progress: 0,
      deviceLabel: isRu ? 'Безопасность' : 'Security',
      deepLink: topAlert.deepLink || 'webbee://security',
      focusedAgentId: '',
      agentSlots,
      recentBeats: [
        {
          id: topAlert.id,
          actor: 'alert',
          text: truncateLiveLine(alertText, 100),
        },
      ],
    };
  }

  const item = focused!;
  const mode =
    feed.waitingCount > 0 && item.hasAlert
      ? 'approval'
      : item.kind === 'webbee'
        ? 'chat'
        : 'agents';

  const islandPhase =
    item.phase === 'attention'
      ? 'attention'
      : item.phase === 'error'
        ? 'error'
        : item.phase === 'guide'
          ? 'guide'
          : item.phase === 'thinking' || item.phase === 'context'
            ? 'thinking'
            : item.phase === 'speaking'
              ? 'speaking'
              : 'working';

  return {
    active: true,
    phase: islandPhase,
    mode,
    subtitle: item.task || item.phaseLabel,
    transcript: item.actionLine,
    reply: item.guideLine || item.thinkingLine || '',
    taskTitle: item.task,
    actionLine: item.actionLine,
    thinkingLine: item.thinkingLine,
    guideLine: item.guideLine,
    alertText,
    stepLabel: item.stepLabel,
    activeAgentsCount: feed.activeCount,
    waitingCount: feed.waitingCount,
    progress: item.progress,
    deviceLabel: item.deviceLabel || item.name,
    deepLink: item.deepLink,
    focusedAgentId: item.id,
    agentSlots,
    recentBeats: toSlotBeats(item.beats),
  };
}
