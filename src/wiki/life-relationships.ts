/** Reader-only relationship reads. A junction is a relationship, never a pair of its members. */
import { describer, judge, type Describer } from './asof.js';
import { LifeSpans } from './checks/live.js';
import { POS_MAX, POS_MIN, type DateSpec, type Range } from './dates.js';
import { portraitAt } from './gallery.js';
import { imageUrlOf } from './images/store.js';
import { thumbUrlOf } from './images/thumbs.js';
import { factStatus, readerHref } from './render.js';
import type { WikiService } from './service.js';
import { WikiError, type EntityRow, type FactRow } from './store.js';

interface ParticipantRow extends FactRow {
  participant: string;
  participant_name: string;
  participant_slug: string;
  participant_type: string;
  ordinal: number | null;
}
interface Junction {
  uid: string;
  name: string;
  href: string;
  participants: ParticipantRow[];
  phases: FactRow[];
}

/** Find the junctions through the named records only. Fetch their facts in one batch, including ended
 * ones for comparison. For a dated read narrow by the index first, then judge each fact at full precision. */
export function junctions(svc: WikiService, records: number[], q?: Range) {
  const rows = svc.db
    .prepare<
      { records: string; hi: number; lo: number },
      ParticipantRow & { slug: string; display_name: string; relationship: string }
    >(
      `WITH nearby AS (
       SELECT DISTINCT subject_id FROM facts
       WHERE property='participant' AND deleted=0 AND value_entity IN (SELECT value FROM json_each(@records))
         AND start_lo < @hi AND end_hi > @lo
     )
     SELECT f.*, r.slug, r.display_name, r.uid AS relationship, p.uid AS participant,
            p.display_name AS participant_name, p.slug AS participant_slug, p.type_key AS participant_type, p.ordinal
     FROM nearby n JOIN entities r ON r.id=n.subject_id JOIN facts f ON f.subject_id=r.id
     LEFT JOIN entities p ON p.id=f.value_entity AND p.deleted=0
     WHERE r.type_key='relationship' AND r.deleted=0 AND f.deleted=0
       AND f.property IN ('participant','phase') AND f.start_lo < @hi AND f.end_hi > @lo
     ORDER BY r.id, f.start_lo, f.id`,
    )
    .all({ records: JSON.stringify(records), hi: q?.hi ?? POS_MAX, lo: q?.lo ?? POS_MIN });
  const groups = new Map<number, Junction>();
  for (const f of rows) {
    let group = groups.get(f.subject_id);
    if (!group) {
      group = {
        uid: f.relationship,
        name: f.display_name,
        href: readerHref(f.slug),
        participants: [],
        phases: [],
      };
      groups.set(f.subject_id, group);
    }
    if (f.property === 'phase') group.phases.push(f);
    else if (f.participant) group.participants.push(f);
  }
  return [...groups.values()];
}

/** The tab must also be reachable when only the open life has recorded participation. */
export function lifeHasRelationship(svc: WikiService, life: string, q: Range) {
  return !!svc.db
    .prepare<[string, number, number]>(
      `SELECT 1 FROM facts f JOIN entities r ON r.id=f.subject_id
     WHERE f.property='participant' AND f.value_entity=(SELECT id FROM entities WHERE uid=?) AND f.deleted=0
       AND r.type_key='relationship' AND r.deleted=0 AND f.start_lo < ? AND f.end_hi > ? LIMIT 1`,
    )
    .get(life, q.hi, q.lo);
}

export function relationshipDates(f: FactRow, say: Describer) {
  const text = (d: string | null) => (d ? say.date(JSON.parse(d) as DateSpec) : null);
  return { start: text(f.start_date), end: text(f.end_date) };
}

/** Only quote a paragraph explicitly under Personality, or the opening of a document of that name.
 * Never stitch sections together or silently drop an inline fact from a quotation. */
function personality(svc: WikiService, e: EntityRow) {
  const rows = svc.db
    .prepare<
      [number],
      { doc: string; name: string; uid: string; text: string; kind: string; embedded: number }
    >(
      `SELECT d.uid AS doc,d.name,b.uid,b.text,json_extract(b.content,'$.type') AS kind,
       EXISTS(SELECT 1 FROM refs WHERE from_kind='block' AND from_id=b.id AND to_kind='fact') AS embedded
     FROM documents d JOIN blocks b ON b.document_id=d.id
     WHERE d.entity_id=? AND d.kind='entity' AND d.deleted=0 AND b.deleted=0
       AND json_extract(b.content,'$.type') IN ('heading','paragraph')
     ORDER BY d.position,d.id,b.position,b.id`,
    )
    .iterate(e.id);
  let doc = '',
    inside = false;
  const exact = (s: string) => /^personality$/i.test(s.trim());
  for (const b of rows) {
    if (b.doc !== doc) {
      doc = b.doc;
      inside = exact(b.name);
    }
    if (b.kind === 'heading') inside = exact(b.text);
    else if (inside && !b.embedded && b.text.trim()) {
      const words = b.text.trim();
      const passage = words.length <= 280 ? words : words.slice(0, 280).replace(/\s+\S*$/, '') + '…';
      return { passage, href: `${readerHref(e.slug)}/${b.doc}#${b.uid}` };
    }
  }
  return null;
}

