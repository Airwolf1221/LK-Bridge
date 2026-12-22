/**
 * FB-136 (issue #262): a fact change on a much-mentioned person re-read every document of every page mentioning them.
 *
 * The live checks bring back the passages mentioning a person whose species, culture, naming culture or life state
 * changed (`proseRecheck`), so the prose check can hold them to the new fact. Those same passages went on to the canon
 * document checks (W7a.4: unreadable dates and design history), which read every document of each page holding one:
 * 77% of a five-second block of the process, live. A fact change cannot alter what those checks find (they read only a
 * page's own words, the calendar and the settings), so they now examine only the pages whose own prose changed, came
 * back, was deleted or moved, and the documents changed. Prose findings on the mentioning passages are raised and
 * resolved as before. Fixture world only (test/wiki/reader-world.ts); nothing here touches a live system.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Canon from '../../src/wiki/checks/canon.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { newDocument } from '../../src/wiki/owner-facts.js';
import { WikiService } from '../../src/wiki/service.js';
import {
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
  DEFAULT_LEGACY_ERA_MAP,
} from '../../src/config/canon-defaults.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';

/** Every set of pages the canon document checks examined, in call order (the real check runs unchanged). */
const examinedCalls = vi.hoisted(() => [] as Set<string>[]);
vi.mock('../../src/wiki/checks/canon.js', async (importOriginal) => {
  const real = await importOriginal<typeof Canon>();
  return {
    ...real,
    checkCanonDocuments: (...args: Parameters<typeof real.checkCanonDocuments>) => {
      const r = real.checkCanonDocuments(...args);
      examinedCalls.push(r.examined);
      return r;
    },
  };
});

const W = 'arkona';
const OWNER = { author: 'owner' } as const;
let svc: WikiService;
let x: ReaderWorld;
/** The owner's clean-up patterns, which a test may change after a finding is raised. */
let phrases: readonly string[];
let headings: readonly string[];

const p = (...content: (string | Inline)[]): BlockContent => ({
  type: 'paragraph',
  content: content.map((c) => (typeof c === 'string' ? { type: 'text', text: c } : c)),
});
const h = (text: string): BlockContent => ({ type: 'heading', level: 2, content: [{ type: 'text', text }] });
const tarek = (): Inline => ({ type: 'mention', entity: x.tarek, words: 'Tarek' });

beforeEach(() => {
  let t = Date.UTC(2026, 11, 22);
  phrases = DEFAULT_CLEANUP_PHRASE_PATTERNS;
  headings = DEFAULT_CLEANUP_HEADING_PATTERNS;
  svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(136),
    liveChecks: true,
    canon: { eraMap: () => DEFAULT_LEGACY_ERA_MAP, headings: () => headings, phrases: () => phrases },
  });
  x = buildReaderWorld(svc, W);
});

/** A new document on an entity, and its one empty passage. */
function page(entity: string, name: string): { doc: string; block: string } {
  newDocument(svc, W, { entity, name });
  return svc.db
    .prepare<[string, string], { doc: string; block: string }>(
      `SELECT d.uid AS doc, b.uid AS block FROM documents d JOIN entities e ON e.id = d.entity_id
         JOIN blocks b ON b.document_id = d.id AND b.deleted = 0
        WHERE e.uid = ? AND d.name = ? ORDER BY b.position LIMIT 1`,
    )
    .get(entity, name)!;
}

const write = (block: string, content: BlockContent) =>
  svc.edit(W, OWNER, [{ op: 'edit_block', block, content }]);
const insert = (document: string, ...content: BlockContent[]) =>
  svc.edit(
    W,
    OWNER,
    content.map((c, i) => ({ op: 'insert_block' as const, ref: `$b${i}`, document, content: c })),
  ).refs as Record<string, string>;

/** Tarek's first life, where his identity facts are. */
const tarekLife = () =>
  svc.db
    .prepare<[string], { uid: string }>(
      'SELECT l.uid FROM entities l JOIN entities p ON p.id = l.person_id WHERE p.uid = ? ORDER BY l.ordinal LIMIT 1',
    )
    .get(x.tarek)!.uid;
const factOf = (entity: string, property: string) =>
  svc.db
    .prepare<[string, string], { uid: string }>(
      `SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id LIMIT 1`,
    )
    .get(entity, property)!.uid;

const finding = (key: string) =>
  svc.db
    .prepare<[string], Record<string, unknown>>(
      'SELECT * FROM findings WHERE key = ? ORDER BY id DESC LIMIT 1',
    )
    .get(key);
