/**
 * W5b.1 (ADR 0140): `wiki_timeline`, timelines for agents (design topic 7; src/wiki/timeline.ts). An agent reads any
 * timeline freely: an entity's lanes (by uid or any name), a collection's, a saved timeline's, or the whole wiki's, over
 * a range, with what overlaps. Saved timelines are the owner's: an agent saves, changes or deletes one only when the
 * owner asked in the conversation, giving `ownerWords`. Each is an ordinary revision (on Review, with Revert), not canon.
 */
import * as z from 'zod';
import type { McpToolProvider } from '../server.js';
import { readDate } from '../../wiki/reader.js';
import { WikiError } from '../../wiki/store.js';
import { timelineItems, timelineView, together, type LaneSpec } from '../../wiki/timeline.js';
import { timelineRow, timelineStateOf } from '../../wiki/timeline-store.js';
import { listTimelines, rangeOfTimeline, rowIn } from '../../wiki/timelines.js';
import { OWNER_WORDS_MAX } from '../../wiki/feedback.js';
import { defineTool } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import type { FictionKit } from './wiki-fiction.js';

type Ctx = Parameters<Parameters<FictionKit['read']>[1]>[0];

/** A page of a timeline's marks. */
export const TIMELINE_PAGE = 100;

const quoted = (w: string) => `“${w.length > 120 ? `${w.slice(0, 119)}…` : w}”`;
const written = (what: string) => z.string().min(1).max(100).describe(what);

export const WIKI_TIMELINE_DESCRIPTION =
  'Timelines. read: lanes for entities (uid or any name; a person’s lives each a band), a collection, a saved timeline, or all (the whole wiki’s dated events, narrowed by type, participant or text), over from–to (any date form), events only except for saved rows, paged. Each mark: uid, date as written, precision, truth and reason, role and side, after and followedBy. together lists overlaps. list: the saved timelines. save, change, delete: ONLY when the owner asked in this conversation, with ownerWords; change and delete name the version. Each a revision on Review with Revert; not canon. Guide: wiki_guide topic timelines. Cost: none (the wiki only).';

