import { describe, expect, it } from 'vitest';
import {
  applyParsedTurnEvent,
  cleanHumanCommentary,
  extractPersistedMessageActivity,
  formatToolDisplayName,
  formatTurnPhaseLabel,
  mergeActivityEntries,
  parseTurnStreamEvent,
  type ActivityGroupEntry,
} from '../turnActivity';

describe('turnActivity — Guide commentary & live action timeline', () => {
  it('strips internal protocol lines while keeping human commentary', () => {
    const raw = [
      'learned: Checked gateway health.',
      'expect: exit 0',
      'need: nothing',
      'risk: low',
      'Проверяю состояние серверов прямо сейчас.',
      'Секунду, сверяю логи шлюза.',
    ].join('\n');

    expect(cleanHumanCommentary(raw)).toBe(
      'Проверяю состояние серверов прямо сейчас.\nСекунду, сверяю логи шлюза.'
    );
  });

  it('parses canonical SSE guide frame { phase, text }', () => {
    const parsed = parseTurnStreamEvent('guide', {
      phase: 'opening',
      text: 'Уже смотрю твои задачи и статус кластера.',
      _seq: 1,
    });

    expect(parsed.guideText).toBe('Уже смотрю твои задачи и статус кластера.');
    expect(parsed.guidePhase).toBe('opening');
    expect(parsed.phase).toBe('opening');
  });

  it('parses tool_call and merges subsequent tool_result by call_id', () => {
    const callEvt = parseTurnStreamEvent('tool_call', {
      call_id: 'call_42',
      tool: 'conn-ssh__run_command',
      args: { command: 'uptime' },
      reasoning: 'learned: host online\nПроверяю аптайм ноды.',
    });

    const step1 = applyParsedTurnEvent([], callEvt, 1000);
    expect(step1.next).toHaveLength(1);
    expect(step1.next[0]).toMatchObject({
      id: 'call_42',
      kind: 'tool',
      tool: 'conn-ssh__run_command',
      ok: undefined,
      reasoning: 'Проверяю аптайм ноды.',
    });

    const resEvt = parseTurnStreamEvent('tool_result', {
      call_id: 'call_42',
      tool: 'conn-ssh__run_command',
      ok: true,
      summary: 'load average: 0.12',
      duration_ms: 420,
    });

    const step2 = applyParsedTurnEvent(step1.next, resEvt, 1420);
    expect(step2.next).toHaveLength(1);
    expect(step2.next[0]).toMatchObject({
      id: 'call_42',
      kind: 'tool',
      ok: true,
      summary: 'load average: 0.12',
      durationMs: 420,
    });
  });

  it('deduplicates identical Guide beats and returns newGuideText only for fresh commentary', () => {
    const first = applyParsedTurnEvent(
      [],
      parseTurnStreamEvent('guide', { phase: 'opening', text: 'Проверяю статус.' }),
      1000
    );
    expect(first.newGuideText).toBe('Проверяю статус.');
    expect(first.next).toHaveLength(1);

    const dup = applyParsedTurnEvent(
      first.next,
      parseTurnStreamEvent('guide', { phase: 'opening', text: 'Проверяю статус.' }),
      1200
    );
    expect(dup.newGuideText).toBeUndefined();
    expect(dup.next).toHaveLength(1);

    const second = applyParsedTurnEvent(
      dup.next,
      parseTurnStreamEvent('guide', { phase: 'beat', text: 'Нашла логи, проверяю детали.' }),
      1500
    );
    expect(second.newGuideText).toBe('Нашла логи, проверяю детали.');
    expect(second.next).toHaveLength(2);
  });

  it('parses step_started -> step_finished lifecycle and formats RU/EN phase & tool labels', () => {
    let entries: ActivityGroupEntry[] = [];
    const s1 = applyParsedTurnEvent(
      entries,
      parseTurnStreamEvent('step_started', { step_id: 'st_1', title: 'Читаю конфиг шлюза' }),
      100
    );
    entries = s1.next;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: 'st_1', kind: 'step', text: 'Читаю конфиг шлюза', ok: undefined });

    const s2 = applyParsedTurnEvent(
      entries,
      parseTurnStreamEvent('step_finished', { step_id: 'st_1', ok: true, duration_ms: 215 }),
      315
    );
    expect(s2.next).toHaveLength(1);
    expect(s2.next[0]).toMatchObject({ id: 'st_1', ok: true, durationMs: 215 });

    expect(formatTurnPhaseLabel('guide', true)).toBe('Гид оценивает задачу…');
    expect(formatTurnPhaseLabel('opening', true)).toBe('Гид включился…');
    expect(formatTurnPhaseLabel('beat', false)).toBe('Guide update…');
    expect(formatTurnPhaseLabel('ack_steer', true)).toBe('Гид учёл уточнение…');
    expect(formatTurnPhaseLabel('tools', false)).toBe('Running action…');
    expect(formatToolDisplayName('conn-ssh__run_command', true)).toBe('Команда на сервере');
    expect(formatToolDisplayName('web_search', false)).toBe('Web search');
  });

  it('extracts persisted message.guide and merges with live opening without duplicates', () => {
    const persisted = extractPersistedMessageActivity({
      id: 'msg_99',
      guide: [
        'Проверяю состояние кластера и журналы.',
        'Нашла причину — формирую отчёт.',
        'Проверяю состояние кластера и журналы.',
      ],
      metadata: {
        _functions_called: ['conn-ssh__run_command', { name: 'web_search' }],
      },
    });

    expect(persisted).toHaveLength(4);
    expect(persisted.filter((e) => e.kind === 'guide').map((e) => e.text)).toEqual([
      'Проверяю состояние кластера и журналы.',
      'Нашла причину — формирую отчёт.',
    ]);
    expect(persisted.filter((e) => e.kind === 'tool').map((e) => e.tool)).toEqual([
      'conn-ssh__run_command',
      'web_search',
    ]);

    const liveEntries: ActivityGroupEntry[] = [
      { id: 'g_open', kind: 'guide', text: 'Уже смотрю твой кластер.', phase: 'opening' },
      { id: 'g_beat1', kind: 'guide', text: 'Проверяю состояние кластера и журналы.', phase: 'beat' },
      { id: 't1', kind: 'tool', tool: 'conn-ssh__run_command', ok: true },
    ];

    const merged = mergeActivityEntries(liveEntries, persisted);
    expect(merged.filter((e) => e.kind === 'guide').map((e) => e.text)).toEqual([
      'Уже смотрю твой кластер.',
      'Проверяю состояние кластера и журналы.',
      'Нашла причину — формирую отчёт.',
    ]);
    expect(merged.filter((e) => e.kind === 'tool').map((e) => e.tool)).toEqual([
      'conn-ssh__run_command',
      'web_search',
    ]);
  });
});
