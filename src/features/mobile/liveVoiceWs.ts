/**
 * Full-duplex WebSocket Live Voice client for Imperal Gateway (`WS /v1/voice/live`).
 *
 * Protocol (verified against live gateway `app/voice/live_ws.py`):
 * - Auth: short-lived single-use ticket via `POST /v1/voice/live/ticket`, passed as `?ticket=...`.
 * - Client -> Server:
 *   - binary: raw PCM16 mono 16 kHz little-endian audio frames streamed continuously while speaking
 *   - JSON: `hello`, `utterance_end`, `text`, `barge_in`, `bye`
 * - Server -> Client:
 *   - JSON: `ready`, `stt_partial`, `stt_final`, `turn_start`, `phase`, `text_delta`, `tts_start`, `turn_done`, `error`
 *   - binary: `[uint32 big-endian turn_seq][audio bytes (pcm16 24kHz mono or mp3)]`
 */

import { parseStage2BinaryAudioFrame } from './liveVoicePipeline';

export interface VoiceLiveTicketInfo {
  ticket: string;
  ws_url?: string;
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

export interface LiveVoiceWsCallbacks {
  onReady?: (evt: LiveVoiceWsReadyEvent) => void;
  onSttPartial?: (text: string, turnSeq: number) => void;
  onSttFinal?: (text: string, turnSeq: number) => void;
  onTurnStart?: (evt: LiveVoiceWsTurnStartEvent) => void;
  onPhase?: (phase: string, turnSeq: number) => void;
  onSay?: (text: string, turnSeq: number) => void;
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
  connectTimeoutMs?: number;
  callbacks?: LiveVoiceWsCallbacks;
}

/**
 * Resolves the exact WebSocket URL (`wss://` or `ws://`) for `/v1/voice/live?ticket=...`.
 */
export function buildLiveVoiceWsUrl(
  gatewayUrl: string | undefined,
  ticket: string,
  wsUrlFromTicket?: string
): string {
  const cleanTicket = ticket.trim();
  const baseRaw = (wsUrlFromTicket || gatewayUrl || 'https://auth.imperal.io')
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

  const url = wsBase.includes('/v1/voice/live')
    ? new URL(wsBase)
    : new URL(`${wsBase}/v1/voice/live`);

  if (cleanTicket) {
    url.searchParams.set('ticket', cleanTicket);
  }
  return url.toString();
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

    const url = buildLiveVoiceWsUrl(ticketInfo.gateway_url, ticket, ticketInfo.ws_url);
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
        ws = new WebSocket(url);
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
          surface: options.surface || 'ios-phone',
          voice_mode: 'live',
        };
        if (options.conversationId) {
          hello.conversation_id = options.conversationId;
        }
        if (options.voice) {
          hello.voice = options.voice;
        }
        try {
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
        const wasReady = this.ready;
        this.ready = false;
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!wasReady) {
          this.failPendingReady(
            new Error(`Live voice WebSocket closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`)
          );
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

  sendBargeIn(): boolean {
    return this.sendJson({ type: 'barge_in' });
  }

  close(): void {
    this.closed = true;
    this.ready = false;
    this.clearConnectTimer();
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
        this.callbacks.onSttFinal?.(text, turnSeq);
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
