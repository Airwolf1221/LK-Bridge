/**
 * FB-137, FB-139 (the owner's brief, issue #263): the once-only start-up pass `names-links-repaired`, putting right the
 * links the names check made wrongly before its rules changed. One revision by the bridge, with Revert.
 *
 * - a. Links to the page's own relationship or event. On a relationship's or an event's page, a mention pointing at
 *   the page's own entity whose words are not one of that entity's names is pointed at the one party or participant
 *   whose name holds the words. None or several: left, and counted.
 * - b. Short links inside a longer name. Where a mention's words and the plain text straight after them make up a name
 *   that exactly one other entity holds (“[[Tamae]] no-Hoshi”), the whole name becomes one mention of that entity.
 * - c. Plain full names in descriptions. In description documents only, a plain full name that exactly one entity
 *   holds (a person and their lives count as one: the person) is linked; never a single word, and never the
 *   description's own entity (a page does not link to itself).
 *
 * The pass reads in steps that give the event loop a turn ({@link runSliced}: a turn at least every 20 ms),
 * then writes its one revision. A block changed between the reading and the writing is left as it is now, and counted.
 * The prose checks run on the changed passages as on any revision. Running it again changes nothing.
 */
import { performance } from 'node:perf_hooks';
import { canonical } from './store.js';
import { mapRuns, runsOf, type BlockContent, type Inline } from './content.js';
import { contextOf, linkNames, NameRules, partiesOf } from './checks/live.js';
import { bareName, NameDictionary, namesIn, normName } from './checks/names.js';
import { runSliced, type Steps } from '../observability/slices.js';
import type { WikiService } from './service.js';

export const NAMES_LINKS_REPAIRED = 'names-links-repaired';
export const NAMES_LINKS_AUTHOR = 'bridge (names-links-repaired)';

/** How many blocks the reading takes between chances to give the loop a turn. */
const STEP_BLOCKS = 25;

export interface PartCounts {
  examined: number;
  changed: number;
  left: number;
}

export interface NamesLinksCounts {
  readonly a: PartCounts;
  readonly b: PartCounts;
  readonly c: PartCounts;
  /** Blocks the revision changes. */
  readonly blocks: number;
  /** Blocks changed by someone else between the reading and the writing: left as they are now. */
  readonly changedSince: number;
  /** The revision made (one per wiki that had anything to put right). */
  readonly revisions: readonly string[];
  readonly readMs: number;
  readonly writeMs: number;
}

interface PlannedBlock {
  readonly uid: string;
  readonly before: string;
  readonly content: BlockContent;
}

interface Plan {
  readonly a: PartCounts;
  readonly b: PartCounts;
  readonly c: PartCounts;
  readonly blocks: PlannedBlock[];
}

const zero = (): PartCounts => ({ examined: 0, changed: 0, left: 0 });

