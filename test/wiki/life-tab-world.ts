/** FB-147: a person whose life is told in chapters, for the Life tab's tests. The names are invented. */
import { textDate } from '../../src/wiki/written-dates.js';
import type { WikiService } from '../../src/wiki/service.js';

export function addLifeTabWorld(svc: WikiService, slug: string) {
  const d = (text: string) => {
    const r = textDate(svc.calendar(slug), text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  const owner = { author: 'importer' };
  const fact = (subject: string, property: string, value: unknown, start?: string, end?: string) => ({
    op: 'set_fact',
    subject,
    property,
    value,
    ...(start ? { start: d(start) } : {}),
    ...(end ? { end: d(end) } : {}),
  });
  const link = (from: string, property: string, to: string, start?: string, end?: string, role?: string) => ({
    op: 'link',
    from,
    property,
    to,
    ...(role ? { role } : {}),
    ...(start ? { start: d(start) } : {}),
    ...(end ? { end: d(end) } : {}),
  });
  const { refs: r } = svc.edit(slug, owner, [
    { op: 'create_entity', ref: '$aria', type: 'character', name: 'Aria Vell', firstLife: '$one' },
    { op: 'create_entity', ref: '$two', type: 'incarnation', person: '$aria', name: 'Seren' },
    fact('$one', 'born', { date: d('5A 800') }),
    fact('$one', 'died', { date: d('5A 860') }),
    fact('$two', 'born', { date: d('5A 900') }),
    { op: 'create_entity', ref: '$tianluo', type: 'polity', name: 'Tianluo' },
    { op: 'create_entity', ref: '$empress', type: 'office', name: 'Empress of Tianluo' },
    { op: 'create_entity', ref: '$guild', type: 'institution', name: 'Guild of Lanterns' },
    { op: 'create_entity', ref: '$harbour', type: 'place', name: 'Lantern Harbour' },
    { op: 'create_entity', ref: '$mira', type: 'character', name: 'Mira Solenne', firstLife: '$miraLife' },
    { op: 'create_entity', ref: '$oren', type: 'character', name: 'Oren Tal', firstLife: '$orenLife' },
    // Offices, a title of the same words, a membership and a home.
    { ...link('$one', 'office', '$empress', '5A 832', '5A 858'), ref: '$office' },
    { ...fact('$one', 'title', { text: 'Empress of Tianluo' }, '5A 832', '5A 858'), ref: '$title' },
    { ...link('$one', 'member_of', '$guild', '5A 812', '5A 820'), ref: '$member' },
    { ...link('$one', 'residence', '$harbour', '5A 816'), ref: '$home' },
    { ...link('$one', 'allegiance', '$tianluo', '5A 846'), ref: '$sworn' },
    // People: adopted by Mira, married to Oren.
    { op: 'create_entity', ref: '$adoption', type: 'relationship', name: 'Mira Solenne & Aria' },
    { ...link('$adoption', 'participant', '$one', '5A 815', undefined, 'adopted daughter'), ref: '$adopted' },
    link('$adoption', 'participant', '$miraLife', undefined, undefined, 'adoptive mother'),
    fact('$adoption', 'phase', { text: 'Adopted by Mira Solenne, who raised her' }, '5A 815'),
    { op: 'create_entity', ref: '$marriage', type: 'relationship', name: 'Aria & Oren' },
    { ...link('$marriage', 'participant', '$one', '5A 845', '5A 855'), ref: '$wed' },
    link('$marriage', 'participant', '$oren'),
    fact('$marriage', 'phase', { text: 'Married' }, '5A 845', '5A 855'),
    // Events: one on the day of the adoption, three more.
    { op: 'create_entity', ref: '$rite', type: 'event', name: 'The adoption rite' },
    fact('$rite', 'date', { date: d('5A 815') }),
    link('$rite', 'participant', '$one'),
    ...['The lantern fire', 'The long winter', 'The harbour treaty'].flatMap((name, i) => [
      { op: 'create_entity', ref: '$ev' + i, type: 'event', name },
      fact('$ev' + i, 'date', { date: d(`5A ${817 + i}`) }),
      link('$ev' + i, 'participant', '$one'),
    ]),
    // The second life: an office again, and a divinity of the person's.
    link('$two', 'member_of', '$guild', '5A 910'),
    fact('$aria', 'divinity', { text: 'Goddess of lanterns' }, '5A 920'),
  ]);
  // The names of the first life: given name and surname changing separately.
  svc.edit(slug, owner, [{ op: 'rename_entity', entity: r.$one!, name: 'Aria Solenne', start: d('5A 815') }]);
  svc.edit(slug, owner, [{ op: 'rename_entity', entity: r.$one!, name: 'Kira Solenne', start: d('5A 830') }]);
  svc.edit(slug, owner, [{ op: 'rename_entity', entity: r.$one!, name: 'Kira Tal', start: d('5A 845') }]);
  return {
    aria: r.$aria!,
    one: r.$one!,
    two: r.$two!,
    office: r.$office!,
    title: r.$title!,
    member: r.$member!,
    home: r.$home!,
    sworn: r.$sworn!,
    adopted: r.$adopted!,
    wed: r.$wed!,
    rite: r.$rite!,
    empress: r.$empress!,
    mira: r.$mira!,
  };
}
