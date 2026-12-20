/** ADR 0159. Work on written words, never the Markdown syntax, link targets or identifiers. */
import { mapRuns, type BlockContent, type Inline } from './content.js';
import type { DocumentState, FactState } from './store.js';

type Kind =
  | 'names'
  | 'documents'
  | 'descriptions'
  | 'proseBlocks'
  | 'facts'
  | 'points'
  | 'questions'
  | 'images'
  | 'workstreams'
  | 'features'
  | 'fiction';
export interface Replacement {
  where: string;
  count: number;
}

export function replacementWords(result: string | null): string[] {
  const rows = result ? (JSON.parse(result) as { replacements?: Replacement[] }).replacements : undefined;
  return (rows ?? []).map(
    ({ count, where }) => `${count} ${count === 1 ? 'dash' : 'dashes'} replaced in ${where}`,
  );
}

const edge = (i: Inline | undefined) =>
  !i || i.type === 'break' ? '' : i.type === 'text' ? i.text : i.type === 'mention' ? i.words : 'x';

/** The Markdown serialiser escapes a leading hyphen. A backslash here would show up in the reader. */
export function replaceDashes(value: string, left = '', right = '') {
  if (!/[—–]/u.test(value)) return { out: value, count: 0 };
  let count = 0;
  let fence = '';
  const lines = value.split(/(\r\n|\r|\n)/);
  const out = lines
    .map((line, index) => {
      if (index % 2) return line;
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (marker?.[1]?.startsWith(fence) && !marker[2]!.trim()) fence = '';
        return line;
      }
      if (marker && !(marker[1]!.startsWith('`') && marker[2]!.includes('`'))) {
        fence = marker[1]!;
        return line;
      }
      return line.replace(/[—–]/gu, (dash: string, at: number) => {
        const before = line[at - 1] ?? (index === 0 ? left.at(-1) : undefined);
        const after = line[at + 1] ?? (index === lines.length - 1 ? right[0] : undefined);
        if (dash === '–' && !/\s/u.test((before ?? '') + (after ?? ''))) return dash;
        count++;
        return (before && !/\s|—/u.test(before) ? ' ' : '') + '-' + (after && !/\s/u.test(after) ? ' ' : '');
      });
    })
    .join('');
  return { out, count };
}

/** One report per application, including previews. */
export class Dashes {
  readonly counts: Partial<Record<Kind, number>> = {};
  private readonly locations = new Map<string, number>();
  get replacements(): Replacement[] {
    return Array.from(this.locations, ([where, count]) => ({ where, count }));
  }

  text(value: string, kind: Kind, where: string, left = '', right = ''): string {
    const { out, count } = replaceDashes(value, left, right);
    if (count) {
      this.counts[kind] = (this.counts[kind] ?? 0) + count;
      this.locations.set(where, (this.locations.get(where) ?? 0) + count);
    }
    return out;
  }

  fact(s: FactState, image: boolean): FactState {
    const where = `${s.property} of ${s.subject}`;
    const kind = image
      ? 'images'
      : ['name', 'alias', 'given_name', 'surname'].includes(s.property)
        ? 'names'
        : 'facts';
    return {
      ...s,
      ...(s.value.kind === 'text'
        ? { value: { ...s.value, text: this.text(s.value.text, kind, where) } }
        : {}),
      ...(s.note ? { note: this.text(s.note, 'facts', `note on ${where}`) } : {}),
      ...(s.side && 'text' in s.side ? { side: { text: this.text(s.side.text, 'facts', where) } } : {}),
    };
  }

  document(s: DocumentState): DocumentState {
    const kind = s.narrative ? 'fiction' : 'documents';
    const name = this.text(s.name, kind, `document “${s.name}”`);
    const narrative = s.narrative && { ...s.narrative };
    if (narrative)
      for (const key of ['title', 'place', 'continuity', 'status', 'override'] as const) {
        const value = narrative[key];
        if (value) narrative[key] = this.text(value, kind, `${name} (${key})`);
      }
    return {
      ...s,
      name,
      ...(narrative && s.folder ? { folder: this.text(s.folder, kind, `${name} (folder)`) } : {}),
      scope: s.scope.map((v) => this.text(v, kind, `${name} (scope)`)),
      ...(narrative ? { narrative } : {}),
    };
  }

  block(c: BlockContent, doc: { name: string; kind: string }): BlockContent {
    const kind =
      doc.kind === 'description' ? 'descriptions' : doc.kind === 'narrative' ? 'fiction' : 'proseBlocks';
    const prose = (s: string) => this.text(s, kind, doc.name);
    const out = mapRuns({ ...c }, (run) =>
      run.map((i, n) => {
        const words = (s: string) => this.text(s, kind, doc.name, edge(run[n - 1]), edge(run[n + 1]));
        if (i.type === 'text') return { ...i, text: words(i.text) };
        if (i.type === 'mention') return { ...i, words: words(i.words) };
        return i;
      }),
    );
    if (out.frames) out.frames = out.frames.map((f) => (f.title ? { ...f, title: prose(f.title) } : f));
    if (out.type === 'list' && out.collection?.title) out.collection = { title: prose(out.collection.title) };
    if (out.type === 'image') {
      if (out.alt) out.alt = this.text(out.alt, 'images', doc.name + ' (image caption)');
      if (out.title) out.title = this.text(out.title, 'images', doc.name + ' (image title)');
    }
    if ((out.type === 'timeline' || out.type === 'map') && out.caption) out.caption = prose(out.caption);
    return out;
  }

  question<T extends { context?: string | undefined; sides?: string[] | undefined }>(
    details: T,
    where: string,
  ) {
    return {
      ...details,
      ...(details.context ? { context: this.text(details.context, 'questions', where) } : {}),
      ...(details.sides ? { sides: details.sides.map((s) => this.text(s, 'questions', where)) } : {}),
    };
  }
}
