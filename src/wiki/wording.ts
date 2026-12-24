/**
 * W3a (ADR 0113; design 5D): what a revision changes, said in words, and whether it is housekeeping.
 *
 * - The diff in words: a fact as a sentence (“Mehrana al-Azraq’s title: Sultana → Queen, from 900 KCY”), prose as
 *   word-level changes (`[-spring-]{+summer+}`), with long unchanged stretches cut.
 * - Housekeeping is decided by the store from what a revision changed, never claimed by its author: it may change only
 *   formatting (marks, heading levels, block kinds), whitespace, link targets and spelling. Any change to a mention,
 *   a fact reference, a number, a date or a name (a capitalised word), any fact, entity or document, and any block
 *   added, deleted, moved or put in another container, is not housekeeping.
 */
import type { RecurringSpec } from './recurring.js';
import { runsOf, withoutAnchorText, type BlockContent, type Inline } from './content.js';
import {
  canonical,
  type BlockState,
  type DocumentState,
  type EntityState,
  type FactState,
  type FactValue,
  type ItemKind,
  type ItemState,
} from './store.js';
import type { DateSpec } from './dates.js';

// ------------------------------------------------------------------------------------------------- words

/** A token of a block's words: a word, a punctuation mark, or a reference (mention or fact) whole. */
export interface Word {
  readonly t: 'w' | 'p' | 'r';
  readonly s: string;
}

const WORD_RE = /[\p{L}\p{N}]+(?:['’\-.][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu;

function runWords(run: readonly Inline[], out: Word[]) {
  let text = '';
  const flush = () => {
    for (const m of text.matchAll(WORD_RE)) out.push({ t: /^[\p{L}\p{N}]/u.test(m[0]) ? 'w' : 'p', s: m[0] });
    text = '';
  };
  for (const i of run) {
    if (i.type === 'text') text += i.text;
    else if (i.type === 'break') text += ' ';
    else {
      flush();
      out.push({
        t: 'r',
        s:
          i.type === 'mention'
            ? `[[${i.entity}|${i.words}${i.follow === undefined ? '' : `|${i.follow}`}]]`
            : `{{${i.fact}}}`,
      });
    }
  }
  flush();
}

/** A block's words in reading order (runs separated), marks, links and whitespace left out. */
export function wordsOf(c: BlockContent): Word[] {
  const out: Word[] = [];
  if (c.type === 'code') runWords([{ type: 'text', text: c.text }], out);
  else if (c.type === 'image')
    runWords([{ type: 'text', text: [c.alt ?? '', c.title ?? ''].join(' ') }], out);
  else
    for (const run of runsOf(c)) {
      runWords(run, out);
      out.push({ t: 'p', s: '¶' });
    }
  return out;
}

/** Pairs of equal items (indexes into a and b) in a longest common subsequence. */
export function lcsPairs<T>(
  a: readonly T[],
  b: readonly T[],
  eq: (x: T, y: T) => boolean,
): [number, number][] {
  // Common prefix and suffix first: most edits are small.
  let p = 0;
  while (p < a.length && p < b.length && eq(a[p]!, b[p]!)) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && eq(a[a.length - 1 - s]!, b[b.length - 1 - s]!)) s++;
  const A = a.slice(p, a.length - s);
  const B = b.slice(p, b.length - s);
  const pairs: [number, number][] = [];
  for (let i = 0; i < p; i++) pairs.push([i, i]);
  if (A.length && B.length) {
    if (A.length * B.length > 4_000_000) {
      // Too large to align exactly: no pairs in the middle (everything there reads as changed).
    } else {
      const n = A.length;
      const m = B.length;
      const dp = new Uint32Array((n + 1) * (m + 1));
      for (let i = n - 1; i >= 0; i--)
        for (let j = m - 1; j >= 0; j--)
          dp[i * (m + 1) + j] = eq(A[i]!, B[j]!)
            ? dp[(i + 1) * (m + 1) + j + 1]! + 1
            : Math.max(dp[(i + 1) * (m + 1) + j]!, dp[i * (m + 1) + j + 1]!);
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (eq(A[i]!, B[j]!)) {
          pairs.push([p + i, p + j]);
          i++;
          j++;
        } else if (dp[(i + 1) * (m + 1) + j]! >= dp[i * (m + 1) + j + 1]!) i++;
        else j++;
      }
    }
  }
  for (let k = s; k > 0; k--) pairs.push([a.length - k, b.length - k]);
  return pairs;
}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length]!;
}

