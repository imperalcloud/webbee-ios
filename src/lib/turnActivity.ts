export interface ActivityGroupEntry {
  id: string;
  kind: 'tool' | 'thinking' | 'guide' | 'step';
  tool?: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  output?: string;
  diff?: string;
  reasoning?: string;
  durationMs?: number;
  text?: string;
  guideKind?: string;
  phase?: string;
}

export interface ParsedTurnEvent {
  phase?: string;
  guideText?: string;
  guidePhase?: string;
  thinkingText?: string;
  thinkingDelta?: string;
  progressText?: string;
  toolUpdate?: {
    id?: string;
    tool: string;
    args?: Record<string, unknown>;
    ok?: boolean;
    summary?: string;
    output?: string;
    diff?: string;
    reasoning?: string;
    durationMs?: number;
  };
  stepUpdate?: {
    id?: string;
    label: string;
    ok?: boolean;
    summary?: string;
    durationMs?: number;
  };
}

/**
 * Resolves the canonical event name for Channel B (`/v1/conversations/{id}/events`),
 * supporting both named SSE frames (`event: token`) and unnamed `terminal_events`
 * `data:` frames where the event type lives inside the JSON payload (`data.type`).
 */
export function resolveChannelBEventName(
  eventName: string | undefined,
  rawData: Record<string, unknown> | undefined
): string {
  const explicit = (eventName || '').trim().toLowerCase();
  if (explicit && explicit !== 'message') {
    return explicit;
  }
  const data = rawData || {};
  const fromPayload = firstNonEmptyString(data.type, data.event, data.kind).toLowerCase();
  return fromPayload || explicit || 'message';
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function extractRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

function extractDurationMs(data: Record<string, unknown>): number | undefined {
  const raw = data.duration_ms ?? data.durationMs ?? data.elapsed_ms;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return undefined;
}

/**
 * Strips protocol metadata lines (learned:/expect:/need:/risk:) from reasoning/thought text
 * so the user sees clean human commentary instead of internal kernel labels.
 */
export function cleanHumanCommentary(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  const lines = text.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(learned|expect|need|risk):/i.test(trimmed)) continue;
    kept.push(trimmed);
  }
  return kept.join('\n').trim();
}

/**
 * Normalizes any SSE frame from `/v1/chat/turn/{id}/stream`
 * (`status`, `guide`, `thinking`, `progress`, `tool_call`, `tool_result`,
 * `step_started`, `step_finished`) into structured Guide commentary,
 * thinking notes, phase labels, steps, and tool call updates.
 */
