import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLiveVoiceWsUrl, LiveVoiceWsClient } from '../liveVoiceWs';
import { streamBrowserLiveVoiceTurn } from '../liveVoicePipeline';

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  binaryType: BinaryType = 'blob';
  sent: Array<string | ArrayBuffer> = [];

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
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

  it('builds canonical wss:// /v1/voice/live URL with ticket query parameter', () => {
    expect(buildLiveVoiceWsUrl('https://auth.imperal.io/', 'tk_abc123')).toBe(
      'wss://auth.imperal.io/v1/voice/live?ticket=tk_abc123'
    );
    expect(buildLiveVoiceWsUrl('http://127.0.0.1:8080', 'tk_local')).toBe(
      'ws://127.0.0.1:8080/v1/voice/live?ticket=tk_local'
    );
    expect(
      buildLiveVoiceWsUrl('https://auth.imperal.io', 'tk_override', 'wss://edge.imperal.io/v1/voice/live')
    ).toBe('wss://edge.imperal.io/v1/voice/live?ticket=tk_override');
  });

  it('performs full-duplex handshake, streams PCM16, and dispatches stt_partial, turn_start, binary TTS, and turn_done', async () => {
    const events: string[] = [];
    const client = new LiveVoiceWsClient();

    const connectPromise = client.connect({
      fetchTicket: async () => ({
        ticket: 'tk_live_1',
        gateway_url: 'https://auth.imperal.io',
      }),
      conversationId: 'conv_123',
      voice: 'alloy',
      surface: 'ios-phone',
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
    expect(ws.url).toBe('wss://auth.imperal.io/v1/voice/live?ticket=tk_live_1');

    ws.emitOpen();
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0] as string)).toEqual({
      type: 'hello',
      surface: 'ios-phone',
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
});
