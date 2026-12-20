// @vitest-environment jsdom
/**
 * W4a (ADR 0119): the reader at /ui/w, in the browser's place (jsdom). The fake API answers from the real reading
 * functions over the reader world, built in memory (test/wiki/reader-world.ts), so the payloads are the server's own.
 *
 * - The reader has its own layout: no admin sidebar, a way back to the dashboard, the wiki's name.
 * - An entity by a former name: the arrival line, its name now, identity facts with a deduction labelled, its lives with
 *   the current one first, the first document's HTML.
 * - The date control: said back as understood, carried in the address, the name following it; an unreadable date gets a
 *   clear message and the page keeps its date.
 * - The tabs work from the keyboard (arrows), and a generated tab loads its view.
 * - W4f (ADR 0135): the browser tab names the page, from the wiki's own name: the home "Arkona", an entity by its
 *   name as of the reader's date (never the open document's), "Search · Arkona". No trial, no banner, no choice of wiki.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import {
  Ambiguous,
  entityPage,
  mentionsTab,
  questionsTab,
  readDate,
  relationshipsTab,
  search,
  timelineTab,
} from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { buildReaderWorld, buildYueBailu } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
beforeAll(() => {
  let t = Date.UTC(2026, 11, 14);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(11), liveChecks: false });
  buildReaderWorld(svc, W);
});

type Q = Record<string, string>;
const query = (c: Call): Q => Object.fromEntries(new URLSearchParams(c.query));
/** A read as the route answers it: the wiki and date resolved, a WikiError as its status and words. */
const read =
  (f: (q: Q) => unknown) =>
  (c: Call): unknown => {
    const q = query(c);
    try {
      return f(q);
    } catch (e) {
      if (e instanceof WikiError)
        return {
          status: e.code === 'NOT_FOUND' ? 404 : 400,
          body: { error: { code: e.code, message: e.message } },
        };
      throw e;
    }
  };
const date = (q: Q) => {
  try {
    return readDate(svc, W, q.asOf);
  } catch (e) {
    throw e instanceof WikiError ? new WikiError('INVALID', e.message) : e;
  }
};

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': read((q) => ({
    slug: W,
    name: 'Arkona',
    date: date(q),
    documents: svc.wikiDocuments(W).length,
  })),
  'GET /wiki/read/entity': read((q) => {
    const d = date(q);
    try {
      return { ...entityPage(svc, W, q.ref!, d, { onPerson: true, life: q.life ?? null }) };
    } catch (e) {
      if (e instanceof Ambiguous) return { date: d, ambiguous: { ref: e.ref, choices: e.choices } };
      throw e;
    }
  }),
  'GET /wiki/read/document': read((q) => {
    const d = renderDocument(svc, W, q.uid!);
    const owner = d.entity ? svc.store.entity(d.entity) : null;
    return { ...d, entityName: owner?.display_name ?? null, entityAddress: owner?.slug ?? null };
  }),
  'GET /wiki/read/relationships': read((q) => relationshipsTab(svc, W, q.ref!, date(q))),
  'GET /wiki/read/timeline': read((q) => timelineTab(svc, W, q.ref!)),
  'GET /wiki/read/questions': read((q) => questionsTab(svc, W, q.ref!)),
  'GET /wiki/read/mentions': read((q) => mentionsTab(svc, W, q.ref!, { offset: 0, limit: 50 })),
  'GET /wiki/read/search': read((q) => search(svc, W, q.q ?? '')),
  'GET /wiki/read/documents': read(() => ({ documents: svc.wikiDocuments(W) })),
});

