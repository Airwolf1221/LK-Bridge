/**
 * M1 (ADR 0093): `add_map_tab`, a new map tab on a map page (`<Area> - Map`), as ONE job.
 *
 * - The name is checked against the governance (Source Formatting's "Maps"): `Geography`, `Regions`,
 *   `Political - <date>` (the date read whole by the chronology's calendar) or a thematic name; one Geography, one
 *   Regions and one political snapshot per date.
 * - The image is the page's base image (the one every map tab already shows). Only the page's FIRST map tab may take
 *   another: an asset named in `image` (upload it first with prepare_image_upload or upload_image), or the image of the
 *   map its features are copied from.
 * - `copyFrom` copies every feature of another map tab (on this page, or `{ page, document }` on another) onto the new
 *   tab, each read back; the source must show the same image (coordinates are the image's), and it is left in place.
 * - The tab goes where the governance orders it (Main, Geography, Regions, the political snapshots by date, then the
 *   thematic tabs), placed by rank between its real neighbours (F15.2's `documentRankAmong`).
 *
 * LegendKeeper's contract (spec/legendkeeper-openapi.json) gives no way to move a document between pages: a tab is moved
 * by this tool's copy, and the original is deleted (or not) separately, by the owner.
 */
import * as z from 'zod';
import { mintClientId } from '../../jobs/ids.js';
import { readPageDocuments } from '../../chronology/main-links.js';
import { narrativeCalendar } from '../../narrative/calendar.js';
import { approvedMapRules } from '../../packs/maps-rules.js';
import { documentRankAmong } from '../../tree/rank-between.js';
import { DEFAULT_MAP_TAB_COPY_MAX_FEATURES } from '../../config/tools.js';
import {
  addTabJob,
  classifyTab,
  compareOrders,
  imageKeyOf,
  isMapPage,
  planFeatureCopy,
  tabAnchor,
  tabDateReader,
  tabForms,
  type FeatureCopy,
  type Obj,
  type Tab,
  type TabDateReader,
} from '../../maps/index.js';
import type { McpToolProvider } from '../server.js';
import { withRequest, type CreateOutcome } from './create-support.js';
import { defineTool } from './define.js';
import { liveRead, repoContext, resolvePage } from './repo.js';
import { CREATE_ANNOTATIONS, operationIdArg } from './resources.js';
import { pageRef } from './set-facts.js';
import { projectArg, render, withProject, type ToolDeps } from './shape.js';
import { loadMap, refArg, refuse, resolveMapAsset } from './map-support.js';
import { runWriteJob } from './write-job.js';

const TOOL = 'add_map_tab';
const answer = (result: ReturnType<typeof render>): CreateOutcome => ({ kind: 'answer', result });
const key = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** A map document's image as read: its asset id (null for a deleted or hidden asset, or a legacy tiled map) and url. */
interface ReadImage {
  readonly key: string | null;
  readonly assetId: string | null;
  readonly url: string | null;
}
function imageOf(doc: unknown): ReadImage {
  const m = (doc && typeof doc === 'object' ? (doc as Obj).mapImage : null) as Obj | null | undefined;
  return {
    key: imageKeyOf(m),
    assetId: m && typeof m.assetId === 'string' && m.assetId !== '' ? m.assetId : null,
    url: m && typeof m.url === 'string' && m.url !== '' ? m.url : null,
  };
}

