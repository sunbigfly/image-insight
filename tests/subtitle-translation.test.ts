import { expect, it } from 'vitest';
import { orderedSubtitleChunks, retryAfterDelay, SubtitleRequestQueue, subtitleMessagesBody, usesSubtitleMessages } from '../src/subtitle-translation';

it('starts with the playback chunk, translates ahead, and still covers earlier subtitles', () => {
  const chunks = [[{ endMs: 100 }], [{ endMs: 200 }], [{ endMs: 300 }], [{ endMs: 400 }]];
  expect(orderedSubtitleChunks(chunks, 210)).toEqual([chunks[2], chunks[3], chunks[1], chunks[0]]);
  expect(orderedSubtitleChunks(chunks, 400)).toEqual([...chunks].reverse());
  expect(orderedSubtitleChunks([], 0)).toEqual([]);
});

it('uses the verified text route by default and keeps manual routing available', () => {
  const base = 'https://api.commandcode.ai/provider/v1';
  const model = 'deepseek/deepseek-v4.1-flash';
  expect(usesSubtitleMessages('auto', base, model)).toBe(true);
  expect(usesSubtitleMessages('responses', base, model)).toBe(false);
  expect(usesSubtitleMessages('auto', base, `${model}-fast`)).toBe(false);
  expect(subtitleMessagesBody(model, 'Translate', '[0] text', { type: 'object' }, 7000)).toMatchObject({
    thinking: { type: 'disabled' }, stream: true, messages: [{ role: 'user', content: '[0] text' }],
  });
});

it('uses Retry-After seconds and dates, including when the response has other headers', () => {
  expect(retryAfterDelay('content-type: application/json\r\nRetry-After: 3\r\n')).toBe(3000);
  expect(retryAfterDelay('Retry-After: Thu, 01 Jan 1970 00:00:07 GMT', 1000)).toBe(6000);
  expect(retryAfterDelay(undefined)).toBe(1000);
});

it('starts the playhead first across sessions, limits background requests and drops cancelled queue entries', async () => {
  const queue = new SubtitleRequestQueue();
  const signal = new AbortController().signal;
  const cancelled = new AbortController();
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const operation = (name: string) => () => new Promise<void>((resolve) => { started.push(name); finish.set(name, resolve); });
  const first = queue.run(false, signal, operation('background-one'));
  const second = queue.run(false, signal, operation('background-two'));
  const queued = queue.run(false, cancelled.signal, operation('cancelled'));
  const top = queue.run(true, signal, operation('playhead'));
  const rejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  cancelled.abort();
  await rejected;
  expect(started).toEqual(['playhead', 'background-one', 'background-two']);
  for (const resolve of finish.values()) resolve();
  await Promise.all([first, second, top]);
});

it('reserves at most six simultaneous AI subtitle requests across active videos', async () => {
  const queue = new SubtitleRequestQueue();
  const signal = new AbortController().signal;
  let active = 0;
  let peak = 0;
  await Promise.all(Array.from({ length: 9 }, () => queue.run(true, signal, async () => {
    active += 1;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active -= 1;
  })));
  expect(peak).toBe(6);
});