describe('the reader', () => {
  it('has its own layout and opens an entity by a former name, as of the present', async () => {
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    expect(await screen.findByTestId('entity-name')).toHaveTextContent('Mehrana the Twice-Born');
    // No admin sidebar; a way back to the dashboard.
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    expect(screen.getByRole('link', { name: /Dashboard/ })).toHaveAttribute('href', '/ui');
    expect(screen.getByTestId('arrival')).toHaveTextContent(
      'Mehrana the Twice-Born was formerly Mehrana al-Khalid.',
    );
    // R1.1 (ADR 0151): the header shows the person's facts and the open life's identity facts (one list).
    const identity = within(screen.getByTestId('identity'));
    expect(identity.getByText('Djinn')).toBeInTheDocument();
    expect(identity.getByText('deduction')).toBeInTheDocument();
    expect(identity.getByText(/no surname \(mononym\)/)).toBeInTheDocument();
    // The life the date falls in comes first, in the life switcher, open.
    const lives = within(screen.getByTestId('lives'));
    expect(lives.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Mehrana' + 'from 5A 906' + 'the date falls in this life',
      'Mehrana al-Khalid' + '5A 880 – 5A 905',
    ]);
    expect(lives.getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByTestId('wiki-document')).toHaveTextContent('In her second life she is Djinn');
    expect(screen.getByTestId('date-said')).toHaveTextContent('Reading as of 5A 931 (the present)');
  });

  it('W4g.2: “Also, at this date” lists each name once, however often the date changes (Yue Bailu)', async () => {
    // The owner, 17 December 2026: the line piled up copies of the names, growing at each change of date.
    const uid = buildYueBailu(svc, W);
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/${uid}`);
    await waitFor(() => expect(screen.getByTestId('entity-name')).toHaveTextContent(/^Yue Bailu/));
    const line = () => screen.getByTestId('other-names').textContent;
    expect(line()).toBe('Also, at this date: Lady Bailu');
    expect(screen.getByTestId('present-name')).toHaveTextContent('Known now as Tamamo-no-Mae');

    const input = screen.getByLabelText('As of');
    for (const when of ['5A 650', 'Isar 5A 910', '5A 931']) {
      await user.clear(input);
      await user.type(input, when);
      await user.click(screen.getByRole('button', { name: 'Read' }));
      await waitFor(() => expect(screen.getByTestId('date-said')).toHaveTextContent(`Reading as of ${when}`));
      const heading = screen.getByTestId('entity-name').textContent.toLowerCase();
      const names = (screen.queryByTestId('other-names')?.textContent ?? 'Also, at this date: ')
        .replace(/^Also, at this date: /, '')
        .split(', ')
        .filter(Boolean)
        .map((n) => n.toLowerCase());
      expect(new Set(names).size, when).toBe(names.length);
      expect(
        names.some((n) => heading.startsWith(n)),
        when,
      ).toBe(false);
    }
    expect(line()).toBe('Also, at this date: Lady Bailu');
  });

  it('reads as of another date: said back, carried in the address, the name following it; a bad date explained', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    await screen.findByTestId('entity-name');
    const input = screen.getByLabelText('As of');
    await user.clear(input);
    await user.type(input, 'Isar 5A 910');
    await user.click(screen.getByRole('button', { name: 'Read' }));
    await waitFor(() => expect(screen.getByTestId('entity-name')).toHaveTextContent(/^Mehrana al-Khalid$/));
    expect(new URLSearchParams(window.location.search).get('asOf')).toBe('Isar 5A 910');
    expect(screen.getByTestId('date-said')).toHaveTextContent('Reading as of Isar 5A 910');

    await user.clear(input);
    await user.type(input, 'nonsense');
    await user.click(screen.getByRole('button', { name: 'Read' }));
    expect(await screen.findByText(/I can’t read “nonsense” as a date/)).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get('asOf')).toBe('Isar 5A 910');
    expect(screen.getByTestId('entity-name')).toHaveTextContent(/^Mehrana al-Khalid$/);
  });

  it('moves between tabs from the keyboard, and a generated tab loads its view', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const first = await screen.findByRole('tab', { name: /Biography/ });
    expect(first).toHaveAttribute('aria-selected', 'true');
    first.focus();
    await user.keyboard('{ArrowRight}');
    const second = screen.getByRole('tab', { name: /Personality/ });
    await waitFor(() => expect(second).toHaveAttribute('aria-selected', 'true'));
    expect(second).toHaveFocus();
    expect(window.location.pathname).toBe('/ui/w/Mehrana%20al-Khalid/personality');
    // R2.2 (ADR 0152, part 7): a generated tab shows only when it holds something (no passage elsewhere names her).
    expect(screen.queryByRole('tab', { name: /Mentioned in/ })).toBeNull();
    await user.keyboard('{End}');
    const last = screen.getByRole('tab', { name: /Unresolved/ });
    await waitFor(() => expect(last).toHaveAttribute('aria-selected', 'true'));
    expect(window.location.pathname).toBe('/ui/w/Mehrana%20al-Khalid/questions');
  });

  it('W4c.6: the Unresolved tab shows what is not established, and apart from it the questions for the owner', async () => {
    const user = userEvent.setup();
    const m = svc.entity(W, 'Mehrana al-Khalid');
    const { refs, revision: recorded } = svc.edit(W, { author: 'owner' }, [
      { op: 'record_point', ref: '$u', entity: m.uid, text: 'Where she was schooled.' },
      { op: 'record_point', ref: '$s', entity: m.uid, text: 'Her first tutor’s name.' },
    ]);
    const settled = svc.edit(W, { author: 'owner' }, [
      { op: 'settle_point', point: refs.$s!, settlement: 'Abiram of Ashar.' },
    ]);
    svc.edit(W, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'open_question', text: 'Was she schooled in Ashar or at Red Ford?', point: refs.$u! },
    ]);
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    await user.click(await screen.findByRole('tab', { name: 'Unresolved' }));
    const points = within(await screen.findByRole('region', { name: 'Unresolved points' }));
    expect(await points.findByText(/Where she was schooled\./)).toBeInTheDocument();
    expect(points.getByTestId('unresolved-point')).toHaveTextContent('asked about');
    expect(points.getByTestId('unresolved-point')).toHaveTextContent('recorded in ' + recorded);
    await user.click(points.getByText('Settled (1)'));
    expect(points.getByRole('link', { name: settled.revision })).toHaveAttribute(
      'href',
      '/ui/review?revision=' + settled.revision,
    );
    const questions = within(screen.getByRole('region', { name: 'Questions for you' }));
    expect(questions.getByText(/Was she schooled in Ashar or at Red Ford\?/)).toHaveTextContent(
      `about ${refs.$u!}`,
    );
    expect(questions.getByRole('link', { name: 'Answer them on the Questions page' })).toBeInTheDocument();
  });

  it('W4d.3: a retrospective name reads “later known as”, with when it came into use', async () => {
    const user = userEvent.setup();
    const found = svc.entity(W, 'Mehrana al-Khalid');
    const person = found.person ? svc.entity(W, found.person.uid) : found;
    const first = person.incarnations.find((l) => l.ordinal === 1)!.uid;
    svc.edit(W, { author: 'owner' }, [
      {
        op: 'rename_entity',
        entity: first,
        name: 'Mehrana I',
        start: cleanTextDate(svc.calendar(W), '5A 920')!,
        retrospective: true,
      },
    ]);
    installApi(routes());
    renderApp(`/ui/w/${first}`);
    // R1.1 (ADR 0151): a life's own address opens its person's page on that life (the address rewritten).
    expect(await screen.findByTestId('entity-name')).toHaveTextContent('Mehrana the Twice-Born');
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('life')).toBe('mehrana-al-khalid-life-1'),
    );
    const open = within(screen.getByTestId('lives')).getByRole('button', { pressed: true });
    expect(open).toHaveTextContent(/^Mehrana al-Khalid/);
    // Never the name she lived under: the life keeps its own, listed under it.
    await user.click(await screen.findByRole('button', { name: /Every name they have had/ }));
    const name = (await within(screen.getByTestId('life-names')).findByText('Mehrana I')).closest('li')!;
    expect(name).toHaveTextContent('later known as Mehrana I (in use from 5A 920)');
  });

  it('W4f: speaks of a person with the pronouns recorded on the life (“Every name she has had”, “Hide her names”)', async () => {
    const user = userEvent.setup();
    const found = svc.entity(W, 'Mehrana al-Khalid');
    const person = found.person ? svc.entity(W, found.person.uid) : found;
    svc.edit(
      W,
      { author: 'owner' },
      person.incarnations.map((l) => ({
        op: 'set_fact',
        subject: l.uid,
        property: 'pronouns',
        value: { enum: 'she/her' },
      })),
    );
    installApi(routes());
    renderApp(`/ui/w/${person.uid}`);
    await user.click(await screen.findByRole('button', { name: /^Every name she has had/ }));
    expect(await screen.findByRole('button', { name: 'Hide her names' })).toBeInTheDocument();
  });

  it('W4f: the browser tab names the page, the entity by its name as of the reader’s date', async () => {
    installApi(routes());
    const home = renderApp('/ui/w');
    await waitFor(() => expect(document.title).toBe('Arkona'));
    home.unmount();

    installApi(routes());
    const now = renderApp('/ui/w/Mehrana%20al-Khalid/biography');
    expect(await screen.findByTestId('entity-name')).toHaveTextContent('Mehrana the Twice-Born');
    // The entity's name, never the open document's ("Biography").
    await waitFor(() => expect(document.title).toBe('Mehrana the Twice-Born · Arkona'));
    now.unmount();

    installApi(routes());
    const then = renderApp('/ui/w/Mehrana%20al-Khalid?asOf=Isar%205A%20910');
    await waitFor(() => expect(screen.getByTestId('entity-name')).toHaveTextContent(/^Mehrana al-Khalid$/));
    await waitFor(() => expect(document.title).toBe('Mehrana al-Khalid · Arkona'));
    then.unmount();

    installApi(routes());
    const search = renderApp('/ui/w/search?q=duel');
    await waitFor(() => expect(document.title).toBe('Search · Arkona'));
    search.unmount();
  });

  it('W4f: there is no trial: no banner and no choice of wiki, whatever the address says', async () => {
    const api = installApi(routes());
    renderApp('/ui/w?wiki=trial');
    await waitFor(() => expect(document.title).toBe('Arkona'));
    expect(screen.queryByTestId('trial-banner')).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Which wiki' })).toBeNull();
    expect(api.calls.every((c) => !c.query.includes('wiki='))).toBe(true);
  });
});

it('updates just the open wiki guide when its passage changes', async () => {
  const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const { refs } = svc.edit(W, { author: 'owner' }, [
    { op: 'create_document', ref: '$d', kind: 'guide', name: 'Court ships' },
    { op: 'insert_block', ref: '$b', document: '$d', content: p('The old court ships.') },
  ]);
  const api = installApi(routes());
  renderApp('/ui/w/doc/' + refs.$d);
  await screen.findByText('The old court ships.');
  const stream = await openStream();
  const emit = (id: string) =>
    act(() =>
      stream.emit('wiki', { wiki: W, change: 'applied', scope: { wikiDocuments: [id], documents: [id] } }),
    );
  const reads = api.find('GET', '/wiki/read/document').length;
  emit('d_elsewhere');
  await act(() => new Promise<void>((r) => setTimeout(r, 160)));
  expect(api.find('GET', '/wiki/read/document')).toHaveLength(reads);
  svc.edit(W, { author: 'owner' }, [
    { op: 'edit_block', block: refs.$b, content: p('The new court ships.') },
  ]);
  emit(refs.$d!);
  expect(await screen.findByText('The new court ships.')).toBeInTheDocument();
});
