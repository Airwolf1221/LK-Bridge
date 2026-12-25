/**
 * W1 (ADR 0104): helpers for the wiki's tests. Every test builds its own in-memory wiki over Arkona's calendar as
 * LegendKeeper defines it (test/fixtures/calendar/oracle.json): no LegendKeeper, no bridge database.
 */
import {
  EVENT_TITLES_AUTHOR,
  eventTitlesDone,
  runEventTitlesUndated,
} from '../../src/wiki/event-titles-undated.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seededRandom } from '../../src/wiki/ids.js';
import { IMPORT_TYPES } from '../../src/wiki/types.js';
import { markReviewed } from '../../src/wiki/review.js';
import { WikiService } from '../../src/wiki/service.js';
import { CHECKLISTS_AUTHOR, INVERSE_LABELS, NAMING_CULTURE } from '../../src/wiki/upgrades.js';
import { ARTISTS_PASS_AUTHOR } from '../../src/wiki/images/artists-pass.js';
import { KUMIKAN_YEAR_NAME } from '../../src/wiki/kumikan-year.js';

export const ARKONA_CALENDAR = (
  JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../fixtures/calendar/oracle.json'), 'utf8'),
  ) as {
    calendar: Record<string, unknown>;
  }
).calendar;

export const WIKI = 'arkona';

/**
 * A fresh wiki in memory, with a fixed clock and seeded uids (deterministic). W3b (ADR 0114): the live checks are off
 * unless asked for, because these tests' seed worlds stand for imported content (prose with names nobody has linked yet,
 * places and polities sharing a name), which the import writes unchecked; the W3b tests ask for them (`checkedWiki`).
 */
export function freshWiki(seed = 1, o: { liveChecks?: boolean } = {}): WikiService {
  let t = Date.UTC(2026, 11, 12);
  const svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(seed),
    liveChecks: o.liveChecks ?? false,
  });
  svc.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  return svc;
}

/** A fresh wiki with the live checks on, as the bridge runs it (W3b). */
export const checkedWiki = (seed = 1): WikiService => freshWiki(seed, { liveChecks: true });

/**
 * W3b.2: a checked wiki with the import's types (species, culture, image, aliases on every type), as the live wiki has
 * them (the import that defined them went in W7a.3).
 */
export function importTypedWiki(seed = 1, o: { liveChecks?: boolean } = {}): WikiService {
  const w = freshWiki(seed, { liveChecks: o.liveChecks ?? true });
  for (const [key, def] of Object.entries(IMPORT_TYPES)) w.defineType(WIKI, key, def, { approved: true });
  return w;
}

/** A day of a KCY year, by month id (`jan` is Kumikas, `feb` Isar, …). */
export const day = (year: number, month: string, d: number) => ({
  kind: 'exact' as const,
  year,
  month,
  day: d,
});
export const yearOf = (year: number) => ({ kind: 'year' as const, year });
export const at = (event: string) => ({ kind: 'event' as const, event });

/**
 * E1 (ADR 0146): a bridge's first start seeds the types' enrichment checklists in one revision by the bridge, which waits
 * on Review for the owner. A test whose bridge must start with nothing waiting on Review marks it reviewed (as the owner
 * would); returns how many it marked.
 */
export function reviewSeededChecklists(svc: WikiService): number {
  return reviewSeed(svc, CHECKLISTS_AUTHOR);
}

/** Only fixtures that require an empty Review queue acknowledge the new field on startup. */
export function reviewNamingCulture(svc: WikiService): number {
  return reviewSeed(svc, 'bridge (' + NAMING_CULTURE.name + ')');
}

/**
 * FB-135: the start-up pass that gives entity fields their reverse labels is the bridge's, so its revision waits on
 * Review for the owner. Only fixtures that require an empty Review queue mark it reviewed.
 */
export function reviewInverseLabels(svc: WikiService): number {
  return reviewSeed(svc, 'bridge (' + INVERSE_LABELS.name + ')');
}

/**
 * FB-148: the start-up pass that gives images their credits (and moves the artists out of titles) is the bridge's, so its
 * revision waits on Review for the owner. Only fixtures that require an empty Review queue mark it reviewed.
 */
export function reviewImageCredits(svc: WikiService): number {
  return reviewSeed(svc, ARTISTS_PASS_AUTHOR);
}

/**
 * CAL-1 (ADR 0163): a start gives the Kumikan calendar's Highsun and Redfall thirty days. A test about something else
 * that starts a bridge on an Arkona world keeps the calendar it was written for: the pass is marked as done before the
 * start (nothing else about the world changes). Returns the wiki, for chaining.
 */
export function keepCalendar<T extends WikiService>(svc: T): T {
  svc.db
    .prepare("INSERT OR IGNORE INTO wiki_upgrades (name, applied_at, report) VALUES (?, 0, '{}')")
    .run(KUMIKAN_YEAR_NAME);
  return svc;
}

/**
 * FB-144 (issue #270): the start-up pass that undates events' titles is the bridge's, so its revision waits on Review for
 * the owner. It runs after the start, in steps: this waits for it to finish, then marks its revision reviewed (only
 * fixtures that require an empty Review queue). Returns how many it marked.
 */
export async function reviewEventTitles(svc: WikiService): Promise<number> {
  await runEventTitlesUndated(svc);
  for (let i = 0; i < 500 && !eventTitlesDone(svc); i++) await new Promise((r) => setImmediate(r));
  return reviewSeed(svc, EVENT_TITLES_AUTHOR);
}

function reviewSeed(svc: WikiService, author: string): number {
  let n = 0;
  for (const r of svc.db
    .prepare<[string], { uid: string; slug: string }>(
      'SELECT r.uid, w.slug FROM revisions r JOIN wikis w ON w.id = r.wiki_id WHERE r.author = ? ORDER BY r.id',
    )
    .all(author))
    n += markReviewed(svc, r.slug, [r.uid]);
  return n;
}
