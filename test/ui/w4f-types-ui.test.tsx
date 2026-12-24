// @vitest-environment jsdom
/**
 * W4f (ADR 0135): the reader's Types page, in the browser's place (jsdom). The fake API answers from the real functions
 * (src/wiki/type-changes.ts) over the reader world, so every payload is the server's own.
 *
 * - Every type with its fields and the counts of what uses each; the tab says "Types · Arkona".
 * - A field added in place: one owner revision, shown at once.
 * - Removing a field facts use is refused in words, with the counts; nothing changes.
 * - E1 (ADR 0146): a type's enrichment checklist written and changed in place, each one owner revision.
 * - FB-145: adding or editing a field or the type asks, off by default, whether every finished page is enriched again,
 *   showing how many; ticked, it goes with the change.
 * - Read only where the wiki is not writable.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mayLeave } from '../../ui/src/unsaved';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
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
const placeSection = () => screen.getByRole('region', { name: /^Place place/ });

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
        // DASH-8 (#330): every change names the type's version the form was opened on.
        version: expect.any(Number) as number,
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

  it('FB-145 asks, off by default, whether every page is enriched again, showing how many', async () => {
    // Every place finished.
    const q = new Enrichment(svc, W, 'mcp:Claude desktop/writer', 'grant_1');
    await dueIndex(svc).drain();
    for (const h of q.next({ type: 'place', limit: 20 }).entities)
      await q.record({ handout: h.handout, outcome: 'enriched' });
    const finished = typesPage(svc.store, svc.wiki(W).id, () => false).find(
      (t) => t.key === 'place',
    )!.enriched;
    expect(finished).toBeGreaterThan(1);
    const api = installApi(routes());
    renderApp('/ui/w/types');
    await screen.findByRole('heading', { level: 1, name: 'Types' });

    // Adding a field: unticked, it is not sent.
    await userEvent.click(within(placeSection()).getByRole('button', { name: 'Add a field' }));
    let form = within(placeSection()).getByRole('form', { name: /Add a field to Place/ });
    const tick = within(form).getByRole('checkbox', { name: /^Enrich every place again for this/ });
    expect((tick as HTMLInputElement).checked).toBe(false);
    expect(tick.closest('label')!.textContent).toContain(`(${finished} finished pages made due)`);
    await userEvent.type(within(form).getByLabelText(/^Key/), 'quay');
    await userEvent.type(within(form).getByLabelText(/^Label/), 'Quay');
    await userEvent.type(within(form).getByLabelText(/^A line for agents/), 'Its quay.');
    await userEvent.click(within(form).getByRole('button', { name: 'Add the field' }));
    expect(await within(placeSection()).findByText(/Done: adds the field quay/)).toBeTruthy();
    expect(api.find('POST', '/wiki/types/change')[0]!.body).not.toHaveProperty('operation.enrichAgain');

    // Ticked: sent with the change, and kept with it.
    await userEvent.click(within(placeSection()).getByRole('button', { name: 'Add a field' }));
    form = within(placeSection()).getByRole('form', { name: /Add a field to Place/ });
    await userEvent.type(within(form).getByLabelText(/^Key/), 'wharf');
    await userEvent.type(within(form).getByLabelText(/^Label/), 'Wharf');
    await userEvent.type(within(form).getByLabelText(/^A line for agents/), 'Its wharf.');
    await userEvent.click(within(form).getByRole('checkbox', { name: /^Enrich every place again/ }));
    await userEvent.click(within(form).getByRole('button', { name: 'Add the field' }));
    expect(await within(placeSection()).findByText(/Done: adds the field wharf/)).toBeTruthy();
    expect(api.find('POST', '/wiki/types/change')[1]!.body).toMatchObject({
      operation: { op: 'add_field', type: 'place', field: { key: 'wharf' }, enrichAgain: true },
    });
    expect(svc.db.prepare('SELECT enrich_again FROM type_changes ORDER BY revision_id').all()).toEqual([
      { enrich_again: 0 },
      { enrich_again: 1 },
    ]);

    // Editing the type or a field asks too.
    await userEvent.click(within(placeSection()).getByRole('button', { name: 'Edit the type' }));
    const edit = within(placeSection()).getByRole('form', { name: 'Edit the type Place' });
    expect(within(edit).getByRole('checkbox', { name: /^Enrich every place again/ })).toBeTruthy();
    await userEvent.click(
      within(placeSection()).getByRole('button', { name: 'Edit the field Quay of Place' }),
    );
    const fieldForm = within(placeSection()).getByRole('form', { name: 'Edit the field Quay' });
    expect(within(fieldForm).getByRole('checkbox', { name: /^Enrich every place again/ })).toBeTruthy();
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
      operation: {
        op: 'change_type',
        type: 'character',
        checklist: '- Names, dated.',
        version: expect.any(Number) as number,
      },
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

  it('FB-135 the Types page shows and edits a field’s heading on the page it names', async () => {
    const api = installApi(routes());
    renderApp('/ui/w/types');
    await screen.findByRole('heading', { level: 1, name: 'Types' });
    const row = (label: string) =>
      within(characterSection())
        .getByRole('button', { name: `Edit the field ${label} of Character` })
        .closest('tr')!;
    // Shown for an entity field, in words; absent for a text field.
    expect(row('Office held').textContent).toContain('Listed on the page it names as: Holders');
    expect(row('Title').textContent).not.toMatch(
      /Listed on the page it names|Not listed on the page it names/,
    );

    // An unchanged heading is not sent.
    await userEvent.click(
      within(characterSection()).getByRole('button', { name: 'Edit the field Title of Character' }),
    );
    let form = within(characterSection()).getByRole('form', { name: 'Edit the field Title' });
    expect(within(form).queryByLabelText(/^Heading on the page it names/)).toBeNull();
    await userEvent.click(
      within(characterSection()).getByRole('button', { name: 'Edit the field Office held of Character' }),
    );
    form = within(characterSection()).getByRole('form', { name: 'Edit the field Office held' });
    const heading = within(form).getByLabelText(/^Heading on the page it names/);
    expect((heading as HTMLInputElement).value).toBe('Holders');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('POST', '/wiki/types/change')).toHaveLength(1));
    expect(api.find('POST', '/wiki/types/change')[0]!.body).toEqual({
      operation: {
        op: 'change_field',
        type: 'character',
        field: 'office',
        version: expect.any(Number) as number,
      },
    });

    // Changed: sent as `inverse`, one owner revision, and the life-level copy on incarnation goes with it.
    await waitFor(() =>
      expect(
        within(characterSection()).queryByRole('form', { name: 'Edit the field Office held' }),
      ).toBeNull(),
    );
    await userEvent.click(
      within(characterSection()).getByRole('button', { name: 'Edit the field Office held of Character' }),
    );
    form = within(characterSection()).getByRole('form', { name: 'Edit the field Office held' });
    const box = within(form).getByLabelText(/^Heading on the page it names/);
    await userEvent.clear(box);
    await userEvent.type(box, 'Office holders');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('POST', '/wiki/types/change')).toHaveLength(2));
    expect(api.find('POST', '/wiki/types/change')[1]!.body).toEqual({
      operation: {
        op: 'change_field',
        type: 'character',
        field: 'office',
        inverse: 'Office holders',
        version: expect.any(Number) as number,
      },
    });
    await waitFor(() =>
      expect(row('Office held').textContent).toContain('Listed on the page it names as: Office holders'),
    );
    const wid = svc.wiki(W).id;
    const inverse = (type: string) =>
      svc.store.typeDef(wid, type)!.fields.find((f) => f.key === 'office')!.inverse;
    expect(inverse('character')).toBe('Office holders');
    expect(inverse('incarnation')).toBe('Office holders');

    // Emptied: sent as an empty string, and the field is no longer listed there.
    await waitFor(() =>
      expect(
        within(characterSection()).queryByRole('form', { name: 'Edit the field Office held' }),
      ).toBeNull(),
    );
    await userEvent.click(
      within(characterSection()).getByRole('button', { name: 'Edit the field Office held of Character' }),
    );
    form = within(characterSection()).getByRole('form', { name: 'Edit the field Office held' });
    await userEvent.clear(within(form).getByLabelText(/^Heading on the page it names/));
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('POST', '/wiki/types/change')).toHaveLength(3));
    expect(api.find('POST', '/wiki/types/change')[2]!.body).toEqual({
      operation: {
        op: 'change_field',
        type: 'character',
        field: 'office',
        inverse: '',
        version: expect.any(Number) as number,
      },
    });
    await waitFor(() => expect(row('Office held').textContent).toContain('Not listed on the page it names'));
    expect(inverse('character')).toBeUndefined();
    expect(inverse('incarnation')).toBeUndefined();
    const revs = svc.db.prepare("SELECT author FROM revisions WHERE summary LIKE 'Type change:%'").all();
    expect(revs).toEqual([{ author: 'owner' }, { author: 'owner' }, { author: 'owner' }]);
  });

  it('FB-135 adding an entity field with a heading on the page it names sends it', async () => {
    const api = installApi(routes());
    renderApp('/ui/w/types');
    await screen.findByRole('heading', { level: 1, name: 'Types' });
    await userEvent.click(within(characterSection()).getByRole('button', { name: 'Add a field' }));
    const form = within(characterSection()).getByRole('form', { name: /Add a field to Character/ });
    // Only an entity field takes one; the hint says what an empty one means.
    expect(within(form).queryByLabelText(/^Heading on the page it names/)).toBeNull();
    await userEvent.type(within(form).getByLabelText(/^Key/), 'mentor');
    await userEvent.type(within(form).getByLabelText(/^Label/), 'Mentor');
    await userEvent.selectOptions(within(form).getByLabelText(/^Holds/), 'entity');
    await userEvent.type(within(form).getByLabelText(/^Of the types/), 'character');
    expect(within(form).getByText(/its key’s usual heading, if it has one/)).toBeTruthy();
    await userEvent.type(within(form).getByLabelText(/^Heading on the page it names/), 'Pupils');
    await userEvent.type(within(form).getByLabelText(/^A line for agents/), 'Who taught them.');
    await userEvent.click(within(form).getByRole('button', { name: 'Add the field' }));
    expect(await within(characterSection()).findByText(/Done: adds the field mentor/)).toBeTruthy();
    expect(api.find('POST', '/wiki/types/change')[0]!.body).toEqual({
      operation: {
        op: 'add_field',
        type: 'character',
        // DASH-8 (#330): every change names the type's version the form was opened on.
        version: expect.any(Number) as number,
        field: {
          key: 'mentor',
          label: 'Mentor',
          value: 'entity',
          types: ['character'],
          level: 'life',
          inverse: 'Pupils',
          about: 'Who taught them.',
        },
      },
    });
    expect(
      svc.store.typeDef(svc.wiki(W).id, 'character')!.fields.find((f) => f.key === 'mentor')!.inverse,
    ).toBe('Pupils');
  });

  it('is read only where the wiki is not writable', async () => {
    installApi(routes(false));
    renderApp('/ui/w/types');
    expect(await screen.findByText(/the types cannot be changed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a type' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove the field/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /checklist$/ })).toBeNull();
  });

  it('DASH-2 an opened Add a type form with nothing typed never asks; once typed in, leaving asks', async () => {
    installApi(routes());
    renderApp('/ui/w/types');
    await screen.findByRole('heading', { level: 1, name: 'Types' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await userEvent.click(screen.getByRole('button', { name: 'Add a type' }));
    expect(mayLeave()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText(/^Key/), 'g');
    expect(mayLeave()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('The new type is not saved.'));
    confirm.mockRestore();
  });
});
