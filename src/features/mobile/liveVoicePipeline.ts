/**
 * Streaming Live Conversation Pipeline for Webbee Mobile (iOS / Web / Desktop).
 *
 * Minimizes Time-To-First-Audio (TTFA) during Live Conversation turns:
 * 1. `SentenceStreamChunker` incrementally splits incoming SSE LLM tokens into
 *    speakable sentence/clause chunks so TTS starts on the very first sentence
 *    while the LLM is still streaming the rest of the reply.
 * 2. `StreamingVoiceSpeaker` prefetches TTS audio in parallel (bounded concurrency)
 *    and plays chunks back-to-back with zero inter-sentence gap.
 * 3. Instant barge-in (`interrupt()`) invalidates in-flight TTS prefetches via a
 *    monotonic epoch and stops active audio playback immediately.
 */

import { sanitizeSpeakText } from './mobileVoice';

export interface LiveVoiceTurnSignal {
  aborted: boolean;
}

export interface LiveVoiceTurnHooks {
  onDelta?: (delta: string, accumulated: string) => void;
  onPhase?: (phase: string) => void;
  /** Called as soon as the Guide emits a live beat/commentary during the turn. */
  onGuide?: (text: string, phase?: string) => void;
  /** Called immediately when the backend emits a fast spoken `say` phrase (before `done`). */
  onSay?: (text: string) => void;
  /** Called for any raw SSE activity event (`guide`, `thinking`, `progress`, `tool_call`, `tool_result`, `step_started`, `step_finished`, `status`). */
  onActivityEvent?: (event: string, data: Record<string, unknown>) => void;
  /** Called as soon as gateway assigns assistant_message_id (used as turn_id for TTS billing dedup). */
  onTurnId?: (turnId: string) => void;
  signal?: LiveVoiceTurnSignal;
}

export interface SentenceChunkerOptions {
  /** Emit an early clause on comma/semicolon/dash for the very first chunk to slash TTFA. */
  firstClauseMinChars?: number;
  /** Minimum characters before committing a normal sentence boundary. */
  minSentenceChars?: number;
  /** Soft upper bound so individual TTS requests stay small and fast. */
  maxChunkChars?: number;
}

const DEFAULT_CHUNKER_OPTIONS: Required<SentenceChunkerOptions> = {
  firstClauseMinChars: 24,
  minSentenceChars: 10,
  maxChunkChars: 180,
};

/**
 * Incremental streaming text-to-sentence splitter for low-latency TTS.
 */
export class SentenceStreamChunker {
  private buffer = '';
  private emittedCount = 0;
  private readonly opts: Required<SentenceChunkerOptions>;

  constructor(options?: SentenceChunkerOptions) {
    this.opts = {
      firstClauseMinChars: options?.firstClauseMinChars ?? DEFAULT_CHUNKER_OPTIONS.firstClauseMinChars,
      minSentenceChars: options?.minSentenceChars ?? DEFAULT_CHUNKER_OPTIONS.minSentenceChars,
      maxChunkChars: options?.maxChunkChars ?? DEFAULT_CHUNKER_OPTIONS.maxChunkChars,
    };
  }

