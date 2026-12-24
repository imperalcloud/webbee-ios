/**
 * Full-duplex WebSocket Live Voice client for Imperal Gateway (`WS /v1/voice/live`).
 *
 * Protocol (verified against live gateway `app/voice/live_ws.py` & `imperal-auth-v2`):
 * - Auth: short-lived single-use ticket via `POST /v1/voice/live/ticket`, passed in
 *   `Sec-WebSocket-Protocol: imperal.voice.v1, imperal.ticket.<ticket>` (or first-frame `{type:"auth", ticket}` fallback; NEVER in query string).
 * - Client -> Server:
 *   - binary: raw PCM16 mono 16 kHz little-endian audio frames streamed continuously while speaking
 *   - JSON: `hello`, `utterance_end`, `text`, `barge_in`, `bye`
 * - Server -> Client:
 *   - JSON: `ready`, `stt_partial`, `stt_final`, `turn_start`, `phase`, `text_delta`, `tts_start`, `turn_done`, `error`
 *   - binary: `[uint32 big-endian turn_seq][audio bytes (pcm16 24kHz mono or mp3)]`
 */

import { parseStage2BinaryAudioFrame } from './liveVoicePipeline';
import {
  CANONICAL_SURFACE_IOS,
  DEFAULT_GATEWAY_URL,
  VOICE_WS_SUBPROTOCOL_VERSION,
  VOICE_WS_TICKET_SUBPROTOCOL_PREFIX,
} from '../../lib/imperalConfig';

export interface VoiceLiveTicketInfo {
  ticket: string;
  ws_url?: string;
  path?: string;
  expires_in?: number;
  gateway_url?: string;
}

export interface LiveVoiceWsReadyEvent {
  sessionId: string;
  conversationId: string | null;
  ttsCodec: string;
  ttsSampleRate: number;
  sttMode: string;
}

export interface LiveVoiceWsTurnStartEvent {
  turnSeq: number;
  assistantMessageId: string;
  conversationId: string | null;
  phase: string;
}

export interface LiveVoiceWsTtsStartEvent {
  turnSeq: number;
  codec: string;
  sampleRate: number;
}

export interface LiveVoiceWsAudioFrameEvent {
  turnSeq: number;
  payload: Uint8Array;
  codec: string;
  sampleRate: number;
}

export interface LiveVoiceWsTurnDoneEvent {
  turnSeq: number;
  cancelled: boolean;
  assistantMessageId: string | null;
  finalText: string;
  error?: string;
}

export interface LiveVoiceWsSttFinalMeta {
  steered?: boolean;
}

export interface LiveVoiceWsProgressEvent {
  turnSeq: number;
  phase?: string;
  step?: string;
  text?: string;
  tool?: string;
  status?: string;
}

export interface LiveVoiceWsHeartbeatEvent {
  turnSeq: number;
  phase?: string;
  elapsedMs?: number;
  ts?: number;
}

export interface LiveVoiceWsSteerAckEvent {
  turnSeq: number;
  text: string;
}

export interface LiveVoiceWsCallbacks {
  onReady?: (evt: LiveVoiceWsReadyEvent) => void;
  onSttPartial?: (text: string, turnSeq: number) => void;
  onSttFinal?: (text: string, turnSeq: number, meta?: LiveVoiceWsSttFinalMeta) => void;
  onTurnStart?: (evt: LiveVoiceWsTurnStartEvent) => void;
  onPhase?: (phase: string, turnSeq: number) => void;
  onSay?: (text: string, turnSeq: number) => void;
  onProgress?: (evt: LiveVoiceWsProgressEvent) => void;
  onHeartbeat?: (evt: LiveVoiceWsHeartbeatEvent) => void;
  onSteerAck?: (evt: LiveVoiceWsSteerAckEvent) => void;
  onTextDelta?: (delta: string, turnSeq: number) => void;
  onTtsStart?: (evt: LiveVoiceWsTtsStartEvent) => void;
  onAudioFrame?: (evt: LiveVoiceWsAudioFrameEvent) => void;
  onTurnDone?: (evt: LiveVoiceWsTurnDoneEvent) => void;
  onError?: (code: string, message: string) => void;
  onClose?: (code: number, reason: string) => void;
}

