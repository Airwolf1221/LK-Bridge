import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { periodFact } from '../../src/wiki/gallery-page.js';
import type { WikiService } from '../../src/wiki/service.js';

export async function dressWorld(svc: WikiService, slug: string, dir?: string, joined?: string) {
  const wiki = svc.wiki(slug).id;
  const membership = joined ? { start: periodFact(svc, wiki, joined).start } : {};
  const by = { author: 'importer' };
  const refs = svc.edit(slug, by, [
    { op: 'create_entity', type: 'culture', ref: '$c', name: 'Saffron Coast' },
    { op: 'create_entity', type: 'character', ref: '$a', name: 'Lian Wei', firstLife: '$l' },
    { op: 'create_entity', type: 'character', ref: '$b', name: 'Mira Sen', firstLife: '$m' },
    { op: 'set_fact', subject: '$l', property: 'culture', ...membership, value: { text: 'Saffron Coast' } },
    { op: 'set_fact', subject: '$m', property: 'culture', ...membership, value: { text: 'saffron coast' } },
    { op: 'create_entity', type: 'outfit', ref: '$coat', name: 'Processional coat' },
    { op: 'create_entity', type: 'outfit', ref: '$tunic', name: 'River tunic' },
    { op: 'link', from: '$coat', property: 'worn_by', to: '$l' },
    { op: 'link', from: '$coat', property: 'worn_by', to: '$b' },
    { op: 'link', from: '$tunic', property: 'worn_by', to: '$a' },
  ]).refs;
  for (const [name, outfit, date, authority, colour] of [
    ['Lantern procession', '$coat', '5A 901', 'approved_reference', '#804038'],
    ['Boat festival', '$tunic', '5A 914', 'approved_reference', '#20645e'],
    ['Winter embroidery', '$coat', '', 'approved_reference', '#364867'],
    ['Summer variation', '$tunic', '', 'alternative', '#875430'],
    ['Evening light', '$coat', '', 'mood', '#674268'],
    ['Unseen sketch', '$coat', '', 'unreviewed', '#444444'],
    ['Withdrawn sketch', '$coat', '', 'retired', '#999999'],
  ] as const) {
    const ops: unknown[] = [
      { op: 'create_entity', type: 'image', ref: '$i', name },
      { op: 'link', from: '$i', property: 'outfit', to: refs[outfit] },
      { op: 'set_fact', subject: '$i', property: 'authority', value: { enum: authority } },
    ];
    if (date) ops.push({ op: 'set_fact', subject: '$i', property: 'period', ...periodFact(svc, wiki, date) });
    if (!date) ops.push({ op: 'link', from: '$i', property: 'depicts', to: refs.$c });
    else
      for (const who of outfit === '$coat' ? ['$l', '$b'] : ['$a'])
        ops.push({ op: 'link', from: '$i', property: 'depicts', to: refs[who] });
    const image = svc.edit(slug, by, ops).refs.$i!;
    const hem = outfit === '$coat' ? 368 : 280;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="400">
 <rect width="320" height="400" fill="#f4ebdb"/>
 <g stroke="#d5a656" stroke-width="5" fill="${colour}">
 <path d="M125 38 Q160 70 195 38 L252 68 304 190 238 215 207 134 230 ${hem} H90 L113 134 82 215 16 190 68 68Z"/>
 <path d="M125 38 L183 142 V${hem} M195 38 L160 104 M24 171 L90 195 M296 171 L230 195 M96 ${hem - 18} H224" fill="none"/>
 <path d="M109 162 H211 V182 H109Z" fill="#55342b"/>
 <path d="M160 159 L175 172 160 185 145 172Z" fill="#fff4cc"/>
 </g></svg>`;
    const file = await sharp(Buffer.from(svg)).webp().toBuffer();
    const sha = createHash('sha256').update(file).digest('hex');
    if (dir) {
      const folder = join(dir, sha.slice(0, 2), sha.slice(2, 4));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, sha + '.webp'), file);
    }
    svc.db
      .prepare(
        "INSERT INTO image_files (sha256,bytes,width,height,mode,created_at) VALUES (?,?,320,400,'converted',0)",
      )
      .run(sha, file.length);
    svc.db
      .prepare('INSERT INTO images (entity_id,wiki_id,file_sha256) VALUES (?,?,?)')
      .run(svc.store.entity(image).id, wiki, sha);
  }
  return refs;
}
