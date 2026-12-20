// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { LiveQueue, affectsDocument } from '../../ui/src/reader/live';
import { draw, usePlace } from '../../ui/src/reader/place';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});
function fixture() {
  vi.useFakeTimers();
  const count = vi.fn();
  const q = new LiveQueue(count);
  const times: number[] = [];
  const refresh = () => times.push(Date.now());
  const match = (s: Parameters<typeof affectsDocument>[2]) =>
    affectsDocument('d_1', '<span data-fact="f_1"></span>', s);
  q.slots.add({ view: { match, refresh }, last: -Infinity, pending: new Map() });
  const send = (revision: string, uid = 'd_1') =>
    q.add({ wiki: 'arkona', change: 'applied', revision, scope: { documents: [uid] } });
  return { q, times, count, send };
}
it('500 revisions in one minute coalesce without starving a view or doing two reads per second', () => {
  const { times, send, count } = fixture();
  for (let i = 0; i < 500; i++) {
    send('r_' + i);
    vi.advanceTimersByTime(120);
  }
  expect(times.length).toBeGreaterThan(50);
  expect(times.length).toBeLessThanOrEqual(60);
  vi.advanceTimersByTime(1000);
  for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(1000);
  expect(count).toHaveBeenLastCalledWith(0);
});
it('ignores other documents and both orderings of a local save, catches up once on visibility', () => {
  const { q, times, send } = fixture();
  send('r_1', 'd_2');
  send('r_2');
  q.saved('r_2');
  q.saved('r_3');
  send('r_3');
  vi.advanceTimersByTime(2000);
  expect(times).toEqual([]);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  send('r_4');
  q.add({ wiki: 'arkona', change: 'applied', revision: 'r_5', scope: { facts: [['e_1', 'f_1']] } });
  vi.advanceTimersByTime(3000);
  expect(times).toEqual([]);
  hidden.mockReturnValue(false);
  q.schedule();
  vi.advanceTimersByTime(3000);
  expect(times).toHaveLength(1);
});
it('keeps nodes, selection targets and unique heading anchors while moving, adding and deleting blocks', () => {
  const root = document.createElement('div');
  document.body.append(root);
  const heads = '<h2 id="b_a">The Voyage</h2><h2 id="b_b">The Voyage</h2>';
  draw(root, heads + '<p id="b_c">Kept</p><p id="b_d">Gone</p>', true);
  const c = document.getElementById('b_c');
  const a = document.getElementById('b_a');
  draw(root, '<p id="b_c">Kept</p>' + heads + '<p id="b_e">Added</p>', true);
  expect(root.firstElementChild).toBe(c);
  expect(document.getElementById('b_a')).toBe(a);
  expect(document.getElementById('b_d')).toBeNull();
  expect(document.getElementById('b_e')?.classList.contains('passage-changed')).toBe(true);
  expect([...root.querySelectorAll('a')].map((a) => a.id)).toEqual(['the-voyage', 'the-voyage-2']);
});
it('a scroll during a slow initial read cancels the pending return', () => {
  const root = { current: document.createElement('div') };
  document.body.append(root.current);
  history.replaceState({ readerPlace: { key: 'd', block: 'b_1', offset: 50, heading: '' } }, '');
  const by = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  const hook = renderHook((ready) => usePlace(root, 'd', ready), { initialProps: false });
  act(() => {
    window.dispatchEvent(new Event('wheel'));
  });
  draw(root.current, '<p id="b_1">Target</p>', true);
  hook.rerender(true);
  expect(by).not.toHaveBeenCalled();
  hook.unmount();
  history.replaceState({}, '');
});