/** A word whose spelling may be corrected as housekeeping: lower-case letters only (not a name, number or date). */
const correctable = (w: Word) => w.t === 'w' && /^[\p{Ll}'’\-.]+$/u.test(w.s);

/** Whether `b` differs from `a` only as housekeeping allows (formatting, whitespace, link targets, spelling). */
export function isHousekeepingEdit(a0: BlockContent, b0: BlockContent): boolean {
  // W4g.2 (FB-051): anchor text is never words, so taking it out is housekeeping.
  const a = withoutAnchorText(a0);
  const b = withoutAnchorText(b0);
  if (canonical(a.frames ?? null) !== canonical(b.frames ?? null)) return false;
  if (a.type === 'image' || b.type === 'image') {
    if (a.type !== 'image' || b.type !== 'image') return false;
    const bare = (c: Extract<BlockContent, { type: 'image' }>) => canonical({ ...c, alt: null, title: null });
    if (bare(a) !== bare(b)) return false;
  }
  const wa = wordsOf(a);
  const wb = wordsOf(b);
  const pairs = lcsPairs(wa, wb, (x, y) => x.t === y.t && x.s === y.s);
  // Each gap between matched words: punctuation may come and go; words may only be respelt one for one.
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [wa.length, wb.length] as [number, number]]) {
    const ga = wa.slice(i, pi).filter((w) => w.t !== 'p');
    const gb = wb.slice(j, pj).filter((w) => w.t !== 'p');
    if (ga.length !== gb.length) return false;
    for (let k = 0; k < ga.length; k++) {
      const x = ga[k]!;
      const y = gb[k]!;
      if (!correctable(x) || !correctable(y)) return false;
      const d = editDistance(x.s, y.s);
      if (d > 2 || d > Math.max(1, Math.floor(Math.max(x.s.length, y.s.length) / 3))) return false;
    }
    i = pi + 1;
    j = pj + 1;
  }
  return true;
}

/** Whether a revision's changes are housekeeping only (the store's decision; see the module comment). */
export function isHousekeeping(
  changes: readonly { kind: ItemKind; before: ItemState | null; after: ItemState }[],
): boolean {
  if (changes.length === 0) return false;
  for (const c of changes) {
    if (c.kind !== 'block' || c.before === null) return false;
    const a = c.before as BlockState;
    const b = c.after as BlockState;
    if (a.deleted || b.deleted || a.document !== b.document || a.position !== b.position) return false;
    if (!isHousekeepingEdit(a.content, b.content)) return false;
  }
  return true;
}

// ------------------------------------------------------------------------------------------------- the diff in words

/** Prose as word-level changes: `[-removed-]{+added+}`, unchanged stretches longer than `context` words cut. */
export function wordDiff(a: string, b: string, context = 8): string {
  const tok = (s: string) => s.match(/\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [];
  const ta = tok(a);
  const tb = tok(b);
  const pairs = lcsPairs(ta, tb, (x, y) => x === y);
  const parts: { k: '=' | '-' | '+'; s: string }[] = [];
  const push = (k: '=' | '-' | '+', s: string) => {
    if (s === '') return;
    const last = parts[parts.length - 1];
    if (last && last.k === k) parts[parts.length - 1] = { k, s: last.s + s };
    else parts.push({ k, s });
  };
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [ta.length, tb.length] as [number, number]]) {
    push('-', ta.slice(i, pi).join(''));
    push('+', tb.slice(j, pj).join(''));
    if (pi < ta.length) push('=', ta[pi]!);
    i = pi + 1;
    j = pj + 1;
  }
  return parts
    .map((p, n) => {
      if (p.k === '-') return `[-${p.s}-]`;
      if (p.k === '+') return `{+${p.s}+}`;
      const words = p.s.split(/(\s+)/);
      const keep = context * 2;
      if (words.length <= keep * 2 + 1) return p.s;
      const head = n === 0 ? '' : words.slice(0, keep).join('');
      const tail = n === parts.length - 1 ? '' : words.slice(-keep).join('');
      return `${head}…${tail}`;
    })
    .join('');
}

