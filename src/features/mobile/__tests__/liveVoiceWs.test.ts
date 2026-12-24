import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildLiveVoiceWsProtocols,
  buildLiveVoiceWsUrl,
  LiveVoiceWsClient,
} from '../liveVoiceWs';
import { streamBrowserLiveVoiceTurn } from '../liveVoicePipeline';

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  readyState = MockWebSocket.CONNECTING;
  binaryType: BinaryType = 'blob';
  sent: Array<string | ArrayBuffer> = [];

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    MockWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }

  emitOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitJson(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitBinary(buf: ArrayBuffer): void {
    this.onmessage?.({ data: buf } as MessageEvent);
  }

  emitClose(code: number, reason = ''): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

describe('LiveVoiceWsClient & Guide SSE hooks', () => {
  const originalWs = globalThis.WebSocket;

  beforeEach(() => {
    MockWebSocket.instances = [];
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket =
      MockWebSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = originalWs;
    vi.restoreAllMocks();
  });

  it('builds canonical wss:// /v1/voice/live URL without leaking ticket in query string', () => {
    expect(buildLiveVoiceWsUrl('https://auth.imperal.io/')).toBe(
      'wss://auth.imperal.io/v1/voice/live'
    );
    expect(buildLiveVoiceWsUrl('http://127.0.0.1:8080')).toBe(
      'ws://127.0.0.1:8080/v1/voice/live'
    );
    expect(
      buildLiveVoiceWsUrl('https://auth.imperal.io', 'wss://edge.imperal.io/v1/voice/live?ticket=leak')
    ).toBe('wss://edge.imperal.io/v1/voice/live');
    expect(buildLiveVoiceWsProtocols('tk_abc123', 'subprotocol')).toEqual([
      'imperal.voice.v1',
      'imperal.ticket.tk_abc123',
    ]);
    expect(buildLiveVoiceWsProtocols('tk_abc123', 'first_frame')).toEqual([
      'imperal.voice.v1',
    ]);
  });

  it('performs full-duplex handshake via Sec-WebSocket-Protocol, streams PCM16, and dispatches events', async () => {
    const events: string[] = [];
    const client = new LiveVoiceWsClient();

    const connectPromise = client.connect({
      fetchTicket: async () => ({
        ticket: 'tk_live_1',
        gateway_url: 'https://auth.imperal.io',
      }),
      conversationId: 'conv_123',
      voice: 'alloy',
      callbacks: {
        onSttPartial: (text) => events.push(`partial:${text}`),
        onSttFinal: (text) => events.push(`final:${text}`),
        onTurnStart: (evt) => events.push(`turn_start:${evt.assistantMessageId}`),
        onTextDelta: (delta) => events.push(`delta:${delta}`),
        onAudioFrame: (frame) => events.push(`audio:${frame.turnSeq}:${frame.payload.byteLength}:${frame.codec}`),
        onTurnDone: (evt) => events.push(`done:${evt.finalText}`),
      },
    });

    await Promise.resolve();
    await Promise.resolve();

    const ws = MockWebSocket.instances[0];
    expect(ws).toBeDefined();
    expect(ws.url).toBe('wss://auth.imperal.io/v1/voice/live');
    expect(ws.protocols).toEqual(['imperal.voice.v1', 'imperal.ticket.tk_live_1']);

    ws.emitOpen();
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0] as string)).toEqual({
      type: 'hello',
      surface: 'ios',
      voice_mode: 'live',
      conversation_id: 'conv_123',
      voice: 'alloy',
    });

    ws.emitJson({
      type: 'ready',
      session_id: 'sess_1',
      conversation_id: 'conv_123',
      tts_codec: 'pcm16',
      tts_sample_rate: 24000,
      stt_mode: 'stream',
    });

    const ready = await connectPromise;
    expect(ready.sessionId).toBe('sess_1');
    expect(client.isConnected).toBe(true);

    // Stream PCM16 audio and commit utterance
    const micFrame = new ArrayBuffer(320);
    expect(client.sendPcm16(micFrame)).toBe(true);
    expect(client.sendUtteranceEnd()).toBe(true);

    ws.emitJson({ type: 'stt_partial', turn_seq: 1, text: 'Проверь' });
    ws.emitJson({ type: 'stt_final', turn_seq: 1, text: 'Проверь статус' });
    ws.emitJson({
      type: 'turn_start',
      turn_seq: 1,
      assistant_message_id: 'msg_asst_9',
      conversation_id: 'conv_123',
      phase: 'thinking',
    });
    ws.emitJson({ type: 'text_delta', turn_seq: 1, delta: 'Всё работает.' });

    const audioFrame = new ArrayBuffer(12);
    const dv = new DataView(audioFrame);
    dv.setUint32(0, 1, false);
    ws.emitBinary(audioFrame);

    ws.emitJson({
      type: 'turn_done',
      turn_seq: 1,
      cancelled: false,
      assistant_message_id: 'msg_asst_9',
      final_text: 'Всё работает.',
    });

    expect(events).toEqual([
      'partial:Проверь',
      'final:Проверь статус',
      'turn_start:msg_asst_9',
      'delta:Всё работает.',
      'audio:1:8:pcm16',
      'done:Всё работает.',
    ]);

    expect(client.sendBargeIn()).toBe(true);
    expect(JSON.parse(ws.sent[ws.sent.length - 1] as string)).toEqual({ type: 'barge_in' });
    client.close();
    expect(client.isConnected).toBe(false);
  });

  it('supports first_frame auth fallback and surfaces 4401 unauthorized close cleanly', async () => {
    const client = new LiveVoiceWsClient();
    const connectPromise = client.connect({
      fetchTicket: async () => ({
        ticket: 'tk_first_frame',
        gateway_url: 'https://auth.imperal.io',
      }),
      authMode: 'first_frame',
    });

    await Promise.resolve();
    await Promise.resolve();

    const ws = MockWebSocket.instances[0];
    expect(ws.url).toBe('wss://auth.imperal.io/v1/voice/live');
    expect(ws.protocols).toEqual(['imperal.voice.v1']);

    ws.emitOpen();
    expect(ws.sent).toHaveLength(2);
    expect(JSON.parse(ws.sent[0] as string)).toEqual({ type: 'auth', ticket: 'tk_first_frame' });
    expect(JSON.parse(ws.sent[1] as string)).toEqual({
      type: 'hello',
      surface: 'ios',
      voice_mode: 'live',
    });

    ws.emitClose(4401, 'revoked');
    await expect(connectPromise).rejects.toThrow(/4401/);
  });

  it('delivers live SSE guide & tool activity hooks during streamBrowserLiveVoiceTurn', async () => {
    const guides: Array<{ text: string; phase?: string }> = [];
    const activityEvents: string[] = [];

    const reply = await streamBrowserLiveVoiceTurn(
      'msg_guide_turn',
      {
        streamChatTurn: async (_id, opts) => {
          opts.onEvent?.({
            id: '1-0',
            event: 'guide',
            data: { phase: 'opening', text: 'Уже смотрю логи сервера.' },
          });
          opts.onEvent?.({
            id: '2-0',
            event: 'tool_call',
            data: { call_id: 'c1', tool: 'conn-ssh__run_command' },
          });
          opts.onEvent?.({
            id: '3-0',
            event: 'done',
            data: { content: 'Сервер работает без ошибок.' },
          });
          return { lastId: '3-0', closedByEof: true, events: ['guide', 'tool_call', 'done'] };
        },
        pollChatTurnLive: vi.fn(),
      },
      {
        onGuide: (text, phase) => guides.push({ text, phase }),
        onActivityEvent: (ev) => activityEvents.push(ev),
      }
    );

    expect(reply).toBe('Сервер работает без ошибок.');
    expect(guides).toEqual([{ text: 'Уже смотрю логи сервера.', phase: 'opening' }]);
    expect(activityEvents).toEqual(['guide', 'tool_call']);
  });

  it('supports marathon mode (mode="marathon", barge_in_mode="steer", session_id), non-cancelling steered stt_final, progress & heartbeat', async () => {
    const events: string[] = [];
    const client = new LiveVoiceWsClient();

    const connectPromise = client.connect({
      fetchTicket: async () => ({
        ticket: 'tk_marathon_1',
        gateway_url: 'https://auth.imperal.io',
      }),
      conversationId: 'conv_m1',
      sessionId: 'sess_remote_42',
      mode: 'marathon',
      bargeInMode: 'steer',
      callbacks: {
        onSttFinal: (text, seq, meta) =>
          events.push(`final:${seq}:${meta?.steered ? 'steered' : 'new'}:${text}`),
        onSteerAck: (evt) => events.push(`steer_ack:${evt.turnSeq}:${evt.text}`),
        onProgress: (evt) => events.push(`progress:${evt.turnSeq}:${evt.step || evt.text || ''}`),
        onHeartbeat: (evt) => events.push(`hb:${evt.turnSeq}:${evt.phase || ''}`),
        onSay: (text, seq) => events.push(`say:${seq}:${text}`),
      },
    });

    await Promise.resolve();
    await Promise.resolve();

    const ws = MockWebSocket.instances[0];
    expect(ws.url).toBe('wss://auth.imperal.io/v1/voice/live?session_id=sess_remote_42');
    ws.emitOpen();
    expect(JSON.parse(ws.sent[0] as string)).toEqual({
      type: 'hello',
      surface: 'ios',
      voice_mode: 'live',
      mode: 'marathon',
      barge_in_mode: 'steer',
      conversation_id: 'conv_m1',
      session_id: 'sess_remote_42',
    });

    ws.emitJson({ type: 'ready', session_id: 'sess_remote_42', conversation_id: 'conv_m1' });
    await connectPromise;

    ws.emitJson({ type: 'progress', turn_seq: 3, step: 'Running cargo test', phase: 'working' });
    ws.emitJson({ type: 'heartbeat', turn_seq: 3, phase: 'working', elapsed_ms: 12000 });
    ws.emitJson({ type: 'guide', turn_seq: 3, text: 'Тесты почти готовы.' });
    ws.emitJson({
      type: 'stt_final',
      turn_seq: 3,
      text: 'Проверь заодно watchOS',
      steered: true,
    });
    expect(client.sendSteer('И проверь подпись')).toBe(true);
    expect(JSON.parse(ws.sent[ws.sent.length - 1] as string)).toEqual({
      type: 'steer',
      text: 'И проверь подпись',
    });

    expect(events).toEqual([
      'progress:3:Running cargo test',
      'hb:3:working',
      'say:3:Тесты почти готовы.',
      'final:3:steered:Проверь заодно watchOS',
      'steer_ack:3:Проверь заодно watchOS',
    ]);

    client.close();
  });
});
