/**
 * W4b.2 (ADR 0121): LegendKeeper frozen in primary. The owner's decision of 14 December: at switch-over LegendKeeper's AI
 * REPOSITORY is frozen, so in primary nothing may write to it (until W6). The bridge therefore stops its LegendKeeper
 * automation (OPS4: the nightly full snapshot too, the last one kept), and the dashboard's LegendKeeper-era actions are
 * refused (their pages say so and offer none). W7a.2 (ADR 0145) removed the
 * withdrawn tools, the stopped jobs and most of the refused actions; W7a.5 the job engine and the proposals, the last of
 * them (no LegendKeeper-era action is left to refuse).
 */
import type { Db } from '../db/open.js';

/** The notice bridge_info and the dashboard give of the freeze. */
export function frozenNotice(since: number | null): string {
  const when =
    since === null
      ? 'the switch-over'
      : new Date(since).toLocaleDateString('en-GB', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          timeZone: 'Europe/London',
        });
  return `LegendKeeper is frozen since ${when}: the wiki is primary.`;
}

/** When the wiki file became primary: the earliest `primary_since` of its wikis (null before the first primary start). */
export function primarySinceOf(db: Db | null | undefined): number | null {
  if (!db) return null;
  try {
    return db.prepare<[], { t: number | null }>('SELECT MIN(primary_since) AS t FROM wikis').get()?.t ?? null;
  } catch {
    return null;
  }
}
