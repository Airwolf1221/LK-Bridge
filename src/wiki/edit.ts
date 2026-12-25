/**
 * W3a (ADR 0113; design 5B, 5D): the edit planner. Annotated Markdown an agent sends back (one block, a run of blocks,
 * a section, or a whole document) becomes block operations:
 *
 * - a block whose anchor is kept is edited (only when what it says changed);
 * - a block without an anchor is inserted where it stands;
 * - in a section (or whole-document) edit, a block of the section whose anchor is missing is deleted; a block or run
 *   edit never deletes;
 * - anchors in a new order are moves: the longest run already in order stays, the rest are moved after the block
 *   before them.
 *
 * Mentions `[[Entity|words]]` resolve by uid, address or any name the entity has ever held: when a name names no
 * entity, or more than one, the edit is refused naming the candidates (never a guess). A fact reference
 * `{{f_…|value}}` keeps its fact; the value written is ignored (it is regenerated from the fact).
 */
import { randomBytes } from 'node:crypto';
import { anchoredContent, quoteDepth, sameContent, segmentLeaves, segments } from './annotated.js';
import { mapReferences, mapTimeline, type BlockContent, type Frame } from './content.js';
import { blockMarkdown, type MarkdownContext } from './markdown.js';
import { readAnchor, type Attrs, type Leaf, type LevelOpener } from './mdparse.js';
import { WikiError, type BlockState } from './store.js';

export interface DocBlock {
  readonly uid: string;
  readonly content: BlockContent;
}

export interface EditRequest {
  /** The document (d_…) edited. */
  readonly document: string;
  /** Its blocks as they stand, in order. */
  readonly blocks: readonly DocBlock[];
  readonly markdown: string;
  /**
   * A section edit: the heading (b_…) whose section the Markdown replaces whole, or the document's own uid for the
   * whole document. Blocks of it whose anchors are missing are deleted.
   */
  readonly section?: string | undefined;
  /** The block the Markdown replaces when it carries no anchor (a one-block edit written without one). */
  readonly block?: string | undefined;
  /** Where blocks go when nothing in the Markdown says (no anchors): after or before this block. */
  readonly after?: string | undefined;
  readonly before?: string | undefined;
  /** The entity a mention's target names; throws a WikiError naming the candidates when it is not exactly one. */
  readonly resolve: (target: string) => string;
  /** For reading anchors written without attributes the way the writer would have written them. */
  readonly ctx: MarkdownContext;
  /**
   * W4d.1 (ADR 0128, item 4; BR-004, BR-014): the local refs the revision already uses (its draft's, and those planned
   * before in the same call). New blocks get `$n…` refs none of them has, and each is added to it, so several edits in
   * one revision never collide.
   */
  readonly taken?: Set<string>;
  /**
   * WRITE-1 (ADR 0164): an agent's text, compared with what its author read. Each passage is taken as it stood at its
   * anchor's mark: one sent as it was read is left as it is now; one changed is applied only if nobody has changed it
   * since; both changed refuses the whole edit (`CONFLICT`). A section edit deletes a left-out passage only if the read
   * showed it and it has not changed since. Text without a mark is accepted only where nothing it touches changed in
   * the last 24 hours. Absent (the service's own callers): the text is compared with the document as it stands.
   */
  readonly read?: ReadCompare;
}

/** WRITE-1: the history an agent's edit is compared with (the service's {@link ReadHistory}, for one document). */
export interface ReadCompare {
  /** A block as it stood at a mark: `unchanged` (as now), null (it did not exist), undefined (no such block). */
  at(uid: string, mark: number): BlockState | null | 'unchanged' | undefined;
  /** A block's place now. */
  position(uid: string): string;
  /** What changed a block in the last 24 hours. */
  recent(uid: string): { added: boolean; changed: boolean };
  /** The mark a one-block edit's block carried (`block: b_…@48213`), for Markdown written without its anchor. */
  readonly blockMark?: number | undefined;
}

/** WRITE-1: why a passage refuses an agent's edit. */
export type ConflictWhy = 'changed' | 'deleted' | 'unread' | 'unmarked' | 'left-out' | 'left-out-unmarked';

