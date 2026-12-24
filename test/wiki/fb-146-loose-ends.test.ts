/**
 * FB-146, part 1 (issue #271; the owner's decision of 22 December 2026): when a date, a name or an office is corrected,
 * the wiki lists what still says the old thing (saysOld, by comparison alone) and what depends on it and needs reading
 * (dependsOn). It lists and never changes. A succession (one fact ended, another began) lists nothing. Only list A is
 * kept, as `loose_end` findings, which close by themselves when their words change or the correction is reverted; one an
 * agent resolves with a reason is never raised again for the same words. Names below are invented.
 */
import { describe, expect, it } from 'vitest';
import { describeDate } from '../../src/wiki/dates.js';
import type { WikiService } from '../../src/wiki/service.js';
import { checkedWiki, day, freshWiki, WIKI } from './helpers.js';

const Y = 1250918; // 4A 611
const OWNER = { author: 'owner' };
const AGENT = { author: 'mcp:agent' };

const para = (...content: unknown[]) => ({ type: 'paragraph', content }) as never;
const text = (t: string) => ({ type: 'text', text: t });
const mention = (entity: string, words: string) => ({ type: 'mention', entity, words });

/** The date as the owner writes it (“Kumikas 20th, 4A 611”). */
const written = (w: WikiService, d: ReturnType<typeof day>) => describeDate(w.calendar(WIKI), d, () => '');

function world(w: WikiService) {
  const OLD = day(Y, 'jan', 20);
  const NEW = day(Y, 'jan', 25);
  const old = written(w, OLD);
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$ilsa', type: 'character', name: 'Ilsa Varrow', firstLife: '$ilsa1' },
    { op: 'create_entity', ref: '$hall', type: 'place', name: 'Hall of Tenmoor' },
    { op: 'create_entity', ref: '$cor', type: 'event', name: 'The Coronation of Ilsa' },
    { op: 'set_fact', ref: '$date', subject: '$cor', property: 'date', value: { date: OLD } },
    { op: 'link', ref: '$at', from: '$cor', property: 'place', to: '$hall', role: 'day 1: the vigil' },
    { op: 'link', from: '$cor', property: 'participant', to: '$ilsa1', role: 'crowned' },
    { op: 'create_entity', ref: '$reh', type: 'event', name: 'The Rehearsal at Tenmoor' },
    { op: 'set_fact', subject: '$reh', property: 'date', value: { date: OLD } },
    // The event's own page.
    { op: 'create_document', ref: '$cdoc', entity: '$cor', name: 'The Coronation of Ilsa - Account' },
    { op: 'insert_block', ref: '$own', document: '$cdoc', content: para(text(`It took place on ${old}.`)) },
    // A passage on her page that mentions the event and keeps the old date.
    { op: 'create_document', ref: '$idoc', entity: '$ilsa', name: 'Ilsa Varrow - Character Core' },
    {
      op: 'insert_block',
      ref: '$hers',
      document: '$idoc',
      content: para(text('She was crowned at '), mention('$cor', 'her coronation'), text(` on ${old}.`)),
    },
    // A passage giving that date to another event it mentions: left out.
    { op: 'create_document', ref: '$hdoc', entity: '$hall', name: 'Hall of Tenmoor - Notes' },
    {
      op: 'insert_block',
      ref: '$other',
      document: '$hdoc',
      content: para(
        mention('$reh', 'The rehearsal'),
        text(` was held on ${old}, before `),
        mention('$cor', 'the coronation'),
        text('.'),
      ),
    },
  ]);
  return { refs: r.refs, OLD, NEW, old, newWords: written(w, NEW) };
}

const uids = (xs: readonly { item: { uid: string } }[] | undefined) => (xs ?? []).map((x) => x.item.uid);

