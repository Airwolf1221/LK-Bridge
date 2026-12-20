/**
 * C1.2 (ADR 0100): list settings layered over their built-in defaults.
 *
 * A list setting with defaults in code (the current-canon heading and phrase patterns) is stored not as a full copy
 * but as the owner's changes to the defaults:
 *
 *     { "add": [ { "value": "…", "note": "…" } ], "remove": [ "…" ] }
 *
 * and the list the bridge uses (the *effective* list) is the defaults, less those removed, then the additions,
 * de-duplicated: in default order, then in the order added. A default added in code therefore reaches the owner at
 * once; one the owner removed stays removed, and so does the default that replaces it in code (`replaces`).
 *
 * A plain list (a JSON array; for a term list also a comma-separated line) is still read: from the environment, an
 * API caller or an old backup. The dashboard converts one when it is saved, and the bridge converts every stored one
 * at its start ({@link convertStoredListSettings}): an entry also in the defaults is implied, one not in them is an
 * addition, a default missing from it is removed. The defaults it is compared with are those of the **generation it
 * was saved against** (the one it matches best, {@link matchGeneration}): a default added in code after it was saved
 * was never refused by the owner, so it is not removed; a default retired in code since was never the owner's
 * choice, so it is not an addition.
 *
 * Every consumer reads the effective list through {@link effectiveList}, and nothing else reads the stored value
 * (test/c12/consumers.test.ts greps for it).
 *
 * W7a.4 (ADR 0145): the one term list, `RETIRED_TERM_STOPLIST`, was retired with the inconsistency engine. The `terms`
 * kind stays, tested on a definition of the tests' own, for the next list of words.
 */
import type { Db } from '../db/open.js';
import {
  CLEANUP_DEFAULTS_GENERATIONS,
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
  type DefaultsGeneration,
} from './canon-defaults.js';

// ------------------------------------------------------------------------------------------------- definitions

/** `patterns`: regular expressions, compared exactly; `terms`: words, compared without case. */
export type ListKind = 'patterns' | 'terms';

export interface LayeredListDef {
  readonly key: string;
  readonly kind: ListKind;
  /** The defaults as they are in this version of the code. */
  readonly defaults: readonly string[];
  /** The id and label of this version's defaults (the newest generation). */
  readonly current: { readonly id: string; readonly label: string };
  /** Earlier generations of the defaults, oldest first (this version's are not among them). */
  readonly history: readonly DefaultsGeneration[];
  /** A default that replaces earlier ones in code: a removal of an earlier one carries over to it. */
  readonly replaces: Readonly<Record<string, readonly string[]>>;
  /** The most entries the effective list may hold. */
  readonly maxEntries: number;
  /** The longest entry. */
  readonly maxLength: number;
}

const generationsOf = (key: 'heading' | 'phrase') => {
  const all = CLEANUP_DEFAULTS_GENERATIONS[key];
  const last = all[all.length - 1]!;
  return { current: { id: last.id, label: last.label }, history: all.slice(0, -1) };
};

