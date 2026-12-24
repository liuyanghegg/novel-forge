// 统一 JSON 请求封装：自动带 CSRF、解析错误、401 回调。
export function readCsrfCookie() {
  const match = document.cookie.match(/(?:^|;\s*)nf_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

export function createApi({ getCsrf = () => '', onUnauthorized } = {}) {
  return async function api(path, options = {}) {
    const init = {
      method: options.method ?? 'GET',
      headers: { ...(options.headers ?? {}) },
      credentials: 'same-origin',
    };
    if (init.method !== 'GET' && init.method !== 'HEAD') {
      init.headers['X-CSRF-Token'] = getCsrf() || readCsrfCookie();
      if (options.body !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(options.body);
      }
    }
    const res = await fetch(path, init);
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    if (res.status === 401 && !path.startsWith('/api/auth/login')) {
      onUnauthorized?.();
      throw new Error('未登录');
    }
    if (!res.ok) {
      throw new Error((payload && payload.error) || `请求失败（${res.status}）`);
    }
    return payload;
  };
}
