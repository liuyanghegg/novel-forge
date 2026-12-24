import type { JobEvent } from './jobs';

/**
 * Server-Sent Events：单事件一行 `data: {...}`，事件名走 `event:` 字段。
 * 客户端断线重连时用 `Last-Event-ID` 续传（seq 单调递增）。
 */
export type SseWriter = {
  send(event: JobEvent): void;
  heartbeat(): void;
  close(): void;
  readonly closed: boolean;
};

export function createSseWriter(res: import('node:http').ServerResponse, retryMs = 3000): SseWriter {
  let closed = false;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`retry: ${retryMs}\n\n`);

  return {
    get closed() {
      return closed;
    },
    send(event) {
      if (closed) return;
      const payload = JSON.stringify({ seq: event.seq, type: event.type, message: event.message, payload: event.payload, createdAt: event.createdAt });
      res.write(`id: ${event.seq}\n`);
      res.write(`event: ${event.type}\n`);
      res.write(`data: ${payload}\n\n`);
    },
    heartbeat() {
      if (closed) return;
      res.write(': keep-alive\n\n');
    },
    close() {
      if (closed) return;
      closed = true;
      res.write('event: end\ndata: {"type":"end"}\n\n');
      res.end();
    },
  };
}