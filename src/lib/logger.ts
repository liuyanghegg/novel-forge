import { redactSecrets } from './redact';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogEntry = {
  id: string;
  ts: number;
  level: LogLevel;
  scope: string;
  message: string;
  data?: string;
};

const MAX_ENTRIES = 500;
const entries: LogEntry[] = [];
const listeners = new Set<(list: LogEntry[]) => void>();

let sink: ((entry: LogEntry) => void) | null = null;
let sequence = 0;

/** 落盘由外部注入，避免日志模块反向依赖 expo-file-system。 */
export function setLogSink(next: ((entry: LogEntry) => void) | null): void {
  sink = next;
}

function safeStringify(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    if (!text) return String(value);
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  } catch {
    return '"[unserializable]"';
  }
}

function notify(): void {
  const snapshot = [...entries];
  for (const listener of listeners) listener(snapshot);
}

function emit(level: LogLevel, scope: string, message: string, data?: unknown): LogEntry {
  sequence += 1;
  const entry: LogEntry = {
    id: `log_${Date.now().toString(36)}_${sequence}`,
    ts: Date.now(),
    level,
    scope,
    message,
    data: data === undefined ? undefined : redactSecrets(safeStringify(data)),
  };

  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();

  if (level === 'error') {
    console.error(`[${scope}] ${message}`, entry.data ?? '');
  } else if (level === 'warn') {
    console.warn(`[${scope}] ${message}`, entry.data ?? '');
  } else if (level === 'info') {
    console.log(`[${scope}] ${message}`, entry.data ?? '');
  }

  notify();

  if (sink && (level === 'error' || level === 'warn')) {
    try {
      sink(entry);
    } catch {
      // 落盘失败不影响主流程
    }
  }

  return entry;
}

export const logger = {
  debug: (scope: string, message: string, data?: unknown) => emit('debug', scope, message, data),
  info: (scope: string, message: string, data?: unknown) => emit('info', scope, message, data),
  warn: (scope: string, message: string, data?: unknown) => emit('warn', scope, message, data),
  error: (scope: string, message: string, data?: unknown) => emit('error', scope, message, data),
};

export function getLogs(): LogEntry[] {
  return [...entries];
}

export function clearLogs(): void {
  entries.length = 0;
  notify();
}

export function subscribeLogs(listener: (list: LogEntry[]) => void): () => void {
  listeners.add(listener);
  listener([...entries]);
  return () => {
    listeners.delete(listener);
  };
}

export function installGlobalErrorHandler(): void {
  const errorUtils = (globalThis as { ErrorUtils?: { setGlobalHandler?: (fn: unknown) => void; getGlobalHandler?: () => unknown } })
    .ErrorUtils;
  if (!errorUtils?.setGlobalHandler) return;

  const previous = errorUtils.getGlobalHandler?.();
  errorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
    const err = error as Error | undefined;
    logger.error('global', isFatal ? '致命错误' : '未捕获错误', {
      message: err?.message,
      stack: err?.stack?.slice(0, 1500),
    });
    if (typeof previous === 'function') {
      (previous as (e: unknown, f?: boolean) => void)(error, isFatal);
    }
  });
}