export function parseTurnStreamEvent(
  eventName: string | undefined,
  rawData: Record<string, unknown> | undefined
): ParsedTurnEvent {
  const ev = (eventName || '').trim().toLowerCase();
  const data = rawData || {};
  const result: ParsedTurnEvent = {};

  const phase = firstNonEmptyString(data.phase, data.state);
  if (phase) {
    result.phase = phase;
  }

  // 1. Canonical Guide frame (`event: guide`, payload `{ phase, text, _seq }`)
  if (ev === 'guide' || data.kind === 'guide' || data.type === 'guide') {
    const guideRaw = firstNonEmptyString(
      data.text,
      data.comment,
      data.commentary,
      data.message,
      data.guide,
      data.summary
    );
    const cleaned = cleanHumanCommentary(guideRaw);
    if (cleaned) {
      result.guideText = cleaned;
      result.guidePhase = firstNonEmptyString(data.phase, data.guide_kind, data.kind) || undefined;
    }
    return result;
  }

  // Also check embedded guide field on status/progress frames
  const embeddedGuide = firstNonEmptyString(
    data.guide_text,
    data.guide_comment,
    typeof data.guide === 'string' ? data.guide : ''
  );
  if (embeddedGuide) {
    const cleaned = cleanHumanCommentary(embeddedGuide);
    if (cleaned) {
      result.guideText = cleaned;
      result.guidePhase = firstNonEmptyString(data.phase, data.guide_kind) || undefined;
    }
  }

  // 2. Thinking / reasoning frames (`event: thinking` or terminal_events `thinking_delta`)
  if (ev === 'thinking_delta') {
    const rawDelta =
      typeof data.delta === 'string'
        ? data.delta
        : typeof data.text === 'string'
          ? data.text
          : typeof data.thought === 'string'
            ? data.thought
            : '';
    if (rawDelta.length > 0) {
      result.thinkingDelta = rawDelta;
      if (!result.phase) result.phase = 'thinking';
    }
    return result;
  }

  if (ev === 'thinking' || ev === 'thought' || ev === 'reasoning') {
    const thought = cleanHumanCommentary(
      firstNonEmptyString(data.text, data.thought, data.reasoning, data.message, data.content)
    );
    if (thought) {
      result.thinkingText = thought;
    }
    return result;
  }

  // 3. Progress frames (`event: progress`)
  if (ev === 'progress') {
    const msg = cleanHumanCommentary(
      firstNonEmptyString(data.message, data.text, data.summary, data.label, data.detail)
    );
    if (msg) {
      result.progressText = msg;
      result.stepUpdate = {
        id: firstNonEmptyString(data.step_id, data.id) || undefined,
        label: msg,
        ok: typeof data.ok === 'boolean' ? data.ok : undefined,
        durationMs: extractDurationMs(data),
      };
    }
    return result;
  }

  // 4. Step lifecycle frames (`event: step_started`, `event: step_finished`)
  if (ev === 'step_started' || ev === 'step_finished' || ev === 'step') {
    const stepId = firstNonEmptyString(data.step_id, data.id);
    const label = cleanHumanCommentary(
      firstNonEmptyString(data.title, data.label, data.step, data.name, data.message, data.text)
    );
    const summary = cleanHumanCommentary(
      firstNonEmptyString(data.summary, data.result, data.detail)
    );
    const ok =
      typeof data.ok === 'boolean'
        ? data.ok
        : ev === 'step_finished'
          ? !data.error
          : undefined;
    if (label || summary || (ev === 'step_finished' && stepId)) {
      result.stepUpdate = {
        id: stepId || undefined,
        label: label || summary,
        ok,
        summary: summary && summary !== label ? summary : undefined,
        durationMs: extractDurationMs(data),
      };
    }
    return result;
  }

  // 5. Tool call / result frames (`event: tool_call`, `tool_use`, `tool_result`, or `status` with `tool`)
  const toolName = firstNonEmptyString(
    data.tool,
    data.tool_name,
    data.function,
    data.name,
    ev === 'tool_call' || ev === 'tool_use' || ev === 'tool_result' ? data.action : ''
  );
  const callId = firstNonEmptyString(
    data.call_id,
    data.tool_call_id,
    data.tool_use_id,
    data.id
  );
  const isToolEvent =
    ev === 'tool_call' ||
    ev === 'tool_use' ||
    ev === 'tool_result' ||
    ev === 'tool' ||
    ev === 'action';
  if ((toolName && (isToolEvent || ev === 'status')) || (ev === 'tool_result' && Boolean(callId))) {
    const ok =
      typeof data.ok === 'boolean'
        ? data.ok
        : ev === 'tool_result'
          ? !data.error && data.is_error !== true
          : undefined;
    const rawReasoning = firstNonEmptyString(data.reasoning, data.thought);
    const reasoning = rawReasoning ? cleanHumanCommentary(rawReasoning) : undefined;
    const rawSummary = firstNonEmptyString(data.summary, data.detail, data.message, data.error);
    const output = firstNonEmptyString(data.output, data.result, data.stdout, data.content);
    const summary =
      rawSummary ||
      (ev === 'tool_result' && output
        ? output.length > 240
          ? `${output.slice(0, 237)}…`
          : output
        : '');
    const diff = firstNonEmptyString(data.diff);
    const args = extractRecord(data.args ?? data.arguments ?? data.params ?? data.input);

    result.toolUpdate = {
      id: callId || undefined,
      tool: toolName,
      args,
      ok,
      summary: summary || undefined,
      output: output || undefined,
      diff: diff || undefined,
      reasoning,
      durationMs: extractDurationMs(data),
    };
    return result;
  }

  // 6. Status frame carrying a human-readable thinking/status message
  if (ev === 'status') {
    const thought = cleanHumanCommentary(firstNonEmptyString(data.thought, data.reasoning));
    if (thought) {
      result.thinkingText = thought;
    }
    const statusText = cleanHumanCommentary(firstNonEmptyString(data.message, data.summary, data.detail));
    if (statusText && !result.guideText && !result.thinkingText) {
      result.progressText = statusText;
    }
  }

  return result;
}

