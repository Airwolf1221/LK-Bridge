/**
 * FB-146, part 2 (issue #272): loose ends on Review, and the quiet note after the owner's own edit. A revision in Review
 * with open loose ends shows “3 loose ends”; opened, it lists what still says the old value (each kept `loose_end`
 * finding, with its words, the old value marked, a link to the passage and one to open it in the editor), then
 * “Worth reading” (list B, worked out when it is opened). The owner closes one with “Fine as it is” (an optional
 * reason), or a revision's whole list with “All fine” after one confirmation that names how many. Nothing here changes
 * canon: a closed loose end is remembered so the same words are never raised again for that value.
 */
import { Findings, type FindingRow } from './checks/findings.js';
import { readerHref } from './render.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';
import type { ApplyResult } from './revisions.js';
import type { LooseEnd } from './loose-ends.js';

/** The reason a loose end closes with when the owner gives none. */
export const FINE_AS_IT_IS = 'Fine as it is (the owner)';

/** A kept loose end as Review shows it. */
export interface ReviewLooseEnd {
  readonly finding: string;
  readonly item: { readonly kind: string; readonly uid: string };
  readonly page: { readonly uid: string; readonly name: string } | null;
  /** The words, and the old value within them (the UI marks it). */
  readonly words: string;
  readonly old: string;
  readonly reason: string;
  /** The passage in the reader, and the same opened in the editor (a passage only). */
  readonly href: string | null;
  readonly editHref?: string;
}

/** An entry of list B (or of list A that is not kept: a point or a question), with where to read it. */
export type WorthReading = LooseEnd & { readonly href: string | null };

export interface ReviewLooseEnds {
  readonly revision: string;
  readonly open: readonly ReviewLooseEnd[];
  readonly worthReading: readonly WorthReading[];
  readonly more: { readonly worthReading: number; readonly reachedLimit: boolean };
}

const WORTH_READING_SHOWN = 50;

interface Details {
  readonly words?: string;
  readonly old?: { readonly words?: string; readonly text?: string };
  readonly reason?: string;
  readonly document?: string;
}

/** Where an item of the wiki is read: a passage at its anchor, anything else on its page. */
function hrefs(svc: WikiService, kind: string, uid: string): { href: string | null; editHref?: string } {
  const db = svc.db;
  try {
    if (kind === 'block') {
      const r = db
        .prepare<[string], { doc: string; slug: string | null }>(
          `SELECT d.uid AS doc, e.slug FROM blocks b JOIN documents d ON d.id = b.document_id
             LEFT JOIN entities e ON e.id = d.entity_id WHERE b.uid = ?`,
        )
        .get(uid);
      if (!r) return { href: null };
      const base = r.slug ? `${readerHref(r.slug)}/${r.doc}` : `/ui/w/doc/${r.doc}`;
      return { href: `${base}#${uid}`, editHref: `${base}?edit=${r.doc}#${uid}` };
    }
    const owner =
      kind === 'fact'
        ? db
            .prepare<[string], { slug: string }>(
              'SELECT e.slug FROM facts f JOIN entities e ON e.id = f.subject_id WHERE f.uid = ?',
            )
            .get(uid)
        : kind === 'point'
          ? db
              .prepare<[string], { slug: string }>(
                'SELECT e.slug FROM points p JOIN entities e ON e.id = p.entity_id WHERE p.uid = ?',
              )
              .get(uid)
          : undefined;
    if (kind === 'question') return { href: `/ui/wiki-questions#${uid}` };
    return { href: owner ? readerHref(owner.slug) : null };
  } catch {
    return { href: null };
  }
}

function view(svc: WikiService, f: FindingRow): ReviewLooseEnd {
  const d = JSON.parse(f.details) as Details;
  const item = {
    kind: f.item_kind ?? 'entity',
    uid: svc.store.uidOf(f.item_kind as 'block' | 'fact', f.item_id!),
  };
  const page = f.entity_id !== null ? svc.store.entity(f.entity_id) : null;
  return {
    finding: f.uid,
    item,
    page: page ? { uid: page.uid, name: page.display_name } : null,
    words: d.words ?? f.text,
    old: d.old?.words ?? d.old?.text ?? '',
    reason: d.reason ?? '',
    ...hrefs(svc, item.kind, item.uid),
  };
}

