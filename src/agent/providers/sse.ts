import type { SseEvent } from './types';

/**
 * 增量 SSE 分帧：一次 chunk 可能包含半个事件，也可能包含多个事件。
 * 返回的函数持有跨 chunk 缓冲，调用方只需按到达顺序喂入。
 */
export function createSseParser(): (chunk: string) => SseEvent[] {
  let buffer = '';

  return (chunk: string): SseEvent[] => {
    buffer += chunk.replace(/\r\n/g, '\n');
    const events: SseEvent[] = [];

    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const event = parseBlock(block);
      if (event) events.push(event);
      boundary = buffer.indexOf('\n\n');
    }

    return events;
  };
}

function parseBlock(block: string): SseEvent | null {
  if (block.trim().length === 0) return null;

  let eventName: string | undefined;
  const dataLines: string[] = [];

  for (const line of block.split('\n')) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  }

  if (dataLines.length === 0) return null;
  return { event: eventName, data: dataLines.join('\n') };
}

export function safeJsonParse<T>(input: string): T | null {
  try {
    return JSON.parse(input) as T;
  } catch {
    return null;
  }
}