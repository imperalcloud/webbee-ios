import type { ConversationSummary, RoomGroup } from '../types';

export type CanonicalChannelKind =
  | 'agents'
  | 'desktop'
  | 'terminal'
  | 'panel'
  | 'telegram'
  | 'ios'
  | 'mobile'
  | 'automation'
  | 'room'
  | 'general';

export interface ClassifiedChannel {
  id: string;
  nameEn: string;
  nameRu: string;
  kind: CanonicalChannelKind;
  order: number;
}

const CHANNEL_ORDER: Record<CanonicalChannelKind, number> = {
  agents: 0,
  desktop: 1,
  terminal: 2,
  panel: 3,
  telegram: 4,
  ios: 5,
  mobile: 6,
  automation: 7,
  room: 8,
  general: 9,
};

function strVal(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Normalizes a raw conversation object (which may carry `surface: null` alongside
 * `primary_surface`, `kind`, `room_id`, `group_id`, etc.) into a clean canonical
 * channel classification.
 */
export function classifyConversationChannel(conv: Partial<ConversationSummary> & Record<string, unknown>): ClassifiedChannel {
  const roomId = strVal(conv.room_id) || strVal(conv.group_id) || strVal(conv.channel_id);
  const roomName = strVal(conv.room_name) || strVal(conv.group_name) || strVal(conv.channel);

  if (roomId && !roomId.startsWith('room_')) {
    const label = roomName || `Room ${roomId.slice(0, 8)}`;
    return {
      id: roomId,
      nameEn: label,
      nameRu: label,
      kind: 'room',
      order: CHANNEL_ORDER.room,
    };
  }

  if (
    roomName &&
    !['general', 'desktop', 'terminal', 'web panel', 'panel', 'telegram', 'mobile', 'automations', 'coding & terminal'].includes(
      roomName.toLowerCase()
    )
  ) {
    return {
      id: roomId || `room_${roomName.toLowerCase().replace(/\s+/g, '_')}`,
      nameEn: roomName,
      nameRu: roomName,
      kind: 'room',
      order: CHANNEL_ORDER.room,
    };
  }

  const surface = (strVal(conv.surface) || strVal(conv.primary_surface) || strVal(conv.source)).toLowerCase();
  const kind = (strVal(conv.kind) || strVal(conv.type)).toLowerCase();

  // An agent's own thread (an MCP session's conversation is "mcp-<user>-<tail>"):
  // its own canonical group matching Desktop 1:1, never mixed into General or Terminal.
  if (
    strVal(conv.id).startsWith('mcp-') ||
    ['mcp', 'agent', 'external-agent'].includes(surface) ||
    kind === 'mcp'
  ) {
    return {
      id: 'room_agents',
      nameEn: 'Agents',
      nameRu: 'Агенты',
      kind: 'agents',
      order: CHANNEL_ORDER.agents,
    };
  }

  if (kind === 'automation' || ['background', 'automation', 'cron', 'scheduler'].includes(surface)) {
    return {
      id: 'room_automations',
      nameEn: 'Automations',
      nameRu: 'Автоматизации',
      kind: 'automation',
      order: CHANNEL_ORDER.automation,
    };
  }

  if (['terminal', 'cli', 'code', 'webbee-code', 'webbee_code'].includes(surface)) {
    return {
      id: 'room_terminal',
      nameEn: 'Terminal',
      nameRu: 'Терминал',
      kind: 'terminal',
      order: CHANNEL_ORDER.terminal,
    };
  }

  if (['desktop', 'webbee-desktop', 'webbee_desktop', 'macos', 'windows', 'linux'].includes(surface)) {
    return {
      id: 'room_desktop',
      nameEn: 'Desktop',
      nameRu: 'Десктоп',
      kind: 'desktop',
      order: CHANNEL_ORDER.desktop,
    };
  }

  if (['web-panel', 'web_panel', 'panel', 'web'].includes(surface)) {
    return {
      id: 'room_panel',
      nameEn: 'Web Panel',
      nameRu: 'Веб-панель',
      kind: 'panel',
      order: CHANNEL_ORDER.panel,
    };
  }

  if (['telegram', 'tg', 'telegram-bot'].includes(surface)) {
    return {
      id: 'room_telegram',
      nameEn: 'Telegram',
      nameRu: 'Telegram',
      kind: 'telegram',
      order: CHANNEL_ORDER.telegram,
    };
  }

  if (
    surface === 'ios' ||
    surface === 'ios-phone' ||
    surface === 'ios-pad' ||
    surface === 'ios-watch' ||
    surface === 'watch' ||
    surface === 'watchos' ||
    surface === 'apple-watch'
  ) {
    return {
      id: 'channel:ios',
      nameEn: 'iOS',
      nameRu: 'iOS',
      kind: 'ios',
      order: CHANNEL_ORDER.ios,
    };
  }
  if (
    surface === 'android' ||
    surface === 'android-phone' ||
    surface === 'mobile'
  ) {
    return {
      id: 'channel:mobile',
      nameEn: 'Android',
      nameRu: 'Android',
      kind: 'mobile',
      order: CHANNEL_ORDER.mobile,
    };
  }

  return {
    id: 'room_general',
    nameEn: 'General',
    nameRu: 'Общие',
    kind: 'general',
    order: CHANNEL_ORDER.general,
  };
}

/**
 * Resolves a human-friendly localized surface label for a conversation row.
 */
export function formatSurfaceLabel(
  conv: Partial<ConversationSummary> & Record<string, unknown>,
  isRu: boolean
): string {
  const ch = classifyConversationChannel(conv);
  return isRu ? ch.nameRu : ch.nameEn;
}

/**
 * Groups conversations into clean, consistently ordered Channel groups, preserving
 * custom rooms and separating Desktop, Terminal, Web Panel, Telegram, Mobile,
 * Automations, and General accurately even when backend payloads omit `surface`
 * in favor of `primary_surface` or `kind`.
 */
export function buildChannelGroups(
  conversations: ConversationSummary[],
  backendRooms: RoomGroup[] = [],
  isRu = false
): RoomGroup[] {
  const buckets = new Map<string, { order: number; group: RoomGroup }>();

  // Preserve custom rooms from backend even if empty
  for (const room of backendRooms) {
    if (!room?.id) continue;
    const isSynthetic =
      room.id.startsWith('room_') ||
      ['general', 'desktop', 'terminal', 'panel', 'telegram', 'mobile', 'automation', 'coding & terminal'].includes(
        (room.name || '').trim().toLowerCase()
      );
    if (!isSynthetic) {
      buckets.set(room.id, {
        order: CHANNEL_ORDER.room,
        group: {
          id: room.id,
          name: room.name || room.id,
          kind: 'room',
          conversation_count: 0,
          conversations: [],
        },
      });
    }
  }

  for (const conv of conversations) {
    const ch = classifyConversationChannel(conv as Partial<ConversationSummary> & Record<string, unknown>);
    const existing = buckets.get(ch.id);
    if (existing) {
      existing.group.conversations.push(conv);
      existing.group.conversation_count = existing.group.conversations.length;
    } else {
      buckets.set(ch.id, {
        order: ch.order,
        group: {
          id: ch.id,
          name: isRu ? ch.nameRu : ch.nameEn,
          kind: ch.kind,
          conversation_count: 1,
          conversations: [conv],
        },
      });
    }
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.order - b.order || a.group.name.localeCompare(b.group.name))
    .map((entry) => entry.group);
}

/**
 * Formats a raw Imperal gateway surface string into a crisp, human-readable badge label.
 * Always displays iOS devices specifically as "iOS" (or "Apple Watch" for watchOS),
 * never as a generic "mobile" or "phone".
 */
export function formatSurfaceBadge(surface: string | null | undefined, isRu = false): string {
  const s = (surface || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'ios' || s === 'ios-phone' || s === 'ios-pad' || s === 'iphone' || s === 'ipad') {
    return 'iOS';
  }
  if (s === 'watch' || s === 'ios-watch' || s === 'watchos' || s === 'apple-watch') {
    return 'Apple Watch';
  }
  if (s === 'android' || s === 'android-phone') {
    return 'Android';
  }
  if (s === 'mobile') {
    return isRu ? 'Мобильное' : 'Mobile';
  }
  if (s === 'web-panel' || s === 'web_panel' || s === 'panel' || s === 'web') {
    return isRu ? 'Панель' : 'Panel';
  }
  if (s === 'desktop' || s === 'webbee-desktop' || s === 'webbee_desktop' || s === 'macos' || s === 'windows' || s === 'linux') {
    return isRu ? 'Десктоп' : 'Desktop';
  }
  if (s === 'telegram' || s === 'tg' || s === 'telegram-bot') {
    return 'Telegram';
  }
  if (s === 'mcp') {
    return 'MCP';
  }
  if (s === 'agent' || s === 'external-agent') {
    return isRu ? 'Агент' : 'Agent';
  }
  if (s === 'terminal' || s === 'cli' || s === 'code' || s === 'webbee-code' || s === 'webbee_code') {
    return isRu ? 'Терминал' : 'Terminal';
  }
  if (s === 'automation' || s === 'background' || s === 'cron' || s === 'scheduler') {
    return isRu ? 'Автоматизация' : 'Automation';
  }
  return surface ? surface.trim() : '';
}
