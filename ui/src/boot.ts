import { api, apiConfig, ApiError } from './api';
import type { SessionInfo } from './types';

function pause(ms: number) {
  return new Promise<void>((resolve) => {
    function wake() {
      window.clearTimeout(timer);
      window.removeEventListener('online', wake);
      resolve();
    }
    const timer = window.setTimeout(wake, ms);
    window.addEventListener('online', wake);
  });
}

/** A restored tab can start before its network. Bound both the waits and
 * the requests, and leave authentication redirects to the API client. */
export async function boot(root: HTMLElement, mount: (session: SessionInfo) => void): Promise<void> {
  apiConfig.build = document.querySelector<HTMLMetaElement>('meta[name="lkb-build"]')?.content ?? '';
  apiConfig.outdated = false;
  const deadline = Date.now() + 16000;
  root.textContent = 'Connecting to the bridge…';
  let reason = 'no network';
  for (const delay of [0, 500, 1000, 2000, 4000, 8000]) {
    if (delay) await pause(Math.min(delay, Math.max(0, deadline - Date.now())));
    const left = deadline - Date.now();
    if (left <= 0) break;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), Math.min(left, 5000));
    let session: SessionInfo;
    try {
      session = await api.get<SessionInfo>('/session', { signal: controller.signal });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'DASHBOARD_OUTDATED') {
        root.replaceChildren();
        return;
      }
      if (e instanceof ApiError && e.status === 401) return;
      reason = e instanceof ApiError && e.status ? `${e.status} ${e.code}` : 'no network';
      continue;
    } finally {
      window.clearTimeout(timer);
    }
    apiConfig.csrfToken = session.csrfToken;
    root.replaceChildren();
    mount(session);
    return;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Try again';
  button.addEventListener('click', () => void boot(root, mount), { once: true });
  root.replaceChildren(`The dashboard could not reach the bridge (${reason}). `, button);
}
