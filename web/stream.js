// 作业事件流：关闭当前 SSE/轮询。
import { state } from './store.js';

export function closeStream() {
  if (state.eventPoll) {
    clearInterval(state.eventPoll);
    state.eventPoll = null;
  }
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

