import { describe, expect, it, vi } from 'vitest';
import {
  SentenceStreamChunker,
  StreamingVoiceSpeaker,
  parseStage2BinaryAudioFrame,
  streamBrowserLiveVoiceTurn,
  type SynthesizedAudioChunk,
} from '../liveVoicePipeline';

describe('liveVoicePipeline — ultra-low-latency streaming voice engine', () => {
  it('splits streamed RU/EN tokens into sentence chunks incrementally and flushes tail', () => {
    const chunker = new SentenceStreamChunker();
    expect(chunker.push('Привет! ')).toEqual([]); // shorter than minSentenceChars (14)
    expect(chunker.push('Я уже смотрю твои задачи. ')).toEqual([
      'Привет! Я уже смотрю твои задачи.',
    ]);
    expect(chunker.push('Всё готово к работе')).toEqual([]);
    expect(chunker.flush()).toEqual(['Всё готово к работе']);
  });

  it('splits the very first long clause on comma to minimize time-to-first-audio', () => {
    const chunker = new SentenceStreamChunker({ firstClauseMinChars: 36 });
    const chunks = chunker.push(
      'Хорошо, я уже проверяю все активные серверы в кластере, и сразу скажу результат.'
    );
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0]).toBe('Хорошо, я уже проверяю все активные серверы в кластере,');
    const tail = chunker.flush();
    expect(tail).toEqual(['и сразу скажу результат.']);
  });

  it('strips markdown and proof labels before emitting TTS chunks', () => {
    const chunker = new SentenceStreamChunker();
    const first = chunker.push('**Готово!** Сервер в порядке [L3 checked]. ');
    expect(first).toEqual(['Готово! Сервер в порядке.']);
  });

  it('prefetches chunk #2 TTS in parallel while chunk #1 is still playing and preserves order', async () => {
    const synthCalls: string[] = [];
    const played: string[] = [];

    let releaseFirstPlay!: () => void;
    const firstPlayGate = new Promise<void>((resolve) => {
      releaseFirstPlay = resolve;
    });

    const speaker = new StreamingVoiceSpeaker(
      {
        synthesize: async (text): Promise<SynthesizedAudioChunk> => {
          synthCalls.push(text);
          return { base64: `b64:${text}`, contentType: 'audio/mpeg' };
        },
        play: async (audio) => {
          played.push(audio.base64);
          if (audio.base64 === 'b64:First sentence.') {
            await firstPlayGate;
          }
        },
        stopPlayback: vi.fn(),
      },
      2
    );

    speaker.enqueue('First sentence.');
    speaker.enqueue('Second sentence.');

    // Allow microtasks to fire both prefetches while first chunk is still blocked in playback
    await Promise.resolve();
    await Promise.resolve();

    expect(synthCalls).toEqual(['First sentence.', 'Second sentence.']);
    expect(played).toEqual(['b64:First sentence.']);

    releaseFirstPlay();
    await speaker.waitForIdle();

    expect(played).toEqual(['b64:First sentence.', 'b64:Second sentence.']);
    expect(speaker.hasSpoken).toBe(true);
  });

  it('supports instant barge-in interrupt() cancelling queued chunks without playing them', async () => {
    const stopPlayback = vi.fn();
    const played: string[] = [];

    let releaseFirstPlay!: () => void;
    const firstPlayGate = new Promise<void>((resolve) => {
      releaseFirstPlay = resolve;
    });

    const speaker = new StreamingVoiceSpeaker({
      synthesize: async (text) => ({ base64: `b64:${text}`, contentType: 'audio/mpeg' }),
      play: async (audio) => {
        played.push(audio.base64);
        await firstPlayGate;
      },
      stopPlayback,
    });

    speaker.enqueue('One.');
    speaker.enqueue('Two.');

    await Promise.resolve();
    await Promise.resolve();

    speaker.interrupt();
    releaseFirstPlay();
    await speaker.waitForIdle();

    expect(stopPlayback).toHaveBeenCalledTimes(1);
    expect(played).toEqual(['b64:One.']);
  });

  it('streams browser/PWA Live Voice turn via SSE and delivers done.content even without token frames', async () => {
    const phases: string[] = [];
    const deltas: string[] = [];
    const pollSpy = vi.fn();

    const reply = await streamBrowserLiveVoiceTurn(
      'msg_asst_1',
      {
        streamChatTurn: async (_id, opts) => {
          opts.onEvent?.({ id: '1-0', event: 'status', data: { phase: 'context' } });
          opts.onEvent?.({
            id: '2-0',
            event: 'done',
            data: { content: 'Ты сейчас в Webbee Mobile на iPhone.' },
          });
          return { lastId: '2-0', closedByEof: true, events: ['status', 'done'] };
        },
        pollChatTurnLive: pollSpy,
      },
      {
        onPhase: (p) => phases.push(p),
        onDelta: (d) => deltas.push(d),
      }
    );

    expect(reply).toBe('Ты сейчас в Webbee Mobile на iPhone.');
    expect(phases).toEqual(['context']);
    expect(deltas).toEqual(['Ты сейчас в Webbee Mobile на iPhone.']);
    expect(pollSpy).not.toHaveBeenCalled();
  });

  it('falls back to /live and recovers persisted assistant content when /live returns done with empty delta', async () => {
    const deltas: string[] = [];
    const reply = await streamBrowserLiveVoiceTurn(
      'msg_asst_empty_live',
      {
        streamChatTurn: async () => {
          throw new Error('SSE connection dropped');
        },
        pollChatTurnLive: async () => ({
          assistant_message_id: 'msg_asst_empty_live',
          phase: 'render',
          delta: '',
          done: true,
          error: '',
          cursor: '99-0',
        }),
        getChatMessages: async () => ({
          messages: [
            { id: 'msg_user_1', role: 'user', content: 'Привет' },
            {
              id: 'msg_asst_empty_live',
              role: 'assistant',
              content: 'Восстановленный ответ Webbee.',
            },
          ],
        }),
      },
      {
        onDelta: (d) => deltas.push(d),
      },
      { pollIntervalMs: 5 }
    );

    expect(reply).toBe('Восстановленный ответ Webbee.');
    expect(deltas).toEqual(['Восстановленный ответ Webbee.']);
  });

  it('pre-decodes prefetched TTS chunks in parallel and parses Stage 2 binary PCM frames', async () => {
    const decodedOrder: string[] = [];
    const playedDecoded: unknown[] = [];

    const speaker = new StreamingVoiceSpeaker(
      {
        synthesize: async (text) => ({ base64: `b64:${text}`, contentType: 'audio/mpeg' }),
        decode: async (audio) => {
          decodedOrder.push(audio.base64);
          return { fakeBuffer: audio.base64 } as unknown as AudioBuffer;
        },
        play: async (audio) => {
          playedDecoded.push(audio.decoded);
        },
        stopPlayback: vi.fn(),
      },
      2
    );

    speaker.enqueue('Первое предложение.');
    speaker.enqueue('Второе предложение.');
    await speaker.waitForIdle();

    expect(decodedOrder).toEqual(['b64:Первое предложение.', 'b64:Второе предложение.']);
    expect(playedDecoded).toEqual([
      { fakeBuffer: 'b64:Первое предложение.' },
      { fakeBuffer: 'b64:Второе предложение.' },
    ]);

    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setUint32(0, 42, false);
    dv.setInt16(4, 1234, true);
    dv.setInt16(6, -1234, true);
    const parsed = parseStage2BinaryAudioFrame(buf);
    expect(parsed).not.toBeNull();
    expect(parsed?.turnSeq).toBe(42);
    expect(parsed?.pcm16.byteLength).toBe(4);
    expect(parseStage2BinaryAudioFrame(new ArrayBuffer(4))).toBeNull();
  });
});