/** Every layered list setting (the registry sweep of C1.2: the list settings with defaults in code). */
export const LAYERED_LISTS: Readonly<Record<string, LayeredListDef>> = {
  CLEANUP_HEADING_PATTERNS: {
    key: 'CLEANUP_HEADING_PATTERNS',
    kind: 'patterns',
    defaults: DEFAULT_CLEANUP_HEADING_PATTERNS,
    ...generationsOf('heading'),
    replaces: {
      // C1.1 (ADR 0099): a bare "provenance" became the provenance of the text itself.
      [String.raw`\b(?:design|source|canon|editorial|page|text|archive|archival|document) provenance\b`]: [
        String.raw`\bprovenance\b`,
      ],
      [String.raw`\bprovenance (?:notes?|records?|of (?:the |this )?(?:page|text|account|entry|design|canon|dating|dates?))\b`]:
        [String.raw`\bprovenance\b`],
    },
    maxEntries: 200,
    maxLength: 500,
  },
  CLEANUP_PHRASE_PATTERNS: {
    key: 'CLEANUP_PHRASE_PATTERNS',
    kind: 'patterns',
    defaults: DEFAULT_CLEANUP_PHRASE_PATTERNS,
    ...generationsOf('phrase'),
    replaces: {
      [String.raw`\bthe former\s+(?:[1-5][AE]\s+[\d,]+|date|dating|naming|version|account|design|draft|spelling|reading)\b`]:
        [
          String.raw`\bthe former\s+(?:[1-5][AE]\s+[\d,]+|date|dating|name|naming|version|account|design|draft|spelling|reading)\b`,
        ],
      [String.raw`\b(?:accounts?|versions?|designs?|drafts?|wording|material|canon|texts?|descriptions?|spellings?) (?:is|was|are|were|has been|have been) retired\b`]:
        [String.raw`\b(?:is|was|are|were|has been|have been) retired\b`],
    },
    maxEntries: 200,
    maxLength: 500,
  },
};

export function layeredListDef(key: string): LayeredListDef | undefined {
  return Object.hasOwn(LAYERED_LISTS, key) ? LAYERED_LISTS[key] : undefined;
}

export const isLayeredList = (key: string): boolean => layeredListDef(key) !== undefined;

// ------------------------------------------------------------------------------------------------------ values

export interface ListAddition {
  readonly value: string;
  readonly note?: string;
}

export interface LayeredValue {
  readonly add: readonly ListAddition[];
  readonly remove: readonly string[];
}

export const EMPTY_LAYERED: LayeredValue = { add: [], remove: [] };
/** The schema default of a layered list setting: the defaults, nothing added or removed. */
export const EMPTY_LAYERED_TEXT = JSON.stringify(EMPTY_LAYERED);

export type ParsedListSetting =
  | { readonly form: 'layered'; readonly value: LayeredValue }
  | { readonly form: 'plain'; readonly values: readonly string[] };

export class ListSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ListSettingError';
  }
}

/** How two entries are compared: a pattern exactly (trimmed), a term without case. */
export function entryKey(def: Pick<LayeredListDef, 'kind'>, v: string): string {
  const t = v.trim();
  return def.kind === 'terms' ? t.toLowerCase() : t;
}

const NOTE_MAX = 500;

const quoted = (v: string) => `“${v.length > 80 ? `${v.slice(0, 79)}…` : v}”`;

/** Checks one entry; throws naming it. */
function checkEntry(def: LayeredListDef, raw: unknown, where: string): string {
  if (typeof raw !== 'string' || raw.trim() === '')
    throw new ListSettingError(
      `${def.key}: ${where} is not ${def.kind === 'patterns' ? 'a pattern' : 'a term'}.`,
    );
  const v = def.kind === 'terms' ? raw.trim().toLowerCase() : raw.trim();
  if (v.length > def.maxLength)
    throw new ListSettingError(
      `${def.key}: ${where} (${quoted(v)}) is longer than ${def.maxLength} characters.`,
    );
  if (def.kind === 'patterns') {
    try {
      new RegExp(v, 'iu');
    } catch (e) {
      throw new ListSettingError(
        `${def.key}: ${where} (${quoted(v)}) is not a regular expression: ${e instanceof Error ? e.message : String(e)}.`,
      );
    }
  } else if (v.includes(',')) {
    throw new ListSettingError(`${def.key}: ${where} (${quoted(v)}) holds a comma; give one term per entry.`);
  }
  return v;
}

