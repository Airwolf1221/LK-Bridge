// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Status } from '../../ui/src/reader/enrichment';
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
