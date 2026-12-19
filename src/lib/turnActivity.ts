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

  // 2. Thinking / reasoning frames (`event: thinking`)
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

  // 5. Tool call / result frames (`event: tool_call`, `event: tool_result`, or `status` with `tool`)
  const toolName = firstNonEmptyString(
    data.tool,
    data.tool_name,
    data.function,
    data.name,
    ev === 'tool_call' || ev === 'tool_result' ? data.action : ''
  );
  if (
    toolName &&
    (ev === 'tool_call' ||
      ev === 'tool_result' ||
      ev === 'tool' ||
      ev === 'action' ||
      ev === 'status')
  ) {
    const ok =
      typeof data.ok === 'boolean'
        ? data.ok
        : ev === 'tool_result'
          ? !data.error
          : undefined;
    const rawReasoning = firstNonEmptyString(data.reasoning, data.thought);
    const reasoning = rawReasoning ? cleanHumanCommentary(rawReasoning) : undefined;
    const summary = firstNonEmptyString(data.summary, data.detail, data.message, data.error);
    const output = firstNonEmptyString(data.output, data.result, data.stdout);
    const diff = firstNonEmptyString(data.diff);
    const args = extractRecord(data.args ?? data.arguments ?? data.params ?? data.input);
    const callId = firstNonEmptyString(data.call_id, data.tool_call_id, data.id);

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
          (e.tool === tu.tool && e.ok === undefined && tu.ok !== undefined))
    );
    if (matchIdx >= 0) {
      const prev = next[matchIdx];
      next = [...next];
      next[matchIdx] = {
        ...prev,
        args: tu.args ?? prev.args,
        ok: tu.ok ?? prev.ok,
        summary: tu.summary ?? prev.summary,
        output: tu.output ?? prev.output,
        diff: tu.diff ?? prev.diff,
        reasoning: tu.reasoning ?? prev.reasoning,
        durationMs: tu.durationMs ?? prev.durationMs,
      };
    } else {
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
      return isRu ? 'Гид оценивает задачу…' : 'Guide is reviewing…';
    case 'opening':
      return isRu ? 'Гид включился…' : 'Guide stepped in…';
    case 'beat':
      return isRu ? 'Гид комментирует ход…' : 'Guide update…';
    case 'ack_steer':
      return isRu ? 'Гид учёл уточнение…' : 'Guide noted update…';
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
        : [];
    fnList.forEach((fn, idx) => {
      const name =
        typeof fn === 'string'
          ? fn.trim()
          : fn && typeof fn === 'object'
            ? firstNonEmptyString(
                (fn as Record<string, unknown>).name,
                (fn as Record<string, unknown>).tool
              )
            : '';
      if (!name) return;
      if (!entries.some((e) => e.kind === 'tool' && e.tool === name)) {
        entries.push({
          id: `hist_tool_${msg.id || 'm'}_${idx}`,
          kind: 'tool',
          tool: name,
          ok: true,
        });
      }
    });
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