/** The entries of a plain list (a JSON array; a term list also as a comma-separated line). */
function plainEntries(def: LayeredListDef, raw: string, parsed: unknown): string[] {
  if (Array.isArray(parsed)) {
    if (parsed.length > def.maxEntries)
      throw new ListSettingError(`${def.key}: more than ${def.maxEntries} entries.`);
    return parsed.map((x, i) => checkEntry(def, x, `entry ${i + 1}`));
  }
  if (def.kind === 'terms' && parsed === undefined) {
    const parts = raw
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x !== '');
    if (parts.length > def.maxEntries)
      throw new ListSettingError(`${def.key}: more than ${def.maxEntries} entries.`);
    return parts.map((x, i) => checkEntry(def, x, `entry ${i + 1}`));
  }
  throw new ListSettingError(
    def.kind === 'patterns'
      ? `${def.key}: not a JSON array of regular expressions, nor {"add":[…],"remove":[…]}.`
      : `${def.key}: not a comma-separated list, a JSON array, nor {"add":[…],"remove":[…]}.`,
  );
}

/**
 * Checks a layered value and puts it in its normal form: entries trimmed (terms lower-cased); additions
 * de-duplicated (the first kept, with its note) and without those that a kept default already holds; removals of
 * this version's defaults only (one of a former default carries to the default that replaces it, then goes; one
 * that never was a default is refused). Throws a {@link ListSettingError} naming the bad entry.
 */
export function normaliseLayered(def: LayeredListDef, v: unknown): LayeredValue {
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    throw new ListSettingError(`${def.key}: not {"add":[…],"remove":[…]}.`);
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (k !== 'add' && k !== 'remove')
      throw new ListSettingError(`${def.key}: unknown part “${k.slice(0, 40)}”.`);
  const addIn = o.add ?? [];
  const removeIn = o.remove ?? [];
  if (!Array.isArray(addIn)) throw new ListSettingError(`${def.key}: "add" is not a list.`);
  if (!Array.isArray(removeIn)) throw new ListSettingError(`${def.key}: "remove" is not a list.`);
  if (addIn.length > def.maxEntries || removeIn.length > def.maxEntries)
    throw new ListSettingError(`${def.key}: more than ${def.maxEntries} entries.`);

  const defaultKeys = new Set(def.defaults.map((d) => entryKey(def, d)));
  const formerKeys = new Set(def.history.flatMap((g) => g.values.map((x) => entryKey(def, x))));
  const removed = new Set<string>();
  removeIn.forEach((r, i) => {
    const value = checkEntry(def, r, `removal ${i + 1}`);
    const k = entryKey(def, value);
    if (defaultKeys.has(k)) removed.add(k);
    else if (formerKeys.has(k)) {
      for (const [now, before] of Object.entries(def.replaces))
        if (before.some((b) => entryKey(def, b) === k)) removed.add(entryKey(def, now));
    } else
      throw new ListSettingError(
        `${def.key}: removal ${i + 1} (${quoted(value)}) is not a built-in default.`,
      );
  });
  const add: ListAddition[] = [];
  const seen = new Set<string>();
  addIn.forEach((a, i) => {
    const item: unknown = typeof a === 'string' ? { value: a } : a;
    if (typeof item !== 'object' || item === null)
      throw new ListSettingError(`${def.key}: addition ${i + 1} is not {"value":…,"note":…}.`);
    const { value: rawValue, note } = item as { value?: unknown; note?: unknown };
    const value = checkEntry(def, rawValue, `addition ${i + 1}`);
    if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > NOTE_MAX))
      throw new ListSettingError(
        `${def.key}: the note of addition ${i + 1} is not text of at most ${NOTE_MAX} characters.`,
      );
    const k = entryKey(def, value);
    if (seen.has(k)) return;
    seen.add(k);
    if (defaultKeys.has(k) && !removed.has(k)) return; // a kept default already holds it
    const n = typeof note === 'string' ? note.trim() : '';
    add.push(n === '' ? { value } : { value, note: n });
  });
  const remove = def.defaults.filter((d) => removed.has(entryKey(def, d)));
  const out = { add, remove };
  const total = effectiveListOf(def, { form: 'layered', value: out }).length;
  if (total > def.maxEntries)
    throw new ListSettingError(
      `${def.key}: the effective list would hold ${total} entries; at most ${def.maxEntries}.`,
    );
  return out;
}

