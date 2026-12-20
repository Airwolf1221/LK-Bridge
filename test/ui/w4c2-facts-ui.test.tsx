// @vitest-environment jsdom
/**
 * W4c.2 (ADR 0123): facts edited where the reader shows them, and new pages, in the browser's place (jsdom). The fake
 * API answers from the real functions (the reader's, and src/wiki/owner-facts.ts) over the reader world, so every
 * payload is the server's own.
 *
 * - A fact opens its form in place; a vocabulary's new value is said, never refused; saving makes one owner revision
 *   and the page says so.
 * - A date is said back in words as it is typed, and refused in words when it can't be read.
 * - A fact an agent changed while the form was open: theirs is shown, nothing saved until the owner chooses.
 * - "New": close names asked about first ("Is this the same as …?"), never blocked; the new entity is a stub.
 * - A new document opens straight in the editor.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { editorDocument, editorRefs, mentionChoices, namesToOffer } from '../../src/wiki/owner-edit.js';
import {
  closeNames,
  factForm,
  FactConflictError,
  fieldsFor,
  newDocument,
  newEntity,
  readDateInput,
  renameEntity,
  saveFacts,
  typeFields,
  vocabularyOf,
} from '../../src/wiki/owner-facts.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { buildReaderWorld, type ReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

// jsdom has no layout: ProseMirror's scrolling into view asks a range for its rectangles.
const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
if (!('getClientRects' in Range.prototype)) Object.assign(Range.prototype, { getClientRects: noRects });
if (!('getBoundingClientRect' in Range.prototype))
  Object.assign(Range.prototype, { getBoundingClientRect: () => new DOMRect() });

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
    if (e instanceof FactConflictError)
      return {
        status: 409,
        body: { error: { code: 'FACT_CONFLICT', message: e.message, conflicts: e.conflicts } },
      };
    if (e instanceof WikiError)
      return {
        status: e.code === 'NOT_FOUND' ? 404 : 400,
        body: { error: { code: e.code, message: e.message } },
      };
    throw e;
  }
};

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    documents: svc.wikiDocuments(W).length,
    writable: true,
    types: [
      { key: 'character', label: 'Character' },
      { key: 'place', label: 'Place' },
      { key: 'event', label: 'Event' },
    ],
  }),
  'GET /wiki/read/entity': (c: Call) =>
    answer(() => ({
      wiki: 'live',
      ...entityPage(svc, W, query(c).ref!, readDate(svc, W, undefined), {
        onPerson: true,
        life: query(c).life ?? null,
      }),
    })),
  'GET /wiki/read/document': (c: Call) => answer(() => renderDocument(svc, W, query(c).uid!)),
  'GET /wiki/edit/document': (c: Call) =>
    answer(() => ({ ...editorDocument(svc, W, query(c).uid!), which: 'live', writable: true })),
  'POST /wiki/edit/names': (c: Call) =>
    answer(() => {
      const b = c.body as { document: string; blocks: { uid: string; content: unknown }[] };
      return { names: namesToOffer(svc, W, b.document, b.blocks) };
    }),
  'POST /wiki/edit/refs': (c: Call) =>
    answer(() => editorRefs(svc, svc.wiki(W).id, c.body as { entities: string[]; facts: string[] })),
  'GET /wiki/edit/mentions': (c: Call) =>
    answer(() => ({ choices: mentionChoices(svc, W, query(c).q ?? '', { type: query(c).type }) })),
  'GET /wiki/edit/fact': (c: Call) => answer(() => factForm(svc, W, query(c).uid!)),
  'GET /wiki/edit/fields': (c: Call) => answer(() => fieldsFor(svc, W, query(c).entity!)),
  'GET /wiki/edit/type-fields': (c: Call) => answer(() => typeFields(svc, W, query(c).type!)),
  'GET /wiki/edit/vocabulary': (c: Call) =>
    answer(() => ({ values: vocabularyOf(svc, W, query(c).property!, query(c).q ?? '') })),
  'GET /wiki/edit/close-names': (c: Call) => answer(() => closeNames(svc, W, query(c).name!, query(c).type!)),
  'POST /wiki/edit/date': (c: Call) =>
    answer(() => readDateInput(svc, W, (c.body as { input: never }).input)),
  'POST /wiki/edit/rename': (c: Call) => answer(() => renameEntity(svc, W, c.body as never)),
  'POST /wiki/edit/facts': (c: Call) => answer(() => saveFacts(svc, W, c.body as never)),
  'POST /wiki/edit/entity': (c: Call) => answer(() => newEntity(svc, W, c.body as never)),
  'POST /wiki/edit/document': (c: Call) => answer(() => newDocument(svc, W, c.body as never)),
});

const factOf = (entity: string, property: string): string =>
  svc.db
    .prepare<[string, string], { uid: string }>(
      `SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id LIMIT 1`,
    )
    .get(entity, property)!.uid;

const lastAuthor = () =>
  svc.db.prepare<[], { author: string }>('SELECT author FROM revisions ORDER BY id DESC LIMIT 1').get()!
    .author;

/** Opens the form of a life's fact whose value is shown as `value`. */
async function openFact(value: string) {
  // R1.1 (ADR 0151): in the header, which shows the open life's identity facts.
  const identity = await screen.findByTestId('identity', {}, { timeout: 5000 });
  const shown = within(identity).getAllByText(value, { selector: 'span' })[0]!;
  const row = shown.closest('.fact-editable') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: /^Edit / }));
  return screen.findByTestId('fact-editor', {}, { timeout: 5000 });
}

