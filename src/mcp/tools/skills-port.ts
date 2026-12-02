import { DEFAULT_PROGRESSION_SETTINGS } from '../../config/tools.js';
import { hiddenDocument } from '../../documents/hidden.js';
import { sidebarFrom, valueText } from '../../facts/sidebar.js';
import { lifecycleFrom } from '../../lifecycle/settings.js';
import type { JobView, OpParams } from '../../jobs/types.js';
import type { McpToolContext, McpToolProvider, McpToolResult } from '../server.js';
import { eventSchema, type SkillEvent } from '../../progression/core/skill-events.js';
import { digest, requireRule } from '../../progression/core/values.js';
import { parseLedger } from '../../progression/native/ledger.js';
import { infoboxGroups } from '../../progression/native/checks.js';
import { meterStyle } from '../../progression/native/meters.js';
import { checkWorking, type SkillsFence } from '../../progression/adapter/scope.js';
import {
  boxGroup,
  collectionNames,
  infoboxRows,
  linkKinds,
  marker,
  meterGroup,
  pools,
  statGroup,
  statistics,
  type Fields,
} from '../../progression/adapter/projection.js';
import type { NativeJobOutcome, NativePort, ObservedRecord } from '../../progression/adapter/record.js';
import { liveRead } from './repo.js';
import { errorResult, type ProjectDeps } from './shape.js';

