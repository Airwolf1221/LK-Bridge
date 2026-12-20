import type { WikiStore } from './store.js';

type Member = { uid: string; name: string; type: string; raw: string[] };
export const tagKey = (tag: string) => tag.trim().normalize('NFC').toLowerCase();

/** Keep the imported spelling. Count an entity just once even for old case variants. */
export function tagIndex(store: WikiStore, wiki: number) {
  const index = new Map<string, { tag: string; members: Map<number, Member> }>();
  for (const r of store.db
    .prepare<[number], { id: number; uid: string; name: string; type: string; tag: string }>(
      `SELECT e.id,e.uid,e.display_name name,e.type_key type,t.tag FROM tags t JOIN entities e ON e.id=t.entity_id AND e.wiki_id=t.wiki_id WHERE t.wiki_id=? AND e.deleted=0 ORDER BY e.id,t.tag`,
    )
    .all(wiki)) {
    const key = tagKey(r.tag);
    const group = index.get(key) ?? { tag: r.tag.trim(), members: new Map<number, Member>() };
    const member = group.members.get(r.id) ?? { uid: r.uid, name: r.name, type: r.type, raw: [] };
    member.raw.push(r.tag);
    group.members.set(r.id, member);
    index.set(key, group);
  }
  return index;
}