/**
 * Merges a parsed SSE turn event into the live activity timeline without duplicates.
 * Returns the updated array and the newest Guide commentary text (if newly added).
 */
export function applyParsedTurnEvent(
  entries: ActivityGroupEntry[],
  parsed: ParsedTurnEvent,
  nowMs = Date.now()
): { next: ActivityGroupEntry[]; newGuideText?: string } {
  let next = entries;
  let newGuideText: string | undefined;

  if (parsed.guideText) {
    const duplicate = next.some(
      (e) => e.kind === 'guide' && (e.text || '').trim() === parsed.guideText
    );
    if (!duplicate) {
      next = [
        ...next,
        {
          id: `guide_${nowMs}_${next.length}`,
          kind: 'guide',
          text: parsed.guideText,
          guideKind: parsed.guidePhase,
          phase: parsed.guidePhase,
        },
      ];
      newGuideText = parsed.guideText;
    }
  }

  if (parsed.thinkingDelta) {
    const last = next[next.length - 1];
    if (last && last.kind === 'thinking') {
      next = [...next];
      next[next.length - 1] = {
        ...last,
        text: `${last.text || ''}${parsed.thinkingDelta}`,
      };
    } else {
      next = [
        ...next,
        {
          id: `think_${nowMs}_${next.length}`,
          kind: 'thinking',
          text: parsed.thinkingDelta,
        },
      ];
    }
  }

  if (parsed.thinkingText) {
    const last = next[next.length - 1];
    if (!(last && last.kind === 'thinking' && (last.text || '').trim() === parsed.thinkingText)) {
      next = [
        ...next,
        {
          id: `think_${nowMs}_${next.length}`,
          kind: 'thinking',
          text: parsed.thinkingText,
        },
      ];
    }
  }

  if (parsed.stepUpdate) {
    const su = parsed.stepUpdate;
    const matchIdx = next.findIndex(
      (e) =>
        e.kind === 'step' &&
        ((su.id && e.id === su.id) ||
          (su.label && e.text === su.label && e.ok === undefined && su.ok !== undefined))
    );
    if (matchIdx >= 0) {
      const prev = next[matchIdx];
      next = [...next];
      next[matchIdx] = {
        ...prev,
        text: su.label || prev.text,
        ok: su.ok ?? prev.ok,
        summary: su.summary ?? prev.summary,
        durationMs: su.durationMs ?? prev.durationMs,
      };
    } else if (su.label) {
      const dupLast = next[next.length - 1];
      if (!(dupLast && dupLast.kind === 'step' && dupLast.text === su.label && dupLast.ok === su.ok)) {
        next = [
          ...next,
          {
            id: su.id || `step_${nowMs}_${next.length}`,
            kind: 'step',
            text: su.label,
            ok: su.ok,
            summary: su.summary,
            durationMs: su.durationMs,
          },
        ];
      }
    }
  }

  if (parsed.toolUpdate) {
    const tu = parsed.toolUpdate;
    const matchIdx = next.findIndex(
      (e) =>
        e.kind === 'tool' &&
        ((tu.id && e.id === tu.id) ||
          (Boolean(tu.tool) && e.tool === tu.tool && e.ok === undefined && tu.ok !== undefined))
    );
    if (matchIdx >= 0) {
      const prev = next[matchIdx];
      next = [...next];
      next[matchIdx] = {
        ...prev,
        tool: prev.tool || tu.tool,
        args: tu.args ?? prev.args,
        ok: tu.ok ?? prev.ok,
        summary: tu.summary ?? prev.summary,
        output: tu.output ?? prev.output,
        diff: tu.diff ?? prev.diff,
        reasoning: tu.reasoning ?? prev.reasoning,
        durationMs: tu.durationMs ?? prev.durationMs,
      };
    } else if (tu.tool) {
      next = [
        ...next,
        {
          id: tu.id || `tool_${nowMs}_${next.length}`,
          kind: 'tool',
          tool: tu.tool,
          args: tu.args,
          ok: tu.ok,
          summary: tu.summary,
          output: tu.output,
          diff: tu.diff,
          reasoning: tu.reasoning,
          durationMs: tu.durationMs,
        },
      ];
    }
  }

  return { next, newGuideText };
}

