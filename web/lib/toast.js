// 全局轻提示。kind: 'ok' | 'error' | 'info' | 'busy'
export function toast(message, kind = 'info', ms) {
  let host = document.getElementById('toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toast-host';
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const life = ms ?? (kind === 'error' ? 6000 : kind === 'busy' ? 0 : 3200);
  const remove = () => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 220);
  };
  if (life > 0) setTimeout(remove, life);
  return { close: remove, update: (text, k) => { el.textContent = text; if (k) el.className = `toast toast-${k} show`; } };
}