export interface EditConflict {
  readonly kind: 'block';
  readonly uid: string;
  readonly why: ConflictWhy;
  /** The mark the passage was read at (absent: none). */
  readonly mark?: number;
}

export type PlannedOp =
  | { op: 'edit_block'; block: string; content: BlockContent; allowTypeChange?: boolean }
  | { op: 'delete_block'; block: string }
  | { op: 'move_block'; block: string; after?: string | null; before?: string | null }
  | {
      op: 'insert_block';
      ref: string;
      document: string;
      after?: string | null;
      before?: string | null;
      content: BlockContent;
    };

export interface EditPlan {
  readonly ops: PlannedOp[];
  readonly edited: string[];
  readonly inserted: number;
  readonly deleted: string[];
  readonly moved: string[];
  readonly unchanged: number;
}

/** A heading's section: it and the blocks after it up to the next heading of the same or a higher level. */
export function sectionRange(blocks: readonly DocBlock[], heading: string): DocBlock[] {
  const i = blocks.findIndex((b) => b.uid === heading);
  if (i < 0) throw new WikiError('NOT_FOUND', `Block ${heading} is not in that document.`);
  const head = blocks[i]!.content;
  if (head.type !== 'heading')
    throw new WikiError('INVALID', `Block ${heading} is not a heading: it has no section.`);
  let end = i + 1;
  while (end < blocks.length) {
    const c = blocks[end]!.content;
    if (c.type === 'heading' && c.level <= head.level) break;
    end++;
  }
  return blocks.slice(i, end);
}

const ROWS_RE = /^rows (\d+)[–-](\d+) of (\d+)$/;
const PART_RE = /\b(?:continued from|continues at) character\b/;

interface Item {
  /** The stored block it edits; null: a new block. */
  readonly uid: string | null;
  readonly content: BlockContent;
}

const freshKey = () => `k_${randomBytes(6).toString('hex')}`;

function frameOf(op: LevelOpener): Frame {
  switch (op.kind) {
    case 'callout':
      return { kind: 'callout', key: freshKey(), tone: op.tone };
    case 'expand':
      return { kind: 'expand', key: freshKey(), title: op.title };
    case 'secret':
      return { kind: 'secret', key: freshKey() };
    case 'quote':
      return { kind: 'quote', key: freshKey() };
  }
}

/** The attributes the writer gives a stored block (so an anchor written bare reads as it was written). */
function writtenAttrs(b: DocBlock, ctx: MarkdownContext): Attrs | null {
  const md = blockMarkdown(b, ctx).markdown;
  for (const line of md.split('\n')) {
    const a = readAnchor(line);
    if (a && a.uid === b.uid) return a.attrs;
  }
  return null;
}

const framesOf = (attrs: Attrs | null): readonly Frame[] | undefined =>
  attrs?.frames ?? (attrs?.shape ? (JSON.parse(attrs.shape) as { frames?: Frame[] }).frames : undefined);

/**
 * The containers of a block without an anchor. An explicit `<!-- new {"frames":…} -->` says; otherwise each quote
 * level written continues the container of the block before at that depth (a level with an opener, `> [!NOTE]`,
 * `> **▸ Title**`, `> **Secret**`, starts a new one), and a layout column continues only when the blocks on both
 * sides are in it. A paragraph one plain level deeper than its containers is a quote block.
 */
function newFrames(
  leaf: Leaf,
  prev: readonly Frame[],
  next: readonly Frame[],
): { frames: Frame[]; depth: number } {
  const frames: Frame[] = [];
  const quoted = prev.filter((f) => f.kind !== 'column');
  let q = 0;
  let inheriting = true;
  const levels = leaf.levels;
  for (let i = 0; i < levels.length; i++) {
    const lv = levels[i]!;
    const last = i === levels.length - 1;
    if (inheriting && lv.kind === 'quote' && q < quoted.length) {
      frames.push(quoted[q++]!);
      continue;
    }
    inheriting = false;
    // A plain level left over: the paragraph's own quote (when it is the last one), else a quote container.
    if (lv.kind === 'quote' && last && leaf.content.type === 'paragraph') break;
    frames.push(frameOf(lv));
  }
  // Layout columns of the block before, kept when the block after shares them.
  const out: Frame[] = [];
  for (const f of prev) {
    if (f.kind === 'column') {
      if (next.some((g) => g.key === f.key)) out.push(f);
      continue;
    }
    break;
  }
  const all = [...out, ...frames];
  return { frames: all, depth: quoteDepth(all) };
}

