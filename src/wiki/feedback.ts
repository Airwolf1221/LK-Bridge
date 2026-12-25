/**
 * W4d.4 (ADR 0131): the feedback log. Agents (and the nightly sweep) report what the bridge's tools did wrong or made
 * hard; the owner reads, triages and exports it on the dashboard's Feedback page. One log per wiki, in the wiki's file
 * (migration 0019), so it is backed up with the wiki; it is **never canon**: no revision makes or changes an entry, no
 * check reads one, nothing here writes the repository, and an entry changes nothing in the wiki. A disagreement in canon
 * is a question for the owner (wiki_ask); a gap in what is known is an unresolved point; neither belongs here.
 *
 * - **Search first**: a report is compared with the open entries (by its words and the items it shares with them); when
 *   any is similar, nothing is filed and the similar ones are returned, so the agent adds a note to one or files again
 *   naming those it judged different (`differentFrom`).
 * - **Statuses**: observed, reproduced, fixed, retested, not a defect, won't fix. An agent may set reproduced or retested,
 *   with a note that is the evidence; fixed (with the version), not a defect and won't fix are the owner's.
 * - **Stamped by the server**: the author's connection, the tools version, the build and the time.
 * - **No secrets**: the reproduction's arguments go through the dashboard's redaction (credential-named keys replaced),
 *   the bridge's own credential values are replaced wherever they appear, and text shaped like a credential is refused.
 */
import { redactDeep, REDACTED } from '../admin/redact.js';
import { RevisionScope } from './scope.js';
import { wikiChanged } from './events.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';

export const FEEDBACK_KINDS = [
  'defect',
  'data loss',
  'ergonomics',
  'documentation',
  'schema request',
] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_SEVERITIES = ['wrong or lost canon', 'blocks work', 'friction'] as const;
export type FeedbackSeverity = (typeof FEEDBACK_SEVERITIES)[number];
export const FEEDBACK_STATUSES = [
  'observed',
  'reproduced',
  'fixed',
  'retested',
  'not a defect',
  'won’t fix',
  'duplicate',
] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
/** Stored with a plain apostrophe (the SQL check's); shown with a typographic one. */
const STORED_STATUS: Record<FeedbackStatus, string> = {
  observed: 'observed',
  reproduced: 'reproduced',
  fixed: 'fixed',
  retested: 'retested',
  'not a defect': 'not a defect',
  'won’t fix': "won't fix",
  duplicate: 'duplicate',
};
export const shownStatus = (s: string): FeedbackStatus =>
  s === "won't fix" ? 'won’t fix' : (s as FeedbackStatus);
/** What an agent may set, each with the statuses it may follow. */
export const AGENT_STATUSES: Readonly<Partial<Record<FeedbackStatus, readonly FeedbackStatus[]>>> = {
  // Reproduced from a smaller case; or a fix that did not hold (TOOL-10, brief #343: also one that broke again after a
  // retest, with a note saying what was seen).
  reproduced: ['observed', 'fixed', 'retested'],
  // A fix confirmed by retesting.
  retested: ['fixed'],
};
/**
 * W4f (ADR 0135, the owner's decision of 15 December 2026): the owner's statuses. An agent sets one only on the owner's
 * instruction in the conversation, giving the owner's own words (`ownerWords`); every such change is recorded and the
 * owner can undo it on the Feedback page.
 */
export const OWNER_STATUSES: readonly FeedbackStatus[] = ['fixed', 'not a defect', 'won’t fix', 'duplicate'];
/** The owner's words that ask for a change: kept with it, at most this long. */
export const OWNER_WORDS_MAX = 1000;
/** Entries still needing something: the owner's attention (observed, reproduced) or a retest (fixed). */
export const OPEN_STATUSES: readonly FeedbackStatus[] = ['observed', 'reproduced', 'fixed'];
export const CANON_EFFECTS = ['none', 'prevented', 'changed'] as const;
export const CONFIDENCES = ['certain', 'likely', 'unsure'] as const;

/** The size limits (also the tool's): enough for a careful report, never a transcript. */
export const FEEDBACK_LIMITS = {
  title: 200,
  text: 4000,
  argsBytes: 8 * 1024,
  items: 30,
  notes: 200,
  tool: 80,
} as const;

export interface FeedbackReport {
  /** What was done: the tool and the smallest arguments (or the steps) that show it. */
  readonly did: { readonly tool: string; readonly args?: unknown; readonly steps?: string };
  readonly happened: string;
  readonly expected: string;
  /** Its effect on canon: none, prevented (a write that should have gone through did not), or changed (with the revisions). */
  readonly canon: { readonly effect: (typeof CANON_EFFECTS)[number]; readonly revisions?: readonly string[] };
  readonly workaround?: string;
  readonly confidence: (typeof CONFIDENCES)[number];
}

/** Who and with what: stamped by the server, never taken from the report. */
export interface FeedbackStamp {
  readonly author: string;
  readonly toolsHash?: string | null;
  readonly build?: string | null;
}

export interface FeedbackItem {
  readonly uid: string;
  readonly kind: ItemKind;
  /** Its words: an entity's name, a passage's first words, a finding's text… */
  readonly label: string;
  /** Where it opens: the reader (an entity, a document, a block, a fact's entity, a point's tab), else the dashboard. */
  readonly href: string;
  /** False once the item has been deleted or retracted (the entry still names it). */
  readonly exists: boolean;
}

export interface FeedbackNote {
  readonly text: string;
  readonly statusFrom?: FeedbackStatus;
  readonly statusTo?: FeedbackStatus;
  readonly author: string;
  readonly toolsHash: string | null;
  readonly build: string | null;
  readonly at: number;
}

export interface FeedbackSummary {
  readonly entry: string;
  readonly title: string;
  readonly kind: FeedbackKind;
  readonly severity: FeedbackSeverity;
  readonly status: FeedbackStatus;
  readonly tool: string | null;
  readonly author: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly notes: number;
  readonly items: readonly string[];
  readonly fixedIn?: string;
  /** W4f: for a duplicate, the entry it duplicates. */
  readonly duplicateOf?: string;
  /** W4f: the revision that settled it (a schema request answered by a type change). */
  readonly settledBy?: string;
}

export interface FeedbackEntry extends Omit<FeedbackSummary, 'items' | 'notes'> {
  readonly report: FeedbackReport;
  readonly items: readonly FeedbackItem[];
  readonly notes: readonly FeedbackNote[];
  /** W4f: changes made on the owner's instruction (and undos), oldest first. */
  readonly changes: readonly FeedbackChange[];
  readonly toolsHash: string | null;
  readonly build: string | null;
}

export interface SimilarEntry {
  readonly entry: string;
  readonly title: string;
  readonly status: FeedbackStatus;
  readonly tool: string | null;
  /** The items it shares with the report. */
  readonly sharedItems: readonly string[];
  /** How much of the two reports' words they share (0–1). */
  readonly words: number;
}

