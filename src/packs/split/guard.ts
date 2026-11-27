/**
 * v3 F3e (ADR 0059): steering agents away from splitting an owner by hand, as F3d.1 steers renames (ADR 0058 amendment
 * C). A manual split is new pages made with copied text, then the text cut from the old page with `write_page`: nothing
 * checks that every block went somewhere exactly once, the old page keeps no interface summary, nothing that depended on
 * it is remapped, and nothing is verified before the material leaves.
 *
 * On a project whose APPROVED pack has split rules, a `write_page` edit that would take `splits.guardWords` words of text
 * or more off a pack page (a page of a character's set, a page with a Subject fact, or a pack owner: the rename guard's
 * own test) is refused with `USE_ARKONA_SPLIT` and a hint naming `arkona_split_appraisal` and `arkona_split_owner`.
 * `plainEdit: { reason }` lets it through (a page's own revision that removes material on purpose): the reason is shown
 * with the proposal, or on the Review page (the job's title and journal carry it).
 */
import type { TreeNode } from '../../tree/types.js';
import type { Packs } from '../service.js';
import { textKey } from '../engine/text.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const USE_ARKONA_SPLIT = 'USE_ARKONA_SPLIT';

export const ARKONA_SPLIT_HINT =
  'To split material out of an owner page, use arkona_split_appraisal { page } first (the split triggers, a draft destination map and the Anti-Fragmentation note), bring it to the owner, and then, only if the owner asks for the split, arkona_split_owner with the destination map: it moves every block verbatim to exactly one new or existing owner, keeps an interface summary with an exact link in the old page, remaps what depended on it and verifies all of it, as ONE job: direct at scope write (on the owner’s Review page, with Revert; only when the owner asked for it in this conversation), a proposal at scope propose. If this edit is not a split (the page’s own revision removes the material on purpose), pass plainEdit: { reason } and the reason is shown to the owner.';

/** A list of runs (or a string) as the words it shows. */
const runsText = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : Array.isArray(v)
      ? (v as unknown[])
          .map((r) =>
            isObj(r)
              ? typeof r.text === 'string'
                ? r.text
                : isObj(r.mention)
                  ? typeof r.mention.text === 'string'
                    ? r.mention.text
                    : ''
                  : ''
              : '',
          )
          .join('')
      : '';

/**
 * CR-2026-11-R3 (R3-42): every word a block shows, not its runs alone (`blockText`): a key-value or infobox block's rows
 * (keys and values), a title (an expand, a key-value block, an image), an image's alt text, a code block's text, and its
 * children's, so dropping a block of rows counts what it held.
 */
function shownText(b: Obj): string {
  const parts: string[] = [runsText(b.content), runsText(b.text), runsText(b.title), runsText(b.alt)];
  for (const r of Array.isArray(b.rows) ? (b.rows as unknown[]) : [])
    if (isObj(r)) parts.push(runsText(r.key), runsText(r.content));
  for (const c of Array.isArray(b.children) ? (b.children as unknown[]) : [])
    if (isObj(c)) parts.push(shownText(c));
  return parts.filter((x) => x !== '').join(' ');
}

/** The words a document's blocks show (every block's text, rows, titles, alt text and children's). */
export const shownWords = (blocks: readonly unknown[]): number =>
  blocks
    .filter(isObj)
    .map((b) => shownText(b))
    .join(' ')
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

export interface ManualSplitContext {
  readonly packs: Pick<Packs, 'forProject'> | undefined;
  readonly projectId: string;
  readonly node: Pick<TreeNode, 'id' | 'kind' | 'displayName' | 'tags'>;
  readonly before: readonly unknown[];
  readonly after: readonly unknown[];
  readonly characterOf: (pageId: string) => boolean;
  readonly factKeys: readonly string[] | null;
}

/**
 * The words the guard counts on this project: the smallest `splits.guardWords` of its APPROVED packs with split rules,
 * or null when none has them (the guard is off).
 */
export function splitGuardWords(
  packs: Pick<Packs, 'forProject'> | undefined,
  projectId: string,
): number | null {
  const ps = packs?.forProject(projectId).filter((p) => p.approved !== null && p.rules.splits) ?? [];
  return ps.length === 0 ? null : Math.min(...ps.map((p) => p.rules.splits!.guardWords));
}

/**
 * Why `node` is a pack page the guard keeps (a page of a character's set, a page with a Subject fact, a pack owner), or
 * null when it is not one (an index never is).
 */
export function packPageReason(c: Omit<ManualSplitContext, 'before' | 'after'>): string | null {
  const packs = c.packs?.forProject(c.projectId).filter((p) => p.approved !== null && p.rules.splits) ?? [];
  if (packs.length === 0 || c.node.kind === 'index') return null;
  const primaries = new Set(
    packs.flatMap((p) => (p.rules.owners?.types ?? []).map((t) => textKey(t.primary))),
  );
  return c.characterOf(c.node.id)
    ? 'a page of a character’s set'
    : (c.factKeys ?? []).some((k) => textKey(k) === 'subject')
      ? 'a page with a Subject fact'
      : c.node.tags.some((t) => primaries.has(textKey(t)))
        ? 'a pack owner'
        : null;
}

/** The refusal body when an edit takes substantial material off a pack page, else null. */
export function manualSplitRefusal(c: ManualSplitContext): {
  readonly code: string;
  readonly message: string;
  readonly hint: string;
  readonly [k: string]: unknown;
} | null {
  const limit = splitGuardWords(c.packs, c.projectId);
  if (limit === null || c.node.kind === 'index') return null;
  const removed = shownWords(c.before) - shownWords(c.after);
  if (removed < limit) return null;
  const why = packPageReason(c);
  if (why === null) return null;
  return {
    code: USE_ARKONA_SPLIT,
    message: `This edit takes ${removed} words off “${c.node.displayName}”, ${why} on a project with a setting pack (the pack's threshold is ${limit}). Moving material out of an owner is a split, which is planned, verified and approved as one (Character Architecture: “do not discard a valid item”). Nothing was written.`,
    hint: ARKONA_SPLIT_HINT,
    useTool: 'arkona_split_owner',
    removedWords: removed,
  };
}
