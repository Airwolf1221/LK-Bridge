/**
 * W5c.2 (ADR 0143): `wiki_map`, maps for agents (src/wiki/maps/agent.ts). Agents read maps as of a date (read, where,
 * at, held, distance) and put right what a map says about the world: a feature's link (link), its period and meaning
 * (date) and its name (rename). Drawing is the owner's (decision 2): geometry, style, groups, hiding, adding and deleting
 * features are refused, here by having no arguments for them and in the revision by OWNER_ONLY. Each change is
 * a revision on Review with Revert; a change made on an older version is refused.
 */
import * as z from 'zod';
import type { McpToolProvider } from '../server.js';
import { mapAt, mapDistance, mapHeld, mapRead } from '../../wiki/maps/agent.js';
import {
  CERTAINTIES,
  FEATURE_TYPES,
  mapRow,
  featureRow,
  featureStateOf,
  MEANINGS,
} from '../../wiki/maps/model.js';
import { mapEntity, mapsOf } from '../../wiki/maps/read.js';
import { readDate } from '../../wiki/reader.js';
import { WikiError } from '../../wiki/store.js';
import { defineTool } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import { dateOf } from './wiki.js';
import type { FictionKit } from './wiki-fiction.js';

const ref = (what: string) => z.string().min(1).max(300).describe(what);
const place = z
  .union([ref('An entity (its pin on the map).'), z.tuple([z.number().finite(), z.number().finite()])])
  .describe('An entity (its pin) or [x, y] in pixels of the base image.');
const date = (what: string) => z.string().min(1).max(100).nullable().optional().describe(what);