interface Row {
  readonly id: number;
  readonly number: number;
  readonly title: string;
  readonly kind: string;
  readonly severity: string;
  readonly status: string;
  readonly tool: string | null;
  readonly report: string;
  readonly fixed_in: string | null;
  readonly author: string;
  readonly tools_hash: string | null;
  readonly build: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly duplicate_of: number | null;
  readonly settled_by: string | null;
}

/** W4f: what an entry's change touched, before and after (only the fields it changed). */
export interface FeedbackValues {
  readonly status?: FeedbackStatus;
  readonly fixedIn?: string | null;
  readonly duplicateOf?: string | null;
  readonly title?: string;
  readonly kind?: FeedbackKind;
  readonly severity?: FeedbackSeverity;
  readonly items?: readonly string[];
}

/** W4f: a status change or edit made on the owner's instruction, or the owner's undo of one. */
export interface FeedbackChange {
  readonly id: number;
  readonly kind: 'status' | 'edit' | 'undo';
  readonly author: string;
  /** The owner's words asking for it (none on the owner's own undo). */
  readonly ownerWords: string | null;
  readonly before: FeedbackValues;
  readonly after: FeedbackValues;
  readonly at: number;
  /** For an undo: the change it undid. */
  readonly undoes?: number;
  /** The undo that undid this change. */
  readonly undoneBy?: number;
}

type ItemKind = 'revision' | 'entity' | 'document' | 'block' | 'fact' | 'finding' | 'question' | 'point';
const ITEM_PREFIX: Readonly<Record<string, ItemKind>> = {
  r: 'revision',
  e: 'entity',
  d: 'document',
  b: 'block',
  f: 'fact',
  fi: 'finding',
  q: 'question',
  u: 'point',
};

/** A value (or a list of item uids, in any order) as comparable text. */
const canonicalList = (v: unknown): string =>
  JSON.stringify(Array.isArray(v) ? [...(v as string[])].sort() : (v ?? null));

/** FB-001, FB-012, FB-1234. */
export const entryName = (n: number): string => `FB-${String(n).padStart(3, '0')}`;
const numberOf = (entry: string): number => {
  const m = /^FB-(\d{1,6})$/i.exec(entry.trim());
  if (!m) throw new WikiError('INVALID', `“${entry}” is not an entry: entries are named FB-001, FB-002 …`);
  return Number(m[1]);
};

