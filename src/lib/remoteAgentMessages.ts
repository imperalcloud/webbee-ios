/**
 * Clean human-readable formatting for observed remote / CLI / cloud agent messages.
 *
 * Synced 1:1 with Webbee Desktop `src/lib/remoteAgentMessages.ts`:
 * separates raw tool-transcript markers (`[tool_use ...]`, `[tool_result]`,
 * XML `<tool_use>`/`<tool_result>`, `role: "tool"|"function"`, and raw JSON tool
 * payloads) into structured `ActivityGroupEntry` steps while keeping clean prose
 * for mobile chat bubbles.
 */

import type { ConversationMessage } from '../types';
import type { ActivityGroupEntry } from './turnActivity';

export interface CleanedRemoteMessage {
  /** Human-readable prose to show in the chat bubble (empty if purely technical). */
  cleanText: string;
  /** Extracted tool/activity steps to show in the compact TurnActivityBlock. */
  steps: ActivityGroupEntry[];
  /** True when the message only carried technical tool I/O and no prose. */
  technicalOnly: boolean;
}

const TOOL_USE_LINE_RE = /^\[tool_use\s+([^\]]+)\](.*)$/i;
const TOOL_RESULT_LINE_RE = /^\[tool_result(?:\s+[^\]]*)?\](.*)$/i;
const TOOL_RESULT_XML_RE = /<tool_(?:use|call|result)[^>]*>[\s\S]*?<\/tool_(?:use|call|result)>/gi;

function summarizeJsonPayload(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const name =
          (typeof parsed.tool === 'string' && parsed.tool) ||
          (typeof parsed.name === 'string' && parsed.name) ||
          (typeof parsed.function === 'string' && parsed.function) ||
          '';
        const target =
          (typeof parsed.path === 'string' && parsed.path) ||
          (typeof parsed.command === 'string' && parsed.command.slice(0, 60)) ||
          (typeof parsed.query === 'string' && parsed.query.slice(0, 60)) ||
          (typeof parsed.url === 'string' && parsed.url.slice(0, 60)) ||
          (typeof parsed.error === 'string' && parsed.error.slice(0, 80)) ||
          (typeof parsed.message === 'string' && parsed.message.slice(0, 80)) ||
          '';
        if (name && target) return `${name}: ${target}`;
        if (name) return name;
        if (target) return target;
        const keys = Object.keys(parsed).slice(0, 4);
        if (keys.length > 0) return keys.join(', ');
      }
    } catch {
      // fall through
    }
  }
  const oneLine = trimmed.replace(/\s+/g, ' ');
  return oneLine.length > 96 ? `${oneLine.slice(0, 93)}...` : oneLine;
}

function isPureTechnicalRole(role: string): boolean {
  const r = role.trim().toLowerCase();
  return r === 'tool' || r === 'function' || r === 'tool_result' || r === 'tool_call';
}

