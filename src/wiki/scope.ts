/** ADR 0154. Capture ids at the history writers, including when Revert calls them.
 * No prose, fact values or private answers go on the dashboard stream. */
import { referencesOf } from './content.js';
import type { BlockState, DocumentRow, DocumentState, EntityState, FactState, WikiStore } from './store.js';

import type { Kind, Groups, WikiScope } from './scope-types.js';

export const SCOPE_LIMIT = 500;

export class RevisionScope {
  readonly result: WikiScope = {};
  private readonly seen = new Map<string, Set<string>>();
  constructor(private readonly store: WikiStore) {}
  private take(kind: keyof WikiScope | 'imageRead' | 'docRead', key: string) {
    let ids = this.seen.get(kind);
    if (!ids) this.seen.set(kind, (ids = new Set()));
    if (ids.has(key) || ids.size > SCOPE_LIMIT) return false;
    ids.add(key);
    if (ids.size > SCOPE_LIMIT) {
      if (kind === 'imageRead') {
        this.result.images =
          this.result.depicted =
          this.result.depictions =
          this.result.pages =
          this.result.entities =
            'many';
      } else if (kind === 'docRead') {
        this.result.owned =
          this.result.wikiDocuments =
          this.result.descriptions =
          this.result.pages =
          this.result.entities =
            'many';
      } else this.result[kind] = 'many';
      return false;
    }
    return true;
  }
  add(kind: Kind, uid: string | null | undefined) {
    if (uid && this.take(kind, uid)) {
      const list = (this.result[kind] ??= []);
      if (list !== 'many') list.push(uid);
    }
  }
  pair(kind: Groups, a: string, b: string) {
    if (this.take(kind, a + '/' + b)) {
      const list = (this.result[kind] ??= []);
      if (list !== 'many') list.push([a, b]);
    }
  }
  page(uid: string | null | undefined) {
    this.add('entities', uid);
    this.add('pages', uid);
  }
  entity(uid: string, a: EntityState | null, b: EntityState) {
    this.page(uid);
    if (b.type === 'event' || a?.type === 'event') this.add('events', uid);
    if (b.type === 'map' || a?.type === 'map') this.add('maps', uid);
    this.page(a?.person);
    this.page(b.person);
    if (b.type === 'image' || a?.type === 'image') this.image(uid);
    if (a && a.type !== b.type) this.add('retyped', uid);
    if (a && (a.slug !== b.slug || a.displayName !== b.displayName)) this.add('renamed', uid);
    if (a?.deleted && !b.deleted) this.add('restored', uid);
    if (b.deleted || b.redirect) {
      this.page(b.redirect);
      if (this.take('gone', uid)) {
        const list = (this.result.gone ??= []);
        if (list !== 'many') list.push([uid, b.redirect ?? null]);
      }
    }
  }
  fact(uid: string, f: FactState, image: boolean) {
    this.page(f.subject);
    this.pair('facts', f.subject, uid);
    if (f.property === 'name' || f.property === 'alias') this.add('names', f.subject);
    this.add('points', f.point);
    if (f.value.kind === 'entity') {
      this.page(f.value.entity);
      if (f.property === 'depicts') this.depiction(f.subject, f.value.entity);
    }
    if (image) this.image(f.subject);
  }
  private depiction(image: string, entity: string) {
    this.page(entity);
    this.add('depicted', entity);
    this.pair('depictions', image, entity);
  }
  image(uid: string) {
    if (!this.take('imageRead', uid)) return;
    this.add('images', uid);
    this.page(uid);
    this.tryRead(() => {
      for (const r of this.store.db
        .prepare<[string], { uid: string }>(
          "SELECT e.uid FROM facts f JOIN entities e ON e.id=f.value_entity WHERE f.subject_id=(SELECT id FROM entities WHERE uid=?) AND f.property='depicts' AND f.deleted=0 LIMIT 501",
        )
        .all(uid))
        this.depiction(uid, r.uid);
    });
  }
  document(uid: string, d: DocumentState) {
    this.page(d.entity);
    this.add('tabs', uid);
    this.owner(uid, d.entity, d.kind === 'description');
  }
  private owner(uid: string, entity: string | null, description: boolean) {
    if (!entity) this.add('wikiDocuments', uid);
    else {
      this.add('entities', entity);
      this.pair('owned', entity, uid);
      if (description) {
        this.add('descriptions', entity);
        this.page(entity);
      }
    }
  }
  block(uid: string, a: BlockState | null, b: BlockState, doc: DocumentRow, refs: string[]) {
    this.add('documents', b.document);
    this.tryRead(() => {
      if (this.take('docRead', doc.uid))
        this.owner(
          doc.uid,
          doc.entity_id === null ? null : this.store.uidOf('entity', doc.entity_id),
          doc.kind === 'description',
        );
      if (a && a.document !== b.document) {
        this.add('documents', a.document);
        this.pair('moved', a.document, uid);
        const old = this.store.document(a.document);
        this.owner(
          old.uid,
          old.entity_id === null ? null : this.store.uidOf('entity', old.entity_id),
          old.kind === 'description',
        );
      }
      const was = new Set(a && !a.deleted ? referencesOf(a.content).entities : []);
      const now = new Set(b.deleted ? [] : refs);
      for (const u of new Set([...was, ...now])) {
        this.add('mentions', u);
        if (was.has(u) !== now.has(u)) this.page(u);
      }
    });
    this.pair(
      b.deleted
        ? 'deleted'
        : !a || a.deleted
          ? 'inserted'
          : a.document !== b.document || a.position !== b.position
            ? 'moved'
            : 'changed',
      b.document,
      uid,
    );
  }
  /** Ancillary lookups must never make a write fail. Missing scope falls back to a visible refresh. */
  tryRead(read: () => void) {
    try {
      read();
    } catch {
      this.result.pages = 'many';
      this.result.documents = 'many';
    }
  }
  question(id: number) {
    this.tryRead(() => {
      this.add('questions', this.store.uidOf('question', id));
      const rows = this.store.db
        .prepare<[number], { item_kind: string; item_id: number }>(
          'SELECT item_kind,item_id FROM question_items WHERE question_id=? LIMIT 501',
        )
        .all(id);
      for (const r of rows) {
        const i = r.item_id;
        const entity =
          r.item_kind === 'entity'
            ? i
            : r.item_kind === 'fact'
              ? this.store.fact(i).subject_id
              : this.store.document(r.item_kind === 'block' ? this.store.block(i).document_id : i).entity_id;
        if (entity !== null) this.page(this.store.uidOf('entity', entity));
      }
      const point = this.store.question(id).point_id;
      if (point !== null) this.point(point);
    });
  }
  point(id: number) {
    this.tryRead(() => {
      const p = this.store.point(id);
      this.add('points', p.uid);
      this.page(this.store.uidOf('entity', p.entity_id));
    });
  }
}