export interface LiveVoiceWsConnectOptions {
  fetchTicket: () => Promise<VoiceLiveTicketInfo>;
  conversationId?: string | null;
  voice?: string;
  surface?: string;
  /** Marathon execution mode ('marathon' keeps running turns alive across follow-up voice steers). */
  mode?: 'marathon' | 'live' | 'standard';
  /** Barge-in behavior during active marathon turn ('steer' injects follow-up without cancelling). */
  bargeInMode?: 'steer' | 'cancel';
  /** Optional coding-remote / marathon session id for steer & streamdown binding. */
  sessionId?: string | null;
  /**
   * Ticket transport:
   * - `'subprotocol'` (default, canonical): `Sec-WebSocket-Protocol: imperal.voice.v1, imperal.ticket.<ticket>`
   * - `'first_frame'`: `Sec-WebSocket-Protocol: imperal.voice.v1` + first JSON frame `{"type":"auth","ticket":"..."}`
   * Tickets are NEVER placed in the WebSocket URL query string.
   */
  authMode?: 'subprotocol' | 'first_frame';
  connectTimeoutMs?: number;
  callbacks?: LiveVoiceWsCallbacks;
}

/**
 * Resolves the canonical WebSocket URL (`wss://` or `ws://`) for `/v1/voice/live`.
 * Never places single-use auth tickets in the URL query string.
 */
export function buildLiveVoiceWsUrl(
  gatewayUrl: string | undefined,
  wsUrlFromTicket?: string,
  wsPath?: string,
  sessionId?: string | null
): string {
  const baseRaw = (wsUrlFromTicket || gatewayUrl || DEFAULT_GATEWAY_URL)
    .trim()
    .replace(/\/+$/, '');

  let wsBase = baseRaw;
  if (wsBase.startsWith('https://')) {
    wsBase = `wss://${wsBase.slice('https://'.length)}`;
  } else if (wsBase.startsWith('http://')) {
    wsBase = `ws://${wsBase.slice('http://'.length)}`;
  } else if (!wsBase.startsWith('wss://') && !wsBase.startsWith('ws://')) {
    wsBase = `wss://${wsBase}`;
  }

  const normalizedPath = (wsPath || '/v1/voice/live').startsWith('/')
    ? wsPath || '/v1/voice/live'
    : `/${wsPath}`;
  const url = wsBase.includes('/v1/voice/live')
    ? new URL(wsBase)
    : new URL(`${wsBase}${normalizedPath}`);

  // Strip any legacy query ticket so tokens never leak into proxy/gateway access logs.
  url.searchParams.delete('ticket');
  const cleanSid = (sessionId || '').trim();
  if (cleanSid) {
    url.searchParams.set('session_id', cleanSid);
  }
  return url.toString();
}

/**
 * Builds canonical Sec-WebSocket-Protocol array for `/v1/voice/live`.
 */
export function buildLiveVoiceWsProtocols(
  ticket: string,
  authMode: 'subprotocol' | 'first_frame' = 'subprotocol'
): string[] {
  const cleanTicket = ticket.trim();
  if (authMode === 'first_frame' || !cleanTicket) {
    return [VOICE_WS_SUBPROTOCOL_VERSION];
  }
  return [
    VOICE_WS_SUBPROTOCOL_VERSION,
    `${VOICE_WS_TICKET_SUBPROTOCOL_PREFIX}${cleanTicket}`,
  ];
}