export interface Sayer {
  entityName(uid: string): string;
  date(d: DateSpec): string;
  /** W4g.2 (ADR 0138): a recurring date in words. */
  recurring?(r: RecurringSpec): string;
  documentName(uid: string): string;
  descriptionOwner(ref: string): string | undefined;
  blockText(c: BlockContent): string;
  /** W4f (ADR 0135): a fact's words (a name's text), for the order of names. */
  factText?(uid: string): string;
}

/** W4f (ADR 0135, FB-028): a fact's role in words: a name's place in the order (“after Naeri”), else the role. */
export function roleWords(role: string | null, say: Sayer): string {
  if (!role) return '';
  if (role.startsWith('after:')) {
    const uid = role.slice('after:'.length);
    return ` (in order, after “${say.factText ? say.factText(uid) : uid}”; no date)`;
  }
  return ` (${role})`;
}

const clip = (s: string, n = 240) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function valueWords(v: FactValue, say: Sayer): string {
  switch (v.kind) {
    case 'text':
      return v.text;
    case 'entity':
      return say.entityName(v.entity);
    case 'date':
      return say.date(v.date);
    case 'number':
      return String(v.number);
    case 'enum':
      return v.value;
    case 'recurring':
      return say.recurring?.(v.recurring) ?? `every ${v.recurring.every}`;
  }
}

/** DASH-6: a fact's status in words, the same everywhere a fact is said (nothing for an established fact). */
export function statusWords(status: FactState['status']): string {
  return status === 'deduction'
    ? ' (a deduction)'
    : status === 'unresolved'
      ? ' (explicitly unresolved)'
      : '';
}

/**
 * A fact's value in words, with everything else that makes it this fact: the kind of name, the side, the dates and the
 * status (“Battle of the Ford (on the side of the Ward), from 5A 801 (a deduction)”). Review's sentences (DASH-6) and
 * the diff in words both say a fact this way, so the two never disagree about what changed. `quote` puts a text
 * value in quotation marks, as a sentence wants it.
 */
export function factWords(f: FactState, say: Sayer, quote = false): string {
  const when = [f.start ? `from ${say.date(f.start)}` : '', f.end ? `until ${say.date(f.end)}` : '']
    .filter(Boolean)
    .join(' ');
  const side = f.side
    ? ` (on the side of ${'entity' in f.side ? say.entityName(f.side.entity) : f.side.text})`
    : '';
  const value = quote && f.value.kind === 'text' ? `“${f.value.text}”` : valueWords(f.value, say);
  return `${value}${f.nameKind ? ` (${f.nameKind})` : ''}${side}${when ? `, ${when}` : ''}${statusWords(f.status)}`;
}

/** W3a: one version of a record in words (an overlap question's two sides on the Wiki review page). */
export function stateWords(kind: ItemKind, s: ItemState | null, say: Sayer): string {
  if (s === null || (s as { deleted?: boolean }).deleted) return '(not there)';
  switch (kind) {
    case 'fact': {
      const f = s as FactState;
      return `${say.entityName(f.subject)}’s ${f.property.replace(/_/g, ' ')}${roleWords(f.role, say)}: ${factWords(f, say)}`;
    }
    case 'block':
      return say.blockText((s as BlockState).content);
    case 'document':
      return `the document “${(s as { name: string }).name}”`;
    case 'entity':
      return `the ${(s as EntityState).type} ${(s as EntityState).displayName}`;
  }
}