/** Plans the operations an annotated Markdown edit makes. Throws a WikiError (INVALID) on anything it cannot read. */
export function planEdit(req: EditRequest): EditPlan {
  const byUid = new Map(req.blocks.map((b, i) => [b.uid, { b, i }]));
  const problems: string[] = [];
  const segs = segments(req.markdown);

  // 1. Each anchored segment: the stored block it edits and any blocks written after it; leaves before any anchor.
  const raw: {
    uid: string | null;
    leaf: Leaf | null;
    attrs: Attrs | null;
    rows?: [number, number, number];
    mark?: number;
  }[] = [];
  const seen = new Set<string>();
  const conflicts: EditConflict[] = [];
  // WRITE-1 (ADR 0164): each marked passage as it was read (one deleted or moved away since is absent from byUid).
  const readAt = new Map<string, { content: BlockContent; position: string }>();
  const readOf = (uid: string, mark: number): boolean => {
    const s = req.read!.at(uid, mark);
    if (s === 'unchanged') {
      const now = byUid.get(uid);
      if (!now) return false;
      readAt.set(uid, { content: now.b.content, position: req.read!.position(uid) });
      return true;
    }
    if (s === null) {
      conflicts.push({ kind: 'block', uid, why: 'unread', mark });
      return true;
    }
    if (s === undefined || s.deleted || s.document !== req.document) return false;
    readAt.set(uid, { content: s.content, position: s.position });
    return true;
  };
  for (const seg of segs) {
    const leaves = segmentLeaves(seg);
    if (seg.anchor === null) {
      for (const l of leaves) raw.push({ uid: null, leaf: l, attrs: l.attrs });
      continue;
    }
    const uid = seg.anchor.uid!;
    const note = seg.anchor.note;
    const mark = req.read ? seg.anchor.mark : undefined;
    const known = mark !== undefined && !seen.has(uid) ? readOf(uid, mark) : byUid.has(uid);
    if (!known) {
      problems.push(
        `${uid} is not a block of ${req.document}: an anchor is kept only on the block it names.`,
      );
      continue;
    }
    if (conflicts.some((c) => c.uid === uid)) {
      seen.add(uid);
      continue;
    }
    if (seen.has(uid)) {
      problems.push(`${uid} is written twice: each anchor once.`);
      continue;
    }
    seen.add(uid);
    if (PART_RE.test(note)) {
      problems.push(
        `${uid} was read in parts by character: a part cannot be edited (send the block whole, or split it into smaller blocks first).`,
      );
      continue;
    }
    const rows = ROWS_RE.exec(note);
    raw.push({
      uid,
      leaf: leaves[0] ?? null,
      attrs: seg.anchor.attrs,
      ...(rows
        ? { rows: [Number(rows[1]), Number(rows[2]), Number(rows[3])] as [number, number, number] }
        : {}),
      ...(mark !== undefined ? { mark } : {}),
    });
    for (const l of leaves.slice(1)) raw.push({ uid: null, leaf: l, attrs: l.attrs });
  }
  // A one-block edit written without its anchor: the first block written is that block.
  if (req.block !== undefined && seen.size === 0) {
    // WRITE-1: the block's mark, given with its uid (`block: b_…@48213`).
    const mark = req.read?.blockMark;
    if (mark !== undefined ? !readOf(req.block, mark) : !byUid.has(req.block))
      throw new WikiError('NOT_FOUND', `Block ${req.block} is not in ${req.document}.`);
    const first = raw.findIndex((r) => r.uid === null);
    const marked = mark !== undefined ? { mark } : {};
    if (first >= 0) raw[first] = { ...raw[first]!, uid: req.block, attrs: raw[first]!.attrs, ...marked };
    else raw.push({ uid: req.block, leaf: null, attrs: null, ...marked });
    seen.add(req.block);
  }
  if (problems.length) throw new WikiError('INVALID', problems.join(' '), { problems });

  // 2. Each item's content (frames from the anchor, or inherited), mentions resolved.
  const unresolved = new Map<string, string>();
  const resolve = (t: string) => {
    try {
      return req.resolve(t);
    } catch (e) {
      unresolved.set(t, e instanceof Error ? e.message : String(e));
      return t;
    }
  };
  const readDate = (t: string) => {
    if (!req.ctx.readDate) return t;
    try {
      return req.ctx.readDate(t);
    } catch (e) {
      problems.push(`A timeline’s date “${t}”: ${e instanceof Error ? e.message : String(e)}`);
      return t;
    }
  };
  const items: Item[] = [];
  const framesAt: (readonly Frame[])[] = [];
  // The stored frames of each anchored item, for the containers of new blocks next to it.
  // The block an anchored passage is read against: as it was read (WRITE-1, a mark), else as it is now.
  const baseOf = (uid: string): DocBlock => {
    const was = readAt.get(uid);
    return was ? { uid, content: was.content } : byUid.get(uid)!.b;
  };
  for (let n = 0; n < raw.length; n++) {
    const r = raw[n]!;
    if (r.uid === null) {
      framesAt.push([]);
      continue;
    }
    const stored = baseOf(r.uid);
    const attrs = r.attrs ?? (r.rows ? null : writtenAttrs(stored, req.ctx));
    framesAt.push(framesOf(attrs) ?? stored.content.frames ?? []);
  }
  for (let n = 0; n < raw.length; n++) {
    const r = raw[n]!;
    let content: BlockContent;
    if (r.uid !== null) {
      const stored = baseOf(r.uid);
      if (r.rows) content = tableRows(stored, r, req.ctx, problems);
      else {
        const attrs = r.attrs ?? writtenAttrs(stored, req.ctx);
        content = anchoredContent(r.leaf, attrs, quoteDepth(framesOf(attrs) ?? stored.content.frames));
        if (!r.attrs && !framesOf(attrs) && stored.content.frames)
          content = { ...content, frames: stored.content.frames };
      }
    } else {
      const leaf = r.leaf!;
      const explicit = framesOf(leaf.attrs);
      const prevFrames = n > 0 ? (items[n - 1]?.content.frames ?? framesAt[n - 1] ?? []) : [];
      let nextFrames: readonly Frame[] = [];
      for (let k = n + 1; k < raw.length; k++)
        if (raw[k]!.uid !== null) {
          nextFrames = framesAt[k]!;
          break;
        }
      const f = explicit
        ? { frames: [...explicit], depth: quoteDepth(explicit) }
        : newFrames(leaf, prevFrames, nextFrames);
      content = anchoredContent(leaf, { ...(leaf.attrs ?? {}), frames: f.frames }, f.depth);
    }
    // W5b.2 (ADR 0141): a timeline block's lanes name entities as mentions do, and its range is dates in words.
    items.push({
      uid: r.uid,
      content: mapTimeline(
        mapReferences(content, resolve, (x) => x),
        resolve,
        readDate,
      ),
    });
  }
  if (unresolved.size)
    problems.push(
      ...[...unresolved].map(([t, why]) => `[[${t}]]: ${why} Write the entity's uid (e_…) to choose one.`),
    );
  if (problems.length) throw new WikiError('INVALID', problems.join(' '), { problems });

  // 3. Deletes: a section (or the whole document) sent whole loses the blocks whose anchors are missing.
  let range: DocBlock[] | null = null;
  if (req.section !== undefined)
    range = req.section === req.document ? [...req.blocks] : sectionRange(req.blocks, req.section);
  const left = range ? range.filter((b) => !seen.has(b.uid)) : [];
  const deleted = req.read ? leftOut(req.read, req.document, left, raw, conflicts) : left.map((b) => b.uid);

  // WRITE-1: each passage sent, compared with what was read and with what stands now.
  const edits = new Set<string>();
  const dropped = new Set<string>();
  for (let n = 0; n < items.length; n++) {
    const it = items[n]!;
    if (it.uid === null) continue;
    const now = byUid.get(it.uid)?.b.content;
    if (!req.read) {
      if (!sameContent(now!, it.content)) edits.add(it.uid);
      continue;
    }
    if (conflicts.some((c) => c.uid === it.uid)) continue;
    const was = readAt.get(it.uid);
    const mark = raw[n]!.mark;
    if (was) {
      // Sent as read: left as it is now (whatever another change made of it, or its deletion).
      if (sameContent(was.content, it.content) || (now !== undefined && sameContent(now, it.content))) {
        if (now === undefined) dropped.add(it.uid);
      } else if (now !== undefined && sameContent(now, was.content)) edits.add(it.uid);
      else
        conflicts.push({
          kind: 'block',
          uid: it.uid,
          why: now === undefined ? 'deleted' : 'changed',
          ...(mark !== undefined ? { mark } : {}),
        });
    } else if (!sameContent(now!, it.content)) {
      if (req.read.recent(it.uid).changed) conflicts.push({ kind: 'block', uid: it.uid, why: 'unmarked' });
      else edits.add(it.uid);
    }
  }
  if (conflicts.length)
    throw new WikiError(
      'CONFLICT',
      `Another change has touched ${conflicts.map((c) => `block ${c.uid}`).join(', ')} since this text was read; nothing was applied.`,
      { conflicts },
    );
  const kept = items.filter((it) => it.uid === null || !dropped.has(it.uid));

  // 4. Moves: the anchored blocks in the longest run already in document order stay; the rest move. WRITE-1: the
  // order is the one that was read, so another change's moves are kept and only the author's own are made.
  const anchored = kept.filter((it) => it.uid !== null).map((it) => it.uid!);
  const order = req.read ? readOrder(req.read, anchored, readAt) : anchored.map((u) => byUid.get(u)!.i);
  const stay = new Set(longestOrdered(order).map((k) => anchored[k]!));

  // Where the first blocks go when nothing before them in the Markdown places them.
  const gone = new Set(deleted);
  let lead: { after?: string; before?: string } | null = null;
  const firstStay = kept.find((it) => it.uid !== null && stay.has(it.uid));
  if (firstStay) lead = { before: firstStay.uid! };
  else if (req.after !== undefined) lead = { after: req.after };
  else if (req.before !== undefined) lead = { before: req.before };
  else if (range) {
    const start = req.blocks.indexOf(range[0] ?? req.blocks[0]!);
    const before = [...req.blocks.slice(0, Math.max(0, start))].reverse().find((b) => !gone.has(b.uid));
    const after = req.blocks.slice(start + range.length).find((b) => !gone.has(b.uid));
    lead = before ? { after: before.uid } : after ? { before: after.uid } : {};
  } else if (req.blocks.length === 0)
    // W4d.3 (ADR 0130, BR-005): an empty document has one place for its first blocks, its start.
    lead = {};
  else if (kept.some((it) => it.uid === null))
    throw new WikiError(
      'INVALID',
      'Blocks without anchors need a place: keep an anchor next to them, or say after or before which block they go.',
    );

  const ops: PlannedOp[] = deleted.map((b) => ({ op: 'delete_block' as const, block: b }));
  const edited: string[] = [];
  const moved: string[] = [];
  let inserted = 0;
  let unchanged = 0;
  let prevRef: string | null = null;
  let k = 0;
  for (const it of kept) {
    const place = (): { after?: string | null; before?: string | null } =>
      prevRef !== null ? { after: prevRef } : lead && (lead.after || lead.before) ? lead : {};
    if (it.uid === null) {
      let ref = `$n${++k}`;
      while (req.taken?.has(ref)) ref = `$n${++k}`;
      req.taken?.add(ref);
      ops.push({ op: 'insert_block', ref, document: req.document, ...place(), content: it.content });
      inserted++;
      prevRef = ref;
      continue;
    }
    if (!stay.has(it.uid)) {
      ops.push({ op: 'move_block', block: it.uid, ...place() });
      moved.push(it.uid);
    }
    if (edits.has(it.uid)) {
      ops.push({ op: 'edit_block', block: it.uid, content: it.content });
      edited.push(it.uid);
    } else if (stay.has(it.uid)) unchanged++;
    prevRef = it.uid;
  }
  return { ops, edited, inserted, deleted, moved, unchanged };
}

