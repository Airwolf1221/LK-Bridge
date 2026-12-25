/**
 * W4c.3 (ADR 0124): `wiki_collection`, collections for agents (design topic 4 C; src/wiki/collections.ts). Collections
 * are the owner's: an agent reads them freely, and makes or changes one only when the owner asked for it in the
 * conversation. Each make or change is an ordinary revision (on Review, with Revert), not canon.
 */
import * as z from 'zod';
import type { McpToolProvider } from '../server.js';
import { collectionsOf, listCollections, readCollection } from '../../wiki/collections.js';
import {
  collectionChangedSince,
  collectionQuerySchema,
  collectionRow,
  stateOf,
} from '../../wiki/collection-store.js';
import { readDate } from '../../wiki/reader.js';
import { WikiError } from '../../wiki/store.js';
import { defineTool } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import type { FictionKit } from './wiki-fiction.js';

const ref = (what: string) => z.string().min(1).max(300).describe(what);

const itemArg = z
  .object({
    entity: ref('An entity (uid, address or name).'),
    note: z.string().min(1).max(500).optional().describe('The note shown beside it.'),
  })
  .strict();

export function wikiCollectionTool(
  _deps: ToolDeps,
  kit: Pick<FictionKit, 'write' | 'read' | 'run' | 'entityOf'>,
): McpToolProvider {
  return defineTool({
    name: 'wiki_collection',
    title: 'The owner’s collections: list, read, make, change',
    access: 'write',
    description:
      'Collections are the owner’s curated lists (entities in order, each with a note) and saved queries (Browse’s filters, read as of a date). list and read are always allowed (read: its entities with their header facts, as of asOf). make and change ONLY when the owner asked for it in this conversation: never on your own initiative, never to organise your own work. change: title, description, list (given whole, in order), query, add/remove entities, or delete. A whole list, a query or a delete needs the version you read (read or list gives it): an older one is refused, showing what changed since; add and remove need none. Each is a revision on Review with Revert; not canon. Cost: none (the wiki only).',
    inputSchema: z.object({
      action: z.enum(['list', 'read', 'make', 'change']),
      collection: ref('read, change: the collection (co_…).').optional(),
      entity: ref('list: only the lists this entity is in.').optional(),
      asOf: z.string().min(1).max(100).optional().describe('read: the date (default: the reader’s).'),
      offset: z.number().int().min(0).optional(),
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).optional(),
      list: z.array(itemArg).max(1000).optional().describe('make, change: the entities in order (whole).'),
      query: collectionQuerySchema.optional().describe('make, change: Browse’s filters.'),
      add: z.array(itemArg).max(100).optional().describe('change: added at the end of a list.'),
      remove: z.array(ref('An entity')).max(100).optional().describe('change: taken out of a list.'),
      delete: z.literal(true).optional().describe('change: delete the collection.'),
      version: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('change: the version you read (read or list gives it); needed with list, query or delete.'),
      summary: z.string().min(1).max(300).optional(),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        list: ['entity'],
        read: ['collection', 'asOf', 'offset'],
        make: ['title', 'description', 'list', 'query', 'summary'],
        change: [
          'collection',
          'title',
          'description',
          'list',
          'query',
          'add',
          'remove',
          'delete',
          'version',
          'summary',
        ],
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a, ctx) => {
      if (a.action === 'list')
        return kit.read(a, (c) =>
          a.entity
            ? collectionsOf(c.svc, c.slug, c.svc.resolveMention(c.slug, a.entity))
            : listCollections(c.svc, c.slug),
        );
      if (a.action === 'read')
        return kit.read(a, (c) => {
          if (!a.collection) throw new WikiError('INVALID', 'read needs the collection (co_…).');
          return readCollection(c.svc, c.slug, a.collection, readDate(c.svc, c.slug, a.asOf), {
            ...(a.offset !== undefined ? { offset: a.offset } : {}),
          });
        });
      return kit.write(a, (c) => {
        const items = (xs: readonly { entity: string; note?: string | undefined }[]) =>
          xs.map((i) => ({ entity: kit.entityOf(c, i.entity), ...(i.note ? { note: i.note } : {}) }));
        const memberOf = (q: z.infer<typeof collectionQuerySchema>) =>
          q.memberOf ? { ...q, memberOf: kit.entityOf(c, q.memberOf) } : q;
        if (a.action === 'make') {
          if (!a.title) throw new WikiError('INVALID', 'make needs a title.');
          if ((a.list === undefined) === (a.query === undefined))
            throw new WikiError('INVALID', 'make needs a list or a query (one of them).');
          return kit.run(
            c,
            ctx,
            [
              {
                op: 'create_collection',
                ref: '$collection',
                title: a.title,
                ...(a.description !== undefined ? { description: a.description } : {}),
                ...(a.list ? { list: items(a.list) } : {}),
                ...(a.query ? { query: memberOf(a.query) } : {}),
              },
            ],
            { summary: a.summary ?? `Made the collection “${a.title}” (the owner asked)` },
          );
        }
        if (!a.collection) throw new WikiError('INVALID', 'change needs the collection (co_…).');
        const row = collectionRow(c.svc.store, a.collection);
        const s = stateOf(row);
        // TOOL-9 (brief #342, ADR 0124): a whole list, a query or a delete is checked against the version the agent
        // read, never the one read here, so an older list cannot silently take out what another agent added since.
        const whole = a.list !== undefined || a.query !== undefined || a.delete === true;
        if (whole && a.version === undefined)
          throw new WikiError(
            'INVALID',
            `${a.delete ? 'delete' : a.list ? 'A whole list' : 'A query'} needs the version you read (wiki_collection read or list gives it). add and remove need none.`,
          );
        if (a.version !== undefined && a.version !== row.version)
          throw new WikiError(
            'CONFLICT',
            `The collection “${s.title}” has changed since version ${a.version} (it is at ${row.version} now): read it again, then make your change on what it holds now.`,
            { collection: row.uid, changedSince: collectionChangedSince(c.svc.store, row, a.version) },
          );
        const version = a.version ?? row.version;
        if (a.delete)
          return kit.run(c, ctx, [{ op: 'delete_collection', collection: row.uid, version }], {
            summary: a.summary ?? `Deleted the collection “${s.title}” (the owner asked)`,
          });
        let list = a.list ? items(a.list) : undefined;
        if (a.add || a.remove) {
          if (s.kind !== 'list' && !list)
            throw new WikiError('INVALID', `“${s.title}” is a saved query: add and remove are for lists.`);
          const out = new Set((a.remove ?? []).map((x) => kit.entityOf(c, x)));
          list = [...(list ?? s.items)].filter((i) => !out.has(i.entity));
          for (const i of items(a.add ?? [])) if (!list.some((x) => x.entity === i.entity)) list.push(i);
        }
        return kit.run(
          c,
          ctx,
          [
            {
              op: 'change_collection',
              collection: row.uid,
              version,
              ...(a.title !== undefined ? { title: a.title } : {}),
              ...(a.description !== undefined ? { description: a.description } : {}),
              ...(list ? { list } : {}),
              ...(a.query ? { query: memberOf(a.query) } : {}),
            },
          ],
          { summary: a.summary ?? `Changed the collection “${a.title ?? s.title}” (the owner asked)` },
        );
      });
    },
  });
}
