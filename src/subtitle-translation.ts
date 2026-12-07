export type SubtitleProtocol = 'auto' | 'responses' | 'messages';

export function subtitleProtocol(value: unknown): SubtitleProtocol {
  return value === 'messages' || value === 'responses' ? value : 'auto';
}

export function usesSubtitleMessages(protocol: unknown, baseUrl: string, model: string): boolean {
  const selected = subtitleProtocol(protocol);
  return selected === 'messages' || selected === 'auto' && baseUrl === 'https://api.commandcode.ai/provider/v1'
    && model === 'deepseek/deepseek-v4.1-flash';
}

export function subtitleMessagesBody(model: string, instructions: string, text: string, schema: unknown, maxTokens: number) {
  return {
    model,
    stream: true,
    thinking: { type: 'disabled' },
    system: `${instructions}\n仅返回符合以下结构的 JSON 对象：${JSON.stringify(schema)}`,
    messages: [{ role: 'user', content: text }],
    max_tokens: maxTokens,
  };
}

export function subtitleLeadIndex(groups: readonly { endMs: number }[], timeMs: number): number {
  const index = groups.findIndex((group) => group.endMs > timeMs);
  return index < 0 ? groups.length - 1 : index;
}

export function orderedSubtitleChunks<T extends { endMs: number }>(chunks: readonly (readonly T[])[], timeMs: number): readonly (readonly T[])[] {
  const lead = subtitleLeadIndex(chunks.map((chunk) => ({ endMs: chunk.at(-1)?.endMs ?? 0 })), timeMs);
  return lead < 0 ? [] : [...chunks.slice(lead), ...chunks.slice(0, lead).reverse()];
}

export function retryAfterDelay(headers: string | undefined, now = Date.now()): number {
  const value = /^retry-after:\s*([^\r\n]+)/im.exec(headers ?? '')?.[1]?.trim() ?? '';
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) && delay > 0 ? Math.min(delay, 2_147_483_647) : 1000;
}

interface QueuedSubtitleRequest {
  readonly playhead: boolean;
  start(): void;
}

/** Shared by all subtitle sessions, including incremental video continuations. */
export class SubtitleRequestQueue {
  readonly #queue: QueuedSubtitleRequest[] = [];
  #active = 0;
  #background = 0;
  #scheduled = false;

  run<T>(playhead: boolean, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const cancel = (): void => {
        const index = this.#queue.indexOf(task);
        if (index < 0) return;
        this.#queue.splice(index, 1);
        reject(new DOMException('字幕请求已取消', 'AbortError'));
      };
      const task: QueuedSubtitleRequest = {
        playhead,
        start: () => {
          signal.removeEventListener('abort', cancel);
          this.#active += 1;
          if (!playhead) this.#background += 1;
          void Promise.resolve().then(() => {
            signal.throwIfAborted();
            return operation();
          }).then(resolve, reject).finally(() => {
            this.#active -= 1;
            if (!playhead) this.#background -= 1;
            this.#drain();
          });
        },
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.#queue.push(task);
      if (!this.#scheduled) {
        this.#scheduled = true;
        queueMicrotask(() => this.#drain());
      }
    });
  }

  #drain(): void {
    this.#scheduled = false;
    while (this.#active < 6 && this.#queue.length) {
      const playhead = this.#queue.findIndex((entry) => entry.playhead);
      if (playhead < 0 && this.#background >= 2) return;
      this.#queue.splice(Math.max(0, playhead), 1)[0]?.start();
    }
  }
}

const subtitleTimingNames: string[] = [];
let subtitleTimingSequence = 0;

export function reportSubtitleTiming(phase: 'queue' | 'first-playhead-text', start: number, detail: Record<string, boolean>): void {
  const name = `image-insight:subtitle:${phase}:${++subtitleTimingSequence}`;
  try {
    performance.measure(name, { start, end: performance.now(), detail });
    subtitleTimingNames.push(name);
    if (subtitleTimingNames.length > 200) performance.clearMeasures(subtitleTimingNames.shift());
  } catch { /* Timing must not interrupt media playback. */ }
}
