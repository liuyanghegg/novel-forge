// 纯格式化与 HTML 转义工具（无副作用，可独立复用）。

export const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export const fmtTime = (ts) => (ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '—');
export const fmtNum = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('zh-CN'));

export function statusTag(status) {
  const map = {
    canonical: ['ok', '已落地'],
    pending_qa: ['warn', '校验中'],
    pending_qa_blocked: ['danger', '被门禁拦下'],
    rejected: ['danger', '被打回'],
    blueprint_ready: ['warn', '待写作'],
    planned: ['warn', '已规划'],
    draft: ['warn', '草稿'],
    running: ['run', '进行中'],
    paused: ['warn', '等待确认'],
    queued: ['warn', '排队中'],
    done: ['ok', '完成'],
    failed: ['danger', '失败'],
    interrupted: ['danger', '已中断'],
    cancelled: ['danger', '已取消'],
  };
  const [cls, label] = map[status] ?? ['', status ?? '—'];
  return `<span class="tag ${cls}">${esc(label)}</span>`;
}