describe('FB-146 loose ends of a correction (part 1)', () => {
  it('FB-146 moving an event lists its description and passages that keep the old date', () => {
    const w = freshWiki(146);
    const { refs, NEW, old } = world(w);
    const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    expect(r.looseEnds).toBeDefined();
    const a = r.looseEnds!.saysOld;
    expect(uids(a)).toEqual(expect.arrayContaining([refs.$own, refs.$hers]));
    const own = a.find((x) => x.item.uid === refs.$own)!;
    expect(own).toMatchObject({
      page: { uid: refs.$cor, name: 'The Coronation of Ilsa' },
      words: `It took place on ${old}.`,
      old,
      reason: `says ${old}`,
      correction: refs.$date,
    });
    // Nothing was changed: the words still say the old date.
    expect(w.db.prepare('SELECT text FROM blocks WHERE uid = ?').get(refs.$own)).toEqual({
      text: `It took place on ${old}.`,
    });
  });

  it('FB-146 a passage giving that date to another event is left out', () => {
    const w = freshWiki(146);
    const { refs, NEW } = world(w);
    const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    expect(uids(r.looseEnds!.saysOld)).not.toContain(refs.$other);
    expect(uids(r.looseEnds!.dependsOn)).not.toContain(refs.$other);
  });

  it('FB-146 a re-dated ceremony lists its places with day-by-day roles to read', () => {
    const w = freshWiki(146);
    const { refs, NEW } = world(w);
    const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    const at = r.looseEnds!.dependsOn.find((x) => x.item.uid === refs.$at);
    expect(at).toMatchObject({ reason: 'a place with a role to read', page: { uid: refs.$cor } });
    expect(at!.words).toContain('day 1: the vigil');
  });

  it('FB-146 a date made more precise is not a correction', () => {
    const w = freshWiki(146);
    const r0 = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'The Founding of Arvel' },
      {
        op: 'set_fact',
        ref: '$d',
        subject: '$e',
        property: 'date',
        value: { date: { kind: 'year', year: Y } },
      },
    ]);
    const r = w.edit(WIKI, AGENT, [
      { op: 'set_fact', fact: r0.refs.$d!, value: { date: day(Y, 'feb', 11) } },
    ]);
    expect(r.looseEnds).toBeUndefined();
  });

  it('FB-146 a succession lists nothing: a new sovereign, a new name from a date', () => {
    const w = freshWiki(146);
    const r0 = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Kingdom of Arvel' },
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Oren Arvel', firstLife: '$a1' },
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Tavi Arvel', firstLife: '$b1' },
      {
        op: 'link',
        ref: '$s',
        from: '$p',
        property: 'sovereign',
        to: '$a1',
        start: { kind: 'year', year: Y - 30 },
      },
      { op: 'create_document', ref: '$d', entity: '$p', name: 'Kingdom of Arvel - History' },
      {
        op: 'insert_block',
        document: '$d',
        content: para(mention('$a1', 'Oren'), text(' ruled the kingdom from its founding.')),
      },
    ]);
    const succession = w.edit(WIKI, AGENT, [
      { op: 'set_fact', fact: r0.refs.$s!, end: day(Y, 'mar', 1) },
      { op: 'link', from: r0.refs.$p!, property: 'sovereign', to: r0.refs.$b1!, start: day(Y, 'mar', 2) },
    ]);
    expect(succession.looseEnds).toBeUndefined();
    const renamed = w.edit(WIKI, AGENT, [
      { op: 'rename_entity', entity: r0.refs.$p!, name: 'Realm of Arvel', start: day(Y, 'apr', 1) },
    ]);
    expect(renamed.looseEnds).toBeUndefined();
  });

  it('FB-146 a sovereign corrected in place lists the passages naming both to read', () => {
    const w = freshWiki(146);
    const r0 = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Kingdom of Arvel' },
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Oren Arvel', firstLife: '$a1' },
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Tavi Arvel', firstLife: '$b1' },
      { op: 'link', ref: '$s', from: '$p', property: 'sovereign', to: '$a1' },
      { op: 'create_document', ref: '$d', entity: '$p', name: 'Kingdom of Arvel - History' },
      {
        op: 'insert_block',
        ref: '$both',
        document: '$d',
        content: para(mention('$a1', 'Oren'), text(' ruled the kingdom.')),
      },
    ]);
    const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r0.refs.$s!, value: { entity: r0.refs.$b1! } }]);
    expect(r.looseEnds!.saysOld).toEqual([]);
    expect(r.looseEnds!.dependsOn.find((x) => x.item.uid === r0.refs.$both)?.reason).toBe(
      'mentions Kingdom of Arvel and Oren Arvel',
    );
  });

  it('FB-146 a corrected name lists the words that still use it, not the links the wiki rewrites', () => {
    const w = freshWiki(146);
    const r0 = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$t', type: 'place', name: 'Tenmor' },
      { op: 'create_document', ref: '$d', entity: '$t', name: 'Tenmor - Notes' },
      {
        op: 'insert_block',
        ref: '$plain',
        document: '$d',
        content: para(text('Tenmor stands on the cliff.')),
      },
      { op: 'create_entity', ref: '$x', type: 'place', name: 'Arvel Bay' },
      { op: 'create_document', ref: '$xd', entity: '$x', name: 'Arvel Bay - Notes' },
      {
        op: 'insert_block',
        ref: '$linked',
        document: '$xd',
        content: para(text('Ships sail for '), mention('$t', 'Tenmor'), text('.')),
      },
    ]);
    const r = w.edit(WIKI, AGENT, [
      { op: 'rename_entity', entity: r0.refs.$t!, name: 'Tenmoor', correction: true },
    ]);
    expect(uids(r.looseEnds?.saysOld)).toEqual([r0.refs.$plain]);
    expect(r.looseEnds!.saysOld[0]).toMatchObject({ old: 'Tenmor', reason: 'says Tenmor' });
  });

  it('FB-146 a date first set lists the point that says it is not known', () => {
    const w = freshWiki(146);
    const r0 = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'The Founding of Arvel' },
      { op: 'record_point', ref: '$pt', entity: '$e', text: 'The date of the founding is not known.' },
      { op: 'record_point', ref: '$other', entity: '$e', text: 'Who laid the first stone is disputed.' },
    ]);
    const r = w.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: r0.refs.$e!, property: 'date', value: { date: day(Y, 'feb', 11) } },
    ]);
    expect(r.looseEnds!.saysOld).toEqual([]);
    expect(r.looseEnds!.dependsOn).toEqual([
      expect.objectContaining({
        item: { kind: 'point', uid: r0.refs.$pt },
        reason: 'says the date is not known',
      }),
    ]);
  });

  it('FB-146 what the draft fixes is not listed', () => {
    const w = freshWiki(146);
    const { refs, NEW, newWords } = world(w);
    const r = w.edit(WIKI, AGENT, [
      { op: 'set_fact', fact: refs.$date!, value: { date: NEW } },
      { op: 'edit_block', block: refs.$own!, content: para(text(`It took place on ${newWords}.`)) },
    ]);
    expect(uids(r.looseEnds!.saysOld)).not.toContain(refs.$own);
    expect(uids(r.looseEnds!.saysOld)).toContain(refs.$hers);
  });

  it('FB-146 the preview lists them, and wiki_impact lists them again as things stand now', () => {
    const w = freshWiki(146);
    const { refs, NEW } = world(w);
    const rev = w.openRevision(WIKI, AGENT);
    w.addOperations(rev, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    const p = w.previewInWords(rev);
    expect(uids(p.result.looseEnds!.saysOld)).toEqual(expect.arrayContaining([refs.$own, refs.$hers]));
    w.apply(rev);
    expect(uids(w.looseEnds(WIKI, rev).saysOld)).toEqual(expect.arrayContaining([refs.$own, refs.$hers]));
    // Put right since: no longer listed.
    w.edit(WIKI, AGENT, [{ op: 'delete_block', block: refs.$own! }]);
    expect(uids(w.looseEnds(WIKI, rev).saysOld)).not.toContain(refs.$own);
  });
});

