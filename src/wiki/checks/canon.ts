/**
 * W7a.4 (ADR 0145, decision 5, gaps 3 and 4): current canon written as it stood before. Two checks of an entity's
 * documents (never a governance document or fiction), each raising at most **one finding per document** (kind `prose`,
 * on the entity, no item), listing the blocks and what it found in each, since the live wiki has many such passages:
 *
 * - **Dates** (gap 3, ported from the chronology's unreadable-date check and I1.2's legacy dates): a date written in
 *   prose that the calendar refuses (“Camue 51st”, a day the month does not have), and a date in the archive's eras
 *   (1E to 4E, `LEGACY_ERA_MAP`) with what it is in the calendar, converted by the calendar engine. The import
 *   converted such dates in facts only. A date past an Age's end says where the Age ends and what the day is in the
 *   next (W7a.5: as `calendar_date` reads it); one past the last, open Age's last year is after the wiki's present.
 * - **Design history** (gap 4, ported from the clean-up's detection): a heading matching `CLEANUP_HEADING_PATTERNS`
 *   (“Design provenance”, “Archive appraisal”) or a sentence matching `CLEANUP_PHRASE_PATTERNS` (“superseded by the current
 *   canon”, “the former date in the archive”). The clean-up's write-time lint is not ported (ADR 0145): this finds the same on
 *   the next save.
 *
 * The patterns and the era map are the owner's settings (`WikiStore.canon`, from the bridge's live settings), with the
 * built-in defaults where the wiki runs without the bridge.
 */
import {
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
  DEFAULT_LEGACY_ERA_MAP,
  parseEraMapSafe,
} from '../../config/canon-defaults.js';
import { createHash } from 'node:crypto';
import { CalendarError } from '../../calendar/errors.js';
import { DEFAULT_DATE_STYLE, parserFor } from '../../calendar/parse.js';
import { convertLegacy, findLegacyDates } from '../legacy-dates.js';
import { hasWikiTable, type WikiStore } from '../store.js';
import { cleanTextDate } from '../written-dates.js';
import type { Found } from './findings.js';

/** The owner's settings these checks read, each read when a check runs. */
export interface CanonSettings {
  readonly eraMap: () => string;
  readonly headings: () => readonly string[];
  readonly phrases: () => readonly string[];
}

/** The built-in defaults, where the wiki runs without the bridge's settings. */
export const DEFAULT_CANON: CanonSettings = {
  eraMap: () => DEFAULT_LEGACY_ERA_MAP,
  headings: () => DEFAULT_CLEANUP_HEADING_PATTERNS,
  phrases: () => DEFAULT_CLEANUP_PHRASE_PATTERNS,
};

/** The most passages a finding's text quotes (its details list them all). */
const QUOTED = 6;

interface Hit {
  readonly block: string;
  readonly text: string;
  readonly note?: string;
}

/** The entities whose documents the blocks are in (an entity's documents are checked together). */
export function entitiesOfBlocks(store: WikiStore, blocks: readonly number[]): Set<number> {
  const out = new Set<number>();
  const q = store.db.prepare<[number], { entity_id: number | null }>(
    "SELECT d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = ? AND d.kind IN ('entity', 'description')",
  );
  for (const id of blocks) {
    const e = q.get(id)?.entity_id;
    if (e != null) out.add(e);
  }
  return out;
}

/** The entities whose documents these are (a document retired, restored or renamed changes what is found). */
export function entitiesOfDocuments(store: WikiStore, documents: readonly number[]): Set<number> {
  const out = new Set<number>();
  const q = store.db.prepare<[number], { entity_id: number | null }>(
    "SELECT entity_id FROM documents WHERE id = ? AND kind IN ('entity', 'description')",
  );
  for (const id of documents) {
    const e = q.get(id)?.entity_id;
    if (e != null) out.add(e);
  }
  return out;
}

