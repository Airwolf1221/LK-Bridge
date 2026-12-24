/** P-08 (ADRs 0133–4). Read the evidence afresh, without assigning a culture to an outfit. */
import { judgeInterval } from './asof.js';
import { galleryImage, type Moment } from './gallery.js';
import { tileOf, type GalleryTile } from './gallery-page.js';
import { periodHeading, periodsHeading } from './period-heading.js';
import { resolve } from './reader.js';
import { readerHref } from './render.js';
import type { WikiService } from './service.js';
import { WikiError, type EntityRow, type FactRow } from './store.js';

const normal = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const link = (e: EntityRow) => ({ uid: e.uid, name: e.display_name, href: readerHref(e.slug) });
type Link = ReturnType<typeof link>;
type Wearer = Link & { basis: string | null };
type Piece = GalleryTile & { direct: boolean; wearers: Wearer[] };
type Group = { period: string; from: number; outfits: Link[]; images: Piece[] };

function cultureWords(svc: WikiService, culture: EntityRow) {
  // Only compare the complete facet value to culture labels. A second culture can claim the
  // same words even through an alias. Never search the names of the people wearing the clothes.
  const owners = new Map<string, Set<number>>();
  for (const { id, words } of svc.db
    .prepare<[number, number], { id: number; words: string }>(
      `
    SELECT e.id, coalesce(n.value_text,e.display_name) AS words
    FROM entities e LEFT JOIN facts n ON n.subject_id=e.id AND n.deleted=0 AND n.property IN ('name','alias')
    WHERE e.wiki_id=? AND e.type_key='culture' AND e.deleted=0
    UNION SELECT id,display_name FROM entities WHERE wiki_id=? AND type_key='culture' AND deleted=0`,
    )
    .all(culture.wiki_id, culture.wiki_id)) {
    const key = normal(words);
    const ids = owners.get(key) ?? new Set<number>();
    ids.add(id);
    owners.set(key, ids);
  }
  return (words: string) => {
    const ids = owners.get(normal(words));
    return !!normal(words) && ids?.size === 1 && ids.has(culture.id);
  };
}

const dated = (f: FactRow) => f.start_date !== null || f.end_date !== null;
// A dated link cannot explain an undated picture. Require coverage of the depicted
// period, even when a reader has narrowed the view to one day within it.
const covers = (f: FactRow, p: FactRow | null) =>
  !dated(f) ||
  (!!p &&
    f.start_lo <= p.start_lo &&
    f.end_hi >= p.end_hi &&
    judgeInterval(f, { lo: p.start_lo, hi: p.end_hi }) === 'true');