/**
 * WRITE-1 (ADR 0164): the blocks a section edit leaves out that it deletes. With marks, a block is deleted only if the
 * earliest read showed it (it was in the document then) and it has not changed since; one added since is kept, one
 * changed since refuses the edit. Without any mark, one added in the last 24 hours is kept and one changed then refuses.
 */
function leftOut(
  read: ReadCompare,
  document: string,
  left: readonly DocBlock[],
  raw: readonly { mark?: number }[],
  conflicts: EditConflict[],
): string[] {
  const marks = raw.map((r) => r.mark).filter((m): m is number => m !== undefined);
  const first = marks.length ? Math.min(...marks) : undefined;
  const out: string[] = [];
  for (const b of left) {
    if (first === undefined) {
      const r = read.recent(b.uid);
      if (r.added) continue;
      if (r.changed) conflicts.push({ kind: 'block', uid: b.uid, why: 'left-out-unmarked' });
      else out.push(b.uid);
      continue;
    }
    const was = read.at(b.uid, first);
    if (was === 'unchanged') out.push(b.uid);
    else if (was === null || was === undefined || was.deleted || was.document !== document) continue;
    else if (sameContent(was.content, b.content)) out.push(b.uid);
    else conflicts.push({ kind: 'block', uid: b.uid, why: 'left-out', mark: first });
  }
  return out;
}

