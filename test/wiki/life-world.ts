/** Fictional test records for P-07 and P-09. Only the names come from the owner's examples. */
import { textDate } from '../../src/wiki/written-dates.js';
import type { WikiService } from '../../src/wiki/service.js';

export function addLifeWorld(svc: WikiService, slug: string, sha = '6a'.repeat(32), bytes = 100) {
  function year(n: number) {
    const d = textDate(svc.calendar(slug), '5A ' + n);
    if ('why' in d) throw new Error(d.why);
    return d.date;
  }
  const fact = (subject: string, property: string, value: unknown) => ({
    op: 'set_fact',
    subject,
    property,
    value,
  });
  const part = (from: string, to: string, role: string) => ({
    op: 'link',
    from,
    to,
    property: 'participant',
    role,
  });
  const phase = (text: string, start: number, end?: number) => ({
    ...fact('$bond', 'phase', { text }),
    start: year(start),
    ...(end ? { end: year(end) } : {}),
  });
  const textBlock = (document: string, text: string) => ({
    op: 'insert_block',
    document,
    content: { type: 'paragraph', content: [{ type: 'text', text }] },
  });
  const description = (entity: string, text: string) => [
    { op: 'create_document', entity, name: 'Description', description: true, ref: entity + 'desc' },
    textBlock(entity + 'desc', text),
  ];
  const people = ['Ren Guji', 'Zhuang Fangyi', 'Tarek of Red Ford', 'Jin', 'Shen'];
  const { refs: r } = svc.edit(slug, { author: 'importer' }, [
    { op: 'create_entity', ref: '$person', type: 'character', name: 'Yue Bailu', firstLife: '$first' },
    { op: 'create_entity', ref: '$second', type: 'incarnation', person: '$person', name: 'Tamamo-no-Mae' },
    { op: 'create_entity', ref: '$third', type: 'incarnation', person: '$person', name: 'Tamamo' },
    fact('$first', 'born', { date: year(811) }),
    fact('$first', 'died', { date: year(849) }),
    fact('$second', 'born', { date: year(852) }),
    fact('$second', 'died', { date: year(900) }),
    fact('$third', 'born', { date: year(902) }),
    ...description('$person', 'Keeper of the three seals.'),
    ...description('$first', 'Captain of the river guard.'),
    ...description('$second', 'An envoy at the winter court.'),
    ...description('$third', 'Warden of the eastern gate.'),
    { op: 'create_document', ref: '$core', entity: '$first', name: 'Core' },
    {
      op: 'insert_block',
      document: '$core',
      content: { type: 'heading', level: 2, content: [{ type: 'text', text: 'Personality' }] },
    },
    { ...textBlock('$core', 'She trusts her brother with the keys.'), ref: '$passage' },
    { op: 'create_document', ref: '$temper', entity: '$second', name: 'Personality' },
    textBlock('$temper', 'She keeps her own counsel.'),
    { op: 'create_document', ref: '$other', entity: '$third', name: 'Writings' },
    textBlock('$other', 'Not a personality passage.'),
    { op: 'create_entity', ref: '$picture', type: 'image', name: 'Bailu in the river guard' },
    { op: 'link', from: '$picture', property: 'depicts', to: '$first' },
    fact('$picture', 'authority', { enum: 'approved_reference' }),
    ...people.map((name, i) => ({
      op: 'create_entity',
      ref: '$p' + i,
      type: 'character',
      name,
      firstLife: '$l' + i,
    })),
    { op: 'create_entity', ref: '$bond', type: 'relationship', name: 'The river oath' },
    { ...part('$bond', '$first', 'sister'), start: year(832), end: year(849) },
    { ...part('$bond', '$second', 'envoy'), start: year(862), end: year(900) },
    { ...part('$bond', '$third', 'sister'), start: year(913) },
    part('$bond', '$p0', 'brother'),
    { ...phase('Shared command', 832, 846), ref: '$early' },
    phase('Estranged', 862, 900),
    phase('Truce', 913, 925),
    phase('Joint command', 926),
    { op: 'create_document', entity: '$bond', name: 'Oath', ref: '$source' },
    { op: 'create_entity', ref: '$battle', type: 'event', name: 'Battle of the river gate' },
    fact('$battle', 'date', { date: year(848) }),
    part('$battle', '$first', 'captain'),
    { op: 'create_entity', ref: '$council', type: 'relationship', name: 'Winter council' },
    { ...part('$council', '$third', 'warden'), start: year(913) },
    ...people.map((_, i) => ({
      ...part('$council', '$p' + i, i === 1 ? 'speaker' : 'delegate'),
      ...(i === 1 ? { end: { kind: 'unknown', after: year(919) } } : {}),
    })),
    { op: 'create_entity', ref: '$office', type: 'relationship', name: 'The eastern watch' },
    part('$office', '$p0', 'commander'),
    part('$office', '$p2', 'scout'),
    { op: 'create_entity', ref: '$embassy', type: 'relationship', name: 'The northern embassy' },
    part('$embassy', '$p1', 'scribe'),
    part('$embassy', '$p3', 'envoy'),
  ]);
  const source = svc.edit(slug, { author: 'importer' }, [
    {
      op: 'insert_block',
      ref: '$block',
      document: r.$source!,
      content: { type: 'paragraph', content: [{ type: 'fact', fact: r.$early! }] },
    },
  ]).refs.$block!;
  svc.db
    .prepare(
      "INSERT INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, ?, 320, 400, 'converted', 0)",
    )
    .run(sha, bytes);
  svc.db
    .prepare('INSERT INTO images (entity_id,wiki_id,file_sha256) VALUES (?,?,?)')
    .run(svc.store.entity(r.$picture!).id, svc.wiki(slug).id, sha);
  return {
    person: r.$person!,
    first: r.$first!,
    second: r.$second!,
    third: r.$third!,
    bond: r.$bond!,
    council: r.$council!,
    source,
    passage: r.$passage!,
    picture: r.$picture!,
    brother: r.$p0!,
  };
}
