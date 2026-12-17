/**
 * W4g.2 (ADR 0137, 2g): a text field converted to an entity field (a culture or a species written as words, made the
 * entity it names). The preview lists each distinct value with the entity proposed for it, matched by name or alias,
 * singular or plural (“Faerie” → Faeries), and how many facts hold it; values nothing matches, and values more than one
 * entity matches, are listed apart and never guessed. The operation (`convert_field`) is refused while any value is
 * unmapped; one revision converts every fact (in place: its uid, dates, status, sources and point kept) and changes the
 * field's kind; prose is untouched. A revert puts the text values and the field's kind back exactly.
 */
import { numberForms } from './checks/live.js';
import { normName } from './checks/names.js';
import { WikiError, type WikiStore } from './store.js';
import type { FieldDef, TypeDefinition } from './types.js';

export interface ConvertCandidate {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
}

export interface ConvertPreview {
  readonly type: string;
  readonly field: string;
  /** The field's kind now (text, or a vocabulary). */
  readonly from: string;
  /** The types the converted field may name. */
  readonly types: readonly string[];
  readonly facts: number;
  /** Values with one entity proposed for each. */
  readonly matched: readonly { value: string; facts: number; entity: ConvertCandidate }[];
  /** Values no entity of the types matches: map each to an entity, or to a stub to create. */
  readonly unmatched: readonly { value: string; facts: number }[];
  /** Values more than one entity matches: never guessed; choose one. */
  readonly ambiguous: readonly { value: string; facts: number; candidates: readonly ConvertCandidate[] }[];
}

/** The field a convert_field names, checked: a text or vocabulary field of the type, not shared by another type's lives. */
export function convertibleField(store: WikiStore, wikiId: number, type: string, field: string): FieldDef {
  const def: TypeDefinition | null = store.typeDef(wikiId, type);
  if (!def)
    throw new WikiError(
      'NOT_FOUND',
      `This wiki has no type “${type}” (its types: ${store.typeKeys(wikiId).join(', ')}).`,
    );
  const f = def.fields.find((x) => x.key === field);
  if (!f)
    throw new WikiError(
      'NOT_A_FIELD',
      `“${field}” is not a field of the type “${type}” (its fields: ${def.fields.map((x) => x.key).join(', ')}).`,
    );
  if (f.value !== 'text' && f.value !== 'enum')
    throw new WikiError(
      'INVALID',
      `${field} holds ${f.value === 'entity' ? 'entities already' : f.value}: only a field of text or a vocabulary is converted to entities.`,
    );
  if (f.level === 'incarnation' && type !== 'incarnation') {
    const others = store
      .typeKeys(wikiId)
      .filter((k) => k !== type && k !== 'incarnation')
      .filter((k) => {
        const d = store.typeDef(wikiId, k);
        return !!d?.incarnations && d.fields.some((x) => x.key === field && x.level === 'incarnation');
      });
    if (others.length)
      throw new WikiError(
        'INVALID',
        `${field} is a field of each life, shared with ${others.join(', ')}: their lives hold it too, so it cannot be converted for ${type} alone.`,
      );
  }
  return f;
}

/** The facts a conversion rewrites: the field's live text values on the type's entities (and their lives). */
export function factsToConvert(
  store: WikiStore,
  wikiId: number,
  type: string,
  f: FieldDef,
): { id: number; value: string }[] {
  const lives = f.level === 'incarnation' && type !== 'incarnation';
  return store.db
    .prepare<[number, string, string, string], { id: number; value: string }>(
      `SELECT f.id, f.value_text AS value FROM facts f JOIN entities e ON e.id = f.subject_id AND e.deleted = 0
         LEFT JOIN entities p ON p.id = e.person_id
        WHERE f.wiki_id = ? AND f.deleted = 0 AND f.property = ? AND f.value_kind IN ('text', 'enum')
          AND f.value_text IS NOT NULL AND (e.type_key = ? OR p.type_key = ?)
        ORDER BY f.id`,
    )
    .all(wikiId, f.key, type, lives ? type : '\u0000');
}

/** Every entity of the types by each of its names and aliases, in the singular and the plural. */
function candidatesByForm(
  store: WikiStore,
  wikiId: number,
  types: readonly string[],
): Map<string, ConvertCandidate[]> {
  const out = new Map<string, ConvertCandidate[]>();
  const rows = store.db
    .prepare<
      (string | number)[],
      { id: number; uid: string; name: string; type: string; other: string | null }
    >(
      `SELECT e.id, e.uid, e.display_name AS name, e.type_key AS type, f.value_text AS other
         FROM entities e LEFT JOIN facts f ON f.subject_id = e.id AND f.deleted = 0 AND f.property IN ('name', 'alias')
        WHERE e.wiki_id = ? AND e.deleted = 0 AND e.type_key IN (${types.map(() => '?').join(', ')})`,
    )
    .all(wikiId, ...types);
  for (const r of rows)
    for (const written of [r.name, r.other])
      if (written)
        for (const form of numberForms(written)) {
          const k = normName(form);
          const list = out.get(k) ?? [];
          if (!list.some((c) => c.uid === r.uid)) list.push({ uid: r.uid, name: r.name, type: r.type });
          out.set(k, list);
        }
  return out;
}

/** The entities a value may be: those of the types whose name or alias it is, singular or plural. */
export function matchesFor(byForm: Map<string, ConvertCandidate[]>, value: string): ConvertCandidate[] {
  const found = new Map<string, ConvertCandidate>();
  for (const form of numberForms(value))
    for (const c of byForm.get(normName(form)) ?? []) found.set(c.uid, c);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function checkTypesExist(store: WikiStore, wikiId: number, types: readonly string[]): void {
  const keys = store.typeKeys(wikiId);
  const unknown = types.filter((t) => !keys.includes(t));
  if (unknown.length)
    throw new WikiError(
      'INVALID',
      `This wiki has no type ${unknown.map((t) => `“${t}”`).join(', ')} (its types: ${keys.join(', ')}).`,
    );
}

export function previewConvert(
  store: WikiStore,
  wikiId: number,
  type: string,
  field: string,
  types: readonly string[],
): ConvertPreview {
  checkTypesExist(store, wikiId, types);
  const f = convertibleField(store, wikiId, type, field);
  const facts = factsToConvert(store, wikiId, type, f);
  const counts = new Map<string, number>();
  for (const x of facts) counts.set(x.value, (counts.get(x.value) ?? 0) + 1);
  const byForm = candidatesByForm(store, wikiId, types);
  const matched: { value: string; facts: number; entity: ConvertCandidate }[] = [];
  const unmatched: { value: string; facts: number }[] = [];
  const ambiguous: { value: string; facts: number; candidates: ConvertCandidate[] }[] = [];
  for (const [value, n] of [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const c = matchesFor(byForm, value);
    if (c.length === 1) matched.push({ value, facts: n, entity: c[0]! });
    else if (c.length === 0) unmatched.push({ value, facts: n });
    else ambiguous.push({ value, facts: n, candidates: c });
  }
  return {
    type,
    field,
    from: f.value === 'enum' ? 'vocabulary' : 'text',
    types,
    facts: facts.length,
    matched,
    unmatched,
    ambiguous,
  };
}