export function dress(svc: WikiService, slug: string, ref: string, q: Moment | null) {
  const culture = svc.store.entity(resolve(svc, slug, ref).uid);
  if (culture.type_key !== 'culture') throw new WikiError('INVALID', 'Choose a culture.');
  const matches = cultureWords(svc, culture);
  const query = svc.db.prepare<[number], FactRow>(`SELECT * FROM facts WHERE subject_id=? AND deleted=0
    AND property IN ('culture','born','died','worn_by','depicts','outfit','period','authority') ORDER BY id`);
  const cache = new Map<number, FactRow[]>();
  const facts = (id: number) => {
    const rows = cache.get(id) ?? query.all(id);
    cache.set(id, rows);
    return rows;
  };
  const sound = (f: FactRow) =>
    f.status === 'established' && !f.stale && f.contest_id === null && f.date_problem === null;
  function targets(id: number, property: string, period: FactRow | null) {
    return facts(id)
      .filter((f) => f.property === property && f.value_entity && sound(f) && covers(f, period))
      .map((f) => svc.store.entity(f.value_entity!))
      .filter((e) => !e.deleted && e.wiki_id === culture.wiki_id);
  }
  const lives = svc.db.prepare<[number], EntityRow>('SELECT * FROM entities WHERE person_id=? AND deleted=0');
  function membership(who: EntityRow, p: FactRow | null) {
    function possibleLife(l: EntityRow) {
      return (
        !p ||
        !facts(l.id).some(
          (f) =>
            sound(f) &&
            ((f.property === 'born' && f.value_lo !== null && f.value_lo >= p.end_hi) ||
              (f.property === 'died' && !f.end_date && f.value_hi !== null && f.value_hi <= p.start_lo)),
        )
      );
    }
    if (!possibleLife(who)) return null;
    const possible = lives.all(who.id).filter(possibleLife);
    const evidence = (id: number) => {
      for (const f of facts(id)) {
        if (!sound(f) || !covers(f, p)) continue;
        if (f.property === 'culture') {
          if (f.value_entity === culture.id) return 'Cultural belonging (linked culture)';
          if (f.value_text && matches(f.value_text))
            return 'Cultural belonging “' + f.value_text + '” (unique match)';
        }
      }
      return null;
    };
    // An unspecified incarnation must not borrow the belonging of just one possible life.
    return (
      evidence(who.id) ??
      (possible.length && possible.every((l) => evidence(l.id)) ? evidence(possible[0]!.id) : null)
    );
  }

  const groups = new Map<string, Group>();
  const candidates = svc.db
    .prepare<[number], { id: number }>(
      `
    SELECT DISTINCT i.entity_id AS id FROM images i JOIN facts o ON o.subject_id=i.entity_id
    WHERE i.wiki_id=? AND o.property='outfit' AND o.deleted=0 ORDER BY id`,
    )
    .all(culture.wiki_id);
  for (const { id } of candidates) {
    const authority = facts(id).findLast((f) => f.property === 'authority');
    if (
      !authority ||
      !sound(authority) ||
      !['approved_reference', 'alternative', 'mood'].includes(authority.value_text ?? '')
    )
      continue;
    const periods = facts(id).filter((f) => f.property === 'period' && dated(f));
    for (const p of periods.length ? periods : [null]) {
      if (p && (!sound(p) || (q && (p.start_lo >= q.hi || p.end_hi <= q.lo)))) continue;
      const direct = targets(id, 'depicts', p).some((e) => e.id === culture.id);
      const wearers = new Map<number, Wearer>();
      const outfits = new Map<number, Link>();
      for (const outfit of targets(id, 'outfit', p)) {
        if (outfit.type_key !== 'outfit') continue;
        const people = targets(outfit.id, 'worn_by', p).filter(
          (e) => e.person_id !== null || e.type_key === 'character',
        );
        const members = people.map((e) => ({ e, basis: membership(e, p) })).filter((m) => direct || m.basis);
        if (!direct && !members.length) continue;
        outfits.set(outfit.id, link(outfit));
        for (const { e, basis } of members) {
          const person = e.person_id ? svc.store.entity(e.person_id) : e;
          if (!wearers.get(person.id)?.basis) wearers.set(person.id, { ...link(person), basis });
        }
      }
      if (!outfits.size) continue;
      const g = galleryImage(svc, id, q);
      if (!g) continue;
      // UI-4 (ADR 0134): the same rule as the Gallery tab: dates by their dates, a short form by its words; an undated
      // sentence never makes a heading.
      const heading = p
        ? periodHeading(svc.store, culture.wiki_id, p)
        : periodsHeading(
            svc.store,
            culture.wiki_id,
            facts(id).filter((f) => f.property === 'period' && !dated(f) && sound(f)),
          );
      const period = heading?.label ?? 'Undated';
      const sorted = [...outfits.values()].sort(
        (a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid),
      );
      const key = JSON.stringify([g.authority, heading?.key ?? '', sorted.map((o) => o.uid)]);
      const group: Group = groups.get(key) ?? {
        period,
        // Dated earliest first, then forms, then the undated.
        from: heading?.dated ? heading.from : heading ? Number.MAX_SAFE_INTEGER - 1 : Number.MAX_SAFE_INTEGER,
        outfits: sorted,
        images: [],
      };
      if (!group.images.some((i) => i.uid === g.uid))
        group.images.push({ ...tileOf(svc, g), direct, wearers: [...wearers.values()] });
      groups.set(key, group);
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      a.from - b.from ||
      a.period.localeCompare(b.period) ||
      a.outfits[0]!.name.localeCompare(b.outfits[0]!.name),
  );
}
