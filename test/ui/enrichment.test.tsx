// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Router } from '../../ui/src/router';
import { TypeStatus, Status } from '../../ui/src/reader/enrichment';
import { fmtTime } from '../../ui/src/format';

it.each([true, false])('shows the handout instead of due reasons (compact %s)', (compact) => {
  const until = Date.UTC(2027, 1, 1, 12);
  const { container, unmount } = render(
    <Status
      compact={compact}
      page={{
        entity: 'p1',
        state: 'inProgress',
        connection: 'Coast writer',
        until,
        last: null,
        reasons: [{ kind: 'never' }, { kind: 'own', revision: 'r1', revisions: ['r1'] }],
      }}
    />,
  );
  expect(container.textContent).toBe(`In progress (handed to Coast writer, until ${fmtTime(until)})`);
  unmount();
});

it('shows Enriched with a separate link to outstanding checks', () => {
  const { getByText, getByRole, unmount } = render(
    <Router>
      <TypeStatus
        counts={{
          type: 'polity',
          label: 'Polity',
          enriched: 3,
          never: 0,
          waiting: 0,
          due: 0,
          inProgress: 0,
          checks: 2,
          total: 3,
          reasons: { owner: 0, never: 0, own: 0, checklist: 0 },
        }}
      />
    </Router>,
  );
  expect(getByText('Enriched')).toBeTruthy();
  expect(getByRole('link', { name: 'checks: 2' }).getAttribute('href')).toBe('/ui/enrichment?checks=polity');
  unmount();
});