describe('facts in place', () => {
  it('edits a fact where it is shown: a new vocabulary value said, one owner revision, the page saying so', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const form = await openFact('Mehrani');
    const input = within(form).getByRole('textbox', { name: 'Cultural belonging' });
    expect(input).toHaveValue('Mehrani');
    await user.clear(input);
    await user.type(input, 'Qoreshi of the Sands');
    expect(await within(form).findByTestId('new-value')).toHaveTextContent(
      /is new to the wiki: it will be saved/,
    );
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('saved-note')).toHaveTextContent(/^Saved as r_.*Wiki review/);
    const saves = api.find('POST', '/wiki/edit/facts');
    expect(saves).toHaveLength(1);
    // Only what changed is sent, with the version the form opened.
    expect(saves[0]!.body).toEqual({
      changes: [
        {
          fact: factOf(x.life2, 'culture'),
          version: expect.any(Number) as unknown,
          value: { text: 'Qoreshi of the Sands' },
        },
      ],
    });
    expect(lastAuthor()).toBe('owner');
    expect(
      await within(screen.getByTestId('identity')).findByText('Qoreshi of the Sands', { selector: 'span' }),
    ).toBeInTheDocument();
  });

  it('W4c.6: an unresolved fact records what is not established as a point, which another fact can cite', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const form = await openFact('Mehrani');
    await user.click(within(form).getByRole('radio', { name: /Explicitly unresolved/ }));
    await user.type(
      within(form).getByLabelText('What is not established?'),
      'Whether she kept the Mehrani naming in her second life.',
    );
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('saved-note')).toHaveTextContent(/^Saved as r_/);
    const fact = factOf(x.life2, 'culture');
    expect(api.find('POST', '/wiki/edit/facts')[0]!.body).toEqual({
      changes: [
        {
          fact,
          version: expect.any(Number) as unknown,
          status: 'unresolved',
          pointText: 'Whether she kept the Mehrani naming in her second life.',
        },
      ],
    });
    const cited = factForm(svc, W, fact).point!;
    expect(cited).toMatchObject({
      text: 'Whether she kept the Mehrani naming in her second life.',
      open: true,
    });
    // Not a question for the owner.
    expect(svc.questions(W).questions.map((q) => q.text)).not.toContain(cited.text);
    // The form offers it to another fact of the same person.
    const other = factOf(x.life1, 'culture');
    expect(factForm(svc, W, other).points.map((p) => p.uid)).toContain(cited.uid);
  });

  it('says a date back in words as it is typed, and refuses one it can’t read in words', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const form = await openFact('Mehrani');
    const from = within(form).getByTestId('date-start');
    await user.selectOptions(within(from).getByRole('combobox', { name: 'From: precision' }), 'year');
    const text = within(from).getByRole('textbox', { name: 'From' });
    await user.type(text, 'the long ago');
    await waitFor(
      () =>
        expect(within(form).getByTestId('date-start-words')).toHaveTextContent(
          /I can’t read “the long ago” as a date/,
        ),
      { timeout: 3000 },
    );
    await user.clear(text);
    await user.type(text, 'Isar 5A 910');
    await waitFor(
      () => expect(within(form).getByTestId('date-start-words')).toHaveTextContent('Reads as Isar 5A 910'),
      {
        timeout: 3000,
      },
    );
    // Typed as a month while "A year" was chosen: the precision follows what was read.
    await waitFor(() =>
      expect(within(from).getByRole('combobox', { name: 'From: precision' })).toHaveValue('month'),
    );
  });

  it('shows an agent’s change made while the form was open; nothing is saved until the owner chooses', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const form = await openFact('Mehrani');
    const fact = factOf(x.life2, 'culture');
    // The form has read the fact (and its version) before the agent changes it.
    const input = await within(form).findByRole('textbox', { name: 'Cultural belonging' });
    await waitFor(() => expect(input).toHaveValue('Mehrani'));
    svc.edit(W, { author: 'mcp:chat/writer' }, [{ op: 'set_fact', fact, value: { text: 'Lanthi' } }]);
    await user.clear(input);
    await user.type(input, 'Mine');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    const conflict = await within(form).findByTestId('fact-conflict');
    expect(conflict).toHaveTextContent(/Theirs, by an agent \(chat\/writer\): .*Lanthi/);
    expect(svc.store.factState(svc.store.fact(fact)).value).toMatchObject({ text: 'Lanthi' });
    await user.click(within(conflict).getByRole('button', { name: 'Save mine anyway' }));
    expect(await screen.findByTestId('saved-note')).toBeInTheDocument();
    expect(svc.store.factState(svc.store.fact(fact)).value).toMatchObject({ text: 'Mine' });
    // The second save carried no version: the owner chose theirs over the agent's, knowingly.
    expect(
      (api.find('POST', '/wiki/edit/facts')[1]!.body as { changes: object[] }).changes[0],
    ).not.toHaveProperty('version');
  });
});

