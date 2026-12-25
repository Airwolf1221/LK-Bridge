// @vitest-environment jsdom
/**
 * #385: an entity page's reads wait while an owner dialog is open over it (an image deleted for good from its own
 * page is not read again under the dialog), and run once it closes.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { LiveQueue, underOwnerDialog } from '../../ui/src/reader/live';

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function page(dialog: boolean) {
  const layout = document.createElement('div');
  layout.className = 'entity-layout';
  if (dialog) {
    const d = document.createElement('div');
    d.className = 'owner-dialog';
    layout.append(d);
  }
  document.body.replaceChildren(layout);
}

it('#385 an owner dialog over an entity page holds its reads until it closes', () => {
  vi.useFakeTimers();
  const q = new LiveQueue(() => undefined);
  const reads: number[] = [];
  q.slots.add({
    view: { match: () => true, refresh: () => reads.push(Date.now()), blocked: underOwnerDialog },
    last: -Infinity,
    pending: new Map(),
  });
  page(true);
  q.add({
    wiki: 'arkona',
    change: 'applied',
    revision: 'r_1',
    scope: { images: ['e_1'], gone: [['e_1', null]] },
  });
  vi.advanceTimersByTime(3000);
  expect(reads).toEqual([]);
  page(false);
  vi.advanceTimersByTime(200);
  expect(reads).toHaveLength(1);
});

it('#385 a dialog elsewhere (not over an entity page) holds nothing', () => {
  const d = document.createElement('div');
  d.className = 'owner-dialog';
  document.body.replaceChildren(d);
  expect(underOwnerDialog()).toBe(false);
  page(true);
  expect(underOwnerDialog()).toBe(true);
});