/** The open loose ends a revision raised, oldest first. */
function openOf(svc: WikiService, revisionId: number): FindingRow[] {
  return svc.db
    .prepare<[number], FindingRow>(
      "SELECT * FROM findings WHERE revision_id = ? AND kind = 'loose_end' AND state = 'open' ORDER BY id",
    )
    .all(revisionId);
}

/** A revision's loose ends for Review: the open kept ones, then what is worth reading, worked out now. */
export function reviewLooseEnds(svc: WikiService, slug: string, revision: string): ReviewLooseEnds {
  const rev = svc.revisionOf(slug, revision);
  const open = openOf(svc, rev.id).map((f) => view(svc, f));
  const now = svc.looseEnds(slug, revision);
  const kept = new Set(open.map((o) => `${o.item.kind}:${o.item.uid}`));
  // A says-old entry that was not kept (a point, a question, or past the 50 kept) is worth reading too.
  const rest = [
    ...now.saysOld.filter((e) => !e.finding && !kept.has(`${e.item.kind}:${e.item.uid}`)),
    ...now.dependsOn,
  ];
  return {
    revision,
    open,
    worthReading: rest
      .slice(0, WORTH_READING_SHOWN)
      .map((e) => ({ ...e, ...hrefs(svc, e.item.kind, e.item.uid) })),
    more: {
      worthReading: Math.max(0, rest.length - WORTH_READING_SHOWN),
      reachedLimit: now.more.reachedLimit,
    },
  };
}

/** The owner closes one loose end: fine as it is, with an optional reason. Never raised again for the same words. */
export function fineAsItIs(svc: WikiService, slug: string, finding: string, reason?: string) {
  const w = svc.wiki(slug);
  const f = new Findings(svc.store).resolveLooseEnd(w.id, finding, reason?.trim() || FINE_AS_IT_IS);
  return svc.findingView(f);
}

/**
 * “All fine” for one revision's list, after one confirmation that names how many: refused when the count is not the
 * number open now (one was closed or raised since the owner read it).
 */
export function allFine(svc: WikiService, slug: string, revision: string, count: number): number {
  const w = svc.wiki(slug);
  const rev = svc.revisionOf(slug, revision);
  const open = openOf(svc, rev.id);
  if (open.length !== count)
    throw new WikiError(
      'CONFLICT',
      `${revision} has ${open.length} open loose end${open.length === 1 ? '' : 's'} now, not ${count}: read the list again.`,
    );
  const findings = new Findings(svc.store);
  svc.db.transaction(() => {
    for (const f of open) findings.resolveLooseEnd(w.id, f.uid, FINE_AS_IT_IS);
  })();
  return open.length;
}

/**
 * The quiet note after the owner's own edit (never blocking the save): “2 passages still say Jehet 20th”, with a link
 * to the first. Null when the edit left no loose end.
 */
export function looseEndsNote(
  svc: WikiService,
  r: ApplyResult,
): { note: string; href: string | null } | null {
  const a = r.looseEnds?.saysOld ?? [];
  const n = a.length + (r.looseEnds?.more.saysOld ?? 0);
  if (!n) return null;
  const olds = [...new Set(a.map((e) => e.old).filter(Boolean))];
  const passages = a.every((e) => e.item.kind === 'block');
  const what = passages ? (n === 1 ? 'passage' : 'passages') : n === 1 ? 'place' : 'places';
  const first = a[0]!;
  return {
    note: `${n} ${what} still ${n === 1 ? 'says' : 'say'} ${olds.length === 1 ? olds[0] : 'the old value'}.`,
    href: hrefs(svc, first.item.kind, first.item.uid).href,
  };
}