/**
 * Human-readable Russian/English labels for gateway/kernel turn phases so users
 * never see raw internal identifiers like `context` or `working`.
 */
export function formatTurnPhaseLabel(phase: string | null | undefined, isRu: boolean): string {
  const p = (phase || '').trim().toLowerCase();
  if (!p) return isRu ? 'Думаю…' : 'Thinking…';
  switch (p) {
    case 'context':
    case 'preparing':
    case 'loading_context':
      return isRu ? 'Читаю контекст…' : 'Reading context…';
    case 'guide':
    case 'routing':
      return isRu ? 'Webbee оценивает задачу…' : 'Webbee is reviewing…';
    case 'opening':
      return isRu ? 'Webbee включилась…' : 'Webbee stepped in…';
    case 'beat':
      return isRu ? 'Webbee комментирует ход…' : 'Webbee update…';
    case 'ack_steer':
      return isRu ? 'Webbee учла уточнение…' : 'Webbee noted update…';
    case 'thinking':
    case 'planning':
    case 'reasoning':
      return isRu ? 'Продумываю решение…' : 'Thinking through steps…';
    case 'tools':
    case 'tool':
    case 'executing':
    case 'running':
      return isRu ? 'Выполняю действие…' : 'Running action…';
    case 'searching':
    case 'search':
      return isRu ? 'Ищу данные…' : 'Searching…';
    case 'drafting':
    case 'streaming':
    case 'responding':
    case 'answering':
      return isRu ? 'Формулирую ответ…' : 'Writing reply…';
    case 'verifying':
    case 'checking':
    case 'judging':
      return isRu ? 'Проверяю факты…' : 'Checking facts…';
    case 'speaking':
      return isRu ? 'Отвечаю голосом…' : 'Speaking…';
    case 'working':
      return isRu ? 'Работаю над задачей…' : 'Working on it…';
    default:
      return phase || (isRu ? 'Работаю…' : 'Working…');
  }
}

/**
 * Formats a concise human-readable label for a tool name on compact screens (iPhone / Watch).
 */
export function formatToolDisplayName(tool: string, isRu: boolean): string {
  const clean = tool.trim();
  if (!clean) return isRu ? 'Действие' : 'Action';
  const low = clean.toLowerCase();
  if (low.includes('web_search') || low.includes('search_web')) return isRu ? 'Поиск в сети' : 'Web search';
  if (low.includes('read_url') || low.includes('fetch')) return isRu ? 'Читаю страницу' : 'Reading page';
  if (low.includes('ssh') || low.includes('run_command')) return isRu ? 'Команда на сервере' : 'Server command';
  if (low.includes('memory') || low.includes('recall') || low.includes('history')) return isRu ? 'Проверяю память' : 'Checking memory';
  if (low.includes('mail') || low.includes('email')) return isRu ? 'Почта' : 'Mail';
  if (low.includes('task')) return isRu ? 'Задачи' : 'Tasks';
  if (low.includes('note')) return isRu ? 'Заметки' : 'Notes';
  if (low.includes('calendar')) return isRu ? 'Календарь' : 'Calendar';
  if (low.includes('billing') || low.includes('stripe')) return isRu ? 'Биллинг' : 'Billing';
  if (low.includes('read_file') || low.includes('read_symbol')) return isRu ? 'Читаю файл' : 'Reading file';
  if (low.includes('edit_file') || low.includes('write_file')) return isRu ? 'Правлю файл' : 'Editing file';
  if (low.includes('grep') || low.includes('search_code')) return isRu ? 'Поиск по коду' : 'Code search';
  return clean.replace(/^[^_]+__/, '').replace(/_/g, ' ');
}

/**
 * Extracts persisted Guide commentary (`message.guide: string[]`) and any stored
 * step/tool metadata from a historical conversation message returned by
 * `GET /v1/conversations/{id}/messages`.
 */
