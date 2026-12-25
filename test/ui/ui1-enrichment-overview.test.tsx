// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Router } from '../../ui/src/router';
import { EnrichmentSection } from '../../ui/src/reader/enrichment-overview';
import type { EnrichmentCounts } from '../../src/wiki/enrichment-types';

afterEach(cleanup);

const none = { owner: 0, never: 0, own: 0, checklist: 0 };
const type = (t: Partial<EnrichmentCounts> & { type: string; label: string }): EnrichmentCounts => ({
  due: 0,
  enriched: 0,
  never: 0,
  waiting: 0,
  checks: 0,
  inProgress: 0,
  total: 0,
  ...t,
  reasons: { ...none, ...t.reasons },
});
const event = type({
  type: 'event',
  label: 'Event',
  due: 207,
  enriched: 2130,
  total: 2340,
  checks: 2440,
  never: 27,
  inProgress: 3,
  reasons: { own: 167, checklist: 63, never: 27, owner: 2 },
});
const artefact = type({
  type: 'artefact',
  label: 'Artefact',
  due: 2,
  enriched: 34,
  total: 36,
  checks: 108,
  reasons: { own: 2, checklist: 0, never: 0, owner: 0 },
});
const place = type({
  type: 'place',
  label: 'Place',
  due: 2,
  enriched: 10,
  total: 12,
  checks: 1,
  reasons: { own: 0, checklist: 2, never: 0, owner: 0 },
});
const ceremony = type({ type: 'ceremony', label: 'Ceremony', enriched: 12, total: 12, checks: 40 });
const book = type({ type: 'book', label: 'Book', enriched: 5, total: 5 });

const show = (types: EnrichmentCounts[]) =>
  render(
    <Router>
      <EnrichmentSection types={types} />
    </Router>,
  );
const rowNames = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((r) => r.getAttribute('data-type'));

it('UI-1 the enrichment table puts the most due first and gathers the finished types in one line', () => {
  const view = show([artefact, book, ceremony, event, place]);
  const region = view.getByRole('region', { name: 'Enrichment' });
  expect(view.getByTestId('enrichment-summary').textContent).toBe(
    'Due211Enriched2,191Checks open2,589In progress3',
  );
  const table = view.getByRole('table');
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent),
  ).toEqual(['Type', 'Enriched', 'Due', 'Checks']);
  // Most due first, then by name.
  expect(rowNames(table)).toEqual(['event', 'artefact', 'place']);
  const row = within(table).getAllByRole('row')[1]!;
  const cells = within(row).getAllByRole('cell');
  expect(within(row).getByRole('link', { name: 'Event' }).getAttribute('href')).toBe(
    '/ui/w/browse?type=event',
  );
  const why = within(row).getByTitle(/more than one reason/);
  expect(why.textContent).toBe('91% enriched · 167 edited · 63 type changed · 27 never enriched · 2 flagged');
  expect(cells[0]!.textContent).toBe('91%');
  expect(cells[0]!.querySelector('[aria-hidden="true"]')).toBeTruthy();
  expect(cells[1]!.textContent).toBe('207+3 in progress');
  expect(cells[1]!.querySelector('strong')!.textContent).toBe('207');
  const checks = within(row).getByRole('link', { name: '2,440 checks for Event' });
  expect(checks.getAttribute('href')).toBe('/ui/enrichment?checks=event');
  // What is zero is left out of the reasons.
  expect(within(within(table).getAllByRole('row')[3]!).getByTitle(/more than one reason/).textContent).toBe(
    '83% enriched · 2 type changed',
  );
  const done = view.getByTestId('enrichment-done');
  expect(done.textContent).toBe('✓ Up to date: Book, Ceremony (40 checks)');
  expect(within(done).getByRole('link', { name: 'Ceremony' }).getAttribute('href')).toBe(
    '/ui/w/browse?type=ceremony',
  );
  expect(within(done).getByRole('link', { name: '40 checks' }).getAttribute('href')).toBe(
    '/ui/enrichment?checks=ceremony',
  );
  // One link in the heading.
  expect(within(region).getAllByRole('link', { name: 'Manage enrichment' })).toHaveLength(1);
  expect(within(region).queryByRole('link', { name: 'Manage handouts' })).toBeNull();
  view.unmount();
});

it('UI-1 rounds the share down, so 100% means every page', () => {
  const view = show([type({ type: 'x', label: 'X', due: 1, enriched: 999, total: 1000 })]);
  expect(view.getAllByRole('cell')[0]!.textContent).toBe('99%');
  view.unmount();
});

it('UI-1 nothing due shows no table', () => {
  const view = show([book, ceremony]);
  expect(view.queryByRole('table')).toBeNull();
  expect(view.getByTestId('enrichment-summary').textContent).toBe('Due0Enriched17Checks open40');
  expect(view.getByTestId('enrichment-done').textContent).toBe('✓ Up to date: Book, Ceremony (40 checks)');
  view.unmount();
});

it('UI-1 keeps the rows still under the pointer and re-sorts when it leaves', () => {
  const view = show([artefact, event, place]);
  const table = view.getByRole('table');
  expect(rowNames(table)).toEqual(['event', 'artefact', 'place']);
  fireEvent.pointerEnter(table);
  const more = { ...place, due: 500 };
  view.rerender(
    <Router>
      <EnrichmentSection types={[artefact, event, more]} />
    </Router>,
  );
  expect(rowNames(view.getByRole('table'))).toEqual(['event', 'artefact', 'place']);
  expect(within(view.getByRole('table')).getAllByRole('row')[3]!.textContent).toContain('500');
  act(() => {
    fireEvent.pointerLeave(view.getByRole('table'));
  });
  expect(rowNames(view.getByRole('table'))).toEqual(['place', 'event', 'artefact']);
  view.unmount();
});

it('TOOL-5 shows waiting pages as part of due, in the row and the summary', () => {
  const { getByTestId, getByText } = show([type({ ...place, due: 3, waiting: 2 }), book]);
  expect(getByText('2 waiting')).toBeTruthy();
  expect(getByTestId('enrichment-summary').textContent).toContain('Waiting2');
});