const openProseOn = (block: string) =>
  svc.db
    .prepare<[string], { text: string }>(
      `SELECT f.text FROM findings f JOIN blocks b ON b.id = f.item_id
        WHERE f.item_kind = 'block' AND f.kind = 'prose' AND f.state = 'open' AND b.uid = ?`,
    )
    .all(block)
    .map((r) => r.text);

/** Whether the canon document checks examined an entity's page since `from` (an index into examinedCalls). */
const examinedPage = (from: number, entity: string) =>
  examinedCalls.slice(from).some((s) => s.has(`entity:${svc.store.entity(entity).id}`));

/** Three pages mentioning Tarek; the city's notes also hold design history, an open finding. */
function mentioningPages() {
  svc.edit(W, OWNER, [
    { op: 'set_fact', subject: tarekLife(), property: 'culture', value: { text: 'Ashari' } },
  ]);
  const city = page(x.city, 'Notes');
  write(city.block, p(tarek(), ' kept a house by the harbour.'));
  insert(
    city.doc,
    h('Design provenance'),
    p('This account was superseded by the current canon in the rewrite.'),
  );
  const desert = page(x.desert, 'Notes');
  write(desert.block, p(tarek(), ' is Human, and crossed the sands twice.'));
  const ashar = page(x.ashar, 'Notes');
  write(ashar.block, p('Among the Ashar, ', tarek(), ' was a guest of honour.'));
  const key = `prose:${city.doc}:design-history`;
  expect(finding(key)?.state).toBe('open');
  return { city, desert, ashar, key };
}

describe('FB-136: a fact change does not re-read every page mentioning the person', () => {
  it('FB-136 a fact change does not re-read the documents of every page mentioning the person', () => {
    const { key } = mentioningPages();
    const before = finding(key)!;
    // The owner changes the clean-up patterns: a re-examination would now find nothing and resolve the finding.
    phrases = [];
    headings = [];
    const from = examinedCalls.length;
    svc.edit(W, OWNER, [
      { op: 'set_fact', fact: factOf(tarekLife(), 'culture'), value: { text: 'Qoreshi' } },
    ]);
    // The canon check examined none of the mentioning pages: this revision changed no words on them.
    for (const e of [x.city, x.desert, x.ashar]) expect(examinedPage(from, e), e).toBe(false);
    // So the city's design-history finding is neither re-examined nor resolved.
    expect(finding(key)).toEqual(before);
  });

  it('FB-136 a prose edit on one page still examines all of that page’s documents', () => {
    const { city, key } = mentioningPages();
    phrases = [];
    headings = [];
    const from = examinedCalls.length;
    write(city.block, p(tarek(), ' kept a house by the old harbour.'));
    expect(examinedPage(from, x.city)).toBe(true);
    expect(examinedPage(from, x.desert)).toBe(false);
    // The design history is in another passage of the page; examined again under the new patterns, it resolves.
    expect(finding(key)?.state).not.toBe('open');
  });

  it('FB-136 deleting a passage still resolves its page’s grouped finding', () => {
    const { city, key } = mentioningPages();
    const blocks = svc.db
      .prepare<[string], { uid: string; text: string }>(
        `SELECT b.uid, b.text FROM blocks b JOIN documents d ON d.id = b.document_id
          WHERE d.uid = ? AND b.deleted = 0 ORDER BY b.position`,
      )
      .all(city.doc);
    const history = blocks.filter((b) => /Design provenance|superseded/u.test(b.text)).map((b) => b.uid);
    expect(history).toHaveLength(2);
    svc.edit(
      W,
      OWNER,
      history.map((block) => ({ op: 'delete_block' as const, block })),
    );
    expect(finding(key)?.state).not.toBe('open');
  });

  it('FB-136 prose findings are still raised on the mentioning passages, and resolve when the fact changes back', () => {
    const { desert, key } = mentioningPages();
    const before = finding(key)!;
    const species = factOf(tarekLife(), 'species');
    svc.edit(W, OWNER, [{ op: 'set_fact', fact: species, value: { text: 'Djinn' } }]);
    expect(openProseOn(desert.block)).toEqual([expect.stringMatching(/Human/u)]);
    svc.edit(W, OWNER, [{ op: 'set_fact', fact: species, value: { text: 'Human' } }]);
    expect(openProseOn(desert.block)).toEqual([]);
    expect(finding(key)).toEqual(before);
  });
});
