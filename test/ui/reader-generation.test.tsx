// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { cached, dropReaderCache, prefetch, useCachedRead } from '../../ui/src/reader/cache';
import { api, apiConfig } from '../../ui/src/api';

vi.mock('../../ui/src/project', () => ({
  useProject: () => ({ ready: true, withProject: (path: string) => path }),
}));
vi.mock('../../ui/src/reader/common', () => ({ useReaderParams: () => ({}) }));
afterEach(() => {
  vi.unstubAllGlobals();
  dropReaderCache();
});

it.each([true, false])(
  'E-11 separates invalidated prefetch from new subscribers, old first %s',
  async (oldFirst) => {
    const path = '/wiki/read/document?uid=d_a';
    const requests: ((r: Response) => void)[] = [];
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => requests.push(resolve)));
    prefetch([path]);
    const old = renderHook(() => useCachedRead<number>('document?uid=d_a'));
    dropReaderCache();
    prefetch([path]);
    const fresh = renderHook(() => useCachedRead<number>('document?uid=d_a'));
    expect(requests).toHaveLength(2);
    for (const index of oldFirst ? [0, 1] : [1, 0]) {
      await act(async () => {
        requests[index]!(Response.json(index + 1));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    await waitFor(() => expect(fresh.result.current.data).toBe(2));
    expect(cached(path)).toBe(2);
    expect(old.result.current.data).toBe(2);
    expect(requests).toHaveLength(2);
    old.unmount();
    fresh.unmount();
  },
);

it('E-22 refuses damaged successes, permits 204 and keeps HTTP and session errors', async () => {
  const fake = vi.fn();
  vi.stubGlobal('fetch', fake);
  const expired = vi.spyOn(apiConfig, 'onUnauthenticated').mockImplementation(() => undefined);
  try {
    fake.mockResolvedValueOnce(new Response('{"questions":['));
    await expect(api.get('/wiki/questions')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    fake.mockResolvedValueOnce(new Response('{'));
    await expect(api.post('/write')).rejects.toThrow(/Check the current state/);
    fake.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(api.delete('/delete')).resolves.toBeUndefined();
    fake.mockResolvedValueOnce(new Response('offline', { status: 502 }));
    await expect(api.get('/read')).rejects.toMatchObject({ status: 502, code: 'ERROR' });
    fake.mockResolvedValueOnce(new Response('expired', { status: 401 }));
    await expect(api.get('/read')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(expired).toHaveBeenCalledOnce();
  } finally {
    expired.mockRestore();
  }
});
