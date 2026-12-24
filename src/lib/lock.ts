/**
 * 按 key 串行化异步任务。
 * 用于「读-改-写」类操作：并发调用时先后顺序执行，避免读到同一个中间状态。
 */
const chains = new Map<string, Promise<unknown>>();

export function withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  chains.set(
    key,
    next.catch(() => undefined)
  );
  return next;
}