  /** Push a new streamed token delta and return any complete speakable chunks ready for TTS. */
  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    return this.extractReadyChunks(false);
  }

  /** Flush any remaining buffered text when the LLM stream completes. */
  flush(): string[] {
    return this.extractReadyChunks(true);
  }

  reset(): void {
    this.buffer = '';
    this.emittedCount = 0;
  }

  private extractReadyChunks(isFinal: boolean): string[] {
    const out: string[] = [];

    while (this.buffer.length > 0) {
      const cutIdx = this.findSplitIndex(isFinal);
      if (cutIdx < 0) break;

      const raw = this.buffer.slice(0, cutIdx);
      this.buffer = this.buffer.slice(cutIdx).replace(/^\s+/, '');

      const clean = sanitizeSpeakText(raw)
        .replace(/\s+([.,!?;:])/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
      if (clean) {
        this.emittedCount += 1;
        out.push(clean);
      }
    }

    return out;
  }

  private findSplitIndex(isFinal: boolean): number {
    const buf = this.buffer;
    if (!buf.trim()) {
      if (isFinal) {
        this.buffer = '';
      }
      return -1;
    }

    // 1. Strong sentence boundary: . ! ? … followed by whitespace or newline (avoid splitting decimals like 3.14)
    for (let i = 0; i < buf.length - 1; i += 1) {
      const ch = buf[i];
      const next = buf[i + 1];
      if ((ch === '.' || ch === '!' || ch === '?' || ch === '…') && /\s/.test(next)) {
        // Avoid splitting numbers like "1. " list prefix or decimals like "3.5"
        const prev = i > 0 ? buf[i - 1] : '';
        if (ch === '.' && /\d/.test(prev) && i < 4) continue;
        const candidate = buf.slice(0, i + 1).trim();
        if (candidate.length >= this.opts.minSentenceChars) {
          return i + 1;
        }
      }
    }

    // 2. Paragraph break (double newline) or single newline with enough spoken content
    const paraIdx = buf.indexOf('\n\n');
    if (paraIdx >= this.opts.minSentenceChars) {
      return paraIdx + 2;
    }
    const nlIdx = buf.indexOf('\n');
    if (nlIdx >= 36) {
      return nlIdx + 1;
    }

    // 3. First-chunk ultra-low-latency clause split on comma/semicolon/colon/em-dash
    if (this.emittedCount === 0 && buf.length >= this.opts.firstClauseMinChars) {
      for (let i = this.opts.firstClauseMinChars - 1; i < buf.length - 1; i += 1) {
        const ch = buf[i];
        const next = buf[i + 1];
        if ((ch === ',' || ch === ';' || ch === ':' || ch === '—' || ch === '–') && /\s/.test(next)) {
          return i + 1;
        }
      }
      // 3b. Early word-boundary cut if the opening phrase has no punctuation after 64+ chars
      const earlyWordThreshold = Math.max(64, this.opts.firstClauseMinChars + 28);
      if (buf.length >= earlyWordThreshold) {
        const spaceIdx = buf.lastIndexOf(' ', earlyWordThreshold);
        if (spaceIdx >= this.opts.firstClauseMinChars) {
          return spaceIdx + 1;
        }
      }
    }

    // 4. Hard upper bound for very long run-on sentences: split cleanly at last whitespace
    if (buf.length >= this.opts.maxChunkChars) {
      const spaceIdx = buf.lastIndexOf(' ', this.opts.maxChunkChars);
      if (spaceIdx >= this.opts.minSentenceChars) {
        return spaceIdx + 1;
      }
      return this.opts.maxChunkChars;
    }

    // 5. Stream ended -> emit everything remaining
    if (isFinal) {
      return buf.length;
    }

    return -1;
  }
}

export interface SynthesizedAudioChunk {
  base64: string;
  contentType: string;
  /** Optional pre-decoded WebAudio buffer for zero-gap scheduled playback. */
  decoded?: AudioBuffer | null;
}

export interface StreamingSpeakerCallbacks {
  synthesize: (text: string) => Promise<SynthesizedAudioChunk | null>;
  /** Optional parallel pre-decoder called during prefetch before the previous chunk ends. */
  decode?: (audio: SynthesizedAudioChunk) => Promise<AudioBuffer | null>;
  play: (audio: SynthesizedAudioChunk) => Promise<void>;
  stopPlayback: () => void;
  onSpeakingStart?: () => void;
  onError?: (err: Error) => void;
}

interface QueuedChunk {
  text: string;
  epoch: number;
  synthPromise: Promise<SynthesizedAudioChunk | null> | null;
}

/**
 * Pipelined TTS prefetch + sequential playback controller with instant barge-in.
 */
export class StreamingVoiceSpeaker {
  private readonly callbacks: StreamingSpeakerCallbacks;
  private readonly prefetchAhead: number;
  private queue: QueuedChunk[] = [];
  private epoch = 0;
  private draining = false;
  private spokeAny = false;
  private idleResolvers: Array<() => void> = [];

  constructor(callbacks: StreamingSpeakerCallbacks, prefetchAhead = 2) {
    this.callbacks = callbacks;
    this.prefetchAhead = Math.max(1, prefetchAhead);
  }

  get hasSpoken(): boolean {
    return this.spokeAny;
  }

  /** Enqueue a speakable sentence/clause; immediately begins prefetching TTS audio. */
  enqueue(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    const item: QueuedChunk = {
      text: clean,
      epoch: this.epoch,
      synthPromise: null,
    };
    this.queue.push(item);
    this.schedulePrefetches();
    if (!this.draining) {
      void this.drain();
    }
  }

  /** Instantly cancel all queued/in-flight chunks and stop active audio playback (barge-in). */
  interrupt(): void {
    this.epoch += 1;
    this.queue = [];
    this.callbacks.stopPlayback();
    this.resolveIdleIfDone();
  }

  /** Reset spoken flag for a fresh turn without dropping active epoch safety. */
  resetTurn(): void {
    this.interrupt();
    this.spokeAny = false;
  }