function looksLikeRawJsonBlob(text: string): boolean {
  const t = text.trim();
  if (t.length < 2) return false;
  if (!((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')))) {
    return false;
  }
  try {
    const parsed = JSON.parse(t);
    if (Array.isArray(parsed)) return true;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      return (
        'tool' in obj ||
        'tool_call' in obj ||
        'tool_calls' in obj ||
        'function' in obj ||
        'exit_code' in obj ||
        'stdout' in obj ||
        'stderr' in obj ||
        'ok' in obj ||
        'status' in obj ||
        'result' in obj ||
        'path' in obj ||
        'command' in obj
      );
    }
  } catch {
    return false;
  }
  return false;
}

export interface CoalescedFeedMessage {
  /** Representative conversation message (either prose/user/agent or the last technical message in a trailing batch). */
  message: ConversationMessage;
  /** Cleaned human-readable prose text (empty for a trailing technical-only batch). */
  cleanText: string;
  /** Extracted tool/activity steps from this message AND any immediately preceding technical-only messages. */
  steps: ActivityGroupEntry[];
  /** True when the coalesced item carries only technical steps and no prose. */
  technicalOnly: boolean;
}

export function cleanRemoteAgentMessage(
  msg: ConversationMessage,
  _isObservedRemote = true
): CleanedRemoteMessage {
  const rawContent = String(msg.content || '');
  const role = String(msg.role || 'assistant');

  const hasEmbeddedToolMarkers =
    TOOL_RESULT_XML_RE.test(rawContent) ||
    /^\[tool_(?:use|result)\b/im.test(rawContent);
  TOOL_RESULT_XML_RE.lastIndex = 0;

  if (!isPureTechnicalRole(role) && !hasEmbeddedToolMarkers && !looksLikeRawJsonBlob(rawContent)) {
    return { cleanText: rawContent, steps: [], technicalOnly: false };
  }

  const steps: ActivityGroupEntry[] = [];
  const metaObj =
    msg.metadata && typeof msg.metadata === 'object' ? (msg.metadata as Record<string, unknown>) : null;
  const msgId = msg.id || 'remote_msg';

  if (isPureTechnicalRole(role)) {
    const toolName =
      (typeof metaObj?.name === 'string' && metaObj.name) ||
      (typeof metaObj?.tool === 'string' && metaObj.tool) ||
      (typeof metaObj?.tool_name === 'string' && metaObj.tool_name) ||
      'tool';
    const summary = summarizeJsonPayload(rawContent);
    const hasError =
      metaObj?.ok === false ||
      metaObj?.is_error === true ||
      /\b(error|failed|exception|exit [1-9])\b/i.test(summary);
    steps.push({
      id: `${msgId}_tool_0`,
      kind: 'tool',
      tool: toolName,
      summary: summary || toolName,
      ok: !hasError,
    });
    return { cleanText: '', steps, technicalOnly: true };
  }

  if (looksLikeRawJsonBlob(rawContent)) {
    const summary = summarizeJsonPayload(rawContent);
    steps.push({
      id: `${msgId}_json_0`,
      kind: 'tool',
      tool: 'step',
      summary: summary || 'Tool output',
      ok: !/\b(error|failed)\b/i.test(summary),
    });
    return { cleanText: '', steps, technicalOnly: true };
  }

  const working = rawContent.replace(TOOL_RESULT_XML_RE, (match) => {
    const isErr = /\b(error|failed)\b/i.test(match);
    const nameMatch = match.match(/name=["']([^"']+)["']/i);
    steps.push({
      id: `${msgId}_xml_${steps.length}`,
      kind: 'tool',
      tool: nameMatch?.[1] || 'tool',
      summary: summarizeJsonPayload(match.replace(/<[^>]+>/g, ' ').trim()) || 'Tool call',
      ok: !isErr,
    });
    return '';
  });

  const proseLines: string[] = [];
  for (const line of working.split(/\r?\n/)) {
    const trimmed = line.trim();
    const useMatch = trimmed.match(TOOL_USE_LINE_RE);
    if (useMatch) {
      const toolName = useMatch[1].trim();
      const rest = (useMatch[2] || '').trim();
      steps.push({
        id: `${msgId}_use_${steps.length}`,
        kind: 'tool',
        tool: toolName,
        summary: summarizeJsonPayload(rest) || toolName,
        ok: true,
      });
      continue;
    }
    const resMatch = trimmed.match(TOOL_RESULT_LINE_RE);
    if (resMatch) {
      const rest = (resMatch[1] || '').trim();
      const summary = summarizeJsonPayload(rest);
      const isErr = /\b(error|failed|exception|exit [1-9])\b/i.test(summary);
      if (steps.length > 0 && !steps[steps.length - 1].summary) {
        steps[steps.length - 1] = {
          ...steps[steps.length - 1],
          summary: summary || steps[steps.length - 1].tool,
          ok: !isErr,
        };
      } else {
        steps.push({
          id: `${msgId}_res_${steps.length}`,
          kind: 'tool',
          tool: 'result',
          summary: summary || 'Result',
          ok: !isErr,
        });
      }
      continue;
    }
    proseLines.push(line);
  }

  const cleanText = proseLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return {
    cleanText,
    steps,
    technicalOnly: cleanText.length === 0 && steps.length > 0,
  };
}

/**
 * Coalesces consecutive `technicalOnly` non-user messages into a single unified
 * `ActivityGroupEntry[]` attached to the following assistant message (or rendered
 * once as a collapsed tail group if no assistant prose follows yet).
 *
 * Synced 1:1 with Webbee Desktop `coalesceConversationFeedMessages`.
 */
export function coalesceConversationFeedMessages(
  messages: ConversationMessage[]
): CoalescedFeedMessage[] {
  const result: CoalescedFeedMessage[] = [];
  let pendingSteps: ActivityGroupEntry[] = [];
  let pendingAnchor: ConversationMessage | null = null;

  const flushPendingAsTail = () => {
    if (pendingSteps.length > 0 && pendingAnchor) {
      result.push({
        message: pendingAnchor,
        cleanText: '',
        steps: pendingSteps,
        technicalOnly: true,
      });
    }
    pendingSteps = [];
    pendingAnchor = null;
  };

  for (const msg of messages) {
    const isUser = String(msg.role || '').trim().toLowerCase() === 'user';
    if (isUser) {
      flushPendingAsTail();
      result.push({
        message: msg,
        cleanText: String(msg.content || ''),
        steps: [],
        technicalOnly: false,
      });
      continue;
    }

    const cleaned = cleanRemoteAgentMessage(msg, true);
    const hasAttachments = Array.isArray(msg.attachments) && msg.attachments.length > 0;
    const hasGuide = Array.isArray(msg.guide) && msg.guide.length > 0;

    if (cleaned.technicalOnly && !hasAttachments && !hasGuide) {
      pendingSteps = [...pendingSteps, ...cleaned.steps];
      pendingAnchor = msg;
      continue;
    }

    const combinedSteps =
      pendingSteps.length > 0 ? [...pendingSteps, ...cleaned.steps] : cleaned.steps;
    pendingSteps = [];
    pendingAnchor = null;

    result.push({
      message: msg,
      cleanText: cleaned.cleanText,
      steps: combinedSteps,
      technicalOnly: cleaned.technicalOnly && combinedSteps.length > 0 && !hasAttachments && !hasGuide,
    });
  }

  flushPendingAsTail();
  return result;
}