export function wikiTimelineTool(
  _deps: ToolDeps,
  kit: Pick<FictionKit, 'write' | 'read' | 'run' | 'entityOf'>,
): McpToolProvider {
  return defineTool({
    name: 'wiki_timeline',
    title: 'Timelines: read, list, and the owner’s saved ones',
    access: 'write',
    description: WIKI_TIMELINE_DESCRIPTION,
    inputSchema: z.object({
      action: z.enum(['read', 'list', 'save', 'change', 'delete']),
      entities: z
        .array(z.string().min(1).max(300))
        .max(20)
        .optional()
        .describe('read, save, change: a lane for each entity (uid, address or any name).'),
      collection: z
        .string()
        .min(1)
        .max(300)
        .optional()
        .describe('read, save, change: a lane for this collection.'),
      timeline: z
        .string()
        .min(1)
        .max(300)
        .optional()
        .describe(
          'read: a saved timeline’s lanes and range (uid or address); change, delete: the one to change.',
        ),
      all: z
        .object({
          type: z.string().min(1).max(60).optional().describe('Events with a participant of this type.'),
          participant: z.string().min(1).max(300).optional().describe('Events this entity took part in.'),
          text: z.string().min(1).max(200).optional().describe('Words in the event’s name.'),
        })
        .strict()
        .optional()
        .describe('read, save, change: a lane of every dated event in the wiki, narrowed.'),
      fields: z
        .array(z.string().min(1).max(60))
        .max(20)
        .optional()
        .describe('read a saved timeline: keep only these stored rows.'),
      from: written('The range’s start, in any date form (default: the whole span).').optional(),
      to: written('The range’s end.').optional(),
      asOf: written('A saved query’s members as of this date (default: the world’s present).').optional(),
      undatedAfter: z
        .string()
        .min(1)
        .optional()
        .describe('read: pass a row’s undatedNext with the same lanes. Independent of marks.'),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(TIMELINE_PAGE).optional(),
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).optional(),
      version: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('change, delete: the version you read (from list).'),
      clearRange: z.literal(true).optional().describe('change: the whole span again.'),
      ownerWords: z
        .string()
        .min(1)
        .max(OWNER_WORDS_MAX)
        .optional()
        .describe(
          'save, change, delete: the owner’s own words in this conversation asking for it (required).',
        ),
      summary: z.string().min(1).max(300).optional(),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        read: [
          'entities',
          'collection',
          'timeline',
          'all',
          'fields',
          'from',
          'to',
          'asOf',
          'undatedAfter',
          'offset',
          'limit',
        ],
        list: [],
        save: [
          'entities',
          'collection',
          'all',
          'title',
          'description',
          'from',
          'to',
          'ownerWords',
          'summary',
        ],
        change: [
          'timeline',
          'version',
          'entities',
          'collection',
          'all',
          'title',
          'description',
          'clearRange',
          'from',
          'to',
          'ownerWords',
          'summary',
        ],
        delete: ['timeline', 'version', 'ownerWords', 'summary'],
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a, ctx) => {
      /** The lanes the arguments name (entities by uid, a saved timeline's own). */
      const lanesOf = (c: Ctx, withSaved: boolean): LaneSpec[] => {
        const out: LaneSpec[] = [];
        if (withSaved && a.timeline) out.push(...timelineStateOf(rowIn(c.svc, c.slug, a.timeline)).lanes);
        for (const e of a.entities ?? [])
          out.push({ kind: 'entity', entity: c.svc.resolveMention(c.slug, e) });
        if (a.collection) out.push({ kind: 'collection', collection: a.collection });
        if (a.all)
          out.push({
            kind: 'all',
            ...(a.all.type ? { type: a.all.type } : {}),
            ...(a.all.participant ? { participant: c.svc.resolveMention(c.slug, a.all.participant) } : {}),
            ...(a.all.text ? { text: a.all.text } : {}),
          });
        return out;
      };

      if (a.action === 'list') return kit.read(a, (c) => listTimelines(c.svc, c.slug));

      if (a.action === 'read')
        return kit.read(a, (c) => {
          const lanes = lanesOf(c, true);
          const saved = a.timeline ? rowIn(c.svc, c.slug, a.timeline) : null;
          if (!lanes.length)
            throw new WikiError(
              'INVALID',
              'read needs lanes: entities, a collection, a saved timeline or all.',
            );
          const asOf = readDate(c.svc, c.slug, a.asOf);
          const own =
            a.timeline && !a.from && !a.to
              ? (() => {
                  const s = timelineStateOf(rowIn(c.svc, c.slug, a.timeline));
                  return rangeOfTimeline(c.svc, c.slug, s.from, s.to);
                })()
              : {};
          const lo = a.from ? c.svc.asOfRange(c.slug, readDate(c.svc, c.slug, a.from).spec).lo : own.lo;
          const hi = a.to ? c.svc.asOfRange(c.slug, readDate(c.svc, c.slug, a.to).spec).hi : own.hi;
          const view = timelineView(c.svc, c.slug, {
            ...(saved ? { saved: { lanes: timelineStateOf(saved).lanes, legacy: !!saved.legacy_rows } } : {}),
            lanes,
            ...(lo !== undefined ? { lo } : {}),
            ...(hi !== undefined ? { hi } : {}),
            ...(a.undatedAfter ? { undatedAfter: a.undatedAfter } : {}),
            width: 4000,
            asOf,
          });
          const shown =
            saved && a.fields?.length
              ? {
                  ...view,
                  lanes: view.lanes.map((l) =>
                    l.kind === 'entity' ? { ...l, rows: l.rows.filter((r) => a.fields!.includes(r.key)) } : l,
                  ),
                }
              : view;
          const { items, binned, undated } = timelineItems(shown);
          const offset = a.offset ?? 0;
          const limit = a.limit ?? TIMELINE_PAGE;
          const cal = c.svc.calendar(c.slug);
          return {
            range: {
              from: cal.format(shown.range.lo, 1),
              to: cal.format(Math.max(shown.range.lo, shown.range.hi - 1), 1),
            },
            lanes: shown.lanes.map((l) => ({
              name: l.name,
              ...(l.uid ? { uid: l.uid } : {}),
              ...(l.gone ? { gone: l.gone } : {}),
              ...(l.ambiguous ? { ambiguous: l.ambiguous } : {}),
              ...(l.more ? { more: l.more } : {}),
              rows: l.rows.map((r) => ({
                row: r.member?.name ?? r.label,
                marks: r.total,
                ...(r.undatedTotal
                  ? {
                      undatedShown: r.undated.length,
                      undatedTotal: r.undatedTotal,
                      undatedNext: r.undatedNext,
                      undatedItems: r.undated.map((u) => ({
                        uid: u.entity,
                        fact: u.fact,
                        dates: u.dates,
                        label: u.label,
                      })),
                      undated: r.undated.map((u) => `${u.label} (${u.reason})`),
                    }
                  : {}),
                ...(r.undated.some((u) => u.after || u.followedBy)
                  ? {
                      undatedLinks: r.undated
                        .filter((u) => u.after || u.followedBy)
                        .map((u) => ({
                          uid: u.entity,
                          name: u.label,
                          after: u.after,
                          followedBy: u.followedBy,
                        })),
                    }
                  : {}),
              })),
            })),
            total: items.length,
            offset,
            marks: items.slice(offset, offset + limit),
            ...(offset + limit < items.length ? { next: offset + limit } : {}),
            together: together(c.svc, c.slug, shown.lanes, 30).map((t) => t.words),
            ...(binned.length ? { binned } : {}),
            ...(undated
              ? {
                  undatedNote: `${shown.lanes.reduce((n, l) => n + l.rows.reduce((m, r) => m + r.undated.length, 0), 0)} of ${undated} undated items shown. Pass a row’s undatedNext as undatedAfter to continue.`,
                }
              : {}),
          };
        });

      return kit.write(a, (c) => {
        if (!a.ownerWords?.trim())
          throw new WikiError(
            'OWNER_WORDS_REQUIRED',
            'Saved timelines are the owner’s: save, change or delete one only when the owner asks for it in this conversation, giving ownerWords (the owner’s own words asking for it). Never on your own initiative. Nothing was changed.',
          );
        const asked = ` (the owner asked: ${quoted(a.ownerWords.trim())})`;
        const date = (t: string) => readDate(c.svc, c.slug, t).spec;
        if (a.action === 'save') {
          if (!a.title) throw new WikiError('INVALID', 'save needs a title.');
          const lanes = lanesOf(c, false);
          if (!lanes.length)
            throw new WikiError('INVALID', 'save needs lanes: entities, a collection or all.');
          return kit.run(
            c,
            ctx,
            [
              {
                op: 'create_timeline',
                ref: '$timeline',
                title: a.title,
                ...(a.description !== undefined ? { description: a.description } : {}),
                lanes,
                ...(a.from ? { from: date(a.from) } : {}),
                ...(a.to ? { to: date(a.to) } : {}),
              },
            ],
            { summary: (a.summary ?? `Saved the timeline “${a.title}”${asked}`).slice(0, 300) },
          );
        }
        if (!a.timeline)
          throw new WikiError('INVALID', `${a.action} needs the timeline (tl_… or its address).`);
        if (a.version === undefined)
          throw new WikiError(
            'INVALID',
            `${a.action} needs the version you read (wiki_timeline list gives it).`,
          );
        const row = timelineRow(c.svc.store, a.timeline, c.svc.wiki(c.slug).id);
        if (a.action === 'delete')
          return kit.run(c, ctx, [{ op: 'delete_timeline', timeline: row.uid, version: a.version }], {
            summary: (a.summary ?? `Deleted the saved timeline “${row.title}”${asked}`).slice(0, 300),
          });
        const lanes = a.entities || a.collection || a.all ? lanesOf(c, false) : undefined;
        return kit.run(
          c,
          ctx,
          [
            {
              op: 'change_timeline',
              timeline: row.uid,
              version: a.version,
              ...(a.title !== undefined ? { title: a.title } : {}),
              ...(a.description !== undefined ? { description: a.description } : {}),
              ...(lanes ? { lanes } : {}),
              ...(a.clearRange ? { from: null, to: null } : {}),
              ...(a.from ? { from: date(a.from) } : {}),
              ...(a.to ? { to: date(a.to) } : {}),
            },
          ],
          {
            summary: (a.summary ?? `Changed the saved timeline “${a.title ?? row.title}”${asked}`).slice(
              0,
              300,
            ),
          },
        );
      });
    },
  });
}
