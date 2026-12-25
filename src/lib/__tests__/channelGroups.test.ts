import { describe, expect, it } from 'vitest';
import {
  buildChannelGroups,
  classifyConversationChannel,
  formatSurfaceBadge,
  formatSurfaceLabel,
} from '../channelGroups';
import type { ConversationSummary } from '../../types';

describe('channelGroups canonical surface classification', () => {
  it('separates MCP and agent threads into room_agents (parity with Desktop)', () => {
    expect(classifyConversationChannel({ id: 'mcp-u1-abc', surface: 'terminal' })).toMatchObject({
      id: 'room_agents',
      kind: 'agents',
      nameEn: 'Agents',
      nameRu: 'Агенты',
    });
    expect(classifyConversationChannel({ id: 'conv_1', surface: 'mcp' })).toMatchObject({
      id: 'room_agents',
      kind: 'agents',
    });
    expect(classifyConversationChannel({ id: 'conv_2', primary_surface: 'external-agent' })).toMatchObject({
      id: 'room_agents',
      kind: 'agents',
    });
    expect(classifyConversationChannel({ id: 'conv_3', kind: 'mcp' })).toMatchObject({
      id: 'room_agents',
      kind: 'agents',
    });
  });

  it('classifies iOS and Apple Watch surfaces under channel:ios, separate from Android', () => {
    for (const s of ['ios', 'ios-phone', 'ios-pad', 'watch', 'ios-watch', 'watchos', 'apple-watch']) {
      expect(classifyConversationChannel({ id: `c_${s}`, surface: s })).toMatchObject({
        id: 'channel:ios',
        kind: 'ios',
        nameEn: 'iOS',
      });
    }
    for (const s of ['android', 'android-phone', 'mobile']) {
      expect(classifyConversationChannel({ id: `c_${s}`, surface: s })).toMatchObject({
        id: 'channel:mobile',
        kind: 'mobile',
        nameEn: 'Android',
      });
    }
  });

  it('classifies desktop, terminal, panel, telegram, automation, and fallback surfaces', () => {
    expect(classifyConversationChannel({ id: 'c_d', primary_surface: 'desktop' }).kind).toBe('desktop');
    expect(classifyConversationChannel({ id: 'c_t', primary_surface: 'terminal' }).kind).toBe('terminal');
    expect(classifyConversationChannel({ id: 'c_p', primary_surface: 'web-panel' }).kind).toBe('panel');
    expect(classifyConversationChannel({ id: 'c_tg', surface: 'telegram' }).kind).toBe('telegram');
    expect(classifyConversationChannel({ id: 'c_a', surface: 'automation' }).kind).toBe('automation');
    expect(classifyConversationChannel({ id: 'c_g' }).kind).toBe('general');
  });

  it('formats canonical surface badges cleanly without confusing watch/mcp/panel', () => {
    expect(formatSurfaceBadge('ios')).toBe('iOS');
    expect(formatSurfaceBadge('ios-phone')).toBe('iOS');
    expect(formatSurfaceBadge('watch')).toBe('Apple Watch');
    expect(formatSurfaceBadge('watchos')).toBe('Apple Watch');
    expect(formatSurfaceBadge('android-phone')).toBe('Android');
    expect(formatSurfaceBadge('mcp')).toBe('MCP');
    expect(formatSurfaceBadge('agent', true)).toBe('Агент');
    expect(formatSurfaceBadge('agent', false)).toBe('Agent');
    expect(formatSurfaceBadge('terminal', true)).toBe('Терминал');
    expect(formatSurfaceBadge('web-panel', true)).toBe('Панель');
    expect(formatSurfaceBadge('desktop', true)).toBe('Десктоп');
    expect(formatSurfaceBadge('telegram')).toBe('Telegram');
    expect(formatSurfaceBadge('automation', true)).toBe('Автоматизация');
  });

  it('orders Agents before Desktop/Terminal/Panel/iOS/Android in buildChannelGroups', () => {
    const makeConv = (partial: Record<string, unknown>): ConversationSummary =>
      ({
        id: 'c_default',
        title: 'Chat',
        room_id: '',
        room_name: '',
        updated_at: '2026-12-25T07:00:00Z',
        message_count: 1,
        ...partial,
      }) as unknown as ConversationSummary;

    const convs: ConversationSummary[] = [
      makeConv({ id: 'c_ios', title: 'Phone', surface: 'ios' }),
      makeConv({ id: 'c_and', title: 'Pixel', surface: 'android-phone' }),
      makeConv({ id: 'mcp-u-9', title: 'Worker', surface: 'mcp' }),
      makeConv({ id: 'c_desk', title: 'Mac', primary_surface: 'desktop' }),
    ];
    const groups = buildChannelGroups(convs, [], true);
    expect(groups.map((g) => g.kind)).toEqual(['agents', 'desktop', 'ios', 'mobile']);
    expect(formatSurfaceLabel(convs[2] as unknown as Partial<ConversationSummary> & Record<string, unknown>, true)).toBe('Агенты');
  });
});