/** Gaps 3 and 4 over every live document of each entity: the findings, and the entities examined (`entity:<id>`). */
export function checkCanonDocuments(
  store: WikiStore,
  wikiId: number,
  entities: Iterable<number>,
  settings: CanonSettings = store.canon ?? DEFAULT_CANON,
): { found: Found[]; examined: Set<string> } {
  const found: Found[] = [];
  const examined = new Set<string>();
  const list = [...entities];
  if (!list.length) return { found, examined };
  const cal = store.calendar(wikiId);
  const eraMap = settings.eraMap();
  const headingPatterns = settings.headings();
  const map = parseEraMapSafe(eraMap) ?? [];
  const headings = compile(headingPatterns);
  const phrasePatterns = settings.phrases();
  const phrases = compile(phrasePatterns);
  const dateRe = proseDates(cal);
  const days = monthDays(cal);
  const docs = store.db.prepare<[number, number], { id: number; uid: string; name: string }>(
    "SELECT id, uid, name FROM documents WHERE wiki_id = ? AND entity_id = ? AND kind IN ('entity', 'description') AND deleted = 0 ORDER BY id",
  );
  // PERF-4: the block's type is all the check needs of its content.
  const blocksOf = store.db.prepare<[number], { uid: string; type: string | null; text: string }>(
    "SELECT uid, json_extract(content, '$.type') AS type, text FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id",
  );
  const hasApprovals =
    hasWikiTable(store.db, 'source_boundary_approvals') &&
    store.db
      .prepare('SELECT 1 FROM source_boundary_approvals WHERE wiki_id=? AND revoked_at IS NULL LIMIT 1')
      .get(wikiId);
  const approvalsOf = hasApprovals
    ? store.db.prepare<
        [number, number, string],
        { block: string; sentence: string; phrase: string; phrase_start: number }
      >(
        `SELECT b.uid AS block, a.sentence, a.phrase, a.phrase_start FROM source_boundary_approvals a
     JOIN documents d ON d.id=a.document_id AND d.version=a.document_version
     JOIN blocks b ON b.id=a.block_id AND b.version=a.block_version AND b.document_id=d.id AND b.deleted=0
     WHERE a.wiki_id=? AND a.document_id=? AND a.patterns=? AND a.revoked_at IS NULL`,
      )
    : undefined;
  const patternVersion = hasApprovals ? canonPatternVersion(phrasePatterns) : '';
  // TOOL-8 (brief #341): what the owner dismissed under a document's key, by passage and words. A dismissal covers what
  // its finding listed (its details); a dismissal with no listing (none is known) covers everything, as before.
  const dismissedKey = store.db.prepare<[number, string], { key: string }>(
    'SELECT key FROM finding_dismissals WHERE wiki_id = ? AND key = ?',
  );
  const dismissedRows = store.db.prepare<[number, string], { details: string }>(
    "SELECT details FROM findings WHERE wiki_id = ? AND key = ? AND state = 'dismissed'",
  );
  const notDismissed = (key: string, hits: readonly Hit[]): { hits: Hit[]; left: number } => {
    if (!hits.length || !dismissedKey.get(wikiId, key)) return { hits: [...hits], left: 0 };
    const covered = new Set<string>();
    let listedAny = false;
    for (const r of dismissedRows.all(wikiId, key)) {
      const d = JSON.parse(r.details) as { found?: Hit[]; total?: number; blocksTotal?: number };
      // A listing cut short (more than LISTED hits or blocks) can't say what it left out: it covers everything, as before TOOL-8.
      if ((d.total !== undefined && d.total > (d.found?.length ?? 0)) || d.blocksTotal !== undefined)
        return { hits: [], left: hits.length };
      for (const h of d.found ?? []) {
        listedAny = true;
        covered.add(`${h.block}\u0000${h.text}`);
      }
    }
    if (!listedAny) return { hits: [], left: hits.length };
    const kept = hits.filter((h) => !covered.has(`${h.block}\u0000${h.text}`));
    return { hits: kept, left: hits.length - kept.length };
  };
  // PERF-4: what each passage's words give is remembered, by the calendar and the settings it was read with.
  const context = passageContext(cal, eraMap, headingPatterns, phrasePatterns);
  const readPassage = (type: string, text: string): PassageHits => {
    passagesRead++;
    const history: Omit<Hit, 'block'>[] = [];
    const dates: Omit<Hit, 'block'>[] = [];
    // Gap 4: a heading of design history, or a phrase of it in a sentence.
    if (type === 'heading') {
      if (firstMatch(headings, text)) history.push({ text: clip(text), note: 'heading' });
    } else history.push(...designPhrases(phrases, text));
    // Gap 3: dates the calendar refuses, and dates in the archive's eras.
    const legacy = findLegacyDates(text, map);
    for (const x of legacy) {
      const c = convertLegacy(cal.calendar, map, x);
      const note = !c.ok
        ? c.why
        : c.converted
          ? `in the calendar, ${c.converted.text}`
          : `ambiguous: ${c.candidates.map((k) => k.text).join(' or ')}${c.overflow ? ` (or ${c.overflow.text})` : ''}`;
      dates.push({ text: x.text, note });
    }
    if (dateRe)
      for (const m of text.matchAll(dateRe)) {
        if (legacy.some((x) => m.index < x.end && x.start < m.index + m[0].length)) continue;
        const why = refused(cal, m[0], days);
        if (why) dates.push({ text: m[0].trim(), note: why });
      }
    return { history, dates };
  };
  for (const entity of list) {
    examined.add(`entity:${entity}`);
    let label: string;
    try {
      label = store.entity(entity).display_name;
    } catch {
      continue;
    }
    for (const doc of docs.all(wikiId, entity)) {
      const dates: Hit[] = [];
      const history: Hit[] = [];
      const approved = new Map<string, Map<string, Topic>>();
      for (const a of approvalsOf?.all(wikiId, doc.id, patternVersion) ?? []) {
        const inBlock = approved.get(a.block) ?? new Map<string, Topic>();
        inBlock.set(a.sentence, { index: a.phrase_start, text: a.phrase });
        approved.set(a.block, inBlock);
      }
      for (const b of blocksOf.all(doc.id)) {
        const type = b.type ?? '';
        if (type === 'code' || type === 'image' || type === 'rule' || type === 'map') continue;
        const text = b.text;
        if (!text.trim()) continue;
        const hits = rememberedPassage(context, type === 'heading' ? 'heading' : 'prose', text, () =>
          readPassage(type, text),
        );
        // An approval is of one passage at one version: applied after what its words gave, never remembered.
        const inBlock = type === 'heading' ? undefined : approved.get(b.uid);
        if (inBlock)
          history.push(...designPhrases(phrases, text, inBlock).map((h) => ({ block: b.uid, ...h })));
        else for (const h of hits.history) history.push({ block: b.uid, ...h });
        for (const h of hits.dates) dates.push({ block: b.uid, ...h });
      }
      const where = `${label}’s ${doc.name}`;
      // TOOL-8 (brief #341): a dismissal covers the passages and words it listed, and no more.
      const datesKey = `prose:${doc.uid}:dates`;
      const historyKey = `prose:${doc.uid}:design-history`;
      const newDates = notDismissed(datesKey, dates);
      const newHistory = notDismissed(historyKey, history);
      if (newDates.hits.length)
        found.push({
          kind: 'prose',
          key: datesKey,
          entity,
          item: null,
          text: `${where} writes ${count(newDates.hits.length, 'date')} the calendar cannot read as written: ${quote(newDates.hits)}. Write each as the calendar has it.${newDates.left ? DISMISSED_NOTE(newDates.left) : ''}`,
          details: {
            document: doc.uid,
            check: 'dates',
            ...listed(newDates.hits),
            ...(newDates.left ? { beyondDismissal: true, dismissedLeftOut: newDates.left } : {}),
          },
        });
      if (newHistory.hits.length)
        found.push({
          kind: 'prose',
          key: historyKey,
          entity,
          item: null,
          text: `${where} holds design history in current canon (${count(newHistory.hits.length, 'passage')}): ${quote(newHistory.hits)}. Current canon says how things stand, not how the design changed.${newHistory.left ? DISMISSED_NOTE(newHistory.left) : ''}`,
          details: {
            document: doc.uid,
            check: 'design-history',
            ...listed(newHistory.hits),
            ...(newHistory.left ? { beyondDismissal: true, dismissedLeftOut: newHistory.left } : {}),
          },
        });
    }
  }
  return { found, examined };
}

