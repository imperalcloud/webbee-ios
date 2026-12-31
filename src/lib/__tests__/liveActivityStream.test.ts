import { beforeEach, describe, expect, it } from 'vitest';
import type { ConfirmationGate } from '@imperal/ui-kit/work';
import type { LiveAgentSession } from '../../features/verification/verificationApi';
import {
  buildDynamicIslandPayload,
  buildLiveActivityFeed,
  finishWebbeeLiveTurn,
  getLiveActivityStoreSnapshot,
  ingestAgentLiveEvent,
  ingestWebbeeTurnEvent,
  resetLiveActivityStore,
  setFocusedLiveActivityId,
  startWebbeeLiveTurn,
  updateWebbeeLivePhase,
} from '../liveActivityStream';

function makeAgent(overrides: Partial<LiveAgentSession> = {}): LiveAgentSession {
  return {
    id: 'agent-1',
    name: 'Claude Code',
    title: 'Fix gateway auth',
    state: 'work',
    surface: 'desktop',
    ...overrides,
  };
}

function makeGate(overrides: Partial<ConfirmationGate> = {}): ConfirmationGate {
  return {
    confirmation_id: 'conf-1',
    action: 'Deploy gateway release',
    summary: 'Approve production deploy on auth-gw',
    risk_level: 'high',
    status: 'pending',
    ...overrides,
  } as ConfirmationGate;
}

describe('liveActivityStream', () => {
  beforeEach(() => {
    resetLiveActivityStore();
  });

  it('tracks real-time Webbee thinking, Guide commentary, tool steps and progress bar', () => {
    startWebbeeLiveTurn({
      conversationId: 'conv-42',
      task: 'Обновить Dynamic Island и Hub',
      isRu: true,
    });

    ingestWebbeeTurnEvent(
      'thought',
      { text: 'Проверяю текущие события ActivityKit и карточки на главной' },
      { conversationId: 'conv-42', isRu: true }
    );
    ingestWebbeeTurnEvent(
      'guide_comment',
      { text: 'Убедись, что прогресс-бар и Гид синхронизированы между Island и Hub' },
      { conversationId: 'conv-42', isRu: true }
    );
    ingestWebbeeTurnEvent(
      'tool_start',
      { tool: 'read_file', target: 'WebbeeLiveActivityWidget.swift' },
      { conversationId: 'conv-42', isRu: true }
    );
    ingestWebbeeTurnEvent(
      'tool_done',
      { tool: 'read_file', target: 'WebbeeLiveActivityWidget.swift', ok: true },
      { conversationId: 'conv-42', isRu: true }
    );

    const feed = buildLiveActivityFeed({
      snapshot: getLiveActivityStoreSnapshot(),
      agents: [],
      isRu: true,
    });

    expect(feed.hasLiveActivity).toBe(true);
    expect(feed.items).toHaveLength(1);
    const wb = feed.items[0];
    expect(wb.kind).toBe('webbee');
    expect(wb.task).toContain('Обновить Dynamic Island');
    expect(wb.thinkingLine).toContain('ActivityKit');
    expect(wb.guideLine).toContain('прогресс-бар');
    expect(wb.progress).toBeGreaterThan(0.2);
    expect(wb.beats.length).toBeGreaterThanOrEqual(4);

    const island = buildDynamicIslandPayload(feed, { isRu: true });
    expect(island.active).toBe(true);
    expect(island.taskTitle).toContain('Обновить Dynamic Island');
    expect(island.guideLine).toContain('прогресс-бар');
    expect(island.thinkingLine).toContain('ActivityKit');
    expect(island.progress).toBeGreaterThan(0.2);
    expect(island.agentSlots).toHaveLength(1);
    expect(island.recentBeats.length).toBeGreaterThanOrEqual(4);
    expect(island.agentSlots[0].recentBeats.length).toBeGreaterThanOrEqual(4);

    updateWebbeeLivePhase('drafting', 'Формирую ответ', { conversationId: 'conv-42', isRu: true });
    const draftingFeed = buildLiveActivityFeed({
      snapshot: getLiveActivityStoreSnapshot(),
      agents: [],
      isRu: true,
    });
    expect(draftingFeed.items[0].progress).toBeGreaterThanOrEqual(0.85);

    finishWebbeeLiveTurn();
    const afterFinish = buildLiveActivityFeed({
      snapshot: getLiveActivityStoreSnapshot(),
      agents: [],
      isRu: true,
    });
    expect(afterFinish.hasLiveActivity).toBe(false);
  });

  it('merges multiple agents, alerts and supports interactive focus switching between Island and Hub', () => {
    startWebbeeLiveTurn({
      conversationId: 'conv-1',
      task: 'Аудит иконок и оповещений',
      isRu: true,
    });
    ingestAgentLiveEvent(
      'agent-1',
      'tool_start',
      { tool: 'bash', target: 'cargo test', task: 'Сборка Rust ядра' },
      { isRu: true }
    );
    ingestAgentLiveEvent(
      'agent-2',
      'thought',
      { text: 'Жду подтверждения на миграцию БД' },
      { isRu: true }
    );

    const agents: LiveAgentSession[] = [
      makeAgent({ id: 'agent-1', name: 'Rust Builder', state: 'work' }),
      makeAgent({ id: 'agent-2', name: 'DB Migrator', state: 'wait', question: 'Confirm ALTER TABLE' }),
    ];
    const confirmations: ConfirmationGate[] = [makeGate()];

    const feed = buildLiveActivityFeed({
      snapshot: getLiveActivityStoreSnapshot(),
      agents,
      confirmations,
      isRu: true,
    });

    expect(feed.items).toHaveLength(3);
    expect(feed.focusedItem?.id).toBe('agent-2');
    expect(feed.alerts.some((a) => a.kind === 'approval')).toBe(true);
    expect(feed.alerts.some((a) => a.kind === 'agent_wait')).toBe(true);

    const payloadDefault = buildDynamicIslandPayload(feed, { isRu: true });
    expect(payloadDefault.agentSlots).toHaveLength(3);
    expect(payloadDefault.waitingCount).toBeGreaterThanOrEqual(2);
    expect(payloadDefault.alertText).toContain('Deploy gateway release');
    expect(payloadDefault.focusedAgentId).toBe('agent-2');

    setFocusedLiveActivityId('agent-1');
    const switchedFeed = buildLiveActivityFeed({
      snapshot: getLiveActivityStoreSnapshot(),
      agents,
      confirmations,
      isRu: true,
    });
    expect(switchedFeed.focusedItem?.id).toBe('agent-1');

    const switchedIsland = buildDynamicIslandPayload(switchedFeed, { isRu: true });
    expect(switchedIsland.focusedAgentId).toBe('agent-1');
    expect(switchedIsland.taskTitle).toContain('Rust');
    expect(switchedIsland.actionLine).toContain('cargo test');
  });
});
