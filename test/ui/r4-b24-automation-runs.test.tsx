// @vitest-environment jsdom
/**
 * R4 B24 (the owner's) on the Automation page: a run's line in "Recent runs" is capped (its summary's first 300
 * characters) with a "full run" link when it is longer; the link opens the run in full (`GET /automation/runs/:id`): its
 * whole summary and what it did with each finding. A short summary is shown whole, with no link.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const LONG = `name_nontemplated: 25 pages (paused 104 times for the minute tier, 3 min 40 s in all; longest 4 s); ${Array.from(
  { length: 30 },
  (_, i) => `code_${i}: 0 pages`,
).join('; ')}; chronology_date_text_differs: 0 pages`;
const run = (id: string, summary: string) => ({
  id,
  projectId: 'proj_1',
  trigger: 'manual',
  startedAt: Date.now() - 60_000,
  finishedAt: Date.now() - 1_000,
  state: 'succeeded',
  summary,
  stopReason: null,
});
const payload = {
  project: { id: 'proj_1', name: 'baisheng' },
  global: { paused: false, pausedAt: null, pausedBy: null },
  caps: { perCode: 25, perRun: 100 },
  pausing: null,
  codes: [],
  runs: [run('aut_00000000000000aa', LONG), run('aut_00000000000000bb', 'out_of_order: 2 pages')],
  never: [],
  eligible: 0,
};

describe('R4 B24: the run lines', () => {
  it('a long summary is capped with a “full run” link; the run’s view shows it whole, and what it did', async () => {
    expect(LONG.length).toBeGreaterThan(300);
    const api = installApi({
      ...baseRoutes(),
      'GET /automation': payload,
      'GET /automation/runs/aut_00000000000000aa': {
        run: run('aut_00000000000000aa', LONG),
        items: [
          {
            id: 1,
            runId: 'aut_00000000000000aa',
            code: 'name_nontemplated',
            pageId: 'pg1',
            pageName: '[BSRC] Falkenreich Polity Reference',
            outcome: 'applied',
            reasonCode: null,
            reason: 'written, read back and verified',
            jobId: 'job_1',
            proposalId: null,
            at: Date.now(),
          },
        ],
      },
    });
    const user = userEvent.setup();
    const { container } = renderApp('/ui/automation');
    await screen.findByRole('heading', { name: 'Recent runs' });
    const long = container.querySelector('li[data-run="aut_00000000000000aa"]')!;
    const short = container.querySelector('li[data-run="aut_00000000000000bb"]')!;
    expect(long.textContent).toContain(LONG.slice(0, 100));
    expect(long.textContent).not.toContain('chronology_date_text_differs');
    expect(long.textContent).toContain('…');
    expect(within(short as HTMLElement).queryByRole('link')).toBeNull();
    expect(short.textContent).toContain('out_of_order: 2 pages');
    await user.click(within(long as HTMLElement).getByRole('link', { name: 'full run' }));
    const view = await screen.findByRole('region', { name: 'The full run' });
    expect(view).toHaveTextContent('chronology_date_text_differs: 0 pages');
    expect(within(view).getByRole('list', { name: 'What the run did' })).toHaveTextContent(
      'applied name_nontemplated [BSRC] Falkenreich Polity Reference: written, read back and verified',
    );
    expect(api.find('GET', '/automation/runs/aut_00000000000000aa')).toHaveLength(1);
  });
});
