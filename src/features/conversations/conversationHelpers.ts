import type { FileAttachmentStatus } from '@imperal/ui-kit/work';
import { classifyConversationChannel } from '../../lib/channelGroups';
import type {
  ChatAttachmentRef,
  ConversationMessage,
  ConversationSummary,
} from '../../types';

export interface TurnActionItem {
  id: string;
  tool: string;
  ok?: boolean;
  summary?: string;
}

export interface SseStreamEventPayload {
  assistant_message_id?: string;
  id?: string;
  event?: string;
  data?: Record<string, unknown>;
}

export interface PendingUploadFileParam {
  client_id: string;
  name: string;
  size: number;
  mime_type?: string;
  data_base64: string;
}

export interface UploadedAttachmentEntry extends ChatAttachmentRef {
  client_id: string;
  status: FileAttachmentStatus;
  progress?: number;
  previewUrl?: string;
  error?: string;
  file?: File;
  dataBase64?: string;
  localPath?: string;
}

export type UploadStatusMap = Record<
  string,
  { status: 'uploading' | 'ready' | 'error'; error?: string }
>;

export interface NextStepChip {
  n: number | null;
  label: string;
  send: string;
}

export function getChannelLabel(
  conv: Partial<ConversationSummary> & Record<string, unknown>,
  isRu: boolean
): string {
  const ch = classifyConversationChannel(conv);
  return isRu ? ch.nameRu : ch.nameEn;
}

export function getBubbleRadius(
  role: string,
  pos: 'first' | 'middle' | 'last' | 'single'
): string {
  if (pos === 'single') {
    return role === 'user' ? 'rounded-2xl rounded-br-sm' : 'rounded-2xl rounded-bl-sm';
  }
  if (role === 'user') {
    switch (pos) {
      case 'first':
        return 'rounded-2xl rounded-br-sm';
      case 'middle':
        return 'rounded-2xl rounded-r-sm';
      case 'last':
        return 'rounded-2xl rounded-tr-sm';
    }
  } else {
    switch (pos) {
      case 'first':
        return 'rounded-2xl rounded-bl-sm';
      case 'middle':
        return 'rounded-2xl rounded-l-sm';
      case 'last':
        return 'rounded-2xl rounded-tl-sm';
    }
  }
  return 'rounded-2xl';
}

export function getGroupPosition(
  list: ConversationMessage[],
  index: number
): 'first' | 'middle' | 'last' | 'single' {
  const cur = list[index];
  const prev = index > 0 ? list[index - 1] : null;
  const next = index < list.length - 1 ? list[index + 1] : null;
  const samePrev = prev && prev.role === cur.role;
  const sameNext = next && next.role === cur.role;
  if (!samePrev && !sameNext) return 'single';
  if (!samePrev && sameNext) return 'first';
  if (samePrev && sameNext) return 'middle';
  return 'last';
}

export function normalizeStructuredChips(raw: unknown): NextStepChip[] {
  if (!Array.isArray(raw)) return [];
  const chips: NextStepChip[] = [];
  for (const item of raw) {
    if (chips.length >= 4) break;
    if (typeof item === 'string') {
      const label = item.trim();
      if (label) {
        chips.push({ n: null, label: label.slice(0, 64), send: label });
      }
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const rawLabel =
        (typeof obj.label === 'string' && obj.label.trim()) ||
        (typeof obj.title === 'string' && obj.title.trim()) ||
        (typeof obj.text === 'string' && obj.text.trim()) ||
        (typeof obj.send === 'string' && obj.send.trim()) ||
        '';
      if (!rawLabel) continue;
      const rawSend =
        (typeof obj.send === 'string' && obj.send.trim()) ||
        (typeof obj.text === 'string' && obj.text.trim()) ||
        rawLabel;
      const nVal = typeof obj.n === 'number' && Number.isFinite(obj.n) ? obj.n : null;
      chips.push({ n: nVal, label: rawLabel.slice(0, 64), send: rawSend });
    }
  }
  return chips;
}

export function getMessageChips(
  msg?: ConversationMessage | null,
  fallbackChips?: NextStepChip[]
): NextStepChip[] {
  if (!msg) return [];
  const meta = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : null;
  const candidates: unknown[] = [
    msg.next_steps,
    msg.suggestions,
    meta?.next_steps,
    meta?.suggestions,
    meta?.chips,
  ];
  for (const candidate of candidates) {
    const parsed = normalizeStructuredChips(candidate);
    if (parsed.length > 0) return parsed;
  }
  return fallbackChips && fallbackChips.length > 0 ? fallbackChips : [];
}

export function resolveMessageAuthorLabel(msg: ConversationMessage): string | undefined {
  const meta = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : null;
  if (!meta) return undefined;
  for (const key of [
    'author_label',
    'sender_label',
    'user_label',
    'author_name',
    'sender_name',
    'author',
  ]) {
    const val = meta[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

export function buildPreviewConversations(isRu: boolean): ConversationSummary[] {
  const now = Date.now();
  return [
    {
      id: 'preview_desktop_1',
      title: isRu ? 'Архитектура Webbee Desktop' : 'Webbee Desktop Architecture',
      room_id: '',
      room_name: '',
      surface: 'desktop',
      updated_at: new Date(now - 2 * 60_000).toISOString(),
      message_count: 14,
      last_message_preview: isRu
        ? 'Обновили Conversations и START-меню'
        : 'Unified Conversations & START launcher',
    },
    {
      id: 'preview_terminal_1',
      title: 'imperal-gateway deploy',
      room_id: '',
      room_name: '',
      surface: 'terminal',
      updated_at: new Date(now - 18 * 60_000).toISOString(),
      message_count: 8,
    },
    {
      id: 'preview_panel_1',
      title: isRu ? 'Аналитика биллинга' : 'Billing Analytics',
      room_id: '',
      room_name: '',
      surface: 'web-panel',
      updated_at: new Date(now - 45 * 60_000).toISOString(),
      message_count: 6,
    },
    {
      id: 'preview_tg_1',
      title: isRu ? 'Быстрый статус из Telegram' : 'Quick Telegram Status',
      room_id: '',
      room_name: '',
      surface: 'telegram',
      updated_at: new Date(now - 90 * 60_000).toISOString(),
      message_count: 4,
    },
    {
      id: 'preview_ios_1',
      title: isRu ? 'Голосовая заметка с iPhone' : 'iPhone Voice Note',
      room_id: '',
      room_name: '',
      surface: 'ios',
      updated_at: new Date(now - 140 * 60_000).toISOString(),
      message_count: 3,
    },
    {
      id: 'preview_auto_1',
      title: isRu ? 'Ночной аудит серверов' : 'Nightly Server Audit',
      room_id: '',
      room_name: '',
      surface: 'background',
      updated_at: new Date(now - 300 * 60_000).toISOString(),
      message_count: 2,
      status: 'automation',
    },
  ];
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read audio blob'));
    reader.readAsDataURL(blob);
  });
}
