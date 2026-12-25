/**
 * W3b amendment (ADR 0114): a draft's operations in words, for `wiki_revision show` and a preview (what each operation
 * will do, before anything is applied). A merge says that it merges, a fold that it folds, each naming where the old
 * uid will lead: never just "deletes".
 */
import type { Op } from './revisions.js';
import { typeOpWords } from './type-changes.js';

/** How a record a draft names is said: an existing record by its name, a `$ref` by what made it. */
export interface OpNamer {
  entity(ref: string): string;
  document(ref: string): string;
  descriptionOwner(ref: string): string | undefined;
  fact(ref: string): string;
  block(ref: string): string;
  other(ref: string): string;
  /** FB-137: the entity that holds a name (its name in words), if one does: a “not an entity” then holds for one revision. */
  nameHolder?(name: string): string | undefined;
}

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function valueWords(v: unknown, say: OpNamer): string {
  if (!v || typeof v !== 'object') return String(v);
  const o = v as Record<string, unknown>;
  if (typeof o.text === 'string') return `“${clip(o.text)}”`;
  if (typeof o.entity === 'string') return say.entity(o.entity);
  if (typeof o.number === 'number') return String(o.number);
  if (typeof o.enum === 'string') return o.enum;
  if (o.date) return 'a date';
  return JSON.stringify(v);
}

function contentWords(c: unknown): string {
  const words: string[] = [];
  const walk = (x: unknown) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) return x.forEach(walk);
    const o = x as Record<string, unknown>;
    if (typeof o.text === 'string') words.push(o.text);
    if (typeof o.words === 'string') words.push(o.words);
    for (const k of ['content', 'items', 'rows', 'cells']) if (k in o) walk(o[k]);
  };
  walk(c);
  const t = words.join('').replace(/\s+/g, ' ').trim();
  return t ? `“${clip(t)}”` : '(no words)';
}

/** One operation in words. */
/** FB-151: a ruling a revision records, in words, with its uid when it has one (a draft's op, or the stored ruling). */
export function rulingWords(uid: string | undefined, summary: string): string {
  return `records a ruling${uid ? ` ${uid}` : ''}: “${clip(summary, 100)}”`;
}

