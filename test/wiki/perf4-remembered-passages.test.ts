/**
 * PERF-4 (issue #279, part 2): the canon document checks (W7a.4, dates and design history) remember what each
 * passage's words gave, by a hash of the words and of the calendar, the era map and the heading and phrase patterns.
 * An approval (FB-102) is of one passage at one version, so it is applied after the remembered part. The findings are
 * the same with the memory and without it, and a changed setting takes effect at once.
 */
import { describe, expect, it } from 'vitest';
import {
  canonPassagesRead,
  checkCanonDocuments,
  DEFAULT_CANON,
  forgetCanonPassages,
} from '../../src/wiki/checks/canon.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import {
  approveSourcePassage,
  inspectSourceApprovals,
  listSourceApprovals,
  revokeSourcePassage,
} from '../../src/wiki/checks/source-approvals.js';
import type { BlockContent } from '../../src/wiki/content.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { AGENT, IMPORT } from './w5a-tools.js';

const p = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h = (text: string): BlockContent => ({ type: 'heading', level: 2, content: [{ type: 'text', text }] });

const EXCLUSION =
  'This source does not define universal logistics doctrine, new military institutions, ranks, units or System mechanics.';

function world() {
  const w = importTypedWiki();
  const refs = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$c', type: 'polity', name: 'Kingdom of Cantha' },
    { op: 'create_document', ref: '$d', entity: '$c', name: 'History' },
    { op: 'insert_block', ref: '$b0', document: '$d', content: p('The kingdom fell on Camue 51st, 4A 300.') },
    { op: 'insert_block', ref: '$b1', document: '$d', content: p('It was founded in 3E 588, after 2E 40.') },
    { op: 'insert_block', ref: '$b2', document: '$d', content: h('Design provenance') },
    { op: 'insert_block', ref: '$b3', document: '$d', content: p('This is the former dating of the fall.') },
    { op: 'insert_block', ref: '$b4', document: '$d', content: p(EXCLUSION) },
    {
      op: 'insert_block',
      ref: '$b5',
      document: '$d',
      content: p('The appendix describes System mechanics.'),
    },
    { op: 'insert_block', ref: '$b6', document: '$d', content: p('The comet returns in 5A 932.') },
    // The same words in two blocks: remembered once, found in both.
    { op: 'insert_block', ref: '$b7', document: '$d', content: p('This is the former dating of the fall.') },
  ]).refs as Record<string, string>;
  const wikiId = w.wiki(WIKI).id;
  const store = w.store;
  const entity = store.entity(refs.$c!).id;
  const check = () => checkCanonDocuments(store, wikiId, [entity]).found;
  return { w, refs, wikiId, store, entity, check };
}

/** The findings with what is remembered, then with nothing remembered: they must be equal. */
function bothWays(check: () => unknown[]) {
  const remembered = check();
  forgetCanonPassages();
  const fresh = check();
  expect(remembered).toEqual(fresh);
  return remembered;
}

describe('PERF-4: remembered passages', () => {
  it('PERF-4 remembered passages give the same findings', () => {
    const { w, refs, wikiId, store, check } = world();
    const phrases = [...DEFAULT_CANON.phrases(), 'System mechanics'];
    store.canon = { ...DEFAULT_CANON, phrases: () => phrases };
    const first = bothWays(check);
    expect(first.map((f) => (f as { key: string }).key)).toEqual([
      `prose:${refs.$d}:dates`,
      `prose:${refs.$d}:design-history`,
    ]);
    // Read twice with the memory warm.
    expect(check()).toEqual(first);

    // An edit to one passage.
    w.edit(WIKI, AGENT, [{ op: 'edit_block', block: refs.$b0!, content: p('The kingdom fell in 4A 300.') }]);
    const edited = bothWays(check);
    expect(JSON.stringify(edited)).not.toContain('Camue 51st');

    // A changed phrase pattern takes effect at once (without forgetting anything first).
    store.canon = { ...DEFAULT_CANON, phrases: () => [...phrases, String.raw`\bcomet\b`] };
    expect(JSON.stringify(check())).toContain('The comet returns in 5A 932.');
    bothWays(check);
    store.canon = { ...DEFAULT_CANON, phrases: () => phrases };
    expect(JSON.stringify(check())).not.toContain('(comet)');

    // A changed era map, at once: 3E is no longer mapped, so 3E 588 is no longer converted to 4A 588.
    const mapped = JSON.stringify(check());
    expect(mapped).toContain('in the calendar, 4A 588');
    store.canon = { ...DEFAULT_CANON, phrases: () => phrases, eraMap: () => '1E=<3A; 2E=3A' };
    expect(JSON.stringify(check())).not.toContain('in the calendar, 4A 588');
    bothWays(check);
    store.canon = { ...DEFAULT_CANON, phrases: () => phrases };

    // A changed heading pattern, at once.
    store.canon = { ...DEFAULT_CANON, phrases: () => phrases, headings: () => [] };
    expect(JSON.stringify(check())).not.toContain('Design provenance');
    bothWays(check);
    store.canon = { ...DEFAULT_CANON, phrases: () => phrases };
    expect(JSON.stringify(check())).toContain('Design provenance');

    // An approval given, then revoked: applied after the remembered part, at once each time.
    const findings = new Findings(store);
    findings.reconcile(wikiId, null, { kinds: [], items: new Set() }, check());
    const history = findings
      .list(wikiId, { kind: 'prose' })
      .findings.find((f) => f.key === `prose:${refs.$d}:design-history`)!;
    const [candidate] = inspectSourceApprovals(store, wikiId, history.uid);
    expect(candidate).toMatchObject({ block: refs.$b4, sentence: EXCLUSION });
    const before = check();
    expect(JSON.stringify(before)).toContain(refs.$b4!);
    approveSourcePassage(store, wikiId, history.uid, candidate!.version, 'fixture owner', 'Verified');
    const approved = check();
    expect(JSON.stringify(approved)).not.toContain(refs.$b4!);
    expect(bothWays(check)).toEqual(approved);
    const [row] = listSourceApprovals(store, wikiId);
    revokeSourcePassage(store, wikiId, row!.id, 'fixture owner', 'Changed my mind');
    expect(check()).toEqual(before);
    expect(bothWays(check)).toEqual(before);
  });

  it('PERF-4 an edit reads only the changed passage for dates and design history', () => {
    const w = importTypedWiki();
    const BLOCKS = 300;
    const refs = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$c', type: 'polity', name: 'Kingdom of Cantha' },
      { op: 'create_document', ref: '$d', entity: '$c', name: 'History' },
      ...Array.from({ length: BLOCKS }, (_, i) => ({
        op: 'insert_block' as const,
        ref: `$b${i}`,
        document: '$d',
        content: i % 50 === 0 ? h(`Reign ${i}`) : p(`In 4A ${100 + i} the ${i}th harvest came in.`),
      })),
    ]).refs as Record<string, string>;
    // The first edit reads the page (whatever was not remembered yet).
    w.edit(WIKI, AGENT, [{ op: 'edit_block', block: refs.$b1!, content: p('In 4A 101 the rains failed.') }]);
    // The next reads only the passage it changed, however often the checks look at the page.
    const before = canonPassagesRead();
    w.edit(WIKI, AGENT, [{ op: 'edit_block', block: refs.$b7!, content: p('In 4A 107 the river froze.') }]);
    expect(canonPassagesRead() - before).toBe(1);
  });
});
