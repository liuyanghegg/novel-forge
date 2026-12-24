import { state } from './store.js';
import { createApi, readCsrfCookie } from './lib/api.js';

export function csrfToken() {
  if (state.csrf) return state.csrf;
  state.csrf = readCsrfCookie();
  return state.csrf;
}

export const api = createApi({
  getCsrf: csrfToken,
  onUnauthorized: () => {
    state.user = null;
    window.dispatchEvent(new Event('nf:unauthorized'));
  },
});