/** A particle or a lower-case prefix joined to a capital: a name may go on over it (“no-Hoshi”, “al-Rimali”, “bint”). */
const CONTINUES =
  /^(?:\p{Lu}|\p{Ll}+[-‐']\p{Lu}|(?:al|el|ul|bint|ibn|bin|binti|abu|umm|von|van|der|den|de|del|della|di|da|du|no|of|ir|ar)$)/u;
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’‐-]*/gu;
const OWN_TYPES = new Set(['relationship', 'event']);

/** The plan for one wiki, read in steps. */
export function* planNamesLinks(svc: WikiService, wikiId: number): Steps<Plan> {
  const { store, db } = svc;
  const dict = new NameDictionary(db, wikiId);
  const rules = new NameRules(store, wikiId, dict);
  const ctx = contextOf(store, wikiId, dict);
  const plan: Plan = { a: zero(), b: zero(), c: zero(), blocks: [] };
  const docs = db
    .prepare<[number], { id: number; entity_id: number | null; kind: string }>(
      'SELECT id, entity_id, kind FROM documents WHERE wiki_id = ? AND deleted = 0 ORDER BY id',
    )
    .all(wikiId);
  const blocksOf = db.prepare<[number], { uid: string; content: string }>(
    'SELECT uid, content FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
  );
  /** The entity a mention points at (followed through merges; persons for lives), or null when it is gone. */
  const target = (uid: string): { id: number; person: number; uid: string } | null => {
    try {
      const e = store.follow(store.entity(uid));
      if (e.deleted) return null;
      return { id: e.id, person: e.person_id ?? e.id, uid: e.uid };
    } catch {
      return null;
    }
  };
  let read = 0;
  for (const d of docs) {
    const page = d.entity_id === null ? null : store.entity(d.entity_id);
    const pageType = page && !page.deleted ? page.type_key : null;
    const own = page ? (page.person_id ?? page.id) : null;
    const parties = pageType && OWN_TYPES.has(pageType) ? partiesOf(store, page!.id) : [];
    for (const row of blocksOf.all(d.id)) {
      if (++read % STEP_BLOCKS === 0) {
        yield;
        // The wiki closed while the loop had its turn: nothing more is read, and nothing is written.
        if (!db.open) return plan;
      }
      const before = JSON.parse(row.content) as BlockContent;
      if (before.type === 'code') continue;
      let content: BlockContent = before;
      // a. Links to the page's own relationship or event.
      if (pageType && OWN_TYPES.has(pageType))
        content = mapRuns(content, (run) =>
          run.map((i): Inline => {
            if (i.type !== 'mention') return i;
            const t = target(i.entity);
            if (!t || t.id !== page!.id) return i;
            const words = bareName(i.words);
            const ownNames = rules.namesOf(page!.id);
            if (ownNames.has(words) || ownNames.has(normName(i.words))) return i;
            plan.a.examined++;
            const fit = parties.filter((p) => {
              const held = rules.namesOf(p);
              return held.has(words) || [...held].some((n) => ` ${n} `.includes(` ${words} `));
            });
            if (fit.length !== 1) {
              plan.a.left++;
              return i;
            }
            plan.a.changed++;
            const { follow: _follow, ...rest } = i;
            return { ...rest, entity: store.entity(fit[0]!).uid };
          }),
        );
      // b. Short links inside a longer name.
      content = mapRuns(content, (run) => {
        const out: Inline[] = [];
        for (let k = 0; k < run.length; k++) {
          const i = run[k]!;
          const next = run[k + 1];
          if (i.type !== 'mention' || next?.type !== 'text' || next.href) {
            out.push(i);
            continue;
          }
          const words = [...next.text.matchAll(WORD)].slice(0, 4);
          if (
            !words.length ||
            !/^\s+$/u.test(next.text.slice(0, words[0]!.index)) ||
            !CONTINUES.test(words[0]![0])
          ) {
            out.push(i);
            continue;
          }
          plan.b.examined++;
          const t = target(i.entity);
          let done = false;
          for (let n = words.length; n >= 1 && !done; n--) {
            const span = words.slice(0, n);
            const apart = span.some(
              (w, x) =>
                x > 0 &&
                !/^\s+$/u.test(next.text.slice(span[x - 1]!.index + span[x - 1]![0].length, w.index)),
            );
            if (apart) continue;
            const end = span[n - 1]!.index + span[n - 1]![0].length;
            const whole = `${i.words}${next.text.slice(0, end)}`;
            const holders = dict.lookup(whole);
            if (holders.length !== 1 || (t && holders[0]!.id === t.person)) continue;
            const marks = (i.marks ?? []).filter((x) => (next.marks ?? []).includes(x));
            const { follow: _follow, marks: _marks, ...rest } = i;
            out.push({ ...rest, entity: holders[0]!.uid, words: whole, ...(marks.length ? { marks } : {}) });
            const remainder = next.text.slice(end);
            if (remainder) out.push({ ...next, text: remainder });
            k++;
            done = true;
          }
          if (done) plan.b.changed++;
          else {
            plan.b.left++;
            out.push(i);
          }
        }
        return out;
      });
      // c. Plain full names in descriptions.
      if (d.kind === 'description') {
        const links = new Map<string, { entity: string }>();
        for (const h of namesIn(content, ctx)) {
          if (!/\s/u.test(h.name.trim())) continue;
          plan.c.examined++;
          const holders = dict.lookup(h.name);
          if (holders.length !== 1 || holders[0]!.id === own || rules.remembered(h)) {
            plan.c.left++;
            continue;
          }
          links.set(h.name, { entity: holders[0]!.uid });
        }
        if (links.size) {
          const was = content;
          content = linkNames(content, links, { inLonger: rules.inLonger });
          const linked = [...links.values()].filter(
            (l) => mentionCount(content, l.entity) > mentionCount(was, l.entity),
          ).length;
          plan.c.changed += linked;
          plan.c.left += links.size - linked;
        }
      }
      if (canonical(content) !== canonical(before))
        plan.blocks.push({ uid: row.uid, before: canonical(before), content });
    }
  }
  return plan;
}

function mentionCount(content: BlockContent, entity: string): number {
  let n = 0;
  for (const run of runsOf(content))
    for (const i of run) if (i.type === 'mention' && i.entity === entity) n++;
  return n;
}

/** Whether the pass has run on this wiki file. */
export function namesLinksDone(svc: WikiService): boolean {
  return !!svc.db.prepare('SELECT 1 FROM wiki_upgrades WHERE name = ?').get(NAMES_LINKS_REPAIRED);
}

/**
 * Runs the pass once (null when it has run already, or the wiki closed while it read): reads every wiki in steps, then
 * writes one revision per wiki with anything to put right and records the pass with its counts.
 */
export async function runNamesLinksRepaired(
  svc: WikiService,
  alive: () => boolean = () => true,
): Promise<NamesLinksCounts | null> {
  if (!svc.db.open || namesLinksDone(svc)) return null;
  const t0 = performance.now();
  const wikis = svc.db
    .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
    .all();
  const plans: { slug: string; plan: Plan }[] = [];
  for (const w of wikis) {
    plans.push({ slug: w.slug, plan: await runSliced(planNamesLinks(svc, w.id)) });
    if (!alive() || !svc.db.open) return null;
  }
  const readMs = Math.round(performance.now() - t0);
  const t1 = performance.now();
  return svc.db.transaction(() => {
    if (namesLinksDone(svc)) return null;
    const total = { a: zero(), b: zero(), c: zero() };
    const revisions: string[] = [];
    let blocks = 0;
    let changedSince = 0;
    for (const { slug, plan } of plans) {
      for (const part of ['a', 'b', 'c'] as const)
        for (const k of ['examined', 'changed', 'left'] as const) total[part][k] += plan[part][k];
      const ops: unknown[] = [];
      for (const p of plan.blocks) {
        const b = svc.store.block(p.uid);
        if (b.deleted || canonical(JSON.parse(b.content)) !== p.before) {
          changedSince++;
          continue;
        }
        ops.push({ op: 'edit_block', block: p.uid, content: p.content });
      }
      if (!ops.length) continue;
      const r = svc.edit(
        slug,
        {
          author: NAMES_LINKS_AUTHOR,
          summary: `Links put right (FB-137, FB-139; issue #263): a. ${plan.a.changed} pointing at their own relationship or event, b. ${plan.b.changed} short links made whole names, c. ${plan.c.changed} full names linked in descriptions (${ops.length} block${ops.length === 1 ? '' : 's'})`,
        },
        ops,
      );
      revisions.push(r.revision);
      blocks += ops.length;
    }
    const out: NamesLinksCounts = {
      ...total,
      blocks,
      changedSince,
      revisions,
      readMs,
      writeMs: Math.round(performance.now() - t1),
    };
    svc.db
      .prepare('INSERT INTO wiki_upgrades (name, applied_at, report) VALUES (?, ?, ?)')
      .run(NAMES_LINKS_REPAIRED, svc.store.now(), JSON.stringify(out));
    return out;
  })();
}

/** The pass's one log line: for each part, how many were examined, changed and left. */
export function namesLinksLogLine(c: NamesLinksCounts): string {
  const part = (k: 'a' | 'b' | 'c') =>
    `${k}. examined ${c[k].examined}, changed ${c[k].changed}, left ${c[k].left}`;
  return `wiki upgrade ${NAMES_LINKS_REPAIRED}: ${part('a')}; ${part('b')}; ${part('c')}; ${c.blocks} block(s) in ${c.revisions.length} revision(s)${c.changedSince ? `, ${c.changedSince} changed meanwhile and left` : ''}`;
}
