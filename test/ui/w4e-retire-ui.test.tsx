// @vitest-environment jsdom
/**
 * W4e (ADR 0132): retiring a document in the reader. The document's menu offers "Retire this document"; its preview
 * says what moves, what is re-pointed (with a choice of where, when links point at it) and what is kept; confirming
 * makes one owner revision, and the page opens without the document. The fake API answers from the real functions
 * over the reader world, so every payload is the server's own.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { retireDocument } from '../../src/wiki/owner-facts.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { buildReaderWorld, type ReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;
beforeEach(() => {
  let t = Date.UTC(2026, 11, 15);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(11), liveChecks: true });
  x = buildReaderWorld(svc, W);
  window.localStorage.clear();
});

type Q = Record<string, string>;
const query = (c: Call): Q => Object.fromEntries(new URLSearchParams(c.query));
const answer = (f: () => unknown): unknown => {
  try {
    return f();
  } catch (e) {
    if (e instanceof WikiError)
      return {
        status: e.code === 'NOT_FOUND' ? 404 : 400,
        body: { error: { code: e.code, message: e.message } },
      };
    throw e;
  }
};

const posted: unknown[] = [];
const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    trial: true,
    documents: svc.wikiDocuments(W).length,
    writable: true,
    types: [{ key: 'character', label: 'Character' }],
  }),
  'GET /wiki/read/entity': (c: Call) =>
    answer(() => ({ wiki: 'live', ...entityPage(svc, W, query(c).ref!, readDate(svc, W, undefined)) })),
  'GET /wiki/read/document': (c: Call) => answer(() => renderDocument(svc, W, query(c).uid!)),
  'GET /wiki/edit/retire': (c: Call) =>
    answer(() => {
      const q = query(c);
      return svc.retirePreview(W, {
        document: q.document!,
        ...(q.redirect ? { redirect: q.redirect } : {}),
        ...(q.factsTo ? { factsTo: q.factsTo } : {}),
      });
    }),
  'POST /wiki/edit/retire': (c: Call) =>
    answer(() => {
      posted.push(c.body);
      return retireDocument(svc, W, c.body as never);
    }),
});

describe('Retire this document (W4e)', () => {
  it('previews, asks where links lead, retires as one owner revision, and the page opens without it', async () => {
    const user = userEvent.setup();
    // A typed link to the Personality document, so the preview asks where it should lead.
    svc.edit(W, { author: 'owner' }, [
      { op: 'set_link', from: x.tarek, rel: 'related', to: x.mehrana, document: x.personality },
    ]);
    installApi(routes());
    renderApp(`/ui/w/${x.mehrana}/${x.personality}`);
    const menu = await screen.findByTestId('document-menu', {}, { timeout: 5000 });
    await user.click(within(menu).getByText('Document ▾'));
    await user.click(within(menu).getByTestId('retire-document'));
    const form = await screen.findByTestId('retire-form', {}, { timeout: 5000 });
    expect(await within(form).findByTestId('retire-words')).toHaveTextContent(
      /Retires “Personality” of Mehrana the Twice-Born .*1 typed link point at it: give a redirect/,
    );
    const confirm = within(form).getByTestId('retire-confirm');
    expect(confirm).toBeDisabled();
    await user.selectOptions(within(form).getByTestId('retire-redirect'), x.biography);
    await waitFor(() =>
      expect(within(form).getByTestId('retire-links')).toHaveTextContent(
        /Tarek Voss \(related\) → “Biography”/,
      ),
    );
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ document: x.personality, redirect: x.biography });
    const tabs = await screen.findByRole('tablist', {}, { timeout: 5000 });
    await waitFor(() => expect(within(tabs).queryByRole('tab', { name: 'Personality' })).toBeNull());
    const rev = svc.db
      .prepare<[], { author: string; ops: string }>(
        'SELECT author, ops FROM revisions ORDER BY id DESC LIMIT 1',
      )
      .get()!;
    expect(rev.author).toBe('owner');
    expect(JSON.parse(rev.ops)).toEqual([
      { op: 'retire_document', document: x.personality, redirect: x.biography },
    ]);
    expect(svc.links(W, x.tarek).outgoing.map((l) => l.document?.name)).toEqual(['Biography']);
    posted.length = 0;
  });

  it('is not offered when the wiki is not writable, nor on a generated tab', async () => {
    installApi({
      ...routes(),
      'GET /wiki/read/info': () => ({
        wiki: 'live',
        slug: W,
        name: 'Arkona',
        date: readDate(svc, W, undefined),
        trial: true,
        documents: 1,
        writable: false,
        types: [],
      }),
    });
    renderApp(`/ui/w/${x.mehrana}`);
    await screen.findByTestId('wiki-document', {}, { timeout: 5000 });
    expect(screen.queryByTestId('document-menu')).toBeNull();
  });
});