/** WRITE-1: each anchored block's rank in the order the author read (a marked block's place then, else now). */
function readOrder(
  read: ReadCompare,
  anchored: readonly string[],
  readAt: ReadonlyMap<string, { position: string }>,
): number[] {
  const pos = anchored.map((u) => readAt.get(u)?.position ?? read.position(u));
  const sorted = [...new Set(pos)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rank = new Map(sorted.map((p, i) => [p, i]));
  return pos.map((p) => rank.get(p)!);
}

/** A table edited by a range of its rows (served as `rows A–B of T` under its head): the rows put back in place. */
function tableRows(
  stored: DocBlock,
  r: { uid: string | null; leaf: Leaf | null; attrs: Attrs | null; rows?: [number, number, number] },
  ctx: MarkdownContext,
  problems: string[],
): BlockContent {
  const c = stored.content;
  const [a, b, total] = r.rows!;
  if (c.type !== 'table') {
    problems.push(`${stored.uid} is not a table: its anchor says rows.`);
    return c;
  }
  const head = c.headerRow ? 1 : 0;
  const body = c.rows.length - head;
  if (total !== body || a < 1 || b < a - 1 || b > body) {
    problems.push(
      `${stored.uid} has ${body} rows now, not ${total}: read the rows again (the table changed since they were read).`,
    );
    return c;
  }
  const subset = { ...c, rows: [...c.rows.slice(0, head), ...c.rows.slice(head + a - 1, head + b)] };
  const attrs = r.attrs ?? writtenAttrs({ uid: stored.uid, content: subset }, ctx);
  const parsed = anchoredContent(r.leaf, attrs, quoteDepth(framesOf(attrs) ?? c.frames));
  if (parsed.type !== 'table') {
    problems.push(`${stored.uid}: rows ${a}–${b} must be written as a table.`);
    return c;
  }
  const newHead = head ? parsed.rows.slice(0, 1) : [];
  const newBody = parsed.rows.slice(head);
  return {
    ...c,
    rows: [
      ...(head ? newHead : []),
      ...c.rows.slice(head, head + a - 1),
      ...newBody,
      ...c.rows.slice(head + b),
    ],
  };
}

/** Indexes (into `xs`) of a longest strictly increasing subsequence. */
export function longestOrdered(xs: readonly number[]): number[] {
  const tails: number[] = [];
  const prev: number[] = new Array<number>(xs.length).fill(-1);
  for (let i = 0; i < xs.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[tails[mid]!]! < xs[i]!) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const out: number[] = [];
  for (let i = tails.length ? tails[tails.length - 1]! : -1; i >= 0; i = prev[i]!) out.push(i);
  return out.reverse();
}
