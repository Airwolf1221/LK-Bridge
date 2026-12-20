// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boot } from '../../ui/src/boot';
import { apiConfig } from '../../ui/src/api';
const good = () => Response.json({ csrfToken: 'ready' });
const failed = (status = 503) => Response.json({ error: { code: 'OFFLINE' } }, { status });
function tab() {
  const fetch = vi.fn<typeof window.fetch>();
  vi.stubGlobal('fetch', fetch);
  const root = document.createElement('div');
  const mount = vi.fn();
  return { fetch, root, mount, load: () => boot(root, mount) };
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  apiConfig.csrfToken = '';
});
it('connects on the third attempt and clears the start-up message', async () => {
  const { fetch, root, mount, load } = tab();
  fetch.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(failed()).mockResolvedValueOnce(good());
  const done = load();
  expect(root.textContent).toBe('Connecting to the bridge…');
  await vi.advanceTimersByTimeAsync(1499);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await done;
  expect(mount).toHaveBeenCalledTimes(1);
  expect(apiConfig.csrfToken).toBe('ready');
  expect(root.textContent).toBe('');
});
it('sends a 401 to sign-in immediately', async () => {
  const { fetch, mount, load } = tab();
  const redirect = vi.spyOn(apiConfig, 'onUnauthenticated').mockImplementation(() => {});
  fetch.mockResolvedValueOnce(failed(401));
  await load();
  expect(redirect).toHaveBeenCalledOnce();
  expect(mount).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it.each(['no network', '503 OFFLINE'])(
  'explains %s, retries in place and wakes on online',
  async (reason) => {
    const { fetch, root, mount, load } = tab();
    if (reason === 'no network') fetch.mockRejectedValue(new Error());
    else fetch.mockImplementation(() => Promise.resolve(failed()));
    const done = load();
    await vi.advanceTimersByTimeAsync(15500);
    await done;
    expect(fetch).toHaveBeenCalledTimes(6);
    expect(root.textContent).toContain(reason);
    const button = root.querySelector('button')!;
    expect(button.textContent).toBe('Try again');
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    fetch.mockResolvedValueOnce(good());
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(mount).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('online'));
    await vi.runAllTimersAsync();
    expect(fetch).toHaveBeenCalledTimes(8);
  },
);