/** An explicit passage displaying the fact is a direct destination. Otherwise keep the owning document,
 * or the fact on its own relationship, even when the phase has ended. */
function phaseSource(svc: WikiService, f: FactRow) {
  const source = svc.db
    .prepare<[number], { slug: string | null; doc: string; block: string }>(
      `SELECT e.slug,d.uid AS doc,b.uid AS block FROM refs r JOIN blocks b ON b.id=r.from_id
       JOIN documents d ON d.id=b.document_id LEFT JOIN entities e ON e.id=d.entity_id
     WHERE r.to_kind='fact' AND r.to_id=? AND r.from_kind='block' AND b.deleted=0 AND d.deleted=0
       AND d.kind!='description' ORDER BY b.id LIMIT 1`,
    )
    .get(f.id);
  if (source)
    return (source.slug ? readerHref(source.slug) : '/ui/w/doc') + '/' + source.doc + '#' + source.block;
  if (f.document_id !== null) {
    const d = svc.store.document(f.document_id);
    if (!d.deleted && d.kind === 'entity' && d.entity_id !== null)
      return readerHref(svc.store.entity(d.entity_id).slug) + '/' + d.uid;
  }
  return null;
}

export function compareLives(svc: WikiService, slug: string, uid: string) {
  const wiki = svc.wiki(slug);
  const person = svc.store.entity(uid);
  if (person.wiki_id !== wiki.id || person.deleted) throw new WikiError('NOT_FOUND', 'Person not found.');
  const lives = svc.db
    .prepare<[number], EntityRow>('SELECT * FROM entities WHERE person_id=? AND deleted=0 ORDER BY ordinal')
    .all(person.id);
  if (lives.length < 2) throw new WikiError('INVALID', 'Choose a person with several lives.');
  const groups = junctions(svc, [person.id, ...lives.map((l) => l.id)]);
  const spans = new LifeSpans(svc.store, wiki.id);
  const say = describer(svc.store, wiki.id);
  const overall = { lo: POS_MIN, hi: POS_MAX };
  function record(e: EntityRow) {
    const span = spans.existence(e.id);
    const range = { lo: span?.begin?.range.lo ?? POS_MIN, hi: span?.end?.range.hi ?? POS_MAX };
    const portrait = e.person_id !== null ? portraitAt(svc, [e.id], range) : null;
    const relationships = groups.flatMap(({ participants, phases, ...group }) => {
      const own = participants.filter((p) => p.value_entity === e.id);
      if (!own.length) return [];
      const entries = phases.flatMap((f, i) => {
        // Each participation has its own bounds. A gap between two terms is not a single long term.
        const matches = own.flatMap((p) => {
          const q = { lo: Math.max(range.lo, p.start_lo), hi: Math.min(range.hi, p.end_hi) };
          if (q.lo >= q.hi) return [];
          const j = judge(svc.store, f, q, say);
          return j.truth === 'false' ? [] : [j];
        });
        const standing = matches.find((j) => j.truth === 'true') ?? matches[0];
        if (!standing) return [];
        const v = svc.factView(f, say);
        const next = phases[i + 1];
        const between =
          next &&
          f.end_date &&
          next.start_date &&
          f.end_hi <= next.start_lo &&
          ['exact', 'month', 'year'].includes((JSON.parse(f.end_date) as DateSpec).kind) &&
          ['exact', 'month', 'year'].includes((JSON.parse(next.start_date) as DateSpec).kind)
            ? { from: v.end!, to: relationshipDates(next, say).start! }
            : null;
        return [
          {
            fact: f.uid,
            phase: f.value_text ?? '',
            start: v.start,
            end: v.end,
            ...standing,
            status: factStatus(v),
            source: phaseSource(svc, f),
            note: v.note,
            between,
          },
        ];
      });
      return [
        {
          ...group,
          roles: own.map((p) => ({
            fact: p.uid,
            role: p.role,
            ...relationshipDates(p, say),
            ...judge(svc.store, p, overall, say),
            status: factStatus(svc.factView(p, say)),
          })),
          phases: entries,
        },
      ];
    });
    return {
      uid: e.uid,
      name: e.display_name,
      ordinal: e.ordinal,
      href: readerHref(e.slug),
      born: span?.begin?.date ?? null,
      died: span?.end?.date ?? null,
      portrait: portrait
        ? {
            name: portrait.name,
            src: thumbUrlOf(portrait.sha, 320),
            full: imageUrlOf(portrait.sha),
            uid: portrait.uid,
          }
        : null,
      description: svc.descriptionOf(e.id)?.text ?? null,
      personality: personality(svc, e),
      relationships,
    };
  }
  return { person: record(person), lives: lives.map(record) };
}