/** One change in words. */
export function describeChange(
  c: { kind: ItemKind; uid: string; before: ItemState | null; after: ItemState },
  say: Sayer,
  /** W3b.2: entities whose documents or facts the same revision moved away (a merge or a fold-in, not a delete). */
  absorbed?: ReadonlySet<string>,
  createdDescriptions?: ReadonlySet<string>,
): string {
  switch (c.kind) {
    case 'fact': {
      const a = c.before as FactState | null;
      const b = c.after as FactState;
      const ordered =
        b.property === 'name' &&
        (a?.role ?? null) !== (b.role ?? null) &&
        (b.role ?? a?.role ?? '').startsWith('after:');
      const who = `${say.entityName(b.subject)}’s ${b.property.replace(/_/g, ' ')}${ordered ? '' : roleWords(b.role, say)}`;
      if (!a) return `${who}: ${factWords(b, say)} (new fact ${c.uid})`;
      if (b.deleted && !a.deleted) return `${who}: ${factWords(a, say)} retracted (${c.uid})`;
      const was = factWords(a, say);
      const now = factWords(b, say);
      // W3b.2: a merge makes the merged entity's name an alias of the one that remains.
      const isAlias = (f: FactState) =>
        f.property === 'alias' || (f.property === 'name' && f.role === 'alias');
      if (isAlias(b) && (!isAlias(a) || a.subject !== b.subject))
        return `${say.entityName(b.subject)}: adds alias “${valueWords(b.value, say)}” (${c.uid})`;
      if (a.subject !== b.subject)
        return `${who}: ${now}, moved from ${say.entityName(a.subject)} (${c.uid})`;
      if (a.property !== b.property) return `${who}: ${now}, was ${a.property.replace(/_/g, ' ')} (${c.uid})`;
      // W4f (ADR 0135, FB-028): a name put in order says so (its dates untouched).
      if (ordered && was === now)
        return b.role?.startsWith('after:')
          ? `${who}: ${now}: put in order, after “${say.factText ? say.factText(b.role.slice('after:'.length)) : b.role}” (${c.uid})`
          : `${who}: ${now}: ${a.role?.startsWith('after:') ? 'no longer in order' : `role ${b.role ?? 'none'}`} (${c.uid})`;
      if (was === now && a.role !== b.role)
        return `${who}: ${now} (role: ${a.role ?? 'none'} → ${b.role ?? 'none'}; ${c.uid})`;
      return was === now
        ? `${who}: ${now} (sources or notes changed; ${c.uid})`
        : `${who}: ${was} → ${now} (${c.uid})`;
    }
    case 'entity': {
      const a = c.before as EntityState | null;
      const b = c.after as EntityState;
      if (!a) return `creates ${b.type} “${b.displayName}” (${c.uid})`;
      if (b.deleted && !a.deleted && b.redirect)
        return absorbed?.has(c.uid)
          ? `“${a.displayName}” goes into ${say.entityName(b.redirect)}: its uid and addresses will redirect to ${say.entityName(b.redirect)} (${c.uid})`
          : `deletes ${b.type} “${a.displayName}”; its uid redirects to ${say.entityName(b.redirect)} (${c.uid})`;
      if (b.deleted && !a.deleted) return `deletes ${b.type} “${a.displayName}” (${c.uid})`;
      if (a.deleted && !b.deleted)
        return `restores ${b.type} “${b.displayName}”${a.redirect ? `, removing its redirect to ${say.entityName(a.redirect)}` : ''} (${c.uid})`;
      if (a.displayName !== b.displayName)
        return `“${a.displayName}” is now called “${b.displayName}” (${c.uid})`;
      if (a.type !== b.type) return `“${b.displayName}” is now a ${b.type}, not a ${a.type} (${c.uid})`;
      if (a.dayOrder?.rank !== b.dayOrder?.rank)
        return b.dayOrder
          ? `puts “${b.displayName}” at position ${b.dayOrder.rank} in its day by hand`
          : `removes the hand order for “${b.displayName}”`;
      return `“${b.displayName}” changes (${c.uid})`;
    }
    case 'document': {
      const a = c.before as DocumentState | null;
      const b = c.after as DocumentState;
      const owner = b.entity ? ` of ${say.entityName(b.entity)}` : '';
      if (b.kind === 'description' && b.entity && (!a || a.entity === b.entity)) {
        const action = !a ? 'writes' : b.deleted && !a.deleted ? 'deletes' : 'changes';
        return `${action} the description${owner} (${c.uid})`;
      }
      if (!a) return `creates document “${b.name}”${owner} (${c.uid})`;
      if (b.deleted && !a.deleted) return `deletes document “${a.name}”${owner} (${c.uid})`;
      // W4a (ADR 0119, L5): a rename is said wherever it happens, also when the same revision moves the document.
      if (a.entity !== b.entity)
        return `moves document “${a.name}” from ${a.entity ? say.entityName(a.entity) : 'the wiki'} to ${b.entity ? say.entityName(b.entity) : 'the wiki'}${a.name !== b.name ? ` and renames it “${b.name}”` : ''} (${c.uid})`;
      // FB-035: a scope (the lines saying what the document covers) is said with its old and new words.
      const scoped = (xs: readonly string[] | undefined) =>
        xs?.length ? xs.map((x) => `“${clip(x, 120)}”`).join(', ') : '(none)';
      const scope =
        canonical(a.scope ?? []) !== canonical(b.scope ?? [])
          ? `its scope from ${scoped(a.scope)} to ${scoped(b.scope)}`
          : null;
      if (a.name !== b.name)
        return `renames document “${a.name}”${owner} to “${b.name}”${scope ? `, changing ${scope}` : ''} (${c.uid})`;
      if (scope) return `changes document “${b.name}”${owner}: ${scope} (${c.uid})`;
      return `document “${b.name}”${owner} changes (${c.uid})`;
    }
    case 'block': {
      const a = c.before as BlockState | null;
      const b = c.after as BlockState;
      const owner = say.descriptionOwner(b.document);
      const where = owner ? `in the description of ${owner}` : `in “${say.documentName(b.document)}”`;
      const change = owner ? `changes the description of ${owner}` : null;
      if (!a && owner && !createdDescriptions?.has(b.document))
        return `${change} by adding ${b.content.type} “${clip(say.blockText(b.content))}” (${c.uid})`;
      if (!a) return `adds ${b.content.type} ${where}: “${clip(say.blockText(b.content))}” (${c.uid})`;
      if (b.deleted && !a.deleted && owner)
        return `${change} by removing ${a.content.type} “${clip(say.blockText(a.content))}” (${c.uid})`;
      if (b.deleted && !a.deleted)
        return `deletes ${a.content.type} ${where}: “${clip(say.blockText(a.content))}” (${c.uid})`;
      const out: string[] = [];
      if (a.document !== b.document)
        out.push(`moves ${c.uid} from “${say.documentName(a.document)}” ${where}`);
      else if (a.position !== b.position)
        out.push(change ? `${change} by moving ${c.uid}` : `moves ${c.uid} ${where}`);
      if (canonical(a.content) !== canonical(b.content)) {
        const ta = say.blockText(a.content);
        const tb = say.blockText(b.content);
        const mentions = mentionChanges(a.content, b.content, c.uid, where, say);
        if (ta === tb) {
          const detail = mentions || `formatting of ${c.uid} ${where}`;
          out.push(change ? `${change} (${detail})` : detail);
        } else {
          out.push(`${change ?? where} (${c.uid}): ${clip(wordDiff(ta, tb), 600)}`);
          if (mentions) out.push(mentions);
        }
      }
      return out.join('; ') || `${c.uid} ${where} changes`;
    }
  }
}

