// @vitest-environment jsdom
/**
 * W4f (ADR 0135): the reader's Types page, in the browser's place (jsdom). The fake API answers from the real functions
 * (src/wiki/type-changes.ts) over the reader world, so every payload is the server's own.
 *
 * - Every type with its fields and the counts of what uses each; the tab says "Types · Arkona".
 * - A field added in place: one owner revision, shown at once.
 * - Removing a field facts use is refused in words, with the counts; nothing changes.
 * - E1 (ADR 0146): a type's enrichment checklist written and changed in place, each one owner revision.
 * - Read only where the wiki is not writable.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { readDate } from '../../src/wiki/reader.js';
import { SINGLE_VALUED } from '../../src/wiki/revisions.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { typeOpSchema, typeOpWords, typesPage } from '../../src/wiki/type-changes.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
beforeEach(() => {
  let t = Date.UTC(2026, 11, 15);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(23), liveChecks: false });
  buildReaderWorld(svc, W);
  window.localStorage.clear();
});

const routes = (writable = true) => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    documents: svc.wikiDocuments(W).length,
    writable,
  }),
  'GET /wiki/read/types': () => ({
    types: typesPage(svc.store, svc.wiki(W).id, (k) => SINGLE_VALUED.has(k)),
    writable,
  }),
  'POST /wiki/types/change': (c: Call) => {
    const op = typeOpSchema.parse((c.body as { operation: unknown }).operation);
    try {
      const r = svc.edit(W, { author: 'owner', summary: `Type change: ${typeOpWords(op)}` }, [op]);
      return {
        revision: r.revision,
        message: `Done: ${typeOpWords(op)} (${r.revision}, on Review with Revert).`,
      };
    } catch (e) {
      if (e instanceof WikiError)
        return { status: 400, body: { error: { code: e.code, message: e.message } } };
      throw e;
    }
  },
});

const characterSection = () => screen.getByRole('region', { name: /^Character/ });

describe('the Types page', () => {
  it('lists every type with its fields and what uses each, and names the tab', async () => {
    installApi(routes());
    renderApp('/ui/w/types');
    expect(await screen.findByRole('heading', { level: 1, name: 'Types' })).toBeTruthy();
    const ch = characterSection();
    expect(within(ch).getByText(/persons with lives/)).toBeTruthy();
    expect(within(ch).getAllByText(/\d+ facts? on \d+ entit/).length).toBeGreaterThan(0);
    await waitFor(() => expect(document.title).toBe('Types · Arkona'));
  });

  it('adds a field in place, as one owner revision', async () => {
    const api = installApi(routes());
    renderApp('/ui/w/types');
    await screen.findByRole('heading', { level: 1, name: 'Types' });
    const ch = characterSection();
    await userEvent.click(within(ch).getByRole('button', { name: 'Add a field' }));
    const form = within(ch).getByRole('form', { name: /Add a field to Character/ });
    await userEvent.type(within(form).getByLabelText(/^Key/), 'motto');
    await userEvent.type(within(form).getByLabelText(/^Label/), 'Motto');
    await userEvent.selectOptions(within(form).getByLabelText(/^Of/), 'person');
    await userEvent.type(within(form).getByLabelText(/^A line for agents/), 'The words they live by.');
    await userEvent.click(within(form).getByRole('button', { name: 'Add the field' }));
    expect(await within(characterSection()).findByText(/Done: adds the field motto/)).toBeTruthy();
    expect(api.find('POST', '/wiki/types/change')[0]!.body).toEqual({
      operation: {
        op: 'add_field',
        type: 'character',
        field: {
          key: 'motto',
          label: 'Motto',
          value: 'text',
          level: 'person',
          about: 'The words they live by.',
        },
      },
    });
    expect(await within(characterSection()).findByText('The words they live by.')).toBeTruthy();
    const revs = svc.db.prepare("SELECT author FROM revisions WHERE summary LIKE 'Type change:%'").all();
    expect(revs).toEqual([{ author: 'owner' }]);
  });

  it('refuses to remove a field facts use, with the counts, and changes nothing', async () => {
    installApi(routes());
    renderApp('/ui/w/types');
    await screen.findByRole('heading', { level: 1, name: 'Types' });
    const used = typesPage(svc.store, svc.wiki(W).id, () => false)
      .find((t) => t.key === 'character')!
      .fields.find((f) => !f.common && f.facts > 0)!;
    expect(used).toBeDefined();
    await userEvent.click(
      within(characterSection()).getByRole('button', {
        name: `Remove the field ${used.label} from Character`,
      }),
    );
    const alert = await within(characterSection()).findByRole('alert');
    expect(alert.textContent).toMatch(/is refused: the wiki still uses it/);
    expect(alert.textContent).toContain(`${used.facts} fact`);
    expect(svc.store.typeDef(svc.wiki(W).id, 'character')!.fields.some((f) => f.key === used.key)).toBe(true);
  });

  it('writes a type’s enrichment checklist in place, then changes it (E1, ADR 0146)', async () => {
    const api = installApi(routes());
    renderApp('/ui/w/types');
    await screen.findByRole('heading', { level: 1, name: 'Types' });
    expect(within(characterSection()).getByText(/No enrichment checklist/)).toBeTruthy();
    await userEvent.click(within(characterSection()).getByRole('button', { name: 'Write a checklist' }));
    const form = within(characterSection()).getByRole('form', {
      name: 'The enrichment checklist of Character',
    });
    const box = within(form).getByLabelText(/^Enrichment checklist/);
    expect(box.getAttribute('maxlength')).toBe('1200');
    await userEvent.type(box, '- Names, dated.');
    expect(within(form).getByText('15 of 1,200 characters')).toBeTruthy();
    await userEvent.click(within(form).getByRole('button', { name: 'Save the checklist' }));
    expect(
      await within(characterSection()).findByText(
        /Done: changes the type character: its enrichment checklist/,
      ),
    ).toBeTruthy();
    expect(api.find('POST', '/wiki/types/change')[0]!.body).toEqual({
      operation: { op: 'change_type', type: 'character', checklist: '- Names, dated.' },
    });
    expect(await within(characterSection()).findByText('- Names, dated.')).toBeTruthy();
    expect(svc.store.typeDef(svc.wiki(W).id, 'character')!.checklist).toBe('- Names, dated.');

    await userEvent.click(within(characterSection()).getByRole('button', { name: 'Edit the checklist' }));
    const again = within(characterSection()).getByLabelText(/^Enrichment checklist/);
    await userEvent.type(again, '\n- Lives, in order.');
    await userEvent.click(within(characterSection()).getByRole('button', { name: 'Save the checklist' }));
    await waitFor(() =>
      expect(svc.store.typeDef(svc.wiki(W).id, 'character')!.checklist).toBe(
        '- Names, dated.\n- Lives, in order.',
      ),
    );
    const revs = svc.db.prepare("SELECT author FROM revisions WHERE summary LIKE 'Type change:%'").all();
    expect(revs).toEqual([{ author: 'owner' }, { author: 'owner' }]);
  });

  it('is read only where the wiki is not writable', async () => {
    installApi(routes(false));
    renderApp('/ui/w/types');
    expect(await screen.findByText(/the types cannot be changed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a type' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove the field/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /checklist$/ })).toBeNull();
  });
});