// Copied diagnostics may contain a signed link even outside the structured file argument.
export function redactSignedLinks(text: string): string {
  const signed = /[?&](?:amp;)?(?:sig|signature|token|access_token|x-(?:amz|goog)-signature|se)=/i;
  return text
    .replace(/https?:\/\/[^\s"'<>\\]+/gi, (url) => (signed.test(url) ? REDACTED : url))
    .replace(
      /([?&](?:amp;)?(?:sig|signature|token|access_token|x-(?:amz|goog)-signature)=)[^&\s"'<>\\]+/gi,
      `$1${REDACTED}`,
    );
}

function safeFeedback<T>(value: T): T {
  return redactDeep(value, {
    cleanString: redactSignedLinks,
    maxString: Number.MAX_SAFE_INTEGER,
    maxItems: Number.MAX_SAFE_INTEGER,
    maxKeys: Number.MAX_SAFE_INTEGER,
    maxDepth: 32,
  }) as T;
}

/**
 * Text shaped like a credential. A report never needs one: the smallest reproduction names the tool and its arguments,
 * and a key is never one of them.
 */
const CREDENTIAL_SHAPES: readonly RegExp[] = [
  /\bbearer\s+[\w.~+/-]{16,}=*/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bya29\.[\w.-]{10,}/,
  /\bGOCSPX-[\w-]{10,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret)\s*[:=]\s*["']?[^\s"']{8,}/i,
];

const STOP = new Set(
  'a an and are as at be been but by can could did do does for from had has have how i if in into is it its may not of on or so than that the their then there these this to too was we were what when where which while who why will with would you your after before also only same one two'.split(
    ' ',
  ),
);
const wordsOf = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .split(/[^a-z0-9_]+/)
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
const overlap = (a: Set<string>, b: Set<string>): number => {
  if (a.size === 0 || b.size === 0) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / (a.size + b.size - n);
};
/** Words shared enough to be the same issue: about a quarter of the two reports' words, or less with the same tool. */
const SIMILAR_WORDS = 0.25;
const SIMILAR_WORDS_SAME_TOOL = 0.15;
const SIMILAR_SHOWN = 5;

export interface FeedbackOptions {
  /** The bridge's own credential values (from its environment): replaced wherever they appear in a report. */
  readonly secrets?: () => readonly string[];
}

export class Feedback {
  constructor(
    readonly svc: WikiService,
    readonly wiki: string,
    private readonly o: FeedbackOptions = {},
  ) {}

  private get db() {
    return this.svc.db;
  }

  private get w() {
    return this.svc.wiki(this.wiki);
  }

  // -------------------------------------------------------------------------------------------- what goes in

  /** Text as stored: the bridge's credential values replaced; a credential's shape refused; within its limit. */
  private clean(text: string, field: string, max: number = FEEDBACK_LIMITS.text): string {
    let s = field === 'did.args' ? text.trim() : redactSignedLinks(text.trim());
    if (!s) throw new WikiError('INVALID', `${field} is empty.`);
    if (s.length > max)
      throw new WikiError('INVALID', `${field} is at most ${max} characters (${s.length}).`);
    for (const v of [...(this.o.secrets?.() ?? [])].sort((a, b) => b.length - a.length))
      if (v.length >= 8) s = s.split(v).join(REDACTED);
    if (CREDENTIAL_SHAPES.some((re) => re.test(s)))
      throw new WikiError(
        'INVALID',
        `${field} holds something shaped like a credential (a key, a token or a password). Leave it out: a report never needs one. Nothing was filed.`,
      );
    return s;
  }

  /** The reproduction's arguments: credential-named keys replaced (the dashboard's redaction), then as text. */
  private cleanArgs(args: unknown): unknown {
    if (args === undefined) return undefined;
    // Nothing is cut here: a reproduction too long is refused below, never shortened without saying.
    const redacted = redactDeep(args, {
      cleanString: redactSignedLinks,
      maxString: Number.MAX_SAFE_INTEGER,
      maxItems: Number.MAX_SAFE_INTEGER,
      maxKeys: Number.MAX_SAFE_INTEGER,
      maxDepth: 24,
    });
    const text = this.clean(JSON.stringify(redacted), 'did.args', Number.MAX_SAFE_INTEGER);
    if (Buffer.byteLength(text) > FEEDBACK_LIMITS.argsBytes)
      throw new WikiError(
        'INVALID',
        `did.args is ${Buffer.byteLength(text)} bytes; at most ${FEEDBACK_LIMITS.argsBytes}. Give the smallest arguments that show it (a long text cut to the part that matters). Nothing was filed.`,
      );
    return JSON.parse(text) as unknown;
  }

  private cleanReport(r: FeedbackReport): FeedbackReport {
    const tool = redactSignedLinks(r.did.tool.trim());
    if (!tool || tool.length > FEEDBACK_LIMITS.tool)
      throw new WikiError(
        'INVALID',
        `did.tool is the tool’s name, at most ${FEEDBACK_LIMITS.tool} characters.`,
      );
    if (!CANON_EFFECTS.includes(r.canon.effect))
      throw new WikiError('INVALID', `canon.effect is one of ${CANON_EFFECTS.join(', ')}.`);
    if (!CONFIDENCES.includes(r.confidence))
      throw new WikiError('INVALID', `confidence is one of ${CONFIDENCES.join(', ')}.`);
    const revisions = r.canon.revisions ?? [];
    if (r.canon.effect === 'changed' && revisions.length === 0)
      throw new WikiError(
        'INVALID',
        'canon.effect changed needs the revisions that changed it (canon.revisions), so the owner can check or revert them.',
      );
    for (const rev of revisions) this.item(rev, 'canon.revisions', 'revision');
    const args = this.cleanArgs(r.did.args);
    return {
      did: {
        tool,
        ...(args !== undefined ? { args } : {}),
        ...(r.did.steps ? { steps: this.clean(r.did.steps, 'did.steps') } : {}),
      },
      happened: this.clean(r.happened, 'happened'),
      expected: this.clean(r.expected, 'expected'),
      canon: { effect: r.canon.effect, ...(revisions.length ? { revisions: [...new Set(revisions)] } : {}) },
      ...(r.workaround ? { workaround: this.clean(r.workaround, 'workaround') } : {}),
      confidence: r.confidence,
    };
  }

  /** An item of this wiki, by uid: refused when there is no such item here. */
  private item(uid: string, field = 'items', only?: ItemKind): FeedbackItem {
    const u = uid.trim();
    const kind = ITEM_PREFIX[u.split('_')[0] ?? ''];
    if (!kind || !/^[a-z]{1,2}_[0-9a-z]{6,24}$/.test(u) || (only && kind !== only))
      throw new WikiError(
        'INVALID',
        only
          ? `${field}: “${u}” is not a revision (r_…).`
          : `${field}: “${u}” is not an item the log links to: a revision (r_…), entity (e_…), document (d_…), block (b_…), fact (f_…), finding (fi_…), question (q_…) or point (u_…).`,
      );
    const found = this.resolve(u, kind);
    if (!found) throw new WikiError('NOT_FOUND', `${field}: there is no ${kind} ${u} in this wiki.`);
    return found;
  }

  /** An item's words and address, deleted items included (undefined: no such item in this wiki). */
  private resolve(uid: string, kind: ItemKind): FeedbackItem | undefined {
    const wid = this.w.id;
    const one = <T>(sql: string): T | undefined => this.db.prepare<[string, number], T>(sql).get(uid, wid);
    const cut = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
    switch (kind) {
      case 'entity': {
        const e = one<{ display_name: string; deleted: number }>(
          'SELECT display_name, deleted FROM entities WHERE uid = ? AND wiki_id = ?',
        );
        return e && { uid, kind, label: e.display_name, href: `/w/${uid}`, exists: !e.deleted };
      }
      case 'document': {
        const d = one<{ name: string; entity: string; deleted: number }>(
          'SELECT d.name, e.display_name AS entity, d.deleted FROM documents d JOIN entities e ON e.id = d.entity_id WHERE d.uid = ? AND d.wiki_id = ?',
        );
        return d && { uid, kind, label: `${d.entity}: ${d.name}`, href: `/w/doc/${uid}`, exists: !d.deleted };
      }
      case 'block': {
        const b = one<{ text: string; doc: string; name: string; deleted: number }>(
          'SELECT b.text, d.uid AS doc, d.name, b.deleted FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.uid = ? AND d.wiki_id = ?',
        );
        return (
          b && {
            uid,
            kind,
            label: `${b.name}: “${cut(b.text, 60)}”`,
            href: `/w/doc/${b.doc}#${uid}`,
            exists: !b.deleted,
          }
        );
      }
      case 'fact': {
        const f = one<{ property: string; entity: string; name: string; deleted: number }>(
          'SELECT f.property, e.uid AS entity, e.display_name AS name, f.deleted FROM facts f JOIN entities e ON e.id = f.subject_id WHERE f.uid = ? AND f.wiki_id = ?',
        );
        return (
          f && {
            uid,
            kind,
            label: `${f.name}: ${f.property}`,
            href: `/w/${f.entity}`,
            exists: !f.deleted,
          }
        );
      }
      case 'finding': {
        const f = one<{ text: string; entity: string | null; state: string }>(
          'SELECT f.text, e.uid AS entity, f.state FROM findings f LEFT JOIN entities e ON e.id = f.entity_id WHERE f.uid = ? AND f.wiki_id = ?',
        );
        return (
          f && {
            uid,
            kind,
            label: cut(f.text),
            href: f.entity ? `/w/${f.entity}` : `/review`,
            exists: f.state === 'open',
          }
        );
      }
      case 'question': {
        const x = one<{ text: string }>('SELECT text FROM questions WHERE uid = ? AND wiki_id = ?');
        return x && { uid, kind, label: cut(x.text), href: `/wiki-questions`, exists: true };
      }
      case 'point': {
        const p = one<{ text: string; entity: string; state: string }>(
          'SELECT p.text, e.uid AS entity, p.state FROM points p JOIN entities e ON e.id = p.entity_id WHERE p.uid = ? AND p.wiki_id = ?',
        );
        return (
          p && {
            uid,
            kind,
            label: cut(p.text),
            href: `/w/${p.entity}/questions`,
            exists: p.state !== 'withdrawn',
          }
        );
      }
      case 'revision': {
        const r = one<{ summary: string; state: string }>(
          'SELECT summary, state FROM revisions WHERE uid = ? AND wiki_id = ?',
        );
        return (
          r && {
            uid,
            kind,
            label: r.summary ? cut(r.summary) : `revision ${uid}`,
            href: `/review`,
            exists: r.state !== 'abandoned',
          }
        );
      }
    }
  }

  private items(uids: readonly string[] | undefined): FeedbackItem[] {
    const list = [...new Set((uids ?? []).map((u) => u.trim()))];
    if (list.length > FEEDBACK_LIMITS.items)
      throw new WikiError('INVALID', `items: at most ${FEEDBACK_LIMITS.items} (${list.length}).`);
    return list.map((u) => this.item(u));
  }

  // -------------------------------------------------------------------------------------------- reading

  private row(entry: string): Row {
    const r = this.db
      .prepare<[number, number], Row>('SELECT * FROM feedback WHERE wiki_id = ? AND number = ?')
      .get(this.w.id, numberOf(entry));
    if (!r)
      throw new WikiError('NOT_FOUND', `There is no entry ${entry.trim().toUpperCase()} in this wiki’s log.`);
    return r;
  }

  private changed(entry: string) {
    const scope = new RevisionScope(this.svc.store);
    scope.add('feedback', entry);
    scope.tryRead(() => {
      for (const uid of this.itemUids(this.row(entry).id)) {
        if (uid.startsWith('e_')) scope.add('entities', uid);
        if (uid.startsWith('f_'))
          scope.add('entities', this.svc.store.uidOf('entity', this.svc.store.fact(uid).subject_id));
        if (uid.startsWith('b_') || uid.startsWith('d_')) {
          const owner = this.svc.store.document(
            uid.startsWith('b_') ? this.svc.store.block(uid).document_id : uid,
          ).entity_id;
          if (owner !== null) scope.add('entities', this.svc.store.uidOf('entity', owner));
        }
      }
    });
    wikiChanged({ wiki: this.wiki, change: 'feedback', scope: scope.result });
  }

  private itemUids(id: number): string[] {
    return this.db
      .prepare<[number], { uid: string }>('SELECT uid FROM feedback_items WHERE feedback_id = ? ORDER BY uid')
      .all(id)
      .map((x) => x.uid);
  }

  private summary(r: Row): FeedbackSummary {
    const notes = this.db
      .prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM feedback_notes WHERE feedback_id = ?')
      .get(r.id)!.n;
    return {
      entry: entryName(r.number),
      title: redactSignedLinks(r.title),
      kind: r.kind as FeedbackKind,
      severity: r.severity as FeedbackSeverity,
      status: shownStatus(r.status),
      tool: r.tool === null ? null : redactSignedLinks(r.tool),
      author: r.author,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      notes,
      items: this.itemUids(r.id),
      ...(r.fixed_in ? { fixedIn: r.fixed_in } : {}),
      // (Absent, not null, on a log read through an older schema's columns: the migration tests do so.)
      ...(r.duplicate_of !== null && r.duplicate_of !== undefined
        ? { duplicateOf: this.nameOfId(r.duplicate_of) }
        : {}),
      ...(r.settled_by ? { settledBy: r.settled_by } : {}),
    };
  }

  private nameOfId(id: number): string {
    return entryName(
      this.db.prepare<[number], { number: number }>('SELECT number FROM feedback WHERE id = ?').get(id)!
        .number,
    );
  }

  /** W4f: the changes made on the owner's instruction, and the owner's undos, oldest first. */
  changes(entry: string): FeedbackChange[] {
    const r = this.row(entry);
    return this.db
      .prepare<
        [number],
        {
          id: number;
          kind: 'status' | 'edit' | 'undo';
          author: string;
          owner_words: string | null;
          before: string;
          after: string;
          undoes: number | null;
          undone_by: number | null;
          created_at: number;
        }
      >('SELECT * FROM feedback_changes WHERE feedback_id = ? ORDER BY id')
      .all(r.id)
      .map((c) => ({
        id: c.id,
        kind: c.kind,
        author: c.author,
        ownerWords: c.owner_words,
        before: JSON.parse(c.before) as FeedbackValues,
        after: JSON.parse(c.after) as FeedbackValues,
        at: c.created_at,
        ...(c.undoes !== null ? { undoes: c.undoes } : {}),
        ...(c.undone_by !== null ? { undoneBy: c.undone_by } : {}),
      }));
  }

  /** The values a change may touch, as the entry holds them now. */
  private values(r: Row): Required<FeedbackValues> {
    return {
      status: shownStatus(r.status),
      fixedIn: r.fixed_in,
      duplicateOf: r.duplicate_of !== null ? this.nameOfId(r.duplicate_of) : null,
      title: redactSignedLinks(r.title),
      kind: r.kind as FeedbackKind,
      severity: r.severity as FeedbackSeverity,
      items: this.itemUids(r.id),
    };
  }

  /** The owner's words, as kept; refused, saying why, when there are none. */
  private ownerWords(words: string | undefined, what: string): string {
    if (!words?.trim())
      throw new WikiError(
        'OWNER_WORDS_REQUIRED',
        `${what} is the owner’s to decide: an agent makes it only when the owner asks for it in this conversation, giving ownerWords (the owner’s own words asking for it). Never on your own judgement, not even after you fixed something yourself. Nothing was changed.`,
      );
    return this.clean(words, 'ownerWords', OWNER_WORDS_MAX);
  }

  /** Writes values to an entry (only those given), in the caller's transaction. */
  private writeValues(r: Row, v: FeedbackValues, now: number): void {
    const set: string[] = [];
    const args: (string | number | null)[] = [];
    const put = (col: string, val: string | number | null) => {
      set.push(`${col} = ?`);
      args.push(val);
    };
    if (v.status !== undefined) put('status', STORED_STATUS[v.status]);
    if (v.fixedIn !== undefined) put('fixed_in', v.fixedIn);
    if (v.duplicateOf !== undefined)
      put('duplicate_of', v.duplicateOf === null ? null : this.row(v.duplicateOf).id);
    if (v.title !== undefined) put('title', v.title);
    if (v.kind !== undefined) put('kind', v.kind);
    if (v.severity !== undefined) put('severity', v.severity);
    put('updated_at', now);
    this.db.prepare(`UPDATE feedback SET ${set.join(', ')} WHERE id = ?`).run(...args, r.id);
    if (v.items !== undefined) {
      this.db.prepare('DELETE FROM feedback_items WHERE feedback_id = ?').run(r.id);
      const link = this.db.prepare('INSERT OR IGNORE INTO feedback_items (feedback_id, uid) VALUES (?, ?)');
      for (const uid of v.items) link.run(r.id, uid);
    }
  }

  private recordChange(
    r: Row,
    kind: 'status' | 'edit' | 'undo',
    author: string,
    words: string | null,
    before: FeedbackValues,
    after: FeedbackValues,
    now: number,
    undoes?: number,
  ): number {
    return Number(
      this.db
        .prepare(
          'INSERT INTO feedback_changes (feedback_id, kind, author, owner_words, before, after, undoes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(r.id, kind, author, words, JSON.stringify(before), JSON.stringify(after), undoes ?? null, now)
        .lastInsertRowid,
    );
  }

  /**
   * W4f (the owner's decision of 15 December 2026): an agent sets one of the owner's statuses (fixed, not a defect,
   * won't fix, duplicate of another entry) on the owner's instruction, with the owner's own words. Recorded with who,
   * when, the words, and the values before and after; the owner can undo it on the Feedback page.
   */
  ownerStatus(
    entry: string,
    o: { status: FeedbackStatus; ownerWords?: string; text?: string; fixedIn?: string; of?: string },
    stamp: FeedbackStamp,
  ): { entry: string; status: FeedbackStatus; change: number } {
    if (!OWNER_STATUSES.includes(o.status))
      throw new WikiError(
        'INVALID',
        `${o.status} is not one of the owner’s statuses (${OWNER_STATUSES.join(', ')}).`,
      );
    const words = this.ownerWords(o.ownerWords, `Setting ${o.status}`);
    const r = this.row(entry);
    const name = entryName(r.number);
    const now = this.svc.store.now();
    const was = this.values(r);
    if (was.status === o.status && o.status !== 'duplicate')
      throw new WikiError('INVALID', `${name} is already ${o.status}.`);
    const fixedIn = o.fixedIn?.trim();
    if (o.status === 'fixed' && !fixedIn)
      throw new WikiError(
        'INVALID',
        'fixed needs the version it was fixed in (fixedIn), so a retest knows what to test.',
      );
    if (fixedIn && fixedIn.length > 80) throw new WikiError('INVALID', 'fixedIn is at most 80 characters.');
    let of: string | null = null;
    if (o.status === 'duplicate') {
      if (!o.of) throw new WikiError('INVALID', 'duplicate needs of: the entry it duplicates (FB-…).');
      of = entryName(this.row(o.of).number);
      if (of === name) throw new WikiError('INVALID', `${name} cannot duplicate itself.`);
    }
    const after: FeedbackValues = {
      status: o.status,
      ...(o.status === 'fixed' ? { fixedIn: fixedIn! } : {}),
      duplicateOf: of,
    };
    const before: FeedbackValues = {
      status: was.status,
      ...(o.status === 'fixed' ? { fixedIn: was.fixedIn } : {}),
      duplicateOf: was.duplicateOf,
    };
    const text = o.text
      ? this.clean(o.text, 'text')
      : `Set ${o.status}${of ? ` of ${of}` : ''} on the owner’s instruction.`;
    let change = 0;
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO feedback_notes (feedback_id, text, status_from, status_to, author, tools_hash, build, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          r.id,
          text,
          STORED_STATUS[was.status],
          STORED_STATUS[o.status],
          stamp.author,
          stamp.toolsHash ?? null,
          stamp.build ?? null,
          now,
        );
      this.writeValues(r, after, now);
      change = this.recordChange(r, 'status', stamp.author, words, before, after, now);
    })();
    this.changed(name);
    return { entry: name, status: o.status, change };
  }

  /**
   * W4f: an entry's title, kind, severity or items changed (items given whole), on the owner's instruction with the
   * owner's own words. Notes stay append-only. Recorded and undoable as a status change is.
   */
  edit(
    entry: string,
    o: {
      title?: string;
      kind?: FeedbackKind;
      severity?: FeedbackSeverity;
      items?: readonly string[];
      ownerWords?: string;
    },
    stamp: FeedbackStamp,
  ): { entry: string; changed: string[]; change: number } {
    const words = this.ownerWords(o.ownerWords, 'Editing an entry');
    const r = this.row(entry);
    const name = entryName(r.number);
    const was = this.values(r);
    const after: { -readonly [K in keyof FeedbackValues]: FeedbackValues[K] } = {};
    if (o.title !== undefined) {
      const t = this.clean(o.title, 'title', FEEDBACK_LIMITS.title);
      if (t !== was.title) after.title = t;
    }
    if (o.kind !== undefined) {
      if (!FEEDBACK_KINDS.includes(o.kind))
        throw new WikiError('INVALID', `kind is one of ${FEEDBACK_KINDS.join(', ')}.`);
      if (o.kind !== was.kind) after.kind = o.kind;
    }
    if (o.severity !== undefined) {
      if (!FEEDBACK_SEVERITIES.includes(o.severity))
        throw new WikiError('INVALID', `severity is one of ${FEEDBACK_SEVERITIES.join(', ')}.`);
      if (o.severity !== was.severity) after.severity = o.severity;
    }
    if (o.items !== undefined) {
      const items = this.items(o.items).map((i) => i.uid);
      if (canonicalList(items) !== canonicalList(was.items)) after.items = items;
    }
    const changed = Object.keys(after);
    if (changed.length === 0)
      throw new WikiError(
        'INVALID',
        `Nothing to change: give title, kind, severity or items different from ${name}’s.`,
      );
    const before = Object.fromEntries(
      changed.map((k) => [k, was[k as keyof FeedbackValues]]),
    ) as FeedbackValues;
    const now = this.svc.store.now();
    let change = 0;
    this.db.transaction(() => {
      this.writeValues(r, after, now);
      change = this.recordChange(r, 'edit', stamp.author, words, before, after, now);
    })();
    this.changed(name);
    return { entry: name, changed, change };
  }

  /**
   * W4f: the owner undoes a change an agent made on their instruction, from the Feedback page: the values before it
   * come back, recorded as an undo. Refused when the entry changed those values again since (undo that first).
   */
  undo(
    entry: string,
    change: number,
    stamp: FeedbackStamp,
  ): { entry: string; undone: number; change: number } {
    const r = this.row(entry);
    const name = entryName(r.number);
    const c = this.changes(entry).find((x) => x.id === change);
    if (!c || c.kind === 'undo') throw new WikiError('NOT_FOUND', `${name} has no change ${change} to undo.`);
    if (c.undoneBy !== undefined) throw new WikiError('INVALID', `That change to ${name} is already undone.`);
    const now = this.values(r);
    const keys = Object.keys(c.after) as (keyof FeedbackValues)[];
    const moved = keys.filter((k) => canonicalList(now[k]) !== canonicalList(c.after[k] ?? null));
    if (moved.length)
      throw new WikiError(
        'CONFLICT',
        `${name}’s ${moved.join(', ')} changed again since: undo the later change first.`,
      );
    const at = this.svc.store.now();
    let id = 0;
    this.db.transaction(() => {
      this.writeValues(r, c.before, at);
      if (c.before.status !== undefined && c.before.status !== c.after.status)
        this.db
          .prepare(
            'INSERT INTO feedback_notes (feedback_id, text, status_from, status_to, author, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(
            r.id,
            `Undid ${c.after.status} set by ${c.author}.`,
            STORED_STATUS[c.after.status!],
            STORED_STATUS[c.before.status],
            stamp.author,
            at,
          );
      id = this.recordChange(r, 'undo', stamp.author, null, c.after, c.before, at, c.id);
      this.db.prepare('UPDATE feedback_changes SET undone_by = ? WHERE id = ?').run(id, c.id);
    })();
    this.changed(name);
    return { entry: name, undone: c.id, change: id };
  }

  /**
   * W4f (ADR 0135): a schema request settled by a type change the owner agreed to: the revision is linked, a note says
   * so, and the entry is fixed in that revision (a retest confirms it).
   */
  settle(
    entry: string,
    revision: string,
    stamp: FeedbackStamp,
    ownerWords: string,
  ): { entry: string; settledBy: string } {
    const r = this.row(entry);
    const name = entryName(r.number);
    if (r.kind !== 'schema request')
      throw new WikiError(
        'INVALID',
        `${name} is a ${r.kind}, not a schema request: only a schema request is settled by a type change.`,
      );
    const was = this.values(r);
    const now = this.svc.store.now();
    this.db.transaction(() => {
      this.db.prepare('UPDATE feedback SET settled_by = ? WHERE id = ?').run(revision, r.id);
      this.db
        .prepare('INSERT OR IGNORE INTO feedback_items (feedback_id, uid) VALUES (?, ?)')
        .run(r.id, revision);
      if (was.status !== 'fixed' && was.status !== 'retested') {
        this.db
          .prepare(
            'INSERT INTO feedback_notes (feedback_id, text, status_from, status_to, author, tools_hash, build, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            r.id,
            `Settled by ${revision}, a type change the owner agreed to.`,
            STORED_STATUS[was.status],
            STORED_STATUS.fixed,
            stamp.author,
            stamp.toolsHash ?? null,
            stamp.build ?? null,
            now,
          );
        const after: FeedbackValues = { status: 'fixed', fixedIn: revision };
        this.writeValues(r, after, now);
        this.recordChange(
          r,
          'status',
          stamp.author,
          ownerWords,
          { status: was.status, fixedIn: was.fixedIn },
          after,
          now,
        );
      }
    })();
    this.changed(name);
    return { entry: name, settledBy: revision };
  }

  /** One entry in full: its report, its items (each with its words and where it opens) and its notes. */
  read(entry: string): FeedbackEntry {
    const r = this.row(entry);
    const { items, notes: _n, ...s } = this.summary(r);
    void _n;
    return {
      ...s,
      report: safeFeedback(JSON.parse(r.report) as FeedbackReport),
      items: items.map(
        (uid) =>
          this.resolve(uid, ITEM_PREFIX[uid.split('_')[0] ?? '']!) ?? {
            uid,
            kind: ITEM_PREFIX[uid.split('_')[0] ?? '']!,
            label: uid,
            href: '',
            exists: false,
          },
      ),
      notes: this.db
        .prepare<
          [number],
          {
            text: string;
            status_from: string | null;
            status_to: string | null;
            author: string;
            tools_hash: string | null;
            build: string | null;
            created_at: number;
          }
        >('SELECT * FROM feedback_notes WHERE feedback_id = ? ORDER BY id')
        .all(r.id)
        .map((n) => ({
          text: redactSignedLinks(n.text),
          ...(n.status_from ? { statusFrom: shownStatus(n.status_from) } : {}),
          ...(n.status_to ? { statusTo: shownStatus(n.status_to) } : {}),
          author: n.author,
          toolsHash: n.tools_hash,
          build: n.build,
          at: n.created_at,
        })),
      toolsHash: r.tools_hash,
      build: r.build,
      changes: this.changes(entry),
    };
  }

  /** The log, newest first, filtered by status (or `open`), kind, tool or a linked item; with the count of each status. */
  list(
    o: {
      status?: FeedbackStatus | 'open' | 'todo';
      kind?: FeedbackKind;
      tool?: string;
      item?: string;
      offset?: number;
      limit?: number;
    } = {},
  ): { total: number; counts: Record<FeedbackStatus, number>; open: number; entries: FeedbackSummary[] } {
    const where = ['f.wiki_id = ?'];
    const args: (string | number)[] = [this.w.id];
    if (o.status === 'todo') where.push("f.status IN ('observed','reproduced')");
    else if (o.status === 'open') {
      where.push(`f.status IN (${OPEN_STATUSES.map(() => '?').join(', ')})`);
      args.push(...OPEN_STATUSES.map((s) => STORED_STATUS[s]));
    } else if (o.status) {
      where.push('f.status = ?');
      args.push(STORED_STATUS[o.status]);
    }
    if (o.kind) {
      where.push('f.kind = ?');
      args.push(o.kind);
    }
    if (o.tool) {
      where.push('f.tool = ?');
      args.push(o.tool.trim());
    }
    if (o.item) {
      where.push('EXISTS (SELECT 1 FROM feedback_items i WHERE i.feedback_id = f.id AND i.uid = ?)');
      args.push(o.item.trim());
    }
    const sql = where.join(' AND ');
    const total = this.db
      .prepare<(string | number)[], { n: number }>(`SELECT COUNT(*) AS n FROM feedback f WHERE ${sql}`)
      .get(...args)!.n;
    const limit = Math.min(Math.max(o.limit ?? 50, 1), 200);
    const rows = this.db
      .prepare<(string | number)[], Row>(
        `SELECT f.* FROM feedback f WHERE ${sql} ORDER BY f.number DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, Math.max(o.offset ?? 0, 0));
    const counts = Object.fromEntries(FEEDBACK_STATUSES.map((s) => [s, 0])) as Record<FeedbackStatus, number>;
    for (const c of this.db
      .prepare<[number], { status: string; n: number }>(
        'SELECT status, COUNT(*) AS n FROM feedback WHERE wiki_id = ? GROUP BY status',
      )
      .all(this.w.id))
      counts[shownStatus(c.status)] = c.n;
    return {
      total,
      counts,
      open: counts.observed + counts.reproduced,
      entries: rows.map((r) => this.summary(r)),
    };
  }

  /** The open entries most like a report: those sharing its items first, then by shared words. */
  similar(o: { title: string; report: FeedbackReport; items?: readonly string[] }): SimilarEntry[] {
    const words = wordsOf(`${o.title} ${o.report.happened} ${o.report.expected}`);
    const items = new Set(o.items ?? []);
    const tool = o.report.did.tool.trim();
    const rows = this.db
      .prepare<(string | number)[], Row>(
        `SELECT * FROM feedback WHERE wiki_id = ? AND status IN (${OPEN_STATUSES.map(() => '?').join(', ')})`,
      )
      .all(this.w.id, ...OPEN_STATUSES.map((s) => STORED_STATUS[s]));
    const out: SimilarEntry[] = [];
    for (const r of rows) {
      const rep = JSON.parse(r.report) as FeedbackReport;
      const shared = this.itemUids(r.id).filter((u) => items.has(u));
      const w = overlap(words, wordsOf(`${r.title} ${rep.happened} ${rep.expected}`));
      const sameTool = r.tool === tool;
      if (shared.length > 0 || w >= SIMILAR_WORDS || (sameTool && w >= SIMILAR_WORDS_SAME_TOOL))
        out.push({
          entry: entryName(r.number),
          title: redactSignedLinks(r.title),
          status: shownStatus(r.status),
          tool: r.tool === null ? null : redactSignedLinks(r.tool),
          sharedItems: shared,
          words: Math.round(w * 100) / 100,
        });
    }
    return out
      .sort((a, b) => b.sharedItems.length - a.sharedItems.length || b.words - a.words)
      .slice(0, SIMILAR_SHOWN);
  }

  // -------------------------------------------------------------------------------------------- writing

  /**
   * Files a report, unless open entries are like it: then nothing is filed and they are returned. File it anyway by
   * naming, in `differentFrom`, each similar entry judged a different issue.
   */
  report(
    o: {
      title: string;
      kind: FeedbackKind;
      severity: FeedbackSeverity;
      report: FeedbackReport;
      items?: readonly string[];
      workstream?: string;
      differentFrom?: readonly string[];
    },
    stamp: FeedbackStamp,
  ):
    | { filed: true; entry: string; status: FeedbackStatus }
    | { filed: false; similar: SimilarEntry[]; next: string } {
    const title = this.clean(o.title, 'title', FEEDBACK_LIMITS.title);
    if (!FEEDBACK_KINDS.includes(o.kind))
      throw new WikiError('INVALID', `kind is one of ${FEEDBACK_KINDS.join(', ')}.`);
    if (!FEEDBACK_SEVERITIES.includes(o.severity))
      throw new WikiError('INVALID', `severity is one of ${FEEDBACK_SEVERITIES.join(', ')}.`);
    const workstream = o.workstream
      ? this.db
          .prepare<[number, string], { id: number }>('SELECT id FROM workstreams WHERE wiki_id=? AND uid=?')
          .get(this.w.id, o.workstream)
      : undefined;
    if (o.workstream && !workstream) throw new WikiError('NOT_FOUND', 'No such workstream in this wiki.');
    const report = this.cleanReport(o.report);
    const items = this.items([...(o.items ?? []), ...(report.canon.revisions ?? [])]);
    const different = new Set((o.differentFrom ?? []).map((e) => entryName(numberOf(e))));
    for (const e of different) this.row(e);
    const similar = this.similar({ title, report, items: items.map((i) => i.uid) }).filter(
      (s) => !different.has(s.entry),
    );
    if (similar.length > 0)
      return {
        filed: false,
        similar,
        next: 'Nothing was filed: these open entries look like the same issue. If one is, add what you saw to it (action note). If each is a different issue, report again with differentFrom naming them.',
      };
    const now = this.svc.store.now();
    const entry = this.db.transaction(() => {
      const number =
        this.db
          .prepare<[number], { n: number | null }>('SELECT MAX(number) AS n FROM feedback WHERE wiki_id = ?')
          .get(this.w.id)!.n ?? 0;
      const id = Number(
        this.db
          .prepare(
            'INSERT INTO feedback (wiki_id, number, title, kind, severity, tool, report, author, tools_hash, build, created_at, updated_at,workstream_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,?)',
          )
          .run(
            this.w.id,
            number + 1,
            title,
            o.kind,
            o.severity,
            report.did.tool,
            JSON.stringify(report),
            stamp.author,
            stamp.toolsHash ?? null,
            stamp.build ?? null,
            now,
            now,
            workstream?.id ?? null,
          ).lastInsertRowid,
      );
      const link = this.db.prepare('INSERT OR IGNORE INTO feedback_items (feedback_id, uid) VALUES (?, ?)');
      for (const i of items) link.run(id, i.uid);
      if (different.size)
        this.db
          .prepare(
            'INSERT INTO feedback_notes (feedback_id, text, author, tools_hash, build, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(
            id,
            `Filed apart from ${[...different].join(', ')}: judged a different issue.`,
            stamp.author,
            stamp.toolsHash ?? null,
            stamp.build ?? null,
            now,
          );
      return entryName(number + 1);
    })();
    this.changed(entry);
    return { filed: true, entry, status: 'observed' };
  }

  /**
   * Adds a note (a second occurrence, a smaller reproduction, a retest), with a status change when it is one. An agent
   * may set only reproduced or retested (`by: 'agent'`), each after the statuses it may follow; the owner may set any,
   * and fixed needs the version it was fixed in. Items the note brings are linked too.
   */
  note(
    entry: string,
    o: {
      text: string;
      status?: FeedbackStatus;
      fixedIn?: string;
      items?: readonly string[];
      of?: string;
      /** DASH-8b (#394): the status the owner saw when choosing another (the dashboard's); agents send none. */
      seen?: FeedbackStatus;
    },
    stamp: FeedbackStamp,
    by: 'agent' | 'owner',
  ): { entry: string; status: FeedbackStatus; notes: number } {
    const r = this.row(entry);
    const name = entryName(r.number);
    const text = this.clean(o.text, 'note');
    const from = shownStatus(r.status);
    const to = o.status && o.status !== from ? o.status : undefined;
    // DASH-8b (#394): a status chosen while the entry showed another is refused, saying what it is now, so a page
    // left open never puts an older choice over a change made meanwhile. The note waits with it.
    if (to && o.seen !== undefined && o.seen !== from)
      throw new WikiError(
        'CONFLICT',
        `Not saved: ${name} was changed from ${o.seen} to ${from} since you chose ${to}. Your note is still in the form: choose the status again.`,
        { entry: name, status: from },
      );
    if (o.status && !FEEDBACK_STATUSES.includes(o.status))
      throw new WikiError('INVALID', `status is one of ${FEEDBACK_STATUSES.join(', ')}.`);
    if (to && by === 'agent') {
      const after = AGENT_STATUSES[to];
      if (!after)
        throw new WikiError(
          'INVALID',
          `${to} is the owner’s to set: on the dashboard’s Feedback page, or by you only when the owner asks for it in this conversation (action status with ownerWords, the owner’s own words). You may set reproduced (with the smaller reproduction) or retested (a fix confirmed), with your note as the evidence.`,
        );
      if (!after.includes(from))
        throw new WikiError(
          'INVALID',
          `${name} is ${from}: ${to} follows ${after.join(' or ')}. Add your note without a status.`,
        );
    }
    const fixedIn = o.fixedIn?.trim();
    if (to === 'fixed' && !fixedIn)
      throw new WikiError(
        'INVALID',
        'fixed needs the version it was fixed in (fixedIn), so a retest knows what to test.',
      );
    if (fixedIn && fixedIn.length > 80) throw new WikiError('INVALID', 'fixedIn is at most 80 characters.');
    // W4f: a duplicate names the entry it duplicates.
    let duplicateOf: number | null = r.duplicate_of;
    if (to === 'duplicate') {
      if (!o.of) throw new WikiError('INVALID', 'duplicate needs of: the entry it duplicates (FB-…).');
      const of = this.row(o.of);
      if (of.id === r.id) throw new WikiError('INVALID', `${name} cannot duplicate itself.`);
      duplicateOf = of.id;
    } else if (to) duplicateOf = null;
    const items = this.items(o.items);
    const count = this.db
      .prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM feedback_notes WHERE feedback_id = ?')
      .get(r.id)!.n;
    if (count >= FEEDBACK_LIMITS.notes)
      throw new WikiError(
        'INVALID',
        `${name} has ${count} notes, the most an entry takes: file a new entry naming it (differentFrom) if this is another issue.`,
      );
    const now = this.svc.store.now();
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO feedback_notes (feedback_id, text, status_from, status_to, author, tools_hash, build, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          r.id,
          text,
          to ? STORED_STATUS[from] : null,
          to ? STORED_STATUS[to] : null,
          stamp.author,
          stamp.toolsHash ?? null,
          stamp.build ?? null,
          now,
        );
      if (to)
        this.db
          .prepare(
            'UPDATE feedback SET status = ?, fixed_in = ?, duplicate_of = ?, updated_at = ? WHERE id = ?',
          )
          .run(STORED_STATUS[to], to === 'fixed' ? fixedIn! : r.fixed_in, duplicateOf, now, r.id);
      else this.db.prepare('UPDATE feedback SET updated_at = ? WHERE id = ?').run(now, r.id);
      const link = this.db.prepare('INSERT OR IGNORE INTO feedback_items (feedback_id, uid) VALUES (?, ?)');
      for (const i of items) link.run(r.id, i.uid);
    })();
    this.changed(name);
    return { entry: name, status: to ?? from, notes: count + 1 };
  }

  /** The entries given as Markdown, for a build brief: each with its report, items, notes and status changes. */
  brief(entries: readonly string[]): string {
    const out: string[] = [`# Feedback from the wiki (${entries.length})`, ''];
    for (const e of entries) out.push(...entryMarkdown(this.read(e)));
    return out.join('\n');
  }

  /**
   * OPS5 (ADR 0148): the whole log for the Drive export: every open entry (observed, reproduced, fixed) in full, newest
   * first, then the entries closed in the last `closedDays` days in brief (title, final status, the version it was
   * fixed in or the entry it duplicates, and the last note). The text is the brief's (`entryMarkdown`), so the Feedback
   * page's export and this one cannot drift apart.
   */
  exportLog(o: { now: number; closedDays?: number }): {
    open: FeedbackEntry[];
    closed: { entry: FeedbackEntry; lastNote: FeedbackNote | null }[];
    counts: Record<FeedbackStatus, number>;
  } {
    const since = o.now - (o.closedDays ?? 30) * 86_400_000;
    const openStored = OPEN_STATUSES.map((s) => STORED_STATUS[s]);
    const rows = this.db
      .prepare<[number], Row>('SELECT * FROM feedback WHERE wiki_id = ? ORDER BY number DESC')
      .all(this.w.id);
    const open: FeedbackEntry[] = [];
    const closed: { entry: FeedbackEntry; lastNote: FeedbackNote | null }[] = [];
    for (const r of rows) {
      if (openStored.includes(r.status)) open.push(this.read(entryName(r.number)));
      else if (r.updated_at >= since) {
        const entry = this.read(entryName(r.number));
        closed.push({ entry, lastNote: entry.notes.at(-1) ?? null });
      }
    }
    return { open, closed, counts: this.list({ limit: 1 }).counts };
  }
}

/** A time as the export shows it: `2026-12-17 09:30 UTC`. */
export const exportTime = (ms: number): string =>
  `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const valuesText = (v: FeedbackValues): string =>
  Object.entries(v)
    .map(
      ([k, x]) =>
        `${k} ${Array.isArray(x) ? (x.length ? x.join(', ') : 'none') : x === null ? 'none' : String(x)}`,
    )
    .join('; ') || 'nothing';

/**
 * One entry as Markdown (the Feedback page's "Copy for a build brief", and each entry of the Drive export): under its
 * own heading, so a reader finds it by number; its kind, severity, status, tool, author and times; the report (what was
 * done, what happened, what was expected, the workaround, the effect on canon, the confidence); its items with their
 * uids and labels; its notes with author and time; and its status changes, with the owner's words where given.
 * Repeat redaction here for entries filed before signed links were handled (`Feedback.clean`, the dashboard's redaction of the arguments).
 */
export function entryMarkdown(f: FeedbackEntry, o: { heading?: 'dash' | 'colon' } = {}): string[] {
  f = safeFeedback(f);
  const r = f.report;
  const statusChanges = [
    ...f.notes
      .filter((n) => n.statusTo)
      .map((n) => ({
        at: n.at,
        line: `- ${exportTime(n.at)}, ${n.author}: ${n.statusFrom ?? '?'} → ${n.statusTo}`,
      })),
    ...f.changes.map((c) => ({
      at: c.at,
      line: `- ${exportTime(c.at)}, ${c.author}, ${c.kind === 'undo' ? `undo of change ${c.undoes ?? '?'}` : c.kind === 'edit' ? 'edit' : 'status'}: ${valuesText(c.before)} → ${valuesText(c.after)}${c.ownerWords ? `. The owner’s words: “${c.ownerWords}”` : ''}${c.undoneBy !== undefined ? ` (undone by change ${c.undoneBy})` : ''}`,
    })),
  ].sort((a, b) => a.at - b.at);
  return [
    `## ${f.entry}${o.heading === 'colon' ? ':' : ' —'} ${f.title}`,
    '',
    `- **Kind**: ${f.kind}. **Severity**: ${f.severity}. **Status**: ${f.status}${f.fixedIn ? ` (fixed in ${f.fixedIn})` : ''}${f.duplicateOf ? ` (duplicate of ${f.duplicateOf})` : ''}.`,
    `- **Tool**: \`${r.did.tool}\`${f.build ? `; build ${f.build}` : ''}${f.toolsHash ? `, tools ${f.toolsHash}` : ''}. Reported by ${f.author}.`,
    `- **Filed**: ${exportTime(f.createdAt)}. **Updated**: ${exportTime(f.updatedAt)}.`,
    `- **Effect on canon**: ${r.canon.effect}${r.canon.revisions?.length ? ` (${r.canon.revisions.join(', ')})` : ''}. **Confidence**: ${r.confidence}.`,
    '',
    '**What was done**',
    '',
    ...(r.did.args !== undefined ? ['```json', JSON.stringify(r.did.args, null, 2), '```', ''] : []),
    ...(r.did.steps ? [r.did.steps, ''] : []),
    `**What happened**: ${r.happened}`,
    '',
    `**Expected**: ${r.expected}`,
    '',
    ...(r.workaround ? [`**Workaround**: ${r.workaround}`, ''] : []),
    ...(f.items.length
      ? [
          '**Items**: ' +
            f.items.map((i) => `${i.uid} (${i.kind}: ${i.label}${i.exists ? '' : ', gone'})`).join('; '),
          '',
        ]
      : []),
    ...(f.notes.length
      ? [
          '**Notes**',
          '',
          ...f.notes.map(
            (n) =>
              `- ${exportTime(n.at)}, ${n.author}${n.statusTo ? ` (${n.statusFrom} → ${n.statusTo})` : ''}: ${n.text}`,
          ),
          '',
        ]
      : []),
    ...(statusChanges.length ? ['**Status changes**', '', ...statusChanges.map((c) => c.line), ''] : []),
  ];
}