export class LiveVoiceWsClient {
  private ws: WebSocket | null = null;
  private callbacks: LiveVoiceWsCallbacks = {};
  private ready = false;
  private closed = false;
  private currentCodec = 'pcm16';
  private currentSampleRate = 24_000;
  private readyResolve: ((evt: LiveVoiceWsReadyEvent) => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  get isConnected(): boolean {
    return this.ready && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  async connect(options: LiveVoiceWsConnectOptions): Promise<LiveVoiceWsReadyEvent> {
    this.close();
    this.closed = false;
    this.ready = false;
    this.callbacks = options.callbacks ?? {};

    if (typeof WebSocket === 'undefined') {
      throw new Error('WebSocket API unavailable');
    }

    const ticketInfo = await options.fetchTicket();
    if (this.closed) {
      throw new Error('Live voice WS closed during ticket fetch');
    }
    const ticket = String(ticketInfo?.ticket || '').trim();
    if (!ticket) {
      throw new Error('Gateway did not return a live voice ticket');
    }

    const authMode = options.authMode ?? 'subprotocol';
    const url = buildLiveVoiceWsUrl(
      ticketInfo.gateway_url,
      ticketInfo.ws_url,
      ticketInfo.path,
      options.sessionId
    );
    const protocols = buildLiveVoiceWsProtocols(ticket, authMode);
    const timeoutMs = options.connectTimeoutMs ?? 6_000;

    return await new Promise<LiveVoiceWsReadyEvent>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;

      this.connectTimer = setTimeout(() => {
        this.connectTimer = null;
        if (!this.ready) {
          this.failPendingReady(new Error('Live voice WebSocket connection timeout'));
          this.close();
        }
      }, timeoutMs);

      let ws: WebSocket;
      try {
        ws = new WebSocket(url, protocols);
      } catch (err) {
        this.clearConnectTimer();
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        if (this.closed || this.ws !== ws) return;
        const hello: Record<string, unknown> = {
          type: 'hello',
          surface: options.surface || CANONICAL_SURFACE_IOS,
          voice_mode: 'live',
        };
        if (options.mode) {
          hello.mode = options.mode;
        }
        if (options.bargeInMode) {
          hello.barge_in_mode = options.bargeInMode;
        }
        if (options.conversationId) {
          hello.conversation_id = options.conversationId;
        }
        if (options.voice) {
          hello.voice = options.voice;
        }
        const cleanSid = (options.sessionId || '').trim();
        if (cleanSid) {
          hello.session_id = cleanSid;
        }
        try {
          if (authMode === 'first_frame') {
            ws.send(JSON.stringify({ type: 'auth', ticket }));
          }
          ws.send(JSON.stringify(hello));
        } catch (err) {
          this.failPendingReady(err instanceof Error ? err : new Error(String(err)));
        }
      };

      ws.onmessage = (ev) => {
        if (this.closed || this.ws !== ws) return;
        if (typeof ev.data === 'string') {
          this.handleTextFrame(ev.data);
          return;
        }
        if (ev.data instanceof ArrayBuffer) {
          this.handleBinaryFrame(ev.data);
          return;
        }
        if (typeof Blob !== 'undefined' && ev.data instanceof Blob) {
          void ev.data.arrayBuffer().then((buf) => {
            if (!this.closed && this.ws === ws) {
              this.handleBinaryFrame(buf);
            }
          });
        }
      };

      ws.onerror = () => {
        if (!this.ready) {
          this.failPendingReady(new Error('Live voice WebSocket handshake failed'));
        } else {
          this.callbacks.onError?.('ws_error', 'Live voice WebSocket error');
        }
      };

      ws.onclose = (ev) => {
        this.clearConnectTimer();
        this.clearPingTimer();
        const wasReady = this.ready;
        this.ready = false;
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!wasReady) {
          const reasonMsg =
            ev.code === 4401
              ? 'Live voice session unauthorized or revoked (4401)'
              : ev.code === 4403
                ? 'Live voice access forbidden (4403)'
                : ev.code === 4429
                  ? 'Too many active voice sessions (4429)'
                  : ev.code === 4503
                    ? 'Voice service temporarily busy (4503)'
                    : `Live voice WebSocket closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`;
          this.failPendingReady(new Error(reasonMsg));
        }
        if (!this.closed) {
          this.callbacks.onClose?.(ev.code, ev.reason || '');
        }
      };
    });
  }

  sendPcm16(pcm16Buffer: ArrayBuffer): boolean {
    if (!this.isConnected || !this.ws || pcm16Buffer.byteLength === 0) return false;
    try {
      this.ws.send(pcm16Buffer);
      return true;
    } catch {
      return false;
    }
  }

  sendUtteranceEnd(): boolean {
    return this.sendJson({ type: 'utterance_end' });
  }

  sendText(text: string): boolean {
    const clean = text.trim();
    if (!clean) return false;
    return this.sendJson({ type: 'text', text: clean });
  }

  /** Injects a non-cancelling follow-up/steer into an active marathon turn. */
  sendSteer(text: string): boolean {
    const clean = text.trim();
    if (!clean) return false;
    return this.sendJson({ type: 'steer', text: clean });
  }

  /** Binds the active WS voice session to a running coding-remote/marathon session_id. */
  sendSessionHello(sessionId: string): boolean {
    const clean = sessionId.trim();
    if (!clean) return false;
    return this.sendJson({ type: 'session_hello', session_id: clean });
  }

  sendBargeIn(): boolean {
    return this.sendJson({ type: 'barge_in' });
  }

  close(): void {
    this.closed = true;
    this.ready = false;
    this.clearConnectTimer();
    this.clearPingTimer();
    this.failPendingReady(new Error('Live voice WebSocket closed'));
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'bye' }));
        }
      } catch {
        // ignore send errors during close
      }
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      } catch {
        // ignore close errors
      }
    }
  }

  private sendJson(payload: Record<string, unknown>): boolean {
    if (!this.isConnected || !this.ws) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private startPingTimer(): void {
    this.clearPingTimer();
    this.pingTimer = setInterval(() => {
      if (this.isConnected) {
        this.sendJson({ type: 'ping' });
      }
    }, 25_000);
  }

  private clearPingTimer(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private failPendingReady(err: Error): void {
    const reject = this.readyReject;
    this.readyResolve = null;
    this.readyReject = null;
    if (reject) reject(err);
  }

  private handleTextFrame(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.type || '').trim();
    const turnSeq = Number(msg.turn_seq ?? 0) || 0;

    switch (type) {
      case 'ready': {
        this.clearConnectTimer();
        this.ready = true;
        this.startPingTimer();
        this.currentCodec = String(msg.tts_codec || 'pcm16');
        this.currentSampleRate = Number(msg.tts_sample_rate || 24_000) || 24_000;
        const readyEvt: LiveVoiceWsReadyEvent = {
          sessionId: String(msg.session_id || ''),
          conversationId: msg.conversation_id ? String(msg.conversation_id) : null,
          ttsCodec: this.currentCodec,
          ttsSampleRate: this.currentSampleRate,
          sttMode: String(msg.stt_mode || 'stream'),
        };
        const resolve = this.readyResolve;
        this.readyResolve = null;
        this.readyReject = null;
        resolve?.(readyEvt);
        this.callbacks.onReady?.(readyEvt);
        break;
      }
      case 'stt_partial': {
        const text = String(msg.text || '');
        if (text) this.callbacks.onSttPartial?.(text, turnSeq);
        break;
      }
      case 'stt_final': {
        const text = String(msg.text || '').trim();
        const steered = Boolean(msg.steered);
        this.callbacks.onSttFinal?.(text, turnSeq, steered ? { steered: true } : undefined);
        if (steered && text) {
          this.callbacks.onSteerAck?.({ turnSeq, text });
        }
        break;
      }
      case 'steer_ack':
      case 'steered': {
        const text = String(msg.text || msg.message || '').trim();
        this.callbacks.onSteerAck?.({ turnSeq, text });
        break;
      }
      case 'turn_start': {
        this.callbacks.onTurnStart?.({
          turnSeq,
          assistantMessageId: String(msg.assistant_message_id || ''),
          conversationId: msg.conversation_id ? String(msg.conversation_id) : null,
          phase: String(msg.phase || 'thinking'),
        });
        break;
      }
      case 'phase': {
        const phase = String(msg.phase || '');
        if (phase) this.callbacks.onPhase?.(phase, turnSeq);
        break;
      }
      case 'progress': {
        const phase = msg.phase ? String(msg.phase) : undefined;
        const step = msg.step ? String(msg.step) : undefined;
        const text = String(msg.text || msg.message || msg.summary || '').trim() || undefined;
        const tool = msg.tool ? String(msg.tool) : undefined;
        const status = msg.status ? String(msg.status) : undefined;
        if (phase) this.callbacks.onPhase?.(phase, turnSeq);
        this.callbacks.onProgress?.({ turnSeq, phase, step, text, tool, status });
        break;
      }
      case 'heartbeat': {
        const phase = msg.phase ? String(msg.phase) : undefined;
        const elapsedMs =
          typeof msg.elapsed_ms === 'number' && Number.isFinite(msg.elapsed_ms)
            ? msg.elapsed_ms
            : undefined;
        const ts = typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : Date.now();
        if (phase) this.callbacks.onPhase?.(phase, turnSeq);
        this.callbacks.onHeartbeat?.({ turnSeq, phase, elapsedMs, ts });
        break;
      }
      case 'guide':
      case 'say': {
        const text = String(msg.text || msg.delta || msg.content || msg.message || '').trim();
        if (text) this.callbacks.onSay?.(text, turnSeq);
        break;
      }
      case 'text_delta': {
        const delta = String(msg.delta || '');
        if (delta) this.callbacks.onTextDelta?.(delta, turnSeq);
        break;
      }
      case 'tts_start': {
        this.currentCodec = String(msg.codec || this.currentCodec || 'pcm16');
        this.currentSampleRate = Number(msg.sample_rate || this.currentSampleRate || 24_000) || 24_000;
        this.callbacks.onTtsStart?.({
          turnSeq,
          codec: this.currentCodec,
          sampleRate: this.currentSampleRate,
        });
        break;
      }
      case 'turn_done': {
        this.callbacks.onTurnDone?.({
          turnSeq,
          cancelled: Boolean(msg.cancelled),
          assistantMessageId: msg.assistant_message_id ? String(msg.assistant_message_id) : null,
          finalText: String(msg.final_text || ''),
          error: msg.error ? String(msg.error) : undefined,
        });
        break;
      }
      case 'error': {
        const code = String(msg.code || 'ws_error');
        const message = String(msg.message || 'Live voice error');
        if (!this.ready) {
          this.failPendingReady(new Error(message));
        }
        this.callbacks.onError?.(code, message);
        break;
      }
      default:
        break;
    }
  }

  private handleBinaryFrame(buf: ArrayBuffer): void {
    const parsed = parseStage2BinaryAudioFrame(buf);
    if (!parsed || parsed.pcm16.byteLength === 0) return;
    this.callbacks.onAudioFrame?.({
      turnSeq: parsed.turnSeq,
      payload: parsed.pcm16,
      codec: this.currentCodec,
      sampleRate: this.currentSampleRate,
    });
  }
}
