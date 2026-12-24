// @vitest-environment jsdom
/**
 * DASH-11: small corrections to the dashboard. Feedback beyond 100 entries (pages; the brief covers the filter); the
 * confirmation holds the keyboard (Tab and Shift+Tab stay inside, Escape cancels, focus returns to the button that
 * opened it) and a dangerous one starts on Cancel; errors stay until dismissed; ids behind “Details”; right-to-left
 * names and prose; contrast of the faint Edit links and the green badge.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { blocksToHtml } from '../../src/wiki/schema';
import {
  ConfirmProvider,
  IdDetails,
  ToastProvider,
  useConfirm,
  useToast,
  type ConfirmOptions,
} from '../../ui/src/components';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

// ------------------------------------------------------------------------------------------- feedback pages

const NOW = Date.now();
const counts = { observed: 250, reproduced: 0, fixed: 0, retested: 0, 'not a defect': 0, 'won’t fix': 0 };
const fb = (n: number) => ({
  entry: `FB-${String(n).padStart(3, '0')}`,
  title: `Entry number ${n}`,
  kind: 'defect',
  severity: 'friction',
  status: 'observed',
  tool: 'wiki_edit',
  author: 'mcp:Claude desktop/writer',
  createdAt: NOW - 60_000,
  updatedAt: NOW - 60_000,
  notes: 0,
  items: [],
});
const TOTAL = 250;
const feedbackRoutes = () => ({
  ...baseRoutes(),
  'GET /wiki/feedback': (c: Call) => {
    const q = new URLSearchParams(c.query);
    const offset = Number(q.get('offset') ?? 0);
    const limit = Number(q.get('limit') ?? 50);
    const entries = [];
    for (let n = TOTAL - offset; n > Math.max(0, TOTAL - offset - limit); n--) entries.push(fb(n));
    return { wiki: 'live', slug: 'baisheng', total: TOTAL, open: TOTAL, counts, entries };
  },
  'POST /wiki/feedback/brief': { markdown: '# Feedback from the wiki (250)', count: 250, leftOut: 0 },
});

describe('DASH-11 feedback beyond 100 entries', () => {
  it('DASH-11 the list pages through every entry, with the total, and the copy covers the whole filter', async () => {
    const api = installApi(feedbackRoutes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-feedback');
    await screen.findByText('Entry number 250');
    // DASH-11 (6): an entry's title, and a link's name, decide their own direction.
    expect(screen.getByText('Entry number 250')).toHaveAttribute('dir', 'auto');
    expect(screen.getByRole('link', { name: /Feedback/ })).toHaveAttribute('dir', 'auto');
    const pager = screen.getByTestId('feedback-pager');
    expect(pager).toHaveTextContent('1–100 of 250');
    expect(within(pager).getByRole('button', { name: 'Newer' })).toBeDisabled();
    await user.click(within(pager).getByRole('button', { name: 'Older' }));
    await screen.findByText('Entry number 150');
    expect(screen.queryByText('Entry number 250')).toBeNull();
    expect(screen.getByTestId('feedback-pager')).toHaveTextContent('101–200 of 250');
    await user.click(within(screen.getByTestId('feedback-pager')).getByRole('button', { name: 'Older' }));
    await screen.findByText('Entry number 1');
    expect(screen.getByTestId('feedback-pager')).toHaveTextContent('201–250 of 250');
    expect(
      within(screen.getByTestId('feedback-pager')).getByRole('button', { name: 'Older' }),
    ).toBeDisabled();
    expect(api.find('GET', '/wiki/feedback').some((c) => /offset=200/.test(c.query))).toBe(true);

    // With nothing chosen, the copy sends the filter, so it covers every page, not only the one shown.
    await user.click(screen.getByRole('button', { name: /Copy for a build brief \(all 250 matching\)/ }));
    await waitFor(() => expect(api.find('POST', '/wiki/feedback/brief')).toHaveLength(1));
    expect(api.find('POST', '/wiki/feedback/brief')[0]!.body).toEqual({
      filter: { status: 'todo', kind: '', tool: '', item: '' },
    });
    expect(await screen.findByLabelText('The build brief, as Markdown')).toHaveValue(
      '# Feedback from the wiki (250)',
    );
    expect(screen.queryByTestId('brief-left-out')).toBeNull();
  });

  it('DASH-11 the copy says how many it left out past the brief’s limit', async () => {
    const routes = feedbackRoutes();
    installApi({
      ...routes,
      'POST /wiki/feedback/brief': { markdown: '# Feedback from the wiki (500)', count: 500, leftOut: 12 },
    });
    const user = userEvent.setup();
    renderApp('/ui/wiki-feedback');
    await user.click(await screen.findByRole('button', { name: /Copy for a build brief/ }));
    expect(await screen.findByTestId('brief-left-out')).toHaveTextContent(
      '12 more entries match the filter but were left out: a brief holds at most 500.',
    );
  });
});

// ------------------------------------------------------------------------------------------- confirmation

function Opener({ options, onResult }: { options: ConfirmOptions; onResult: (ok: boolean) => void }) {
  const confirm = useConfirm();
  return (
    <>
      <button type="button">Before</button>
      <button type="button" onClick={() => void confirm(options).then(onResult)}>
        Open
      </button>
      <button type="button">After</button>
    </>
  );
}
const openDialog = async (options: ConfirmOptions) => {
  const onResult = vi.fn();
  const user = userEvent.setup();
  render(
    <ConfirmProvider>
      <Opener options={options} onResult={onResult} />
    </ConfirmProvider>,
  );
  const opener = screen.getByRole('button', { name: 'Open' });
  await user.click(opener);
  const dialog = await screen.findByRole('alertdialog');
  return { user, onResult, opener, dialog };
};

describe('DASH-11 the confirmation holds the keyboard', () => {
  it('DASH-11 Tab and Shift+Tab stay inside the dialog', async () => {
    const { user, dialog } = await openDialog({ title: 'Pause?', message: 'Pausing.' });
    const confirm = within(dialog).getByRole('button', { name: 'Confirm' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(confirm).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab();
    expect(confirm).toHaveFocus();
    await user.tab({ shift: true });
    expect(cancel).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();
  });

  it('DASH-11 Escape cancels and the focus returns to the button that opened it', async () => {
    const { user, onResult, opener } = await openDialog({ title: 'Pause?', message: 'Pausing.' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onResult).toHaveBeenCalledWith(false);
    expect(opener).toHaveFocus();
  });

  it('DASH-11 the focus returns to the opener after confirming too', async () => {
    const { user, onResult, opener, dialog } = await openDialog({ title: 'Pause?', message: 'Pausing.' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onResult).toHaveBeenCalledWith(true);
    expect(opener).toHaveFocus();
  });

  it('DASH-11 a dangerous confirmation starts on Cancel, so Enter cancels it', async () => {
    const { user, onResult, opener, dialog } = await openDialog({
      title: 'Delete for good?',
      message: 'It cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onResult).toHaveBeenCalledWith(false);
    expect(opener).toHaveFocus();
  });

  it('DASH-11 a confirmation that is not dangerous still confirms with Enter', async () => {
    const { user, onResult } = await openDialog({ title: 'Pause?', message: 'Pausing.' });
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
  });
});

// ------------------------------------------------------------------------------------------------- toasts

function Pusher() {
  const toast = useToast();
  return (
    <>
      <button type="button" onClick={() => toast('error', 'The bridge refused it.')}>
        Fail
      </button>
      <button type="button" onClick={() => toast('ok', 'Saved.')}>
        Succeed
      </button>
    </>
  );
}

describe('DASH-11 errors stay until dismissed', () => {
  it('DASH-11 an error stays; a success goes by itself', () => {
    vi.useFakeTimers();
    try {
      render(
        <ToastProvider>
          <Pusher />
        </ToastProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Fail' }));
      fireEvent.click(screen.getByRole('button', { name: 'Succeed' }));
      expect(screen.getByText('The bridge refused it.')).toBeInTheDocument();
      expect(screen.getByText('Saved.')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.queryByText('Saved.')).toBeNull();
      expect(screen.getByText('The bridge refused it.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss: The bridge refused it.' }));
      expect(screen.queryByText('The bridge refused it.')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('DASH-11 successes make room before errors do', () => {
    render(
      <ToastProvider>
        <Pusher />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fail' }));
    for (let i = 0; i < 6; i++) fireEvent.click(screen.getByRole('button', { name: 'Succeed' }));
    expect(screen.getByText('The bridge refused it.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------- ids, text

describe('DASH-11 ids behind Details', () => {
  it('DASH-11 one click shows the ids, each with its Copy button', async () => {
    const user = userEvent.setup();
    render(<IdDetails ids={['q_1', 'b_2', 'q_1', null]} />);
    expect(screen.getByText('q_1')).not.toBeVisible();
    await user.click(screen.getByText('Details'));
    expect(screen.getByText('q_1')).toBeVisible();
    expect(screen.getByText('b_2')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy q_1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy all the ids' })).toBeInTheDocument();
  });

  it('DASH-11 nothing to show, no Details', () => {
    const { container } = render(<IdDetails ids={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('DASH-11 right-to-left prose', () => {
  it('DASH-11 each block of prose lets its own text decide its direction', () => {
    const text = (t: string) => ({ type: 'text', text: t });
    const html = blocksToHtml([
      { uid: 'b_0000000000000001', content: { type: 'heading', level: 2, content: [text('مدينة الملح')] } },
      { uid: 'b_0000000000000002', content: { type: 'paragraph', content: [text('كانت القوافل تغادر.')] } },
      { uid: 'b_0000000000000003', content: { type: 'quote', content: [text('قال الحارس')] } },
      {
        uid: 'b_0000000000000004',
        content: { type: 'list', ordered: false, items: [{ content: [text('أ')] }] },
      },
      {
        uid: 'b_0000000000000005',
        content: { type: 'table', headerRow: true, rows: [[[text('الاسم')]], [[text('قاسم')]]] },
      },
    ] as never);
    const box = document.createElement('div');
    box.innerHTML = html;
    // A quote's and a list item's own paragraph take the direction of the block they are in.
    for (const sel of [':scope > h2', ':scope > p', ':scope > blockquote', 'li', 'th', 'td']) {
      const found = [...box.querySelectorAll(sel)];
      expect(found.length, sel).toBeGreaterThan(0);
      for (const el of found) expect(el, sel).toHaveAttribute('dir', 'auto');
    }
  });

  it('DASH-11 the reader’s names and titles take dir="auto" too', () => {
    const src = readFileSync(join(process.cwd(), 'ui/src/reader/common.tsx'), 'utf8');
    expect(src).toMatch(/<a\s+dir="auto"\s+href=\{full\}/);
    const entity = readFileSync(join(process.cwd(), 'ui/src/reader/entity.tsx'), 'utf8');
    expect(entity).toMatch(/<h1\s+dir="auto"\s+data-testid="entity-name"/);
  });
});

// ------------------------------------------------------------------------------------------------ contrast

const css = readFileSync(join(process.cwd(), 'ui/src/styles.css'), 'utf8');
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};
/** A theme's custom properties: the light one (`:root {`) and the forced dark one (`:root[data-theme='dark'] {`). */
const theme = (opening: string) => {
  const at = css.indexOf(opening);
  const body = css.slice(at, css.indexOf('}', at));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]),
  ) as Record<string, string>;
};

describe('DASH-11 contrast', () => {
  for (const [name, opening] of [
    ['light', ':root {'],
    ['dark', ":root[data-theme='dark'] {"],
  ] as const) {
    it(`DASH-11 the green badge meets the guideline for text (${name})`, () => {
      const t = theme(opening);
      expect(ratio(t.ok!, t['ok-bg']!)).toBeGreaterThanOrEqual(4.5);
    });
    it(`DASH-11 the faint Edit links meet the guideline for text (${name})`, () => {
      const t = theme(opening);
      const rule = css.slice(css.indexOf('.fact-edit {'), css.indexOf('}', css.indexOf('.fact-edit {')));
      expect(rule).not.toMatch(/opacity/);
      const colour = /color:\s*var\(--([\w-]+)\)/.exec(rule)?.[1] ?? 'accent';
      for (const bg of ['panel', 'bg', 'panel-2'])
        expect(ratio(t[colour]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