/** The design-history phrases of a passage's sentences, with a passage's approvals when it has any. */
function designPhrases(
  phrases: readonly RegExp[],
  text: string,
  approved?: ReadonlyMap<string, Topic>,
): Omit<Hit, 'block'>[] {
  const out: Omit<Hit, 'block'>[] = [];
  for (const s of sentences(text)) {
    const m = firstMatch(phrases, s, sourceExclusionTopic(s), approved?.get(s));
    if (m) out.push({ text: clip(s), note: m });
  }
  return out;
}

/** What one passage's words give: its design history and its dates, without its block. */
interface PassageHits {
  readonly history: readonly Omit<Hit, 'block'>[];
  readonly dates: readonly Omit<Hit, 'block'>[];
}

/**
 * PERF-4 (issue #279, part 2): the passages remembered, by a hash of their words and of everything else the result
 * depends on (the calendar, the era map, and the heading and phrase patterns), so an edit to one passage of a long
 * page reads that passage alone. Bounded, oldest out first; a hit moves a passage to the newest. The text itself is
 * never held. A changed setting or calendar gives every passage a new key, so it takes effect at once.
 */
const REMEMBERED = 20_000;
const remembered = new Map<string, PassageHits>();
const calendarIds = new WeakMap<object, number>();
let nextCalendarId = 0;
let passagesRead = 0;