/** A block's mentions in reading order. */
function mentionsIn(c: BlockContent): { entity: string; words: string }[] {
  const out: { entity: string; words: string }[] = [];
  if (c.type === 'code' || c.type === 'image') return out;
  for (const run of runsOf(c))
    for (const i of run) if (i.type === 'mention') out.push({ entity: i.entity, words: i.words });
  return out;
}

/**
 * Compare mentions independently of the rendered prose, which can change in the same edit.
 * W4h (ADR 0147, FB-070): every mention change is named, together: names linked, mentions re-pointed (to which
 * entities) and mentions removed, so a block that gains a link and has another re-pointed lists both.
 */
function mentionChanges(a: BlockContent, b: BlockContent, uid: string, where: string, say: Sayer): string {
  const left = [...mentionsIn(a)];
  const added: string[] = [];
  const moved: { entity: string; words: string }[] = [];
  for (const m of mentionsIn(b)) {
    // The same words, the same entity first; else the same words (re-pointed); else a new link.
    let k = left.findIndex((x) => x.words === m.words && x.entity === m.entity);
    if (k < 0) k = left.findIndex((x) => x.words === m.words);
    if (k < 0) {
      added.push(m.words);
      continue;
    }
    if (left[k]!.entity !== m.entity) moved.push(m);
    left.splice(k, 1);
  }
  const parts: string[] = [];
  if (added.length)
    parts.push(
      `links ${added.length} name${added.length === 1 ? '' : 's'} ${where} (${uid}): ${added.map((w) => `“${w}”`).join(', ')}`,
    );
  if (moved.length) {
    const to = [...new Set(moved.map((m) => say.entityName(m.entity)))];
    parts.push(
      `re-points ${moved.length} mention${moved.length === 1 ? '' : 's'} ${where} (${uid}) to ${to.join(', ')}`,
    );
  }
  if (left.length)
    parts.push(
      `unlinks ${left.length} mention${left.length === 1 ? '' : 's'} ${where} (${uid}): ${left.map((m) => `“${m.words}”`).join(', ')}`,
    );
  return parts.join('; ');
}

