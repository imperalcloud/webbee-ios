import { invokeCommand, isTauriEnvironment } from './bridge';
import type { ConversationMessage } from '../types';

export type ShareFormat = 'markdown' | 'plain' | 'last_reply';

export interface ShareResult {
  method: 'native' | 'web-share' | 'clipboard' | 'none';
  ok: boolean;
}

function stripMarkdownLight(raw: string): string {
  return raw
    .replace(/```[\w-]*\n?/g, '')
    .replace(/```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Formats an entire conversation thread as clean, readable Markdown suitable for
 * sharing via the native iOS Share Sheet, AirDrop, Notes, Mail, or clipboard.
 */
export function formatConversationForShare(params: {
  title?: string | null;
  messages: ConversationMessage[];
  isRu?: boolean;
}): string {
  const isRu = Boolean(params.isRu);
  const heading = (params.title || '').trim() || (isRu ? 'Чат с Webbee' : 'Webbee Chat');
  const lines: string[] = [`# ${heading}`, ''];

  const nonEmpty = params.messages.filter(
    (m) => (m.content || '').trim().length > 0 || (Array.isArray(m.guide) && m.guide.length > 0)
  );

  for (const msg of nonEmpty) {
    const speaker = msg.role === 'user' ? (isRu ? 'Вы' : 'You') : 'Webbee';
    lines.push(`### ${speaker}`);
    if (Array.isArray(msg.guide) && msg.guide.length > 0) {
      for (const g of msg.guide) {
        const clean = String(g || '').trim();
        if (clean) {
          lines.push(`> ✧ ${clean}`);
        }
      }
      lines.push('');
    }
    const body = (msg.content || '').trim();
    if (body) {
      lines.push(body);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

/**
 * Formats a conversation thread as clean plain text (ideal for Telegram / WhatsApp / SMS)
 * or extracts only the latest Webbee assistant reply.
 */
export function formatConversationWithMode(params: {
  title?: string | null;
  messages: ConversationMessage[];
  format: ShareFormat;
  isRu?: boolean;
}): string {
  const isRu = Boolean(params.isRu);
  const heading = (params.title || '').trim() || (isRu ? 'Чат с Webbee' : 'Webbee Chat');

  if (params.format === 'markdown') {
    return formatConversationForShare(params);
  }

  const nonEmpty = params.messages.filter(
    (m) => (m.content || '').trim().length > 0 || (Array.isArray(m.guide) && m.guide.length > 0)
  );

  if (params.format === 'last_reply') {
    const lastAssistant = [...nonEmpty].reverse().find((m) => m.role !== 'user' && (m.content || '').trim());
    if (!lastAssistant) {
      return heading;
    }
    return (lastAssistant.content || '').trim();
  }

  const lines: string[] = [heading, ''];
  for (const msg of nonEmpty) {
    const speaker = msg.role === 'user' ? (isRu ? 'Вы' : 'You') : 'Webbee';
    const body = stripMarkdownLight(msg.content || '');
    if (body) {
      lines.push(`${speaker}:`);
      lines.push(body);
      lines.push('');
    }
  }
  return lines.join('\n').trim();
}

/**
 * Shares text or Markdown using the best available mechanism:
 * 1. Native iOS UIActivityViewController (`share_content` Tauri command)
 * 2. Web Share API (`navigator.share`) when available
 * 3. Clipboard copy fallback (`navigator.clipboard.writeText`)
 */
export async function shareTextContent(params: {
  title?: string;
  text: string;
}): Promise<ShareResult> {
  const text = (params.text || '').trim();
  const title = (params.title || 'Webbee').trim();
  if (!text) return { method: 'none', ok: false };

  if (isTauriEnvironment()) {
    try {
      const ok = await invokeCommand<boolean>('share_content', { title, text });
      if (ok) {
        return { method: 'native', ok: true };
      }
    } catch {
      // fall through to Web Share / clipboard
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return { method: 'web-share', ok: true };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { method: 'web-share', ok: false };
      }
      // fall through to clipboard
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return { method: 'clipboard', ok: true };
    } catch {
      return { method: 'none', ok: false };
    }
  }

  return { method: 'none', ok: false };
}