/** Reads a stored or environment value. Throws a {@link ListSettingError} naming the problem. */
export function parseListSetting(def: LayeredListDef, raw: string): ParsedListSetting {
  let parsed: unknown = undefined;
  const t = raw.trim();
  if (t.startsWith('[') || t.startsWith('{')) {
    try {
      parsed = JSON.parse(t);
    } catch {
      throw new ListSettingError(`${def.key}: not valid JSON.`);
    }
  }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
    return { form: 'layered', value: normaliseLayered(def, parsed) };
  return { form: 'plain', values: plainEntries(def, t, parsed) };
}

/** The issue with a value (null: it reads), for the loader's schema. */
export function listSettingIssue(key: string, raw: string): string | null {
  const def = layeredListDef(key);
  if (!def) return `${key} is not a layered list setting`;
  try {
    parseListSetting(def, raw);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** A canonical text for a layered value (what is stored). */
export function layeredText(v: LayeredValue): string {
  return JSON.stringify({
    add: v.add.map((a) => (a.note ? { value: a.value, note: a.note } : { value: a.value })),
    remove: [...v.remove],
  });
}

/**
 * The effective list of a parsed value: the defaults less those removed (and those replacing one removed), then
 * the additions, de-duplicated. A plain list is the list as written (a full replacement, as before C1.2).
 */
export function effectiveListOf(def: LayeredListDef, parsed: ParsedListSetting | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (v: string) => {
    const k = entryKey(def, v);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(def.kind === 'terms' ? k : v.trim());
  };
  if (parsed?.form === 'plain') {
    parsed.values.forEach(push);
    return out;
  }
  const value = parsed?.value ?? EMPTY_LAYERED;
  const removed = removedKeys(def, value);
  for (const d of def.defaults) if (!removed.has(entryKey(def, d))) push(d);
  for (const a of value.add) push(a.value);
  return out;
}

/** The keys of the defaults a value removes (with those that replace a removed default in code). */
function removedKeys(def: LayeredListDef, value: LayeredValue): Set<string> {
  const removed = new Set(value.remove.map((r) => entryKey(def, r)));
  for (const [now, before] of Object.entries(def.replaces))
    if (before.some((b) => removed.has(entryKey(def, b)))) removed.add(entryKey(def, now));
  return removed;
}

/**
 * **The** way to read a layered list setting: its effective list, from the value the configuration holds (the
 * dashboard's, else the environment's, else none). A value that does not read (it was checked when saved, so only
 * a hand-edited database could hold one) gives the defaults.
 */
export function effectiveList(key: string, raw: string | null | undefined): string[] {
  const def = layeredListDef(key);
  if (!def) throw new Error(`${key} is not a layered list setting`);
  if (raw === null || raw === undefined || raw.trim() === '') return effectiveListOf(def, null);
  try {
    return effectiveListOf(def, parseListSetting(def, raw));
  } catch {
    return effectiveListOf(def, null);
  }
}

/** An effective pattern list, compiled (without case). Every entry was checked when saved; one that fails is left out. */
export function compilePatterns(list: readonly string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const p of list) {
    try {
      out.push(new RegExp(p, 'iu'));
    } catch {
      // checked at save and load: unreachable but for a hand-edited database
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------- plain conversion

/** All generations of a list's defaults, oldest first, this version's last. */
export function generations(def: LayeredListDef): DefaultsGeneration[] {
  return [...def.history, { ...def.current, values: def.defaults }];
}

/**
 * The generation of the defaults a plain list was saved against: the one with the most of its defaults present
 * less those missing; on a tie, the newer.
 */
export function matchGeneration(def: LayeredListDef, values: readonly string[]): DefaultsGeneration {
  const have = new Set(values.map((v) => entryKey(def, v)));
  let best: { g: DefaultsGeneration; score: number } | null = null;
  for (const g of generations(def)) {
    const keys = g.values.map((v) => entryKey(def, v));
    const present = keys.filter((k) => have.has(k)).length;
    const score = present - (keys.length - present);
    if (!best || score >= best.score) best = { g, score };
  }
  return best!.g;
}

export interface PlainConversion {
  readonly value: LayeredValue;
  /** The generation of the defaults it was matched with. */
  readonly generation: { readonly id: string; readonly label: string };
  /** This version's defaults that the owner had seen when the plain list was saved (the rest are new to them). */
  readonly seen: readonly string[];
  /** Entries that were defaults of that generation and have been retired in code since: not kept as additions. */
  readonly retired: readonly string[];
}

/**
 * Converts a plain list: an entry also in the defaults is implied, one not in them is an addition, a default
 * missing from it is removed. The defaults are those of the generation it matches ({@link matchGeneration}): a
 * default added in code since is not removed (it is new to the owner, {@link PlainConversion.seen}), and an entry
 * that was a default then and has been retired since is not an addition ({@link PlainConversion.retired}).
 */
export function convertPlain(def: LayeredListDef, values: readonly string[]): PlainConversion {
  const g = matchGeneration(def, values);
  const have = new Set(values.map((v) => entryKey(def, v)));
  const then = new Set(g.values.map((v) => entryKey(def, v)));
  const now = new Set(def.defaults.map((v) => entryKey(def, v)));
  const remove: string[] = [];
  for (const d of def.defaults) {
    const k = entryKey(def, d);
    if (then.has(k)) {
      if (!have.has(k)) remove.push(d);
    } else {
      // New since then: removed only if it replaces a default of then that the owner had removed.
      const before = def.replaces[d] ?? [];
      if (before.some((b) => then.has(entryKey(def, b)) && !have.has(entryKey(def, b)))) remove.push(d);
    }
  }
  const add: ListAddition[] = [];
  const retired: string[] = [];
  const done = new Set<string>();
  for (const v of values) {
    const k = entryKey(def, v);
    if (done.has(k)) continue;
    done.add(k);
    if (now.has(k)) continue;
    if (then.has(k)) retired.push(def.kind === 'terms' ? k : v.trim());
    else add.push({ value: def.kind === 'terms' ? k : v.trim() });
  }
  return {
    value: { add, remove },
    generation: { id: g.id, label: g.label },
    seen: def.defaults.filter((d) => then.has(entryKey(def, d))),
    retired,
  };
}

// ------------------------------------------------------------------------------- what the owner has seen (meta)

/** `runtime_settings` prefix of what the dashboard keeps beside a setting (seen defaults, a scalar's default). */
export const META_PREFIX = 'dash.settingmeta.';

export interface SettingMeta {
  /** Layered lists: the defaults (entry keys) the owner had seen at the last save or acknowledgement. */
  readonly seen?: readonly string[];
  /** Scalars: the default when the owner last saved a value. */
  readonly defaultAtSet?: number | boolean | string | null;
  /** Scalars: the changed default the owner acknowledged. */
  readonly acknowledged?: number | boolean | string | null;
}

export function readMeta(db: Pick<Db, 'prepare'>, key: string): SettingMeta | null {
  try {
    const r = db.prepare('SELECT value FROM runtime_settings WHERE key = ?').get(`${META_PREFIX}${key}`) as
      { value: string } | undefined;
    if (!r) return null;
    const v: unknown = JSON.parse(r.value);
    return typeof v === 'object' && v !== null ? v : null;
  } catch {
    return null;
  }
}

export function writeMeta(
  db: Pick<Db, 'prepare'>,
  key: string,
  meta: SettingMeta,
  by: string,
  nowMs: number,
): void {
  db.prepare(
    `INSERT INTO runtime_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).run(`${META_PREFIX}${key}`, JSON.stringify(meta), nowMs, by);
}

export interface NewDefault {
  readonly value: string;
  /** Earlier defaults this one replaces in code (shown as "changed from"). */
  readonly replaces: readonly string[];
}

/** The defaults added or changed in code since the owner last saved or acknowledged the setting. */
export function newSinceSeen(def: LayeredListDef, seen: readonly string[] | undefined): NewDefault[] {
  if (seen === undefined) return [];
  const had = new Set(seen.map((s) => entryKey(def, s)));
  return def.defaults
    .filter((d) => !had.has(entryKey(def, d)))
    .map((d) => ({ value: d, replaces: def.replaces[d] ?? [] }));
}

/** The keys of this version's defaults (what "seen" records after a save or an acknowledgement). */
export const currentSeen = (def: LayeredListDef): string[] => def.defaults.map((d) => entryKey(def, d));

// ------------------------------------------------------------------------------------- the start's conversion

const CFG = 'dash.cfg.';

export interface ConvertedSetting {
  readonly key: string;
  readonly generation: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly retired: readonly string[];
}

/**
 * At each start, before the configuration is loaded: every stored plain list of a layered setting is converted
 * ({@link convertPlain}) and the conversion written to the audit log (`settings.list_converted`, actor `system`);
 * every layered setting without a record of the defaults the owner has seen gets one (this version's, or for a
 * converted list those of the generation it was saved against). Idempotent: a layered value is left as it is, and a
 * setting that has its record keeps it. A stored value that does not read is left for the loader to drop (named).
 */
export function convertStoredListSettings(db: Pick<Db, 'prepare'>, nowMs: number): ConvertedSetting[] {
  const out: ConvertedSetting[] = [];
  for (const def of Object.values(LAYERED_LISTS)) {
    let row: { value: string } | undefined;
    try {
      row = db.prepare('SELECT value FROM runtime_settings WHERE key = ?').get(`${CFG}${def.key}`) as
        { value: string } | undefined;
    } catch {
      return out; // no runtime_settings table (a database not migrated): nothing to convert
    }
    const meta = readMeta(db, def.key);
    let stored: unknown = undefined;
    if (row) {
      try {
        stored = JSON.parse(row.value) as unknown;
      } catch {
        stored = undefined;
      }
    }
    let parsed: ParsedListSetting | null = null;
    if (typeof stored === 'string') {
      try {
        parsed = parseListSetting(def, stored);
      } catch {
        parsed = null;
      }
    }
    if (parsed?.form === 'plain') {
      const c = convertPlain(def, parsed.values);
      const text = layeredText(c.value);
      db.prepare('UPDATE runtime_settings SET value = ?, updated_at = ?, updated_by = ? WHERE key = ?').run(
        JSON.stringify(text),
        nowMs,
        'system',
        `${CFG}${def.key}`,
      );
      writeMeta(db, def.key, { ...(meta ?? {}), seen: c.seen.map((s) => entryKey(def, s)) }, 'system', nowMs);
      const record: ConvertedSetting = {
        key: def.key,
        generation: c.generation.label,
        added: c.value.add.map((a) => a.value),
        removed: [...c.value.remove],
        retired: c.retired,
      };
      db.prepare(
        'INSERT INTO audit_log (at, actor, action, target, before, after) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        nowMs,
        'system',
        'settings.list_converted',
        def.key,
        JSON.stringify({ form: 'plain', entries: parsed.values.length }),
        JSON.stringify({
          form: 'layered',
          matchedDefaults: c.generation.label,
          added: record.added,
          removed: record.removed,
          retiredDefaultsDropped: record.retired,
        }),
      );
      out.push(record);
    } else if (meta?.seen === undefined) {
      writeMeta(db, def.key, { ...(meta ?? {}), seen: currentSeen(def) }, 'system', nowMs);
    }
  }
  return out;
}
