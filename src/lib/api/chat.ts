import { applyBrowserAuthHeader, gatewayFetch } from '../bridge';
import { getClientSurface } from '../../features/mobile/platform';
import type {
  ChatAttachmentRef,
  ChatFileUploadRejected,
  ChatFileUploadResult,
  ChatSendResponse,
  ChatUploadedAttachment,
  ConversationControlPayload,
  ConversationControlResponse,
  ConversationMessage,
  ConversationSteerPayload,
  UserAccount,
} from '../../types';
import { ApiRequestError, type ApiTransport } from './types';

export function createChatApi(t: ApiTransport, getMe: () => Promise<UserAccount>) {
  return {
    async getConversationMessages(
      conversationId: string,
      limit = 100,
      ownerId?: string | null,
      opts?: { after_seq?: number | null; before_seq?: number | null }
    ): Promise<ConversationMessage[]> {
      const cid = conversationId.trim();
      const lim = Math.max(1, Math.min(250, Math.round(limit)));
      const qs = new URLSearchParams({ limit: String(lim) });
      const cleanOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
      if (cleanOwner) qs.set('owner_id', cleanOwner);
      if (
        typeof opts?.after_seq === 'number' &&
        Number.isFinite(opts.after_seq) &&
        opts.after_seq >= 0
      ) {
        qs.set('after_seq', String(Math.floor(opts.after_seq)));
      } else if (
        typeof opts?.before_seq === 'number' &&
        Number.isFinite(opts.before_seq) &&
        opts.before_seq > 0
      ) {
        qs.set('before_seq', String(Math.floor(opts.before_seq)));
      }
      const raw = await t.request<Record<string, unknown> | unknown[]>(
        `/v1/conversations/${encodeURIComponent(cid)}/messages?${qs.toString()}`,
        { method: 'GET' }
      );
      const arr = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.messages)
          ? raw.messages
          : Array.isArray(raw?.items)
            ? raw.items
            : Array.isArray(raw?.data)
              ? raw.data
              : [];
      return arr
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .map((m, idx) => ({
          id: String(m.id ?? m.message_id ?? `msg_${idx}`),
          role: String(m.role ?? m.sender ?? 'assistant'),
          content: String(m.content ?? m.text ?? m.body ?? ''),
          created_at: String(m.created_at ?? m.timestamp ?? m.ts ?? ''),
          surface: typeof m.surface === 'string' ? m.surface : null,
          model:
            typeof m.model === 'string'
              ? m.model
              : typeof m.model_tier === 'string'
                ? m.model_tier
                : null,
          seq: typeof m.seq === 'number' && Number.isFinite(m.seq) ? m.seq : null,
          client_msg_id:
            typeof m.client_msg_id === 'string' && m.client_msg_id.trim()
              ? m.client_msg_id.trim()
              : null,
          status: typeof m.status === 'string' ? m.status : null,
          type: typeof m.type === 'string' ? m.type : null,
          actor_id: typeof m.actor_id === 'string' ? m.actor_id : null,
          sender_id: typeof m.sender_id === 'string' ? m.sender_id : null,
          attachments: Array.isArray(m.attachments) ? (m.attachments as ChatAttachmentRef[]) : null,
          guide: Array.isArray(m.guide)
            ? m.guide.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
            : typeof m.guide === 'string' && m.guide.trim()
              ? [m.guide.trim()]
              : null,
          metadata:
            m.metadata && typeof m.metadata === 'object' && !Array.isArray(m.metadata)
              ? (m.metadata as Record<string, unknown>)
              : null,
          optimistic_state: 'sent' as const,
        }));
    },

    async getRealtimeEventsContract(): Promise<Record<string, unknown>> {
      return t.request<Record<string, unknown>>('/v1/events/contract', { method: 'GET' });
    },

    async sendChatMessage(params: {
      text: string;
      conversation_id?: string;
      ext_id?: string;
      client_msg_id?: string;
      attachments?: unknown[];
      voice_mode?: 'off' | 'live';
      owner_id?: string | null;
    }): Promise<ChatSendResponse> {
      const cleanText = String(params.text ?? '').trim();
      if (!cleanText) {
        throw new Error('Message text must not be empty');
      }
      const surface = getClientSurface();
      const body: Record<string, unknown> = {
        text: cleanText,
        surface,
      };
      const cid = typeof params.conversation_id === 'string' ? params.conversation_id.trim() : '';
      if (cid && /^[A-Za-z0-9_-]{1,128}$/.test(cid)) {
        body.conversation_id = cid;
      }
      const eid = typeof params.ext_id === 'string' ? params.ext_id.trim() : '';
      if (eid && /^[A-Za-z0-9_.-]{1,128}$/.test(eid)) {
        body.ext_id = eid;
      }
      const cmid = typeof params.client_msg_id === 'string' ? params.client_msg_id.trim() : '';
      if (cmid && /^[A-Za-z0-9_.:-]{1,128}$/.test(cmid)) {
        body.client_msg_id = cmid;
      }
      const oid = typeof params.owner_id === 'string' ? params.owner_id.trim() : '';
      if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
        body.owner_id = oid;
      }
      if (Array.isArray(params.attachments) && params.attachments.length > 0) {
        const validAtt = params.attachments
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .slice(0, 20);
        if (validAtt.length > 0) {
          body.attachments = validAtt;
        }
      }
      if (params.voice_mode === 'live' || params.voice_mode === 'off') {
        body.voice_mode = params.voice_mode;
      }

      try {
        return await t.request('/v1/chat/send', {
          method: 'POST',
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (
          surface === 'ios' &&
          err instanceof ApiRequestError &&
          err.status === 400 &&
          /surface/i.test(err.detail || err.message)
        ) {
          return t.request('/v1/chat/send', {
            method: 'POST',
            body: JSON.stringify({ ...body, surface: 'ios-phone' }),
          });
        }
        throw err;
      }
    },

    /**
     * POST /v1/conversations/{id}/control - canonical control act (steer | cancel | mode) with optional owner_id.
     */
    async controlConversation(
      conversationId: string,
      payload: ConversationControlPayload
    ): Promise<ConversationControlResponse> {
      const cid = conversationId.trim();
      if (!cid) {
        return { ok: false, status: 422, error: 'Missing conversation_id' };
      }
      const body: Record<string, unknown> = {
        action: payload.action,
        surface: payload.surface?.trim() || getClientSurface(),
      };
      if (typeof payload.text === 'string' && payload.text.trim()) {
        body.text = payload.text.trim();
      }
      if (typeof payload.mode === 'string' && payload.mode.trim()) {
        body.mode = payload.mode.trim();
      }
      if (typeof payload.turn_id === 'string' && payload.turn_id.trim()) {
        body.turn_id = payload.turn_id.trim();
      }
      if (typeof payload.client_msg_id === 'string' && payload.client_msg_id.trim()) {
        body.client_msg_id = payload.client_msg_id.trim();
      }
      const oid = typeof payload.owner_id === 'string' ? payload.owner_id.trim() : '';
      let qs = '';
      if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
        body.owner_id = oid;
        qs = `?owner_id=${encodeURIComponent(oid)}`;
      }
      try {
        const res = await t.request<Record<string, unknown>>(
          `/v1/conversations/${encodeURIComponent(cid)}/control${qs}`,
          {
            method: 'POST',
            body: JSON.stringify(body),
          }
        );
        return {
          ok: res?.ok !== false,
          status: 200,
          action: typeof res?.action === 'string' ? res.action : payload.action,
          conversation_id: typeof res?.conversation_id === 'string' ? res.conversation_id : cid,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return { ok: false, status: err.status, conversation_id: cid, error: err.detail };
        }
        return {
          ok: false,
          status: 0,
          conversation_id: cid,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    /**
     * POST /v1/conversations/{id}/steer - injects instruction into an active coding session with optional owner_id.
     */
    async steerConversation(
      conversationId: string,
      payload: ConversationSteerPayload
    ): Promise<ConversationControlResponse> {
      const cid = conversationId.trim();
      const cleanText = String(payload.text ?? '').trim();
      if (!cid || !cleanText) {
        return { ok: false, status: 422, error: 'Missing conversation_id or text' };
      }
      const body: Record<string, unknown> = {
        text: cleanText,
        surface: payload.surface?.trim() || getClientSurface(),
      };
      if (typeof payload.client_msg_id === 'string' && payload.client_msg_id.trim()) {
        body.client_msg_id = payload.client_msg_id.trim();
      }
      const oid = typeof payload.owner_id === 'string' ? payload.owner_id.trim() : '';
      let qs = '';
      if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
        body.owner_id = oid;
        qs = `?owner_id=${encodeURIComponent(oid)}`;
      }
      try {
        const res = await t.request<Record<string, unknown>>(
          `/v1/conversations/${encodeURIComponent(cid)}/steer${qs}`,
          {
            method: 'POST',
            body: JSON.stringify(body),
          }
        );
        return {
          ok: res?.ok !== false,
          status: 200,
          action: 'steer',
          conversation_id: typeof res?.conversation_id === 'string' ? res.conversation_id : cid,
          error: null,
        };
      } catch (err) {
        if (err instanceof ApiRequestError) {
          return { ok: false, status: err.status, conversation_id: cid, error: err.detail };
        }
        return {
          ok: false,
          status: 0,
          conversation_id: cid,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async uploadChatFile(params: {
      name: string;
      mime_type?: string;
      size: number;
      data_base64: string;
      user_id?: string;
    }): Promise<ChatFileUploadResult> {
      if (params.data_base64.length > 38 * 1024 * 1024) {
        return {
          ok: false,
          status: 413,
          payment_required: false,
          items: [],
          rejected: [{ name: params.name, reason: 'File exceeds 29 MB upload limit' }],
          error: 'File exceeds 29 MB upload limit',
        };
      }

      let userId = params.user_id?.trim() || t.extractUserIdFromToken();
      if (!userId) {
        const me = await getMe();
        userId = me.user_id || me.imperal_id || me.id || '';
      }
      if (!userId) {
        throw new Error('Could not resolve user_id for file upload');
      }

      const mime = (params.mime_type || '').trim() || 'application/octet-stream';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      applyBrowserAuthHeader(headers, t.getToken());

      const resp = await gatewayFetch(`${t.getBaseUrl()}/v1/extensions/file-reader/call`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user_id: userId,
          function: 'receive_files',
          params: {
            files: [
              {
                data_base64: params.data_base64,
                name: params.name,
                mime_type: mime,
                size: params.size,
              },
            ],
          },
        }),
      });

      const status = resp.status;
      const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      const extractMsg = (): string | undefined => {
        for (const k of ['detail', 'error', 'message', 'summary']) {
          const v = payload[k];
          if (typeof v === 'string' && v.trim()) return v.trim();
        }
        return undefined;
      };

      if (status === 402) {
        return {
          ok: false,
          status: 402,
          payment_required: true,
          items: [],
          rejected: [],
          error: extractMsg() || 'File Reader subscription required (HTTP 402)',
        };
      }

      if (status < 200 || status >= 300) {
        return {
          ok: false,
          status,
          payment_required: false,
          items: [],
          rejected: [],
          error: extractMsg() || `Gateway HTTP ${status}`,
        };
      }

      const extStatus = typeof payload.status === 'string' ? payload.status : undefined;
      const data =
        payload.data && typeof payload.data === 'object'
          ? (payload.data as Record<string, unknown>)
          : payload;

      const rawItems = Array.isArray(data.items)
        ? data.items
        : Array.isArray(data.received)
          ? data.received
          : [];
      const items: ChatUploadedAttachment[] = [];
      for (const raw of rawItems) {
        if (!raw || typeof raw !== 'object') continue;
        const el = raw as Record<string, unknown>;
        const fidRaw = el.file_id ?? el.id;
        if (typeof fidRaw !== 'string' || !fidRaw.trim()) continue;
        const itemNameRaw = el.name ?? el.filename;
        items.push({
          file_id: fidRaw.trim(),
          name:
            typeof itemNameRaw === 'string' && itemNameRaw.trim()
              ? itemNameRaw.trim()
              : params.name,
          mime_type: typeof el.mime_type === 'string' ? el.mime_type : mime,
          size: typeof el.size === 'number' ? el.size : params.size,
        });
      }

      const rejected: ChatFileUploadRejected[] = Array.isArray(data.rejected)
        ? (data.rejected as ChatFileUploadRejected[])
        : [];
      const rejectedReason = rejected[0]
        ? [rejected[0].reason, rejected[0].message, rejected[0].error].find(
            (v): v is string => typeof v === 'string' && v.trim().length > 0
          )
        : undefined;

      const ok =
        (extStatus ? extStatus === 'success' : true) && items.length > 0 && rejected.length === 0;

      return {
        ok,
        status,
        payment_required: false,
        items,
        rejected,
        error: ok ? undefined : rejectedReason || extractMsg() || 'File upload rejected by File Reader',
      };
    },

    async pollChatTurnLive(
      assistantMessageId: string,
      after: string = '0-0'
    ): Promise<{
      assistant_message_id?: string;
      phase?: string;
      delta?: string;
      text?: string;
      done?: boolean;
      error?: string | null;
      cursor?: string;
    }> {
      const afterPattern = /^[0-9]{1,20}-[0-9]{1,10}$/;
      const cursor = after && afterPattern.test(after.trim()) ? after.trim() : '0-0';
      return t.request(
        `/v1/chat/turn/${encodeURIComponent(assistantMessageId)}/live?after=${encodeURIComponent(cursor)}`
      );
    },

    async stopChatTurn(params?: {
      assistant_message_id?: string;
      workflow_id?: string;
      conversation_id?: string;
    }): Promise<Record<string, unknown>> {
      return t.request('/v1/chat/stop', {
        method: 'POST',
        body: JSON.stringify(params || {}),
      });
    },

    async getChatMessages(limit: number = 50): Promise<Record<string, unknown>> {
      return t.request(`/v1/chat/messages?limit=${encodeURIComponent(String(limit))}`);
    },

    async streamChatTurn(
      assistantMessageId: string,
      options: {
        after?: string;
        signal?: AbortSignal;
        connectTimeoutMs?: number;
        onEvent?: (evt: { id: string; event: string; data: Record<string, unknown> }) => void;
        onError?: (err: Error) => void;
        onDone?: () => void;
      } = {}
    ): Promise<{ lastId: string; closedByEof: boolean; events: string[] }> {
      const { signal, connectTimeoutMs = 30_000, onEvent, onError, onDone } = options;
      const afterPattern = /^[0-9]{1,20}-[0-9]{1,10}$/;
      let after = options.after && afterPattern.test(options.after) ? options.after : '0-0';
      const seenEvents: string[] = [];
      let reopened = 0;
      let closedByEof = false;
      let sawDone = false;

      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
      };
      applyBrowserAuthHeader(headers, t.getToken());

      try {
        while (true) {
          if (signal?.aborted) break;
          const url = `${t.getBaseUrl()}/v1/chat/turn/${encodeURIComponent(assistantMessageId)}/stream?after=${encodeURIComponent(after)}`;
          let response = await t.fetchSseResponse(url, headers, signal, connectTimeoutMs);

          if (response.status === 401) {
            const fresh = await t.refreshTokenOnUnauthorized();
            if (fresh) {
              applyBrowserAuthHeader(headers, fresh, { overwrite: true });
              response = await t.fetchSseResponse(url, headers, signal, connectTimeoutMs);
            }
          }

          if (!response.ok) {
            let detail = `${response.status} ${response.statusText}`;
            try {
              const body = await response.json();
              detail = body.detail || body.message || detail;
            } catch {
              // fallback
            }
            throw new Error(`API Error [${response.status}]: ${detail}`);
          }

          if (!response.body || typeof response.body.getReader !== 'function') {
            break;
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let curId = '';
          let curEvent = 'message';
          let dataLines: string[] = [];
          let reopenAfter: string | null = null;
          let failedReopen = false;

          const dispatch = () => {
            if (dataLines.length === 0 && !curId && curEvent === 'message') return;
            const eid = curId || after;
            if (afterPattern.test(eid)) after = eid;
            const raw = dataLines.join('\n');
            dataLines = [];
            const evType = curEvent || 'message';
            curEvent = 'message';
            curId = '';

            let parsed: Record<string, unknown> = {};
            if (raw.trim()) {
              try {
                parsed = JSON.parse(raw) as Record<string, unknown>;
              } catch {
                parsed = { raw };
              }
            }
            if (evType === 'done') {
              sawDone = true;
            }
            seenEvents.push(evType);
            onEvent?.({ id: eid, event: evType, data: parsed });
          };

          const abortHandler = () => {
            reader.cancel().catch(() => {});
          };
          signal?.addEventListener('abort', abortHandler, { once: true });

          let readError: unknown = null;
          try {
            while (true) {
              if (signal?.aborted) {
                await reader.cancel().catch(() => {});
                break;
              }
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });

              let idx: number;
              while ((idx = buffer.indexOf('\n')) !== -1) {
                const line = buffer.slice(0, idx).replace(/\r$/, '');
                buffer = buffer.slice(idx + 1);

                if (!line) {
                  dispatch();
                  continue;
                }
                if (line.startsWith(':')) {
                  const comment = line.slice(1).trim();
                  if (comment.startsWith('reopen after=')) {
                    const candidate = comment.slice('reopen after='.length).trim();
                    if (afterPattern.test(candidate)) reopenAfter = candidate;
                  } else if (comment.startsWith('failed, reopen')) {
                    failedReopen = true;
                  }
                  continue;
                }
                if (line.startsWith('id:')) {
                  curId = line.slice(3).trim();
                } else if (line.startsWith('event:')) {
                  curEvent = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                  dataLines.push(line.slice(5).trimStart());
                }
              }
            }
            dispatch();
          } catch (err: unknown) {
            if (signal?.aborted) {
              throw err;
            }
            readError = err;
          } finally {
            signal?.removeEventListener('abort', abortHandler);
            reader.releaseLock();
          }

          if (sawDone) {
            closedByEof = true;
            break;
          }
          if (reopenAfter && reopened < 8) {
            reopened += 1;
            after = reopenAfter;
            continue;
          }
          if (readError !== null) {
            if (reopened < 8) {
              reopened += 1;
              await new Promise((r) => setTimeout(r, 400));
              continue;
            }
            throw readError instanceof Error ? readError : new Error(String(readError));
          }
          if (failedReopen && reopened < 3) {
            reopened += 1;
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          break;
        }

        onDone?.();
        return { lastId: after, closedByEof, events: seenEvents };
      } catch (err: unknown) {
        if (signal?.aborted) {
          throw err;
        }
        const errorObj = err instanceof Error ? err : new Error(String(err));
        onError?.(errorObj);
        throw errorObj;
      }
    },
  };
}