describe('new pages', () => {
  it('asks about close names first, never blocks, and makes a stub', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/new?name=Mehrana');
    const form = await screen.findByTestId('new-entity', {}, { timeout: 5000 });
    expect(within(form).getByRole('textbox', { name: 'Name' })).toHaveValue('Mehrana');
    const close = await within(form).findByTestId('close-names', {}, { timeout: 3000 });
    expect(close).toHaveTextContent(/Is this the same as one of these\?/);
    await user.click(within(form).getByRole('button', { name: /It’s a different one: make it/ }));
    // R2.2 (ADR 0152): the stub notice is gone; the owner is offered a description where it stood.
    const adds = await screen.findAllByTestId('add-description', {}, { timeout: 5000 });
    expect(adds[0]).toHaveTextContent(/^Add a description$/);
    expect(screen.queryByTestId('stub-note')).toBeNull();
    expect(lastAuthor()).toBe('owner');
  });

  it('makes a document on an entity and opens it straight in the editor', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/Tarek%20Voss');
    await user.click(await screen.findByTestId('new-document-button'));
    const form = await screen.findByTestId('new-document', {}, { timeout: 5000 });
    await user.type(within(form).getByRole('textbox', { name: 'Title' }), 'Notes on Tarek');
    await user.click(within(form).getByRole('button', { name: 'Make it and start writing' }));
    expect(await screen.findByTestId('doc-editor', {}, { timeout: 8000 })).toBeInTheDocument();
    const doc = svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM documents WHERE name = 'Notes on Tarek'")
      .get()!.uid;
    expect(window.location.search).toContain(`edit=${doc}`);
  });
});

