/**
 * C1.1 (ADR 0099): one text block's inline content as an editable line of Markdown, and back. The dashboard's "Edit and
 * apply" holds a block this way:
 *
 * - marks and links as Markdown (`**bold**`, `[text](url)`), written by the converter's own renderer (checked against
 *   its parser);
 * - a mention readably, as `[[label]]` (or `[label](lk://resources/<id>)` where a label cannot stand in `[[…]]`); on the
 *   way back a `[[label]]` the block already held is the same mention again, exactly as it was;
 * - an inline node Markdown cannot show (an inline icon, a run carrying a field Markdown has no syntax for) as a token
 *   `⟦keep N⟧`: it can be moved, never dropped (the way back refuses a line that lost one).
 */
import { mentionLabel, normalizeRuns, isObj, type Obj } from './model.js';
import { parseInlineText } from './parse.js';
import { inlineLine } from './render.js';
import type { MentionResolution, ResolveMention } from './types.js';

export const KEEP_TOKEN_RE = /⟦keep (\d+)⟧/gu;
const MENTION_LINK_RE =
  /\[((?:[^\]\\]|\\.)*)\]\(lk:\/\/resources\/([A-Za-z0-9_-]+)(?:\/docs\/([A-Za-z0-9_-]+))?\)/gu;
/** Private-use characters stand for the kept nodes while the line is parsed. */
const PUA = 0xe000;

/** Whether a run can be written in Markdown as it is (text, a mention, a line break). */
function expressible(r: unknown): boolean {
  return !('reason' in normalizeRuns([r]));
}

export interface EditableInline {
  /** The line of Markdown. */
  readonly markdown: string;
  /** The nodes the `⟦keep N⟧` tokens stand for (N from 1), and what each is, readably. */
  readonly kept: readonly { readonly token: string; readonly what: string; readonly node: Obj }[];
}

function keptWhat(r: Obj): string {
  if (typeof r.text === 'string')
    return `text with formatting Markdown cannot show (“${r.text.slice(0, 60)}”)`;
  const k = Object.keys(r)[0] ?? 'node';
  return `an inline ${k} the bridge cannot write`;
}

/** A block's runs as one editable line of Markdown (see the module's note). */
export function editableInline(runs: readonly unknown[]): EditableInline {
  const kept: { token: string; what: string; node: Obj }[] = [];
  const pieces: string[] = [];
  let seg: unknown[] = [];
  const flush = (first: boolean) => {
    if (seg.length === 0) return;
    const n = normalizeRuns(seg);
    const line = 'runs' in n ? inlineLine(n.runs, { lineStart: first }) : null;
    pieces.push(line ?? seg.map((r) => (isObj(r) && typeof r.text === 'string' ? r.text : '')).join(''));
    seg = [];
  };
  for (const r of runs) {
    if (!isObj(r)) continue;
    if (expressible(r)) {
      seg.push(r);
      continue;
    }
    flush(pieces.length === 0);
    const token = `⟦keep ${kept.length + 1}⟧`;
    kept.push({ token, what: keptWhat(r), node: r });
    pieces.push(token);
  }
  flush(pieces.length === 0);
  // Edges protected inside the line (next to a token) are ordinary spaces there.
  const unprotect = (x: string, i: number) => {
    let y = x;
    if (i > 0) y = y.replace(/^&#(?:32|9);/u, ' ');
    if (i < pieces.length - 1) y = y.replace(/&#(?:32|9);$/u, ' ');
    return y;
  };
  const markdown = pieces
    .map(unprotect)
    .join('')
    .replace(MENTION_LINK_RE, (all, label: string) =>
      label !== '' && !/[\\|\]]/u.test(label) && !label.includes('[[') ? `[[${label}]]` : all,
    );
  return { markdown, kept };
}

/**
 * An edited line back into runs. `original` is the block's runs as they were (its mentions answer `[[label]]` first,
 * and its kept nodes are put back where their tokens stand); `resolve` answers any other `[[name]]`.
 */
export function runsFromEditable(
  markdown: string,
  original: readonly unknown[],
  resolve?: ResolveMention,
): { runs: Obj[] } | { why: string } {
  const before = editableInline(original);
  const seen = new Set<number>();
  let bad: string | null = null;
  const line = markdown.replace(/\r?\n/gu, ' ').replace(KEEP_TOKEN_RE, (_all, n: string) => {
    const i = Number(n) - 1;
    if (!before.kept[i] || seen.has(i))
      bad = `⟦keep ${n}⟧ is not one of this block's kept pieces, or it is there twice`;
    seen.add(i);
    return String.fromCharCode(PUA + i);
  });
  if (bad) return { why: bad };
  const missing = before.kept.filter((_k, i) => !seen.has(i));
  if (missing.length > 0)
    return {
      why: `${missing.map((k) => `${k.token} (${k.what})`).join(', ')} is missing: it is never dropped. Put it back where it belongs.`,
    };
  const mentions = original
    .filter((r): r is Obj => isObj(r) && isObj(r.mention))
    .map((r) => r.mention as Obj);
  const byLabel = new Map<string, Obj>();
  for (const m of mentions) {
    const l = mentionLabel(m);
    if (l !== '' && !byLabel.has(l)) byLabel.set(l, m);
  }
  const resolver: ResolveMention = (name): MentionResolution => {
    const m = byLabel.get(name);
    if (m && typeof m.resourceId === 'string')
      return {
        status: 'resolved',
        resourceId: m.resourceId,
        ...(typeof m.documentId === 'string' ? { documentId: m.documentId } : {}),
      };
    return resolve ? resolve(name) : { status: 'not_found' };
  };
  const parsed = parseInlineText(line, resolver);
  if (parsed.runs === null) return { why: parsed.why };
  const out: Obj[] = [];
  for (const r of parsed.runs) {
    if (isObj(r.mention)) {
      const m = r.mention;
      // `[[label]]` for a mention the block held: that mention again, exactly as it was.
      const same = mentions.find(
        (x) =>
          x.resourceId === m.resourceId &&
          (m.text === undefined || m.text === mentionLabel(x)) &&
          (m.documentId === undefined || m.documentId === x.documentId),
      );
      out.push(same ? { mention: same } : r);
      continue;
    }
    if (typeof r.text !== 'string' || !/[-]/u.test(r.text)) {
      out.push(r);
      continue;
    }
    const { text, ...marks } = r;
    let buf = '';
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      if (code >= PUA && code < PUA + before.kept.length) {
        if (buf !== '') out.push({ text: buf, ...marks });
        buf = '';
        out.push(before.kept[code - PUA]!.node);
      } else buf += ch;
    }
    if (buf !== '') out.push({ text: buf, ...marks });
  }
  return { runs: out };
}