export interface RecordChange {
  readonly kind: ItemKind;
  readonly uid: string;
  readonly before: ItemState | null;
  readonly after: ItemState;
}

/** A revision's changes, one per record: its state before the first change and after the last. */
export function collapseChanges(changes: readonly RecordChange[]): RecordChange[] {
  const by = new Map<string, RecordChange>();
  for (const c of changes) {
    const k = `${c.kind}:${c.uid}`;
    const had = by.get(k);
    by.set(k, had ? { ...had, after: c.after } : c);
  }
  return [...by.values()];
}

/** A revision's changes in words, one line per record; the first name of an entity it creates goes without saying. */
export function describeChanges(changes: readonly RecordChange[], say: Sayer): string[] {
  const created = new Set(changes.filter((c) => c.kind === 'entity' && c.before === null).map((c) => c.uid));
  // A merge or fold-in moves the entity's documents or facts away; a delete with a redirect has none to move.
  const absorbed = new Set<string>();
  const createdDescriptions = new Set<string>();
  for (const c of changes) {
    if (c.kind === 'document' && !c.before && (c.after as DocumentState).kind === 'description')
      createdDescriptions.add(c.uid);
    if (c.before === null) continue;
    if (c.kind === 'document') {
      const b = c.before as DocumentState;
      const a = c.after as DocumentState;
      if (b.entity && a.entity !== b.entity && !a.deleted) absorbed.add(b.entity);
    } else if (c.kind === 'fact') {
      const b = c.before as FactState;
      const a = c.after as FactState;
      if (a.subject !== b.subject && !a.deleted) absorbed.add(b.subject);
    }
  }
  return changes
    .filter(
      (c) =>
        !(
          c.kind === 'fact' &&
          c.before === null &&
          (c.after as FactState).property === 'name' &&
          created.has((c.after as FactState).subject)
        ),
    )
    .map((c) => describeChange(c, say, absorbed, createdDescriptions));
}