function passageContext(
  cal: object,
  eraMap: string,
  headings: readonly string[],
  phrases: readonly string[],
): string {
  let id = calendarIds.get(cal);
  if (id === undefined) calendarIds.set(cal, (id = ++nextCalendarId));
  return createHash('sha256')
    .update(JSON.stringify([id, eraMap, headings, phrases]))
    .digest('base64');
}

function rememberedPassage(
  context: string,
  kind: 'heading' | 'prose',
  text: string,
  read: () => PassageHits,
): PassageHits {
  const key = createHash('sha256').update(context).update(`\0${kind}\0`).update(text).digest('base64');
  const known = remembered.get(key);
  if (known) {
    remembered.delete(key);
    remembered.set(key, known);
    return known;
  }
  const hits = read();
  remembered.set(key, hits);
  if (remembered.size > REMEMBERED) remembered.delete(remembered.keys().next().value!);
  return hits;
}

/** How many passages the canon checks have read since the process started (the PERF-4 tests count them). */
export function canonPassagesRead(): number {
  return passagesRead;
}

/** Forgets every remembered passage (the PERF-4 tests compare findings with and without the memory). */
export function forgetCanonPassages(): void {
  remembered.clear();
}

/** Why the calendar refuses a date written in prose, or null when it reads it (or it is only part of a date). */
function refused(
  cal: ReturnType<WikiStore['calendar']>,
  written: string,
  days: ReadonlyMap<string, number>,
): string | null {
  const text = written.trim();
  const named = /^(\p{L}[\p{L}'’-]*(?:\s+\p{L}[\p{L}'’-]*)*)\s+(\d{1,2})(?:st|nd|rd|th)?\b/u.exec(text);
  // W7a.5: “17th of Surion”, after its weekday or not.
  const of = /^(?:\p{L}+,?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+of\s+(\p{L}[\p{L}'’-]*)/u.exec(text);
  const day = named
    ? { month: named[1]!, n: Number(named[2]) }
    : of
      ? { month: of[2]!, n: Number(of[1]) }
      : null;
  if (day) {
    const most = days.get(day.month.toLowerCase());
    if (most !== undefined && day.n > most) return `${day.month} has ${most} days`;
    if (most !== undefined && day.n < 1) return `there is no day 0`;
  }
  // A day of a month alone takes its year from the sentence: only a whole date is read here.
  if (!/\d\s*$/u.test(text) || /^\p{L}[\p{L}'’-]*\s+\d{1,2}(?:st|nd|rd|th)?$/u.test(text)) return null;
  if (cleanTextDate(cal, text)) return null;
  const engine = cal.calendar.engine;
  const ey = /(\S+)\s+(\d[\d,]*)\s*$/u.exec(text);
  const zero = ey && engine.eras.some((e) => e.abbr === ey[1]) && Number(ey[2]!.replace(/,/g, '')) === 0;
  if (zero && !cal.definition.hasZeroYear) return 'there is no year 0';
  return pastTheEnd(cal, text) ?? 'the calendar cannot read it';
}

/**
 * W7a.5: why a date past an Age's end is refused, as `calendar_date` reads it: “after 1A ends on Surion 20th,
 * 1A 500,000: that day is Surion 21st, 2A 1”. In the last, open Age the last year is the wiki's present, not an end:
 * “5A 932” is after the wiki's present (5A 931); still a finding, since canon is written as of the present. Null for
 * any other refusal.
 */
function pastTheEnd(cal: ReturnType<WikiStore['calendar']>, text: string): string | null {
  const engine = cal.calendar.engine;
  const at = (minute: number, detail: 1 | 2 | 3) => engine.formatTable(minute, detail, DEFAULT_DATE_STYLE);
  const present = () => `after the wiki’s present (${at(engine.maxMinute, 1)})`;
  try {
    parserFor(engine).parse(text);
    return null;
  } catch (e) {
    if (!(e instanceof CalendarError) || e.code !== 'DATE_OUTSIDE_ERA') return null;
    const d = e.details as { era?: string; nextEra?: string; minute?: number; detail?: 1 | 2 | 3 };
    // Before an Age begins: the plain reason.
    if (d.minute === undefined || d.detail === undefined) return null;
    if (d.nextEra === undefined) return present();
    const era = engine.eras.find((x) => x.abbr === d.era);
    if (!era) return null;
    const what = (['year', 'month', 'day'] as const)[d.detail - 1]!;
    let is: string;
    try {
      is = at(d.minute, d.detail);
    } catch {
      return `after ${era.abbr} ends on ${at(engine.eraLast(era), 3)}: that ${what} is ${present()}`;
    }
    return `after ${era.abbr} ends on ${at(engine.eraLast(era), 3)}: that ${what} is ${is}`;
  }
}

/** The pattern of dates written in prose: a month and day, a month and year, or an Age and year. */
function proseDates(cal: ReturnType<WikiStore['calendar']>): RegExp | null {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const eras = cal.calendar.engine.eras.map((e) => esc(e.abbr)).filter(Boolean);
  if (!eras.length) return null;
  const era = `(?:${eras.join('|')})\\s+\\d[\\d,]*\\b`;
  const months = cal.definition.months.map((m) => esc(m.name));
  if (!months.length) return new RegExp(`\\b${era}`, 'gu');
  const month = `(?:${months.join('|')})`;
  const day = `\\d{1,2}(?:st|nd|rd|th)?\\b`;
  // W7a.5: “17th of Surion, 5A 931”, after its weekday or not (“Naelia, 17th of Surion, 5A 931”).
  const weekdays = (cal.definition.weekdays ?? []).map((w) => esc(w.name));
  const weekday = weekdays.length ? `(?:(?:${weekdays.join('|')}),?\\s+)?` : '';
  const of = `${weekday}\\d{1,2}(?:st|nd|rd|th)?\\s+of\\s+${month}(?:,?\\s*${era})?`;
  return new RegExp(`\\b(?:${of}|${month}\\s+${day}(?:,?\\s*${era})?|${month},?\\s+${era}|${era})`, 'gu');
}

/** Each month's most days (a leap day counted), by its name in lower case. */
function monthDays(cal: ReturnType<WikiStore['calendar']>): Map<string, number> {
  const def = cal.definition;
  const out = new Map<string, number>();
  def.months.forEach((m, i) => {
    const leap = (def.leapDays ?? []).filter((l) => l.month === i).length;
    out.set(m.name.toLowerCase(), m.length + leap);
  });
  return out;
}

function compile(patterns: readonly string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const p of patterns)
    try {
      out.push(new RegExp(p, 'giu'));
    } catch {
      // a pattern the owner saved that does not compile is refused on the Settings page; never here
    }
  return out;
}

// FB-102. A name or title can follow “former” in a biography. Check
// the surrounding sentence even for older, broader saved patterns.
const designTerms =
  /\b(?:archives?|archived|approved|superseded|revisions?|development pass(?:es)?|retired mechanics)\b/iu;

function firstMatch(res: readonly RegExp[], s: string, excluded?: Topic, approved?: Topic): string | null {
  for (const re of res) {
    for (const m of s.matchAll(re)) {
      if (excluded && excluded.index === m.index && excluded.text === m[0]) continue;
      if (approved && approved.index === m.index && approved.text === m[0]) continue;
      if (!/\bformer\b/iu.test(m[0]) || designTerms.test(s)) return m[0];
      break;
    }
  }
  return null;
}

interface Topic {
  readonly index: number;
  readonly text: string;
}

const bareTopic = /^[\p{L}\p{N}]+(?:(?:\s+|-)[\p{L}\p{N}]+)*$/u;
const singleWord = /^[\p{L}\p{N}]+$/u;
const clauseWords = /\b(?:and|nor|so|unless|except|if|when|because|although|which|that|whether)\b/iu;
const reviewClauseWords =
  /\b(?:but|yet|however|while|whereas|though|albeit|despite|notwithstanding|for|since|as|instead|rather|otherwise|nevertheless|nonetheless|conversely|also|still|then|thus|moreover|furthermore|plus)\b/iu;

/** FB-102: recognise a whole direct object or the final topic of an explicit source-exclusion list. */
function sourceExclusionTopic(sentence: string): Topic | undefined {
  if (sentence.endsWith('?')) return;
  const opening =
    /^This (?:source|document|reference) (?:does not (?:define|cover|include|describe|address)|excludes)\s+/iu.exec(
      sentence,
    );
  if (!opening) return;
  const index = opening[0].length;
  const objects = sentence
    .slice(index)
    .split(/;|(?:,\s*|\s+)(?:but|yet|whereas|while|although)\s+/iu, 1)[0]!
    .trimEnd()
    .replace(/[.!]$/u, '');
  if (clauseWords.test(objects)) return;
  const alternatives = objects.split(/,?\s+or\s+/iu);
  if (alternatives.length === 1 && bareTopic.test(objects)) return { index, text: objects };
  if (alternatives.length !== 2) return;
  const [preceding, last] = alternatives as [string, string];
  if (!bareTopic.test(last)) return;
  // Require single-word peers throughout. A multi-word entry anywhere before “or” could be a separate clause.
  if (!preceding.split(/,\s+/u).every((peer) => singleWord.test(peer))) return;
  return { index: index + objects.length - last.length, text: last };
}

export function canonPatternVersion(patterns: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(patterns)).digest('hex');
}

/** Offer review only for an exact, single match at the end of an explicit scope list. */
export function reviewableSourceTopic(
  block: string,
  sentence: string,
  phrase: string,
  patterns: readonly string[],
): Topic | undefined {
  if (!phrase || sentence.endsWith('…') || sentences(block).filter((s) => s === sentence).length !== 1)
    return;
  const objects = /^This source does not define (.+)\.$/iu.exec(sentence)?.[1];
  // Approval inspects the whole list. A conjunction or transition can put its final topic in a positive clause.
  if (!objects || clauseWords.test(objects) || reviewClauseWords.test(objects)) return;
  const alternatives = objects.split(/,?\s+or\s+/iu);
  if (alternatives.length !== 2 || alternatives[1] !== phrase || !bareTopic.test(phrase)) return;
  // Earlier multi-word topics may qualify only before any single-word entries. A second such topic
  // needs an explicit modifier rather than an unmarked clause. This only offers review, never suppression.
  const peers = alternatives[0]!.split(/,\s+/u);
  const firstSingle = peers.findIndex((peer) => singleWord.test(peer));
  if (
    firstSingle < 1 ||
    peers.length - firstSingle < 2 ||
    !peers.slice(firstSingle).every((peer) => singleWord.test(peer))
  )
    return;
  if (
    !bareTopic.test(peers[0]!) ||
    !peers.slice(1, firstSingle).every((peer) => /^new \p{L}+ \p{L}+s$/iu.test(peer))
  )
    return;
  const index = sentence.length - phrase.length - 1;
  const matches = compile(patterns);
  if (firstMatch(matches, sentence) !== phrase) return;
  for (const re of matches) {
    for (const m of sentence.matchAll(re)) if (m.index !== index || m[0] !== phrase) return;
  }
  return { index, text: phrase };
}

/** A stored, complete passage can prove the old hit was an excluded topic if its matching words occur only once. */
export function wasSourceExclusion({ text, note }: Hit): boolean {
  if (!note || note === 'heading' || text.endsWith('…')) return false;
  const topic = sourceExclusionTopic(text);
  return topic?.text === note && text.indexOf(note) === topic.index && text.lastIndexOf(note) === topic.index;
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…]["'”’)\]]*)\s+|\n+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

const DISMISSED_NOTE = (n: number) =>
  ` (${n} the owner dismissed before ${n === 1 ? 'is' : 'are'} left out.)`;
const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 157)}…` : s);
const count = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** The most passages and blocks a finding's details list (a generated ledger can hold thousands). */
const LISTED = 100;
const listed = (hits: readonly Hit[]) => {
  const blocks = [...new Set(hits.map((h) => h.block))];
  return {
    blocks: blocks.slice(0, LISTED),
    found: hits.slice(0, LISTED),
    total: hits.length,
    ...(blocks.length > LISTED ? { blocksTotal: blocks.length } : {}),
  };
};

function quote(hits: readonly Hit[]): string {
  const shown = hits
    .slice(0, QUOTED)
    .map((h) => `“${h.text}”${h.note ? ` (${h.note})` : ''} in ${h.block}`)
    .join('; ');
  return hits.length > QUOTED ? `${shown}; and ${hits.length - QUOTED} more` : shown;
}