export function wikiMapTool(
  _deps: ToolDeps,
  kit: Pick<FictionKit, 'write' | 'read' | 'run' | 'entityOf'>,
): McpToolProvider {
  return defineTool({
    name: 'wiki_map',
    title: 'Maps: start, places, read, where, at, held, distance; link, date, rename features',
    access: 'write',
    description:
      'Maps as of a date (asOf; default the reader’s). start: give a map entity without a map, its approved image and optional places. places: replace or reorder the list, main place first. read: a map’s summary and features (type, group, offset). where: the maps showing an entity. at: what lies at a point or an entity’s pin. held: a polity’s regions and the places inside them. distance: from/to, or along a path, with travel times. link: a feature’s entity (null unlinks). date: its period (start, end, certainty) and meaning. rename: its name. Never draw: moving, reshaping, restyling, hiding, adding or deleting are the owner’s and are refused. Facts are canon: fix a wrong link, period or meaning; never change facts to match a map (wiki_guide topic maps). Cost: none (the wiki only).',
    inputSchema: z
      .object({
        action: z.enum([
          'start',
          'places',
          'read',
          'where',
          'at',
          'held',
          'distance',
          'link',
          'date',
          'rename',
        ]),
        image: ref('start: an approved_reference image depicting the map or its main portrait.').optional(),
        place: ref('One place (legacy shorthand).').optional(),
        places: z
          .array(ref('A place the map shows.'))
          .optional()
          .describe('start or places: ordered list, main place first. Use [] to clear.'),
        map: ref('The map (uid, address or name), or a place with a map.').optional(),
        entity: ref('where: the entity. held: the polity. link: the entity (null unlinks).')
          .nullable()
          .optional(),
        feature: ref('link, date, rename: the feature (mf_…).').optional(),
        version: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('The map or feature version as read (older is refused).'),
        at: place.optional(),
        from: place.optional(),
        to: place.optional(),
        path: ref('distance: a path (mf_… or its name).').optional(),
        type: z.enum(FEATURE_TYPES).optional().describe('read: only this type.'),
        group: z.string().max(300).optional().describe('read: only this group.'),
        offset: z.number().int().min(0).optional(),
        asOf: z.string().min(1).max(100).optional().describe('The date (default: the reader’s).'),
        start: date('date: when it begins to show (null: undated).'),
        end: date('date: when it stops (null: open).'),
        certainty: z
          .enum(CERTAINTIES)
          .optional()
          .describe('date: throughout, or at_start (“possibly” after).'),
        meaning: z.enum(MEANINGS).nullable().optional().describe('date: a region’s meaning.'),
        name: z.string().max(500).optional().describe('rename: the new name.'),
        summary: z.string().min(1).max(300).optional(),
        project: projectArg,
      })
      // Drawing is the owner's: geometry, style, hidden and the like are refused, never silently dropped.
      .strict(),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        start: ['image', 'place', 'places', 'map', 'summary'],
        places: ['place', 'places', 'map', 'version', 'summary'],
        read: ['map', 'type', 'group', 'offset', 'asOf'],
        where: ['entity', 'asOf'],
        at: ['map', 'at', 'asOf'],
        held: ['map', 'entity', 'asOf'],
        distance: ['map', 'from', 'to', 'path', 'asOf'],
        link: ['feature', 'version', 'entity', 'summary'],
        date: ['feature', 'version', 'start', 'end', 'certainty', 'meaning', 'summary'],
        rename: ['feature', 'version', 'name', 'summary'],
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a, ctx) => {
      const needMap = () => {
        if (!a.map) throw new WikiError('INVALID', `${a.action} needs the map.`);
        return a.map;
      };
      if (
        a.action === 'read' ||
        a.action === 'where' ||
        a.action === 'at' ||
        a.action === 'held' ||
        a.action === 'distance'
      )
        return kit.read(a, (c) => {
          const when = readDate(c.svc, c.slug, a.asOf);
          switch (a.action) {
            case 'read':
              return mapRead(c.svc, c.slug, needMap(), when, {
                ...(a.type ? { type: a.type } : {}),
                ...(a.group !== undefined ? { group: a.group } : {}),
                ...(a.offset !== undefined ? { offset: a.offset } : {}),
              });
            case 'where':
              if (!a.entity) throw new WikiError('INVALID', 'where needs the entity.');
              return mapsOf(c.svc, c.slug, a.entity, when);
            case 'at':
              if (a.at === undefined) throw new WikiError('INVALID', 'at needs at: an entity or [x, y].');
              return mapAt(c.svc, c.slug, needMap(), when, a.at);
            case 'held':
              if (!a.entity) throw new WikiError('INVALID', 'held needs the polity (entity).');
              return mapHeld(c.svc, c.slug, needMap(), when, a.entity);
            default:
              return mapDistance(c.svc, c.slug, needMap(), when, {
                ...(a.from !== undefined ? { from: a.from } : {}),
                ...(a.to !== undefined ? { to: a.to } : {}),
                ...(a.path ? { path: a.path } : {}),
              });
          }
        });
      return kit.write(a, (c) => {
        if (a.action === 'places' || a.action === 'start') {
          if (a.place && a.places) throw new WikiError('INVALID', 'Give either place or places.');
          const places = (a.places ?? (a.place ? [a.place] : [])).map((p) => kit.entityOf(c, p));
          if (a.action === 'places') {
            if (!a.place && !a.places)
              throw new WikiError('INVALID', 'Give the places in order, or [] to clear them.');
            const map = mapEntity(c.svc, c.slug, needMap());
            const version = a.version ?? mapRow(c.svc.store, map.id)!.version;
            return kit.run(c, ctx, [{ op: 'change_map', map: map.uid, version, places }], {
              summary: a.summary ?? `Changed the places shown on “${map.display_name}”`,
            });
          }
          if (!a.image) throw new WikiError('INVALID', 'start needs the approved image.');
          const map = kit.entityOf(c, needMap());
          return kit.run(
            c,
            ctx,
            [
              {
                op: 'create_map',
                map,
                image: kit.entityOf(c, a.image),
                places,
              },
            ],
            { summary: a.summary ?? `Started the map “${c.svc.store.entity(map).display_name}”` },
          );
        }
        if (!a.feature) throw new WikiError('INVALID', `${a.action} needs the feature (mf_…).`);
        const row = featureRow(c.svc.store, a.feature.trim());
        const s = featureStateOf(row);
        if (row.deleted || s.deleted) throw new WikiError('NOT_FOUND', `The feature ${row.uid} was deleted.`);
        const label = s.name ? `“${s.name}”` : `the ${s.type} ${row.uid}`;
        const version = a.version ?? row.version;
        let change: Record<string, unknown>;
        let summary: string;
        if (a.action === 'link') {
          if (a.entity === undefined) throw new WikiError('INVALID', 'link needs the entity (null unlinks).');
          change = { entity: a.entity === null ? null : kit.entityOf(c, a.entity) };
          summary = a.entity === null ? `Unlinked ${label} on the map` : `Linked ${label} on the map`;
        } else if (a.action === 'date') {
          const when = (x: string | null | undefined) =>
            x === undefined ? undefined : x === null ? null : dateOf(c.svc, c.slug, x);
          const start = when(a.start);
          const end = when(a.end);
          change = {
            ...(start !== undefined ? { start } : {}),
            ...(end !== undefined ? { end } : {}),
            ...(a.certainty ? { certainty: a.certainty } : {}),
            ...(a.meaning !== undefined ? { meaning: a.meaning } : {}),
          };
          if (!Object.keys(change).length)
            throw new WikiError('INVALID', 'date needs start, end, certainty or meaning.');
          summary = `Dated ${label} on the map`;
        } else {
          if (a.name === undefined) throw new WikiError('INVALID', 'rename needs the name.');
          change = { name: a.name };
          summary = `Renamed ${label} on the map to “${a.name}”`;
        }
        return kit.run(c, ctx, [{ op: 'change_feature', feature: row.uid, version, ...change }], {
          summary: a.summary ?? summary,
        });
      });
    },
  });
}