  /** Wait until all currently queued chunks finish playing (or are interrupted). */
  waitForIdle(): Promise<void> {
    if (!this.draining && this.queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private prepareChunk(item: QueuedChunk): Promise<SynthesizedAudioChunk | null> {
    const raw = this.callbacks.synthesize(item.text);
    const decodeFn = this.callbacks.decode;
    const withDecode = decodeFn
      ? raw.then(async (audio) => {
          if (!audio || !audio.base64 || item.epoch !== this.epoch) return audio;
          if (!audio.decoded) {
            const decoded = await decodeFn(audio);
            if (decoded && item.epoch === this.epoch) {
              return { ...audio, decoded: decoded };
            }
          }
          return audio;
        })
      : raw;
    return withDecode.catch((err) => {
      if (item.epoch === this.epoch) {
        this.callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
      return null;
    });
  }

  private schedulePrefetches(): void {
    let activeCount = 0;
    for (const item of this.queue) {
      if (item.epoch !== this.epoch) continue;
      if (item.synthPromise) {
        activeCount += 1;
        continue;
      }
      if (activeCount >= this.prefetchAhead) break;
      activeCount += 1;
      item.synthPromise = this.prepareChunk(item);
    }
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;

    try {
      while (this.queue.length > 0) {
        this.schedulePrefetches();
        const next = this.queue.shift();
        if (!next || next.epoch !== this.epoch) continue;

        const synth = next.synthPromise ?? this.prepareChunk(next);

        // Start prefetching upcoming chunks while awaiting/playing current chunk
        this.schedulePrefetches();

        const audio = await synth;
        if (next.epoch !== this.epoch) break;
        if (!audio || !audio.base64) continue;

        if (!this.spokeAny) {
          this.spokeAny = true;
          this.callbacks.onSpeakingStart?.();
        }
        await this.callbacks.play(audio);
        if (next.epoch !== this.epoch) break;
      }
    } catch (err) {
      this.callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.draining = false;
      this.resolveIdleIfDone();
    }
  }

  private resolveIdleIfDone(): void {
    if (!this.draining && this.queue.length === 0 && this.idleResolvers.length > 0) {
      const resolvers = this.idleResolvers;
      this.idleResolvers = [];
      for (const r of resolvers) r();
    }
  }
}

export interface BrowserLiveVoiceTransport {
  streamChatTurn: (
    assistantMessageId: string,
    options: {
      after?: string;
      signal?: AbortSignal;
      onEvent?: (evt: { id: string; event: string; data: Record<string, unknown> }) => void;
      onError?: (err: Error) => void;
      onDone?: () => void;
    }
  ) => Promise<{ lastId: string; closedByEof: boolean; events: string[] }>;
  pollChatTurnLive: (
    assistantMessageId: string,
    after?: string
  ) => Promise<{
    assistant_message_id?: string;
    phase?: string;
    text?: string;
    content?: string;
    delta?: string;
    done?: boolean;
    error?: string | null;
    cursor?: string;
  }>;
  getChatMessages?: (limit?: number) => Promise<Record<string, unknown>>;
}

function extractMessageContentFromHistory(
  payload: Record<string, unknown> | null | undefined,
  assistantMessageId: string
): string {
  if (!payload || typeof payload !== "object") return "";
  const raw =
    (Array.isArray(payload.messages) && payload.messages) ||
    (Array.isArray(payload.items) && payload.items) ||
    [];
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (String(rec.id || "") === assistantMessageId) {
      const txt = String(rec.content || rec.text || "").trim();
      if (txt) return txt;
    }
  }
  return "";
}

/**
 * Browser / PWA Live Voice turn consumer:
 * 1. Primary path: SSE /v1/chat/turn/{id}/stream with incremental token & done.content delivery.
 * 2. Fallback path: /v1/chat/turn/{id}/live polling if SSE closes before done or throws.
 * 3. Safety net: if done arrives with empty text (e.g. /live omitted done.content), recovers the
 *    persisted assistant message via /v1/chat/messages so replies are never silently dropped.
 */
export async function streamBrowserLiveVoiceTurn(
  assistantMessageId: string,
  transport: BrowserLiveVoiceTransport,
  hooks?: LiveVoiceTurnHooks,
  options?: { timeoutMs?: number; pollIntervalMs?: number }
): Promise<string> {
  const timeoutMs = options?.timeoutMs ?? 90_000;
  const pollIntervalMs = options?.pollIntervalMs ?? 250;

  let cursor = "0-0";
  let accumulated = "";
  let sawDone = false;
  let streamError: Error | null = null;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const abortPollId = setInterval(() => {
    if (hooks?.signal?.aborted) {
      controller.abort();
    }
  }, 100);

  const emitTail = (fullText: string) => {
    if (!fullText) return;
    if (fullText.length > accumulated.length && fullText.startsWith(accumulated)) {
      const tail = fullText.slice(accumulated.length);
      accumulated = fullText;
      if (tail) hooks?.onDelta?.(tail, accumulated);
    } else if (!accumulated) {
      accumulated = fullText;
      hooks?.onDelta?.(fullText, accumulated);
    } else if (fullText.length > accumulated.length) {
      accumulated = fullText;
      hooks?.onDelta?.(fullText, accumulated);
    }
  };

  try {
    const res = await transport.streamChatTurn(assistantMessageId, {
      after: cursor,
      signal: controller.signal,
      onEvent: (evt) => {
        if (hooks?.signal?.aborted) {
          controller.abort();
          return;
        }
        if (evt.id && /^[0-9]+-[0-9]+$/.test(evt.id)) {
          cursor = evt.id;
        }
        const data = evt.data || {};
        if (
          evt.event === "status" ||
          evt.event === "guide" ||
          evt.event === "thinking" ||
          evt.event === "progress" ||
          evt.event === "tool_call" ||
          evt.event === "tool_result" ||
          evt.event === "step_started" ||
          evt.event === "step_finished"
        ) {
          hooks?.onActivityEvent?.(evt.event, data);
        }
        if (evt.event === "status") {
          hooks?.onPhase?.(String(data.phase || "working"));
        } else if (evt.event === "guide") {
          const guideText = String(data.text || data.message || data.summary || "").trim();
          const guidePhase = data.phase ? String(data.phase) : undefined;
          if (guidePhase) {
            hooks?.onPhase?.(guidePhase);
          }
          if (guideText) {
            hooks?.onGuide?.(guideText, guidePhase);
          }
        } else if (evt.event === "say") {
          const sayText = String(data.text || data.delta || data.content || data.message || "").trim();
          if (sayText) {
            hooks?.onSay?.(sayText);
          }
        } else if (evt.event === "token") {
          const delta = String(data.delta || data.text || "");
          if (delta) {
            accumulated += delta;
            hooks?.onDelta?.(delta, accumulated);
          }
        } else if (evt.event === "done") {
          sawDone = true;
          const finalContent = String(data.content || data.text || accumulated || "");
          emitTail(finalContent);
        } else if (evt.event === "error") {
          streamError = new Error(String(data.error || "Voice stream error"));
        }
      },
      onError: (err) => {
        if (!hooks?.signal?.aborted) {
          streamError = err;
        }
      },
    });
    if (res?.lastId && /^[0-9]+-[0-9]+$/.test(res.lastId)) {
      cursor = res.lastId;
    }
  } catch (err) {
    if (!hooks?.signal?.aborted && !sawDone) {
      streamError = err instanceof Error ? err : new Error(String(err));
    }
  } finally {
    clearTimeout(timeoutId);
    clearInterval(abortPollId);
  }

  if (hooks?.signal?.aborted) {
    return "";
  }

  if (sawDone) {
    if (!accumulated.trim() && transport.getChatMessages) {
      try {
        const hist = await transport.getChatMessages(20);
        const recovered = extractMessageContentFromHistory(hist, assistantMessageId);
        if (recovered) emitTail(recovered);
      } catch {
        // best-effort recovery
      }
    }
    return accumulated.trim();
  }

  // Fallback to /live polling if SSE closed prematurely or failed before done
  const fallbackDeadline = Date.now() + Math.min(timeoutMs, 30_000);
  while (Date.now() < fallbackDeadline && !hooks?.signal?.aborted) {
    const poll = await transport.pollChatTurnLive(assistantMessageId, cursor);
    if (poll?.cursor) cursor = poll.cursor;
    if (poll?.phase) hooks?.onPhase?.(String(poll.phase));
    const full = poll?.text || poll?.content;
    if (typeof full === "string" && full.length > accumulated.length) {
      emitTail(full);
    } else if (typeof poll?.delta === "string" && poll.delta.length > 0) {
      accumulated += poll.delta;
      hooks?.onDelta?.(poll.delta, accumulated);
    }
    if (poll?.error) {
      throw new Error(String(poll.error));
    }
    if (poll?.done) {
      if (!accumulated.trim() && transport.getChatMessages) {
        try {
          const hist = await transport.getChatMessages(20);
          const recovered = extractMessageContentFromHistory(hist, assistantMessageId);
          if (recovered) emitTail(recovered);
        } catch {
          // best-effort recovery
        }
      }
      return accumulated.trim();
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  if (!accumulated.trim() && streamError) {
    throw streamError;
  }
  return accumulated.trim();
}


/**
 * Parses a Stage 2 full-duplex WS (/v1/voice/live) binary audio frame:
 * [4-byte big-endian uint32 turn_seq][raw 24kHz mono s16le PCM payload].
 */
export interface Stage2BinaryAudioFrame {
  turnSeq: number;
  pcm16: Uint8Array;
}

export function parseStage2BinaryAudioFrame(data: ArrayBuffer): Stage2BinaryAudioFrame | null {
  if (!data || data.byteLength <= 4) return null;
  const view = new DataView(data);
  const turnSeq = view.getUint32(0, false);
  const pcm16 = new Uint8Array(data, 4);
  return { turnSeq, pcm16 };
}