export function operationWords(op: Op, say: OpNamer): string {
  switch (op.op) {
    case 'use_entity':
      return `names ${say.entity(op.entity)} ${op.ref} (an entity that exists; nothing changes)`;
    case 'create_entity':
      return `creates ${op.type} “${op.name}”${op.ref ? ` as ${op.ref}` : ''}${op.uid ? ` (${op.uid})` : ''}${op.person ? `, a life of ${say.entity(op.person)}` : ''}`;
    case 'order_names':
      return `puts ${say.entity(op.entity)}’s names in order, without dates: ${op.names.map((n) => (/^f_/.test(n) ? n : `“${n}”`)).join(', then ')}`;
    case 'order_day':
      return `orders a day by hand: ${op.events.map((e) => say.entity(e)).join(', then ')}${op.ownerWords ? ' (the owner asked “' + op.ownerWords + '”)' : ''}`;
    case 'order_lives':
      return `renumbers ${say.entity(op.person)}’s lives, earliest first: ${op.lives.map((l) => say.entity(l)).join(', then ')}`;
    case 'add_tag':
      return `tags ${say.entity(op.entity)} ‘${op.tag}’`;
    case 'remove_tag':
      return `removes ‘${op.tag}’ from ${say.entity(op.entity)}`;
    case 'order_documents':
      return op.automatic
        ? `returns ${say.entity(op.entity)}’s documents to automatic order (a Core document first, then A–Z)`
        : `puts ${say.entity(op.entity)}’s documents in the order ${op.documents!.map((d) => say.document(d)).join(', then ')}`;
    case 'rename_entity':
      if (op.correction)
        return `corrects the name of ${say.entity(op.entity)} to “${op.name}”${op.nameKind ? ` (${op.nameKind})` : ''} (in place: the old words were never its name, so they are kept as neither a former name nor an alias)`;
      return op.retrospective
        ? `gives ${say.entity(op.entity)} the retrospective name “${op.name}”${op.nameKind ? ` (${op.nameKind})` : ''} from a date`
        : op.start
          ? `renames ${say.entity(op.entity)} “${op.name}”${op.nameKind ? ` (${op.nameKind})` : ''} from a date (a person’s life in force then, or a current life’s person, too, where it bore the same name)`
          : `retitles ${say.entity(op.entity)} “${op.name}” (an image’s title: undated, the old title kept as an alias)`;
    case 'retype': {
      const moved = Object.entries(op.fields ?? {});
      return `makes ${say.entity(op.entity)} a ${op.type}${moved.length ? `, moving its ${moved.map(([a, b]) => `${a} to ${b}`).join(', ')}` : ''}`;
    }
    case 'delete_entity':
      return op.redirect
        ? `deletes ${say.entity(op.entity)}; what refers to it, its uid and addresses will lead to ${say.entity(op.redirect)}`
        : op.plain
          ? `deletes ${say.entity(op.entity)}; what referred to it keeps its words, unlinked (facts naming it withdrawn, links and entries removed)`
          : `deletes ${say.entity(op.entity)} (it has no documents and nothing refers to it)`;
    case 'bin_image':
      return `puts the image ${say.entity(op.image)} in the bin (taken off everything that uses it; deleted for good when its wait ends unless reverted)`;
    case 'set_fact': {
      const kind = op.nameKind === undefined ? '' : ` (name kind: ${op.nameKind ?? 'unset'})`;
      // TOOL-4 (brief #337): a preview says the role and side it gives a fact, or takes away.
      const side =
        op.side === undefined
          ? ''
          : op.side === null
            ? ', no longer on a side'
            : `, on the side of ${'entity' in op.side ? say.entity(op.side.entity) : `“${clip(op.side.text)}”`}`;
      return op.fact
        ? `changes ${say.fact(op.fact)}${kind}${op.value ? ` to ${valueWords(op.value, say)}` : ''}${op.property ? ` (now ${op.property})` : ''}${op.role !== undefined ? (op.role === null ? ', no longer in a role' : `, as ${op.role}`) : ''}${side}`
        : `sets ${op.subject ? say.entity(op.subject) : '?'}’s ${op.property ?? '?'}${kind}${op.role ? ` (${op.role})` : ''}: ${valueWords(op.value, say)}${side}${op.ref ? ` as ${op.ref}` : ''}`;
    }
    case 'retract_fact':
      return `retracts ${say.fact(op.fact)}`;
    case 'link':
      return `links ${say.entity(op.from)} ${op.property} ${say.entity(op.to)}`;
    case 'set_link':
      return `${op.remove ? 'removes' : 'adds'} ${say.entity(op.from)}’s link (${op.rel === 'depends_on' ? 'depends on' : 'related'}) to ${[op.to ? say.entity(op.to) : null, op.document ? say.document(op.document) : null].filter(Boolean).join(', ')}`;
    case 'create_collection':
      return `makes the collection “${op.title}”${op.list ? `, a list of ${op.list.length}` : ', a saved query'}${op.ref ? ` as ${op.ref}` : ''}`;
    case 'change_collection':
      return `changes the collection ${say.other(op.collection)}${op.title ? `: “${op.title}”` : ''}${op.list ? `, its list now ${op.list.length}` : ''}${op.query ? ', its query' : ''}`;
    case 'delete_collection':
      return `deletes the collection ${say.other(op.collection)}`;
    case 'create_timeline':
      return `makes the saved timeline “${op.title}”, ${op.lanes.length} ${op.lanes.length === 1 ? 'lane' : 'lanes'}${op.ref ? ` as ${op.ref}` : ''}`;
    case 'change_timeline':
      return `changes the saved timeline ${say.other(op.timeline)}${op.title ? `: “${op.title}”` : ''}${op.lanes ? `, its lanes now ${op.lanes.length}` : ''}${op.from !== undefined || op.to !== undefined ? ', its range' : ''}`;
    case 'delete_timeline':
      return `deletes the saved timeline ${say.other(op.timeline)}`;
    case 'create_document':
      if (op.description && op.entity)
        return `writes the description of ${say.entity(op.entity)}${op.ref ? ` as ${op.ref}` : ''}`;
      return `creates document “${op.name}”${op.entity ? ` of ${say.entity(op.entity)}` : ''}${op.ref ? ` as ${op.ref}` : ''}`;
    case 'update_document':
      return op.deleted
        ? `deletes ${say.document(op.document)}`
        : `${op.name ? `renames ${say.document(op.document)} “${op.name}”` : `changes ${say.document(op.document)}`}${op.scope ? `${op.name ? ',' : ':'} its scope to ${op.scope.length ? op.scope.map((x) => `“${clip(x, 120)}”`).join(', ') : '(none)'}` : ''}`;
    case 'insert_block': {
      const owner = say.descriptionOwner(op.document);
      if (owner)
        return `changes the description of ${owner} by adding a ${op.content.type}: ${contentWords(op.content)}`;
      return `adds a ${op.content.type} to ${say.document(op.document)}: ${contentWords(op.content)}`;
    }
    case 'edit_block':
    case 'delete_block':
    case 'move_block': {
      const owner = say.descriptionOwner(op.block);
      const block = say.block(op.block);
      const action =
        op.op === 'edit_block'
          ? `edits ${block}: ${contentWords(op.content)}`
          : op.op === 'delete_block'
            ? `deletes ${block}`
            : `moves ${block}`;
      return owner ? `changes the description of ${owner} (${action})` : action;
    }
    case 'open_question':
      return `asks: “${clip(op.text, 100)}”${op.point ? ` (about ${say.other(op.point)})` : ''}`;
    case 'answer_question':
      return `answers ${say.other(op.question)}: “${clip(op.answer, 100)}”${op.ruling ? ` (a ruling: ${say.other(op.ruling)})` : ''}${op.settles ? ', settling the point it is about' : ''}`;
    case 'record_point':
      return `records an unresolved point on ${say.entity(op.entity)}: “${clip(op.text, 100)}”${op.items?.length ? ` (about ${op.items.length} fact${op.items.length === 1 ? '' : 's'} or blocks)` : ''}`;
    case 'edit_point':
      return `rewords ${say.other(op.point)}: “${clip(op.text, 100)}”`;
    case 'narrow_point':
      return `narrows ${say.other(op.point)} to ${op.items.length} fact${op.items.length === 1 ? '' : 's'} or blocks${op.text ? `: “${clip(op.text, 100)}”` : ''}`;
    case 'settle_point':
      return `settles ${say.other(op.point)}: “${clip(op.settlement, 100)}”${op.ruling ? ` (a ruling: ${say.other(op.ruling)})` : ''}`;
    case 'resolve_name':
      return op.entity
        ? `links the name “${op.name}” to ${say.entity(op.entity)}${op.blocks ? ` in ${op.blocks.length === 1 ? say.block(op.blocks[0]!) : `${op.blocks.length} blocks`}, in place` : ''}`
        : ((holder) =>
            holder
              ? `marks “${op.name}” not an entity for this revision only: ${holder} holds this name (${op.notEntity})`
              : `marks “${op.name}” not an entity: ${op.notEntity}`)(say.nameHolder?.(op.name));
    case 'create_ruling':
      return rulingWords(op.uid, op.summary);
    case 'open_contest':
      return `contests ${say.entity(op.subject)}’s ${op.property} between ${op.facts.length} facts`;
    case 'settle_contest':
      return `settles ${say.other(op.contest)}`;
    case 'rehome_document':
      return `moves ${say.document(op.document)} to ${say.entity(op.to)}${op.facts === 'keep' ? ' (its facts stay)' : ', with the facts it owns'}`;
    case 'merge_entities':
      return `merges ${say.entity(op.from)} into ${say.entity(op.into)} (its names become aliases); ${say.entity(op.from)}’s uid will redirect to ${say.entity(op.into)}`;
    case 'fold_entity':
      return `folds ${say.entity(op.from)} into ${say.entity(op.into)} as documents (its names are not added); ${say.entity(op.from)}’s uid will redirect to ${say.entity(op.into)}`;
    case 'retire_document':
      return `retires ${say.document(op.document)} (it stays in history; Revert restores it)${op.redirect ? `; links to it will lead to ${op.redirect.startsWith('d_') ? say.document(op.redirect) : say.entity(op.redirect)}` : ''}; the facts it owns move to ${op.facts ? say.document(op.facts.to) : 'its entity'}`;
    case 'add_image_note':
      return `pins a note on ${say.entity(op.image)}: “${clip(op.text, 100)}”${op.canon === true ? ' (what it marks is canon)' : op.canon === false ? ' (what it marks is not canon)' : ''}`;
    case 'edit_image_note':
      return `changes the note ${say.other(op.note)}${op.text ? `: “${clip(op.text, 100)}”` : ''}${op.region ? ', its region' : ''}${op.canon === true ? ', canon' : op.canon === false ? ', not canon' : op.canon === null ? ', a note only' : ''}`;
    case 'delete_image_note':
      return `deletes the note ${say.other(op.note)}`;
    case 'link_images':
      return `links ${say.entity(op.from)} to ${say.entity(op.to)} as ${op.rel === 'same_outfit' ? 'the same outfit' : op.rel === 'variant' ? 'a variant' : `a sequence${op.position !== undefined ? ` (place ${op.position + 1})` : ''}`}`;
    case 'unlink_images':
      return `unlinks ${say.entity(op.from)} and ${say.entity(op.to)} (${op.rel.replace('_', ' ')})`;
    // W5c.1 (ADR 0142): maps and their features.
    case 'create_map': {
      const places = op.places ?? (op.place ? [op.place] : []);
      return `starts the map ${say.entity(op.map)}${places.length ? ` of ${places.map((p) => say.entity(p)).join(', ')}` : ''}, on the image ${say.entity(op.image)}`;
    }
    case 'change_map': {
      const places = op.places ?? (op.place ? [op.place] : []);
      const parts = [
        op.image !== undefined ? 'a new base image' : '',
        op.place !== undefined || op.places !== undefined
          ? places.length
            ? `of ${places.map((p) => say.entity(p)).join(', ')}`
            : 'no place'
          : '',
        op.scale !== undefined
          ? op.scale
            ? `its scale (${op.scale.perPixel} ${op.scale.unit} a pixel)`
            : 'no scale'
          : '',
        op.speeds !== undefined ? `${op.speeds.length} named speed${op.speeds.length === 1 ? '' : 's'}` : '',
        op.painted !== undefined
          ? `${op.painted.length} painted political image${op.painted.length === 1 ? '' : 's'}`
          : '',
      ].filter(Boolean);
      return `changes the map ${say.entity(op.map)}${parts.length ? `: ${parts.join('; ')}` : ''}`;
    }
    case 'delete_map':
      return `deletes the map ${say.entity(op.map)}`;
    case 'add_feature':
      return `adds the ${op.type} “${clip(op.name ?? '(unnamed)')}” to ${say.entity(op.map)}${op.entity ? `, showing ${say.entity(op.entity)}` : ''}${op.meaning ? ` (${op.meaning})` : ''}`;
    case 'change_feature': {
      const parts = [
        op.name !== undefined ? `named “${clip(op.name)}”` : '',
        op.geometry !== undefined ? 'moved or reshaped' : '',
        op.style !== undefined ? 'restyled' : '',
        op.group !== undefined ? `group “${clip(op.group)}”` : '',
        op.entity !== undefined ? (op.entity ? `showing ${say.entity(op.entity)}` : 'unlinked') : '',
        op.meaning !== undefined ? `meaning ${op.meaning ?? 'nothing'}` : '',
        op.start !== undefined || op.end !== undefined || op.certainty !== undefined ? 'its period' : '',
        op.hidden !== undefined ? (op.hidden ? 'hidden' : 'shown') : '',
      ].filter(Boolean);
      return `changes the map feature ${say.other(op.feature)}${parts.length ? `: ${parts.join('; ')}` : ''}`;
    }
    case 'delete_feature':
      return `deletes the map feature ${say.other(op.feature)}`;
    case 'add_type':
    case 'add_field':
    case 'change_field':
    case 'remove_field':
    case 'change_type':
    case 'convert_field':
      return typeOpWords(op);
  }
}