describe('FB-146 kept loose ends (list A as findings)', () => {
  const kept = (w: WikiService, item: string) =>
    w.db
      .prepare(
        `SELECT f.state, f.reason FROM findings f JOIN blocks b ON b.id = f.item_id AND f.item_kind = 'block'
          WHERE f.kind = 'loose_end' AND b.uid = ? ORDER BY f.id`,
      )
      .all(item) as { state: string; reason: string | null }[];

  it('FB-146 a loose end closes when its words change', () => {
    const w = checkedWiki(146);
    const { refs, NEW, newWords } = world(w);
    const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    const own = r.looseEnds!.saysOld.find((x) => x.item.uid === refs.$own)!;
    expect(own.finding).toMatch(/^fi_/);
    expect(kept(w, refs.$own!)).toEqual([{ state: 'open', reason: null }]);
    expect(w.revisionOf(WIKI, r.revision).state).toBe('applied');
    w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: refs.$own!, content: para(text(`It took place on ${newWords}.`)) },
    ]);
    expect(kept(w, refs.$own!)).toEqual([
      { state: 'resolved', reason: 'its words no longer say the old value' },
    ]);
    // A change that still says the old date leaves it open.
    w.edit(WIKI, AGENT, [
      {
        op: 'edit_block',
        block: refs.$hers!,
        content: para(
          text('She was crowned at '),
          mention(refs.$cor!, 'her coronation'),
          text(` on ${written(w, day(Y, 'jan', 20))}, at dawn.`),
        ),
      },
    ]);
    expect(kept(w, refs.$hers!).at(-1)?.state).toBe('open');
  });

  it('FB-146 a loose end closes when the correction is reverted', () => {
    const w = checkedWiki(146);
    const { refs, NEW } = world(w);
    const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    expect(kept(w, refs.$own!)).toEqual([{ state: 'open', reason: null }]);
    const back = w.revert(WIKI, r.revision, AGENT);
    expect(back.looseEnds).toBeUndefined();
    expect(kept(w, refs.$own!)).toEqual([{ state: 'resolved', reason: 'the correction was reverted' }]);
  });

  it('FB-146 one resolved with a reason stays resolved', () => {
    const w = checkedWiki(146);
    const { refs, NEW } = world(w);
    const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    const hers = r.looseEnds!.saysOld.find((x) => x.item.uid === refs.$hers)!;
    const f = w.resolveFinding(
      WIKI,
      hers.finding!,
      'this is the date of her anointing, kept on purpose',
      [],
      'mcp:agent',
    );
    expect(f).toMatchObject({
      state: 'resolved',
      reason: 'this is the date of her anointing, kept on purpose',
    });
    // Corrected back and again: the same words for the same old date are not raised again.
    w.revert(WIKI, r.revision, AGENT);
    const again = w.edit(WIKI, AGENT, [
      { op: 'set_fact', fact: refs.$date!, value: { date: day(Y, 'jan', 27) } },
    ]);
    expect(uids(again.looseEnds!.saysOld)).toContain(refs.$hers);
    expect(again.looseEnds!.saysOld.find((x) => x.item.uid === refs.$hers)!.finding).toBeUndefined();
    expect(kept(w, refs.$hers!)).toEqual([
      { state: 'resolved', reason: 'this is the date of her anointing, kept on purpose' },
    ]);
  });

  it('FB-146 nothing becomes due for enrichment: no change, check or revision of its own', () => {
    const w = checkedWiki(146);
    const { refs, NEW } = world(w);
    const holds = () =>
      (w.db.prepare('SELECT COUNT(*) AS n FROM enrichment_check_holds').get() as { n: number }).n;
    const revisions = () => (w.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number }).n;
    const before = { holds: holds() };
    const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    // The revision changed the fact alone: keeping its loose ends wrote no change to any page.
    const changes = w.db
      .prepare('SELECT item_kind FROM changes WHERE revision_id = ?')
      .all(w.revisionOf(WIKI, r.revision).id) as { item_kind: string }[];
    expect(changes.map((c) => c.item_kind)).toEqual(['fact']);
    expect(holds()).toBe(before.holds);
    const n = revisions();
    const one = r.looseEnds!.saysOld.find((x) => x.finding)!;
    w.resolveFinding(WIKI, one.finding!, 'right as it is', [], 'mcp:agent');
    expect(revisions()).toBe(n);
    expect(holds()).toBe(before.holds);
  });
});
