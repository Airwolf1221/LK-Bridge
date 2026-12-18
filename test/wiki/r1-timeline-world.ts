/**
 * R1.2 (ADR 0151): the timeline world (w5b1-timeline-world.ts) with the event categories seeded, as the start-up pass
 * seeds them, and some of its events given one (the rest stay uncategorised): the vertical timeline's tracks and
 * colours, for the jsdom tests and the browser tests' server.
 */
import type { WikiService } from '../../src/wiki/service.js';
import { markReviewed } from '../../src/wiki/review.js';
import { CATEGORIES_SEED_AUTHOR, EVENT_CATEGORIES, runUpgrades } from '../../src/wiki/upgrades.js';
import type { TimelineWorld } from './w5b1-timeline-world.js';

export const WORLD_CATEGORIES = {
  founding: 'Political',
  siege: 'Military',
  contested: 'Military',
  monthEvent: 'Military',
  approx: 'Personal',
  yearEvent: 'Religious & Divine',
} as const;

export function withCategories(svc: WikiService, slug: string, t: TimelineWorld): TimelineWorld {
  runUpgrades(svc, [EVENT_CATEGORIES]);
  svc.edit(
    slug,
    { author: 'owner', summary: 'Categories for the timeline world’s events' },
    Object.entries(WORLD_CATEGORIES).map(([k, category]) => ({
      op: 'set_fact' as const,
      subject: t[k as keyof typeof WORLD_CATEGORIES],
      property: 'category',
      value: { enum: category },
    })),
  );
  return t;
}

/**
 * The categories' seed revision marked reviewed, as the owner would on seeing it: for the tests of Review, which
 * expect a fresh start to leave nothing waiting but what they make. (The seed is meant to be on Review: it is the
 * bridge's revision, like the mention marks' repair.)
 */
export function seedReviewed(svc: WikiService, slug: string): number {
  const uids = svc.db
    .prepare<[string], { uid: string }>('SELECT uid FROM revisions WHERE author = ?')
    .all(CATEGORIES_SEED_AUTHOR)
    .map((r) => r.uid);
  return markReviewed(svc, slug, uids);
}