export function extractPersistedMessageActivity(msg: {
  id?: string;
  guide?: string[] | null;
  metadata?: Record<string, unknown> | null;
}): ActivityGroupEntry[] {
  const entries: ActivityGroupEntry[] = [];
  const seenGuide = new Set<string>();

  const pushGuide = (raw: unknown, idx: number) => {
    const rawStr =
      typeof raw === 'string'
        ? raw
        : raw && typeof raw === 'object'
          ? firstNonEmptyString(
              (raw as Record<string, unknown>).text,
              (raw as Record<string, unknown>).comment,
              (raw as Record<string, unknown>).message
            )
          : '';
    const cleaned = cleanHumanCommentary(rawStr);
    if (!cleaned || seenGuide.has(cleaned)) return;
    seenGuide.add(cleaned);
    entries.push({
      id: `hist_guide_${msg.id || 'm'}_${idx}`,
      kind: 'guide',
      text: cleaned,
      guideKind: 'beat',
      phase: 'beat',
    });
  };

  if (Array.isArray(msg.guide)) {
    msg.guide.forEach((line, idx) => pushGuide(line, idx));
  }

  const meta = extractRecord(msg.metadata);
  if (meta) {
    if (Array.isArray(meta.guide)) {
      meta.guide.forEach((line, idx) => pushGuide(line, entries.length + idx));
    } else if (typeof meta.guide === 'string') {
      pushGuide(meta.guide, entries.length);
    }

    const fnList = Array.isArray(meta._functions_called)
      ? meta._functions_called
      : Array.isArray(meta.functions_called)
        ? meta.functions_called
        : Array.isArray(meta.tool_calls)
          ? meta.tool_calls
          : Array.isArray(meta.tools)
            ? meta.tools
            : [];
    fnList.forEach((fn, idx) => {
      const fnObj = fn && typeof fn === 'object' ? (fn as Record<string, unknown>) : null;
      const name =
        typeof fn === 'string'
          ? fn.trim()
          : fnObj
            ? firstNonEmptyString(fnObj.name, fnObj.tool, fnObj.tool_name, fnObj.function)
            : '';
      if (!name) return;
      const summary = fnObj
        ? firstNonEmptyString(fnObj.summary, fnObj.detail, fnObj.message, fnObj.error)
        : '';
      const okVal = fnObj && typeof fnObj.ok === 'boolean' ? fnObj.ok : !fnObj?.error;
      if (!entries.some((e) => e.kind === 'tool' && e.tool === name && (!summary || e.summary === summary))) {
        entries.push({
          id: `hist_tool_${msg.id || 'm'}_${idx}`,
          kind: 'tool',
          tool: name,
          args: fnObj ? extractRecord(fnObj.args ?? fnObj.arguments ?? fnObj.params) : undefined,
          summary: summary || undefined,
          output: fnObj ? firstNonEmptyString(fnObj.output, fnObj.result) || undefined : undefined,
          diff: fnObj ? firstNonEmptyString(fnObj.diff) || undefined : undefined,
          reasoning: fnObj
            ? cleanHumanCommentary(firstNonEmptyString(fnObj.reasoning, fnObj.thought)) || undefined
            : undefined,
          durationMs: fnObj ? extractDurationMs(fnObj) : undefined,
          ok: okVal,
        });
      }
    });

    const rawSteps = Array.isArray(meta.steps)
      ? meta.steps
      : Array.isArray(meta.activity)
        ? meta.activity
        : Array.isArray(meta.turn_steps)
          ? meta.turn_steps
          : [];
    rawSteps.forEach((st, idx) => {
      if (typeof st === 'string') {
        const cleaned = cleanHumanCommentary(st);
        if (cleaned && !entries.some((e) => e.kind === 'step' && e.text === cleaned)) {
          entries.push({
            id: `hist_step_${msg.id || 'm'}_${idx}`,
            kind: 'step',
            text: cleaned,
            ok: true,
          });
        }
        return;
      }
      const stObj = extractRecord(st);
      if (!stObj) return;
      const stKind = firstNonEmptyString(stObj.kind, stObj.type).toLowerCase();
      if (stKind === 'guide') {
        pushGuide(stObj, entries.length + idx);
        return;
      }
      if (stKind === 'thinking' || stKind === 'thought' || stKind === 'reasoning') {
        const thought = cleanHumanCommentary(
          firstNonEmptyString(stObj.text, stObj.thought, stObj.reasoning, stObj.content)
        );
        if (thought && !entries.some((e) => e.kind === 'thinking' && e.text === thought)) {
          entries.push({
            id: `hist_think_${msg.id || 'm'}_${idx}`,
            kind: 'thinking',
            text: thought,
          });
        }
        return;
      }
      const toolName = firstNonEmptyString(stObj.tool, stObj.tool_name, stObj.function);
      if (toolName || stKind === 'tool') {
        const tName = toolName || firstNonEmptyString(stObj.name, stObj.label) || 'tool';
        const summary = firstNonEmptyString(stObj.summary, stObj.detail, stObj.message, stObj.error);
        if (!entries.some((e) => e.kind === 'tool' && e.tool === tName && (!summary || e.summary === summary))) {
          entries.push({
            id: firstNonEmptyString(stObj.id, stObj.call_id) || `hist_step_tool_${msg.id || 'm'}_${idx}`,
            kind: 'tool',
            tool: tName,
            args: extractRecord(stObj.args ?? stObj.arguments ?? stObj.params),
            summary: summary || undefined,
            output: firstNonEmptyString(stObj.output, stObj.result) || undefined,
            diff: firstNonEmptyString(stObj.diff) || undefined,
            reasoning: cleanHumanCommentary(firstNonEmptyString(stObj.reasoning, stObj.thought)) || undefined,
            durationMs: extractDurationMs(stObj),
            ok: typeof stObj.ok === 'boolean' ? stObj.ok : !stObj.error,
          });
        }
        return;
      }
      const label = cleanHumanCommentary(
        firstNonEmptyString(stObj.text, stObj.title, stObj.label, stObj.summary, stObj.message)
      );
      if (label && !entries.some((e) => e.kind === 'step' && e.text === label)) {
        entries.push({
          id: firstNonEmptyString(stObj.id, stObj.step_id) || `hist_step_${msg.id || 'm'}_${idx}`,
          kind: 'step',
          text: label,
          summary: firstNonEmptyString(stObj.summary, stObj.detail) || undefined,
          durationMs: extractDurationMs(stObj),
          ok: typeof stObj.ok === 'boolean' ? stObj.ok : !stObj.error,
          phase: firstNonEmptyString(stObj.phase) || undefined,
        });
      }
    });

    const rawThinking = cleanHumanCommentary(
      firstNonEmptyString(meta.thinking, meta.thought, meta.reasoning)
    );
    if (rawThinking && !entries.some((e) => e.kind === 'thinking' && e.text === rawThinking)) {
      entries.push({
        id: `hist_think_${msg.id || 'm'}_meta`,
        kind: 'thinking',
        text: rawThinking,
      });
    }
  }

  return entries;
}