function addMapTabTool(deps: ToolDeps): McpToolProvider {
  return defineTool({
    name: TOOL,
    title: 'Add a map tab to a map page',
    access: 'write',
    description:
      'Adds a MAP TAB to a map page (`<Area> - Map`, Reference Type Map Reference; make the page itself with arkona_create_owner, type Map). `name`: “Geography”, “Regions”, “Political - <date>” (a chronology date expression the calendar reads whole, such as “Political - 4A 300”: see calendar_date) or a thematic name (“Trade Routes”); one Geography, one Regions and one political tab per date. Every map tab shows the page’s ONE base image, reused by asset id: `image` (an asset id or name, see list_assets; upload a new one first with prepare_image_upload) is taken only for the page’s first map tab. `copyFrom` copies every feature of another map tab, by name or id on this page, or `{ page, document }` on another page, onto the new tab (same image only), each feature read back; the source is left as it is (LegendKeeper cannot move a document between pages: this is how a map is moved). The tab is placed in the governed order: Main, Geography, Regions, political tabs by date, thematic tabs. `dryRun` shows the plan. At scope propose it becomes a proposal: nothing is written, never resubmit it, follow it with bridge_proposal_status. Cost: about 4 reads plus 1 per map tab, and 2 writes plus 1 per copied feature.',
    inputSchema: z.object({
      page: pageRef.describe('The map page (name or id).'),
      name: z
        .string()
        .min(1)
        .max(200)
        .describe('The tab’s name (see the description for the accepted forms).'),
      image: refArg
        .optional()
        .describe('The first map tab only: the image asset (id or name). Default: the copied map’s image.'),
      copyFrom: z
        .union([refArg, z.object({ page: refArg, document: refArg }).strict()])
        .optional()
        .describe('Copy every feature of this map tab: its name or id on this page, or { page, document }.'),
      dryRun: z
        .boolean()
        .optional()
        .describe('Show the plan (the tab’s place, image and features); write nothing.'),
      operation_id: operationIdArg,
      project: projectArg,
    }),
    annotations: CREATE_ANNOTATIONS,
    handler: (args, mctx) =>
      withProject(deps, args.project, 'write', (pd) => {
        const rc = repoContext(pd);
        if (!rc.ok) return rc.result;
        const ctx = rc.ctx;
        return withRequest(pd, mctx, TOOL, args, null, async (): Promise<CreateOutcome> => {
          const rules = approvedMapRules(pd.services?.packs, ctx.projectId);
          if (!rules)
            return answer(
              refuse(
                pd,
                'MAP_PAGES_NOT_SET_UP',
                'This project’s approved setting pack has no map-page rules, so there is no map page to add a tab to. Use create_document (type map) for a map on another page.',
              ).result,
            );
          const r = resolvePage(ctx, args.page);
          if (!r.ok) return answer(r.result);
          const node = r.node;
          if (node.kind === 'root' || !isMapPage(rules, node))
            return answer(
              refuse(
                pd,
                'NOT_A_MAP_PAGE',
                `“${node.displayName}” is not a map page (Reference Type ${rules.referenceType}, named “<Area> - ${rules.role}”). Make one with arkona_create_owner (type ${rules.type}), or add an ordinary map with create_document.`,
              ).result,
            );
          // ---------------------------------------------------------------- the name
          const cal = pd.services?.chronology
            ? narrativeCalendar(pd.services.chronology, ctx.projectId)
            : null;
          const readDate: TabDateReader | null = cal?.calendar ? tabDateReader(cal.calendar) : null;
          const pre = classifyTab(rules, args.name, null);
          if (pre.ok && pre.tab.kind === 'political' && !readDate)
            return answer(
              refuse(
                pd,
                'CALENDAR_NOT_SET_UP',
                'A political tab is named by a chronology date, and this project’s chronology calendar is not set up, so the date cannot be read. Ask the owner to set up the chronology, or use a thematic name.',
              ).result,
            );
          const c = classifyTab(rules, args.name, readDate);
          if (!c.ok) return answer(refuse(pd, c.code, c.message, { accepted: tabForms(rules) }).result);
          const tab: Tab = c.tab;
          if (tab.kind === 'main')
            return answer(
              refuse(
                pd,
                'TAB_NAME_INVALID',
                `“${rules.tabs.main}” is the page’s text tab (coverage and conventions), written with write_page, not a map tab.`,
                { accepted: tabForms(rules) },
              ).result,
            );
          // ---------------------------------------------------------------- the page's documents, live
          const res = await liveRead(pd, mctx, TOOL, 'getResource', { path: { resourceId: node.id } });
          if (!res.ok) return answer(res.result);
          const docs = await readPageDocuments(() => Promise.resolve(res.value), node.id);
          const twin = docs.find((d) => key(d.name) === key(tab.name));
          if (twin)
            return answer(
              refuse(pd, 'DOCUMENT_EXISTS', `“${node.displayName}” already has a tab named “${twin.name}”.`, {
                document: twin,
              }).result,
            );
          const mapDocs = docs.filter((d) => d.type === 'map');
          for (const d of mapDocs) {
            const o = classifyTab(rules, d.name, readDate);
            if (!o.ok) continue;
            const same =
              (tab.kind === 'geography' || tab.kind === 'regions') && o.tab.kind === tab.kind
                ? true
                : tab.kind === 'political' &&
                  o.tab.kind === 'political' &&
                  !!tab.date &&
                  !!o.tab.date &&
                  compareOrders(tab.date.order, o.tab.date.order) === 0;
            if (same)
              return answer(
                refuse(
                  pd,
                  'TAB_EXISTS',
                  `“${node.displayName}” already has the tab “${d.name}”${tab.kind === 'political' ? ', a political snapshot of the same date' : ''}.`,
                  { document: d },
                ).result,
              );
          }
          // ---------------------------------------------------------------- the base image
          const images: { id: string; name: string; image: ReadImage }[] = [];
          for (const d of mapDocs) {
            const g = await liveRead(pd, mctx, TOOL, 'getDocument', {
              path: { resourceId: node.id, documentId: d.id },
            });
            if (!g.ok) return answer(g.result);
            images.push({ id: d.id, name: d.name, image: imageOf(g.value) });
          }
          const keys = new Set(images.map((i) => i.image.key ?? '(none)'));
          if (keys.size > 1)
            return answer(
              refuse(
                pd,
                'MAP_TABS_MIXED_IMAGES',
                `The map tabs of “${node.displayName}” show different images, so there is no one base image to give a new tab. Ask the owner which is the base image (audit_findings lists this as map_tabs_mixed_images).`,
                {
                  tabs: images.map((i) => ({
                    id: i.id,
                    name: i.name,
                    image: i.image.assetId ?? i.image.url,
                  })),
                },
              ).result,
            );
          let base: { assetId: string; url: string | null } | null = null;
          if (images.length > 0) {
            const b = images[0]!.image;
            if (!b.assetId)
              return answer(
                refuse(
                  pd,
                  'BASE_IMAGE_UNREADABLE',
                  `The base image of “${node.displayName}” has no asset id LegendKeeper can give again (a deleted or hidden asset, or a legacy tiled map), so it cannot be reused.`,
                  { tabs: images.map((i) => ({ id: i.id, name: i.name })) },
                ).result,
              );
            base = { assetId: b.assetId, url: b.url };
          }
          // ---------------------------------------------------------------- the copy source
          let copy: {
            from: { resourceId: string; documentId: string; page: string; document: string };
            plan: FeatureCopy;
            image: ReadImage;
          } | null = null;
          if (args.copyFrom !== undefined) {
            const src =
              typeof args.copyFrom === 'string'
                ? { page: node.id, document: args.copyFrom }
                : { page: args.copyFrom.page, document: args.copyFrom.document };
            const m = await loadMap(pd, mctx, ctx, TOOL, src.page, src.document);
            if (!m.ok) return answer(m.result);
            const limit = pd.settings.mapTabCopyMaxFeatures ?? DEFAULT_MAP_TAB_COPY_MAX_FEATURES;
            if (m.state.features.length > limit)
              return answer(
                refuse(
                  pd,
                  'TOO_MANY_FEATURES',
                  `“${m.document.name ?? m.document.id}” has ${m.state.features.length} features; one copy takes at most ${limit} (MAP_TAB_COPY_MAX_FEATURES).`,
                  { features: m.state.features.length, limit },
                ).result,
              );
            const g = await liveRead(pd, mctx, TOOL, 'getDocument', {
              path: { resourceId: m.node.id, documentId: m.doc.id },
            });
            if (!g.ok) return answer(g.result);
            copy = {
              from: {
                resourceId: m.node.id,
                documentId: m.doc.id,
                page: m.page.name,
                document: m.document.name ?? m.document.id,
              },
              plan: planFeatureCopy(m.state.features, () => mintClientId(24)),
              image: imageOf(g.value),
            };
          }
          // ---------------------------------------------------------------- the image chosen
          let image: { assetId: string; url: string | null; name?: string; why: string };
          if (args.image !== undefined) {
            const a = await resolveMapAsset(pd, mctx, TOOL, args.image);
            if (!a.ok) return answer(a.result);
            if (base && a.id !== base.assetId)
              return answer(
                refuse(
                  pd,
                  'NOT_THE_BASE_IMAGE',
                  `“${node.displayName}” already has map tabs, and every map tab shows its one base image (asset ${base.assetId}). Leave \`image\` out to use it; a new base image is the owner’s change, made on every tab.`,
                  { baseImage: base.assetId },
                ).result,
              );
            image = {
              assetId: a.id,
              url: a.url,
              name: a.name,
              why: base ? 'the base image' : 'the image given',
            };
          } else if (base) image = { ...base, why: 'the page’s base image' };
          else if (copy?.image.assetId)
            image = { assetId: copy.image.assetId, url: copy.image.url, why: 'the copied map’s image' };
          else
            return answer(
              refuse(
                pd,
                copy ? 'BASE_IMAGE_UNREADABLE' : 'IMAGE_REQUIRED',
                copy
                  ? `The map copied from shows no image LegendKeeper can give again (a deleted or hidden asset, or a legacy tiled map). Pass \`image\`.`
                  : `This is the first map tab of “${node.displayName}”: name its image in \`image\` (an asset id or name, see list_assets; upload a new one first with prepare_image_upload or upload_image).`,
              ).result,
            );
          if (copy && copy.image.key !== `asset:${image.assetId}`)
            return answer(
              refuse(
                pd,
                'COPY_IMAGE_DIFFERS',
                `“${copy.from.document}” shows another image than this tab’s (${image.why}, asset ${image.assetId}); its features’ coordinates belong to its own image, so they are not copied onto another.`,
                { source: copy.image.assetId ?? copy.image.url, image: image.assetId },
              ).result,
            );
          // ---------------------------------------------------------------- the place
          const anchor = tabAnchor(rules, docs, tab, readDate);
          const rk = documentRankAmong(docs, anchor ? { at: 'after', siblingId: anchor } : { at: 'end' });
          if (!rk.ok) return answer(refuse(pd, rk.code, rk.message).result);
          const nameOfDoc = (id: string | null) => (id ? (docs.find((d) => d.id === id)?.name ?? id) : null);
          const page = { id: node.id, name: node.rawName };
          const head = {
            page,
            tab: {
              name: tab.name,
              kind: tab.kind,
              ...(tab.date ? { date: tab.date.text } : {}),
              after: nameOfDoc(rk.after),
              before: nameOfDoc(rk.before),
            },
            image: { assetId: image.assetId, ...(image.name ? { name: image.name } : {}), why: image.why },
            ...(copy
              ? {
                  copy: {
                    from: { page: copy.from.page, document: copy.from.document },
                    features: copy.plan.bodies.length,
                    ...(copy.plan.labelSizesLeftOut > 0
                      ? {
                          labelSizesLeftOut: copy.plan.labelSizesLeftOut,
                          note: 'LegendKeeper’s API cannot write a label size: these take its default; set them again in the app.',
                        }
                      : {}),
                    original: 'left in place',
                  },
                }
              : {}),
          };
          if (args.dryRun === true)
            return answer(
              render({ ...head, status: 'dry_run', message: 'Dry run: nothing was written.' }, pd),
            );
          const job = addTabJob({
            tool: TOOL,
            page,
            name: tab.name,
            rank: rk.rank,
            image: { assetId: image.assetId, url: image.url },
            copy: copy ? { from: copy.from, plan: copy.plan } : null,
          });
          const summary = `${TOOL}: “${tab.name}” on ${node.rawName}${copy ? ` (${copy.plan.bodies.length} features copied from ${copy.from.page} / ${copy.from.document})` : ''}`;
          const out = await runWriteJob(pd, mctx, TOOL, {
            steps: job.steps,
            labels: job.labels,
            title: summary.slice(0, 300),
            proposal: {
              operations: [
                {
                  tool: TOOL,
                  page,
                  pageParts: [
                    `map tab “${tab.name}” added${copy ? ` with ${copy.plan.bodies.length} features copied` : ''}`,
                  ],
                  summaryLabel: summary,
                  map: head,
                },
              ],
              summary: summary.slice(0, 500),
            },
            head,
            preview: () => head,
          });
          return { kind: 'job', head, labels: job.labels, ...out };
        });
      }),
  });
}

export function mapTabTools(deps: ToolDeps): McpToolProvider[] {
  return [addMapTabTool(deps)];
}