it('shows an open life first, including a name mismatch, and edits the exact header fact and both records', async () => {
  const start = readDate(svc, W, '5A 925').spec;
  svc.edit(W, { author: 'owner' }, [
    { op: 'rename_entity', entity: x.life2, name: 'Shahrazad al-Misir', start },
    { op: 'set_fact', subject: x.life2, property: 'given_name', value: { text: 'Shahrazad' }, start },
    { op: 'set_fact', subject: x.life2, property: 'surname', value: { text: 'al-Awal' }, start },
  ]);
  const personName = svc.entity(W, x.mehrana).names.find((n) => n.current)!;
  const api = installApi(routes());
  renderApp('/ui/w/Mehrana%20al-Khalid');
  const header = await screen.findByTestId('entity-name');
  expect(header).toHaveTextContent('Shahrazad al-Misir');
  header.focus();
  expect(header).toHaveAccessibleDescription(/life record, from 5A 925/);
  const exact = svc.entity(W, x.life2).names.find((n) => n.name === 'Shahrazad al-Misir')!.fact;
  const check = async (label: string, uid: string) => {
    fireEvent.click(screen.getByRole('button', { name: label }));
    const form = await screen.findByTestId('fact-editor');
    expect(query(api.find('GET', '/wiki/edit/fact').at(-1)!).uid).toBe(uid);
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
  };
  await check('Edit the displayed name Shahrazad al-Misir', exact);
  fireEvent.click(screen.getByRole('button', { name: /Every name/ }));
  const life = screen.getByTestId('life-names');
  expect(life).toHaveTextContent('al-Awal');
  expect(life).toHaveTextContent('true');
  expect(screen.getAllByTestId('names-list')[0]).toBe(within(life).getByTestId('names-list'));
  await check('Edit the name Shahrazad al-Misir', exact);
  await check('End the name Shahrazad al-Misir', exact);
  await check('Retract the name Shahrazad al-Misir', exact);
  await check('Edit the name Mehrana the Twice-Born', personName.fact);
  fireEvent.click(screen.getByRole('button', { name: 'Names across all lives' }));
  const all = screen.getByRole('region', { name: 'Names across all lives' });
  expect(
    within(all)
      .getAllByRole('heading')
      .map((h) => h.textContent),
  ).toEqual([
    expect.stringMatching(/^Life 1/),
    expect.stringMatching(/^Life 2/),
    expect.stringMatching(/^Person/),
  ]);
  expect(all).toHaveTextContent('Shahrazad al-Misir');
  fireEvent.click(screen.getByRole('button', { name: 'Edit the displayed name Shahrazad al-Misir' }));
  const edit = await screen.findByTestId('fact-editor');
  fireEvent.change(within(edit).getByLabelText(/Name kind/), { target: { value: 'personal' } });
  fireEvent.change(within(edit).getByDisplayValue('Shahrazad al-Misir'), {
    target: { value: 'Shahrazad al-Awal' },
  });
  fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
  await screen.findByTestId('saved-note');
  await waitFor(() => expect(screen.getByTestId('entity-name')).toHaveTextContent('Shahrazad al-Awal'));
  expect(svc.store.fact(exact).value_text).toBe('Shahrazad al-Awal');
  expect(svc.store.fact(exact).name_kind).toBe('personal');
  expect(svc.store.fact(personName.fact).value_text).toBe(personName.name);
  const rev = svc.store.fact(exact).updated_rev!;
  svc.revert(
    W,
    svc.db.prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE id=?').get(rev)!.uid,
    { author: 'owner' },
  );
  expect(svc.store.fact(exact).value_text).toBe('Shahrazad al-Misir');
});

it('adds a new name to the open life, with a separate choice across lives', async () => {
  const api = installApi(routes());
  renderApp('/ui/w/Mehrana%20al-Khalid');
  fireEvent.click(await screen.findByRole('button', { name: /Every name/ }));
  expect(screen.getByText('A new name across all lives')).toBeVisible();
  fireEvent.click(screen.getByText('A new name from a date'));
  fireEvent.change(await screen.findByLabelText('New name'), { target: { value: 'Aria' } });
  fireEvent.change(screen.getByLabelText(/Name kind/), { target: { value: 'assumed' } });
  fireEvent.change(screen.getByLabelText('From', { selector: 'input' }), { target: { value: '5A 925' } });
  fireEvent.click(screen.getByText('Save the name'));
  await screen.findByTestId('saved-note');
  expect(api.find('POST', '/wiki/edit/rename')[0]!.body).toMatchObject({ entity: x.life2 });
  expect(svc.entity(W, x.life2).names.some((n) => n.name === 'Aria' && n.nameKind === 'assumed')).toBe(true);
  expect(await screen.findByText('assumed')).toBeVisible();
  expect(svc.entity(W, x.mehrana).names.some((n) => n.name === 'Aria')).toBe(false);
});

it('offers Unknown after only on the end, saves it and opens it again', async () => {
  const user = userEvent.setup();
  installApi(routes());
  renderApp('/ui/w/Mehrana%20al-Khalid');
  const form = await openFact('Mehrani');
  const from = within(form).getByTestId('date-start');
  expect(within(from).queryByText('Unknown after')).toBeNull();
  await user.selectOptions(within(from).getByRole('combobox'), 'year');
  await user.type(within(from).getByLabelText('From', { selector: 'input' }), '5A 910');
  const end = within(form).getByTestId('date-end');
  await user.selectOptions(within(end).getByRole('combobox'), 'unknown_after');
  await user.type(within(end).getByRole('textbox'), '5A 920');
  await user.click(within(form).getByRole('button', { name: 'Save' }));
  await screen.findByTestId('saved-note');
  const fact = factOf(x.life2, 'culture');
  expect(factForm(svc, W, fact).end?.words).toBe('unknown after 5A 920');
  const reopened = await openFact('Mehrani');
  expect(within(reopened).getByLabelText('Until (last known date)')).toHaveValue('5A 920');
});