/**
 * Merges live SSE activity captured during a turn (which includes ephemeral `opening`
 * Guide commentary + full tool timeline) with persisted history entries (`message.guide`),
 * preserving order and avoiding duplicates.
 */
export function mergeActivityEntries(
  liveEntries?: ActivityGroupEntry[],
  persistedEntries?: ActivityGroupEntry[]
): ActivityGroupEntry[] {
  const base = Array.isArray(liveEntries) ? [...liveEntries] : [];
  const extra = Array.isArray(persistedEntries) ? persistedEntries : [];
  if (extra.length === 0) return base;
  if (base.length === 0) return extra;

  const seenGuides = new Set(
    base.filter((e) => e.kind === 'guide' && e.text).map((e) => (e.text || '').trim())
  );
  const seenTools = new Set(
    base.filter((e) => e.kind === 'tool' && e.tool).map((e) => (e.tool || '').trim())
  );

  for (const item of extra) {
    if (item.kind === 'guide') {
      const text = (item.text || '').trim();
      if (!text || seenGuides.has(text)) continue;
      seenGuides.add(text);
      base.push(item);
    } else if (item.kind === 'tool') {
      const tool = (item.tool || '').trim();
      if (!tool || seenTools.has(tool)) continue;
      seenTools.add(tool);
      base.push(item);
    } else {
      base.push(item);
    }
  }
  return base;
}