type Obj = Record<string, unknown>;
type Block = Parameters<typeof infoboxGroups>[0] & { id: string; text?: string; language?: string };
function one<T>(items: readonly T[], label: string): T {
  requireRule(items.length === 1, 'Expected one ' + label + ', found ' + items.length);
  return items[0]!;
}
export class NativeToolFailure extends Error {
  constructor(readonly result: McpToolResult) {
    super('NATIVE_TOOL_FAILED');
  }
}
export function skillsPort(
  pd: ProjectDeps,
  ctx: McpToolContext,
  page: string,
  providers: readonly McpToolProvider[],
): NativePort {
  const config = pd.settings.progression ?? DEFAULT_PROGRESSION_SETTINGS;
  const journal = pd.services!.skillsJournal!;
  const path = { resourceId: page };
  const read = async (op: string, params: OpParams) => {
    const result = await liveRead(pd, ctx, 'progression_read', op, { ...params });
    if (!result.ok) throw new NativeToolFailure(result.result);
    return result.value;
  };
  const blocks = async (documentId: string) => {
    const body = (await read('getDocumentBlocks', { path: { ...path, documentId } })) as {
      blocks: Block[];
      version: string;
    };
    requireRule(body.version && Array.isArray(body.blocks), 'UNVERSIONED_DOCUMENT');
    return body;
  };
  async function call(tool: string, args: Obj, fence: SkillsFence) {
    const provider = providers.find((p) => p.name === tool)!;
    const result = await provider.handler(provider.inputSchema.parse({ project: pd.project.id, ...args }), {
      ...ctx,
      skillsFence: fence,
    });
    if (result.isError) throw new NativeToolFailure(result);
    const first = result.content[0];
    const body =
      result.structuredContent ??
      (first?.type === 'text' ? (JSON.parse(first.text.split('\n')[0]!) as Obj) : null);
    if (
      (body?.status === 'queued' || body?.status === 'waiting_budget') &&
      typeof body.jobId === 'string' &&
      body.jobId
    )
      return body.jobId;
    if (!(
      (body?.status === 'written' && body.verified === true) ||
      ['duplicate', 'unchanged', 'no_change'].includes(String(body?.status))
    ))
      throw new NativeToolFailure(
        errorResult(
          {
            code: 'NATIVE_STEP_INCOMPLETE',
            message: 'Inspect the native job and reconcile after it finishes.',
            outcome: body,
          },
          pd,
        ),
      );
  }
  return {
    async wait(jobId): Promise<NativeJobOutcome> {
      const project = pd.project.id;
      const deadline = performance.now() + config.nativeJobWaitSeconds * 1000;
      let job: JobView | undefined = pd.engine.queries.getJob(project, jobId);
      for (;;) {
        if (job?.status === 'succeeded' && job.result?.verified === true) return { status: 'verified' };
        if (job?.status === 'failed' || job?.status === 'cancelled' || job?.status === 'succeeded') {
          const error = job.lastError;
          return {
            status: 'failed',
            error: new NativeToolFailure(
              errorResult(
                {
                  ...error,
                  code:
                    error?.code ?? (job.status === 'cancelled' ? 'JOB_CANCELLED' : 'NATIVE_STEP_INCOMPLETE'),
                  message:
                    error?.message ?? `Native job ${jobId} ended as ${job.status} without verification.`,
                  jobId,
                  status: job.status,
                },
                pd,
              ),
            ),
          };
        }
        const remaining = Math.ceil(deadline - performance.now());
        if (remaining <= 0 || ctx.signal.aborted) return { status: 'pending' };
        // The job service caps each long poll. Keep the same deadline through every poll.
        job = await pd.engine.wait(project, jobId, remaining);
      }
    },
    assertScope: () =>
      checkWorking(read, pd.project.id, page, lifecycleFrom(pd.services?.projectSettings?.(pd.project.id))),
    async findEvent(eventId) {
      const result = (await read('listDocuments', { path })) as {
        data: { name: string; id: string; deletedAt?: unknown }[];
      };
      const id = one(
        result.data.filter((d) => !d.deletedAt && d.name === config.ledgerDocument),
        config.ledgerDocument,
      ).id;
      const ledger = parseLedger(config.ledgerFormat, (await blocks(id)).blocks);
      requireRule(!ledger.issues.length, 'MALFORMED_LEDGER');
      return ledger.events.find((e) => e.eventId === eventId);
    },
    async observe(): Promise<ObservedRecord> {
      const resource = (await read('getResource', { path })) as {
        id: string;
        documents: { name: string; id: string; deletedAt?: unknown }[];
      };
      requireRule(resource.id === page, 'RESOURCE_MISMATCH');
      const docs = resource.documents.filter((d) => !d.deletedAt);
      const doc = (name: string) =>
        one(
          docs.filter((d) => d.name === name),
          name,
        ).id;
      const mainId = doc('Main'),
        ledgerId = doc(config.ledgerDocument);
      requireRule(
        !hiddenDocument(pd.settings, 'Main') && !hiddenDocument(pd.settings, config.ledgerDocument),
        'HIDDEN_LAYOUT',
      );
      const ledger = await blocks(ledgerId);
      const parsed = parseLedger(config.ledgerFormat, ledger.blocks);
      requireRule(!parsed.issues.length, 'MALFORMED_LEDGER');
      const main = await blocks(mainId);
      const box = one(
        main.blocks.filter((b) => b.kind === 'infobox' && infoboxGroups(b).some((g) => g.title === boxGroup)),
        boxGroup + ' infobox',
      );
      const group = one(
        infoboxGroups(box).filter((g) => g.title === boxGroup),
        boxGroup,
      );
      const sidebar = sidebarFrom(resource);
      const prop = (kind: string, title: string) =>
        one(
          sidebar.filter((p) => p.kind === kind && p.title === title),
          title,
        );
      const stats = prop('keyValue', statGroup),
        meter = prop('meter', meterGroup);
      const fieldHashes: Record<string, string> = {};
      const fields: Fields = {},
        versions: Record<string, string> = { ledger: ledgerId + '/' + ledger.version };
      function observeRow(key: string, rows: typeof group.rows, version: string, prefix = '') {
        const row = one(
          rows.filter((r) => r.key === key),
          key,
        );
        fields[prefix + key] = valueText(row.content);
        fieldHashes[prefix + key] = digest(row);
        versions[prefix + key] = version;
      }
      for (const key of [...statistics, marker])
        observeRow(key, [...stats.rows!], stats.id + '/' + stats.propertyVersion);
      for (const key of infoboxRows) observeRow(key, group.rows, mainId + '/' + main.version, 'box/');
      const items = meter.raw.items as {
        name: string;
        id: string;
        current: number;
        max: number;
        icon: string;
      }[];
      requireRule(Array.isArray(items), 'INVALID_METER');
      for (const key of pools) {
        const matches = items.filter((i) => i.name === key);
        const item = key === 'AP' && !matches.length ? null : one(matches, key);
        fieldHashes[key] = digest(item);
        fields[key] = item ? { current: item.current, max: item.max } : null;
        versions[key] = meter.id + '/' + meter.propertyVersion;
      }
      const links = linkKinds.map((key) => {
        const property = prop('resourceCollection', collectionNames[key]);
        requireRule(!property.raw.filter, 'FILTERED_SKILLS_COLLECTION');
        const members = property.raw.items as { resourceId: string; documentId?: string }[];
        requireRule(
          Array.isArray(members) &&
            members.every((m) => typeof m.resourceId === 'string' && !m.documentId) &&
            new Set(members.map((m) => m.resourceId)).size === members.length,
          'AMBIGUOUS_COLLECTION',
        );
        fieldHashes[key] = digest(members);
        fields[key] = members.map((m) => m.resourceId).sort();
        versions[key] = property.id + '/' + property.propertyVersion;
        return { key, property };
      });
      const fence: SkillsFence = {
        page,
        ...(parsed.events.length
          ? {
              ledger: {
                id: ledgerId,
                name: config.ledgerDocument,
                head: digest(parsed.events.at(-1)),
                format: config.ledgerFormat,
              },
            }
          : {}),
      };
      let hidden: Block[] | undefined;
      return {
        events: parsed.events,
        append: (event) =>
          call(
            'append_system_ledger',
            { resource: page, event },
            { page, append: { id: ledgerId, version: ledger.version } },
          ),
        fields,
        fieldHashes,
        versions,
        async hiddenCommand(hash) {
          if (!hidden) {
            const id = doc(config.hiddenDocumentName);
            const metadata = (await read('getDocument', { path: { ...path, documentId: id } })) as {
              name: string;
            };
            requireRule(
              metadata.name === config.hiddenDocumentName && hiddenDocument(pd.settings, metadata.name),
              'HIDDEN_DOCUMENT_UNAVAILABLE',
            );
            pd.services?.auditReveal?.(ctx.principal!.principalId, pd.project.id, page, id);
            hidden = (await blocks(id)).blocks;
          }
          const commands = hidden
            .filter((b) => b.kind === 'code' && b.language === 'json' && b.text)
            .flatMap((b) => {
              try {
                return [JSON.parse(b.text!) as SkillEvent];
              } catch {
                return [];
              } // Author material elsewhere in Hidden may include examples.
            });
          const command = one(
            commands.filter((e) => digest(e) === hash),
            'attested command',
          );
          eventSchema.parse(command);
          return command;
        },
        async write(keys, desired) {
          const key = keys[0]!;
          const setFacts = (p: { id: string; propertyVersion: string }, args: Obj) =>
            call(
              'set_facts',
              { page, lastMajorRevision: 'skip', propertyVersions: { [p.id]: p.propertyVersion }, ...args },
              fence,
            );
          if (key.startsWith('box/')) {
            return call(
              'set_infobox_row',
              {
                resource: page,
                document: mainId,
                blockId: box.id,
                property: boxGroup,
                row: key.slice(4),
                text: desired[key],
                baseVersion: main.version,
              },
              fence,
            );
          }
          const collection = links.find((l) => l.key === key);
          if (collection) {
            const current = fields[key] as string[],
              after = desired[key] as string[];
            return setFacts(collection.property, {
              links: {
                [collection.property.title]: {
                  add: after.filter((id) => !current.includes(id)),
                  remove: current.filter((id) => !after.includes(id)),
                },
              },
            });
          }
          if (pools.some((p) => p === key)) {
            const item = items.find((i) => i.name === key);
            const value = desired[key] as { current: number; max: number } | null;
            let edit;
            if (item && !value) {
              const style = meterStyle(item);
              requireRule(style && pd.services?.meterStyles, 'METER_STYLE_UNAVAILABLE');
              // Persist identity, position and style before the remote removal can become visible.
              journal.rememberAp(pd.project.id, page, meter.id, item.id, items.indexOf(item));
              pd.services.meterStyles.record(pd.project.id, page, meter.id, item.id, style);
              edit = { operation: 'remove', itemId: item.id };
            } else if (!item && value) {
              const saved = journal.ap(pd.project.id, page, meter.id);
              requireRule(saved, 'METER_STYLE_UNAVAILABLE');
              edit = { operation: 'add', itemId: saved.item, name: key, position: saved.position, ...value };
            } else {
              requireRule(item && value, 'INVALID_METER');
              edit = { operation: 'set', itemId: item.id, ...value };
            }
            return call(
              'set_meter',
              { resource: page, propertyId: meter.id, propertyVersion: meter.propertyVersion, edit },
              fence,
            );
          }
          return setFacts(stats, {
            property: statGroup,
            facts: Object.fromEntries(keys.map((k) => [k, desired[k]])),
          });
        },
      };
    },
  };
}
