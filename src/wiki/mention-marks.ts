/**
 * W4h (ADR 0147, FB-064): the marks names-with-blocks revisions took off.
 *
 * Before W4h a name linked in place (`resolve_name` with blocks) became a mention without the marks its words were
 * written in: “his beloved **Mehrana al-Azraq**.” became “his beloved [[Mehrana al-Azraq]].”. A mention now carries
 * its marks, and linking keeps them. This puts back what was lost, exactly: each such revision's links are made again
 * over the block as it was before the revision (or as an earlier repair of it left it), keeping the marks, and the result
 * must read, marks of mentions aside, exactly as the revision left the block. A block that still reads so now is
 * repaired; one changed since, or one the revision changed in more than its links, is listed instead.
 */
import { canonical, type BlockState } from './store.js';
import type { WikiService } from './service.js';
import { mapRuns, normalContent, type BlockContent, type Inline } from './content.js';
import { linkNames } from './checks/live.js';

interface NameOp {
  readonly op: string;
  readonly name?: string;
  readonly entity?: string;
  readonly blocks?: readonly string[];
}

export interface MarksRepair {
  /** Blocks put right: their uid and the edit that does it. */
  readonly repairs: { block: string; content: BlockContent; mentions: number; revisions: string[] }[];
  /** Blocks that lost marks but cannot be put right exactly, with why. */
  readonly notExact: string[];
  /** Names-with-blocks revisions examined. */
  readonly revisions: number;
}

/** A block with every mention's marks taken off (as a names-with-blocks revision stored it before W4h). */
export function withoutMentionMarks(c: BlockContent): BlockContent {
  return mapRuns(c, (run) =>
    run.map((i): Inline => {
      if (i.type !== 'mention' || !i.marks) return i;
      const { marks: _marks, ...rest } = i;
      return rest;
    }),
  );
}

/** How many mentions carry marks. */
function markedMentions(c: BlockContent): number {
  let n = 0;
  mapRuns(c, (run) => {
    for (const i of run) if (i.type === 'mention' && i.marks?.length) n++;
    return run;
  });
  return n;
}

/** The repairs for one wiki: what each names-with-blocks revision took off, where it can be put back exactly. */
export function mentionMarksRepair(svc: WikiService, wikiId: number): MarksRepair {
  const db = svc.db;
  const revs = db
    .prepare<[number], { id: number; uid: string; ops: string; result: string | null }>(
      `SELECT r.id, r.uid, r.ops, r.result FROM revisions r
        WHERE r.wiki_id = ? AND r.state IN ('applied', 'verified') AND r.reverts IS NULL
          AND instr(r.ops, '"resolve_name"') > 0 AND instr(r.ops, '"blocks"') > 0
        ORDER BY r.id`,
    )
    .all(wikiId);
  const reverted = new Set(
    db
      .prepare<[number, number], { id: number }>(
        `SELECT reverts AS id FROM revisions WHERE wiki_id = ? AND reverts IS NOT NULL AND state IN ('applied', 'verified')
         UNION SELECT t.target_id FROM revert_targets t JOIN revisions r ON r.id = t.revision_id
          WHERE r.wiki_id = ? AND r.state IN ('applied', 'verified')`,
      )
      .all(wikiId, wikiId)
      .map((r) => r.id),
  );
  const blockChanges = db.prepare<[number], { item_id: number; before: string | null; after: string }>(
    "SELECT item_id, before, after FROM changes WHERE revision_id = ? AND item_kind = 'block' ORDER BY id",
  );
  /** Per block: the content the last revision examined left (canonical), and the same with the marks put back. */
  const state = new Map<number, { left: string; repaired: BlockContent; revisions: string[] }>();
  /** By block and revision: a loss that cannot be put back exactly. */
  const notExact = new Map<string, string>();
  let examined = 0;
  for (const r of revs) {
    if (reverted.has(r.id)) continue;
    const ops = (JSON.parse(r.ops) as NameOp[]).filter(
      (o) => o.op === 'resolve_name' && o.entity !== undefined && o.blocks?.length && o.name,
    );
    if (!ops.length) continue;
    examined++;
    const refs = r.result ? ((JSON.parse(r.result) as { refs?: Record<string, string> }).refs ?? {}) : {};
    const local = (x: string) => (x.startsWith('$') ? (refs[x] ?? x) : x);
    // Each block's state before this revision's first change of it and after its last.
    const changed = new Map<number, { before: BlockState | null; after: BlockState }>();
    for (const c of blockChanges.all(r.id)) {
      const had = changed.get(c.item_id);
      const after = JSON.parse(c.after) as BlockState;
      changed.set(c.item_id, {
        before: had ? had.before : c.before ? (JSON.parse(c.before) as BlockState) : null,
        after,
      });
    }
    for (const [blockId, ch] of changed) {
      if (!ch.before || ch.after.deleted) continue;
      const uid = svc.store.block(blockId).uid;
      const names = ops.filter((o) => o.blocks!.some((b) => local(b) === uid));
      if (!names.length) continue;
      let prior = state.get(blockId);
      const beforeCanon = canonical(normalContent(ch.before.content));
      if (prior && prior.left !== beforeCanon) {
        // Changed between an earlier names revision and this one: that one's loss cannot be put back exactly.
        notExact.set(
          `${blockId}:${prior.revisions.join()}`,
          `${uid} (${prior.revisions.join(', ')}): changed since`,
        );
        state.delete(blockId);
        prior = undefined;
      }
      const start = prior ? prior.repaired : ch.before.content;
      let relinked = start;
      for (const o of names)
        relinked = linkNames(relinked, new Map([[o.name!, { entity: local(o.entity!) }]]));
      relinked = normalContent(relinked);
      const afterCanon = canonical(normalContent(ch.after.content));
      const lost = markedMentions(relinked) > markedMentions(ch.after.content);
      if (canonical(withoutMentionMarks(relinked)) !== canonical(withoutMentionMarks(ch.after.content))) {
        // The revision changed more than its links here: what it took off cannot be read exactly.
        if (lost)
          notExact.set(
            `${blockId}:${r.uid}`,
            `${uid} (${r.uid}): the revision changed more than its links there`,
          );
        if (prior)
          notExact.set(
            `${blockId}:${prior.revisions.join()}`,
            `${uid} (${prior.revisions.join(', ')}): changed since`,
          );
        state.delete(blockId);
        continue;
      }
      if (!lost && !prior) continue;
      state.set(blockId, {
        left: afterCanon,
        repaired: relinked,
        revisions: [...(prior?.revisions ?? []), r.uid],
      });
    }
  }
  const repairs: MarksRepair['repairs'] = [];
  for (const [blockId, s] of state) {
    const b = svc.store.block(blockId);
    const now = svc.store.blockState(b);
    if (b.deleted) continue;
    if (canonical(normalContent(now.content)) !== s.left) {
      notExact.set(`${blockId}:${s.revisions.join()}`, `${b.uid} (${s.revisions.join(', ')}): changed since`);
      continue;
    }
    // Only what the link took off: marks the stored mentions already carry stay as they are.
    const restored = markedMentions(s.repaired) - markedMentions(now.content);
    if (restored <= 0) continue;
    repairs.push({ block: b.uid, content: s.repaired, mentions: restored, revisions: s.revisions });
  }
  return { repairs, notExact: [...notExact.values()], revisions: examined };
}
