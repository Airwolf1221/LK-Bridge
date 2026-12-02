import { z } from 'zod';
import { appendSkill, emptyLedger, ledgerRules, type RecordEntry } from '../core/skill-ledger.js';
import type { SkillEvent } from '../core/skill-events.js';
import type { LedgerEvent } from '../core/types.js';
import { digest, requireRule } from '../core/values.js';
import { graphRegistry } from '../skills/definitions.js';
import { skillProjection, holderView } from '../skills/views.js';
import type { PendingNativeJob, SkillsJournal } from './journal.js';
import { marker, nativeFields, statistics, type Fields } from './projection.js';
import { sourceSchema, type Source, type DefinitionProvider } from './provider.js';

export interface ObservedRecord {
  events: LedgerEvent[];
  fields: Fields;
  fieldHashes: Record<string, string>;
  versions: Record<string, string>;
  /** The job id if the native tool accepted the append and is still running. */
  append(event: LedgerEvent): Promise<string | undefined>;
  hiddenCommand(hash: string): Promise<SkillEvent>;
  // Each write uses the versions from this observation. A queued write returns its job id.
  write(keys: string[], desired: Fields): Promise<string | undefined>;
}
export type NativeJobOutcome = { status: 'verified' | 'pending' } | { status: 'failed'; error: Error };

export interface NativePort {
  observe(): Promise<ObservedRecord>;
  findEvent(eventId: string): Promise<LedgerEvent | undefined>;
  assertScope(): Promise<void>;
  wait(jobId: string): Promise<NativeJobOutcome>;
}
const equal = (a: unknown, b: unknown) => digest(a ?? null) === digest(b ?? null);
const inputs = z.strictObject({
  adapter: z.literal('skills-native-v1'),
  corpus: z.string(),
  source: sourceSchema,
  commandDigest: z.string(),
  ruleDigest: z.string(),
  ruleVersion: z.string().min(1).optional(),
  before: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
});
const inSync = (seq: string) => 'in sync at ' + seq;

export class NativeSkillsRecord {
  private readonly resolve;
  constructor(
    private readonly project: string,
    private readonly page: string,
    private readonly port: NativePort,
    private readonly journal: SkillsJournal,
    private readonly definitions: DefinitionProvider,
  ) {
    this.resolve = graphRegistry(...definitions.graphs);
  }
  private command(source: Source, observed: ObservedRecord) {
    return source.kind === 'fixture'
      ? this.definitions.command(source)
      : observed.hiddenCommand(source.digest);
  }
  private envelope(
    record: RecordEntry,
    command: SkillEvent,
    source: Source,
    parent: LedgerEvent | undefined,
    before: Record<string, string>,
  ): LedgerEvent {
    return {
      eventId: source.kind === 'hidden' ? 'hidden-' + digest(record.eventId) : record.eventId,
      type: record.body.type,
      kumikanDate: record.at,
      seq: record.seq,
      prevHash: parent ? digest(parent) : null,
      stateDigest: record.stateDigest,
      inputs: {
        adapter: 'skills-native-v1',
        corpus: this.definitions.version,
        source,
        before,
        commandDigest: digest(command),
        ruleDigest: record.ruleDigest,
        ...(command.ruleVersion === undefined ? { ruleVersion: record.ruleVersion } : {}),
      },
      attestations: [],
    };
  }
  private async load() {
    const observed = await this.port.observe();
    let snap = emptyLedger();

    let parent: LedgerEvent | undefined;
    for (const event of observed.events) {
      const ref = inputs.parse(event.inputs);
      const command = await this.command(ref.source, observed);
      const previous = snap;
      requireRule(
        command.ruleVersion !== undefined || ref.ruleVersion !== undefined,
        'MISSING_SKILLS_RULE_PIN',
      );
      const pinned = ref.ruleVersion === undefined ? command : { ...command, ruleVersion: ref.ruleVersion };
      snap = appendSkill(snap, pinned, undefined, this.resolve, this.definitions.variants);
      requireRule(
        snap !== previous &&
          equal(event, this.envelope(snap.events.at(-1)!, command, ref.source, parent, ref.before)),
        'INVALID_SKILLS_LEDGER',
      );
      parent = event;
    }
    const rules = ledgerRules(snap);
    const view = skillProjection(snap, this.definitions.graphs, this.resolve, rules);
    const desired = nativeFields(view, this.definitions.graphs, rules);
    const head = snap.events.length ? digest(snap.events.at(-1)) : null;
    const receipt = parent && this.journal.entry(this.project, this.page, parent.eventId, digest(parent));
    // The envelope pins the pre-image hashes, including a fresh fixture's placeholders.
    // A second runtime can recognise outstanding work even without the writer's journal.
    const beforeHashes = parent ? inputs.parse(parent.inputs).before : {};
    if (parent) desired[marker] = inSync(parent.seq);
    const changes = Object.entries(desired)
      .filter(([key, value]) => !equal(observed.fields[key], value))
      .map(([key, after]) => {
        const before = observed.fields[key] ?? null;
        const drift =
          receipt?.steps.complete === 'verified' ||
          receipt?.steps[key] === 'verified' ||
          observed.fields[marker] === desired[marker] ||
          observed.fieldHashes[key] !== beforeHashes[key];
        return { key, before, after, drift };
      });
    return { observed, snap, parent, view, head, desired, changes, rules };
  }
  async read(view: 'author' | 'holder') {
    const r = await this.load();
    if (view === 'holder') return { head: r.head, view: holderView(r.view, this.definitions.graphs) };
    return {
      head: r.head,
      rule: { version: r.rules.version, digest: r.rules.digest },
      corpus: this.definitions.version,
      graphs: this.definitions.graphs.map(({ graphId, version, digest }) => ({ graphId, version, digest })),
      versions: r.observed.versions,
      seq: r.parent?.seq ?? '0',
      native: { observed: r.observed.fields, desired: r.desired },
      projection: r.view,
      attestations: r.snap.events.map(({ eventId, source, body }) => ({ eventId, source, body })),
      differences: r.changes,
    };
  }
  private async prepare(source: Source, r: Awaited<ReturnType<NativeSkillsRecord['load']>>) {
    const command = await this.command(source, r.observed);
    const next = appendSkill(r.snap, command, undefined, this.resolve, this.definitions.variants);
    const duplicate = next === r.snap;
    const event = duplicate
      ? r.observed.events[r.snap.events.findIndex((e) => e.eventId === command.eventId)]!
      : this.envelope(next.events.at(-1)!, command, source, r.parent, r.observed.fieldHashes);
    requireRule(equal(inputs.parse(event.inputs).source, source), 'CONFLICT');
    const rules = ledgerRules(next);
    const after = skillProjection(next, this.definitions.graphs, this.resolve, rules);
    const fields = {
      ...nativeFields(after, this.definitions.graphs, rules),
      [marker]: inSync(next.events.at(-1)!.seq),
    };
    const token = digest({
      project: this.project,
      page: this.page,
      head: r.head,
      event,
      fields: r.observed.fields,
      versions: r.observed.versions,
    });
    const native = Object.entries(fields)
      .filter(([k, v]) => !equal(r.observed.fields[k], v))
      .map(([key, after]) => ({ key, before: r.observed.fields[key] ?? null, after }));
    return {
      r,
      event,
      duplicate,
      token,
      diff: { before: r.view, after, appended: next.events.slice(r.snap.events.length), native },
    };
  }
  async plan(source: Source) {
    const r = await this.load();
    try {
      const { token, event, diff, duplicate } = await this.prepare(source, r);
      return {
        ok: true,
        head: r.head,
        planToken: token,
        event,
        diff,
        duplicate,
        priorDifferences: r.changes,
      };
    } catch (error) {
      return {
        ok: false,
        head: r.head,
        reasons: [error instanceof Error ? error.message : String(error)],
        diff: { before: r.view, after: r.view, appended: [], native: [] },
      };
    }
  }
  private async waitForNative(pending: PendingNativeJob) {
    const outcome = await this.port.wait(pending.jobId);
    const append = pending.keys[0] === 'append';
    if (outcome.status === 'pending')
      return {
        status: append ? 'append_pending' : 'projection_pending',
        head: pending.head,
        pendingJobs: [pending.jobId],
        ...(append ? {} : { seq: pending.event.seq, committedEventId: pending.event.eventId }),
      };
    if (outcome.status === 'failed') {
      this.journal.settle(this.project, this.page, pending, 'unconfirmed');
      throw outcome.error;
    }

    const record = await this.load();
    this.journal.settle(this.project, this.page, pending, 'verified');
    requireRule(record.parent && equal(record.parent, pending.event), 'STALE_HEAD');
    requireRule(!record.changes.some(({ key }) => pending.keys.includes(key)), 'READBACK_MISMATCH');
    return { record };
  }
  private async resumeNative() {
    const pending = this.journal.pending(this.project, this.page);
    if (pending) return this.waitForNative(pending);
  }
  private async queueNative(pending: PendingNativeJob) {
    // Keep the receipt before waiting, including when the bridge or caller stops in the meantime.
    this.journal.queue(this.project, this.page, pending);
    return this.waitForNative(pending);
  }
  async commit(source: Source, token: string) {
    return this.journal.writer(this.project, this.page, async () => {
      await this.port.assertScope();
      const resumed = await this.resumeNative();
      if (resumed && 'status' in resumed) return resumed;
      const {
        r,
        event,
        duplicate,
        token: current,
      } = await this.prepare(source, resumed?.record ?? (await this.load()));
      if (!duplicate) {
        requireRule(current === token, 'STALE_PLAN');
        if (r.changes.length) return { status: 'reconcile_required', differences: r.changes };
        const hash = digest(event);
        this.journal.intent(this.project, this.page, event);
        await this.port.assertScope();
        let jobId;
        try {
          jobId = await r.observed.append(event);
        } catch (error) {
          // An ambiguous acknowledgement is decided by the provider, by identity AND content.
          const found = await this.port.findEvent(event.eventId);
          if (!found || !equal(found, event)) {
            this.journal.step(
              this.project,
              this.page,
              event.eventId,
              hash,
              'append',
              found ? 'conflict' : 'unconfirmed',
            );
            throw error;
          }
        }
        if (jobId) {
          const queued = await this.queueNative({ event, jobId, keys: ['append'], head: r.head });
          return 'status' in queued ? queued : this.sync(event, undefined, queued.record);
        }
        this.journal.step(this.project, this.page, event.eventId, hash, 'append', 'verified');
      }
      return this.sync(event);
    });
  }
  reconcile(restoreProjection?: string) {
    return this.journal.writer(this.project, this.page, async () => {
      await this.port.assertScope();
      const resumed = await this.resumeNative();
      if (resumed && 'status' in resumed) return resumed;
      return this.sync(undefined, restoreProjection, resumed?.record);
    });
  }
  private async sync(
    committed?: LedgerEvent,
    restoreProjection?: string,
    observed?: Awaited<ReturnType<NativeSkillsRecord['load']>>,
  ) {
    let r = observed ?? (await this.load());
    if (committed) {
      requireRule(
        r.observed.events.some((event) => event.eventId === committed.eventId && equal(event, committed)),
        'COMMITTED_EVENT_MISSING',
      );
    }
    const tail = r.parent;
    if (!tail) return { status: 'empty', head: null };
    const head = r.head,
      hash = digest(tail);
    this.journal.intent(this.project, this.page, tail);
    const step = (key: string, status: string) =>
      this.journal.step(this.project, this.page, tail.eventId, hash, key, status);
    const result = { head, seq: tail.seq, ...(committed ? { committedEventId: committed.eventId } : {}) };
    const attempted = new Set<string>();
    const approved = new Map<string, unknown>();
    const decisionToken = (drift: typeof r.changes) =>
      digest({ project: this.project, page: this.page, head, drift, versions: r.observed.versions });
    if (restoreProjection) {
      const drift = r.changes.filter((c) => c.drift);
      requireRule(drift.length && decisionToken(drift) === restoreProjection, 'STALE_OWNER_DECISION');
      for (const change of drift) approved.set(change.key, change.before);
      step('ownerDecision', restoreProjection);
    }
    while (r.changes.length) {
      const drift = r.changes.filter(
        (c) => c.drift && !(approved.has(c.key) && equal(approved.get(c.key), c.before)),
      );
      if (drift.length)
        return { ...result, status: 'drift', differences: drift, decisionToken: decisionToken(drift) };
      const pending = r.changes.filter((c) => c.key !== marker).map((c) => c.key);
      // The marker gets its own write after an independent complete readback.
      const keys = pending.length ? pending : [marker];
      const isStatistic = (key: string) => statistics.some((stat) => stat === key);
      const first = keys[0]!;
      const selected = isStatistic(first) ? keys.filter(isStatistic) : [first];
      requireRule(!selected.some((k) => attempted.has(k)), 'READBACK_MISMATCH');
      await this.port.assertScope();
      for (const key of selected) {
        attempted.add(key);
        step(key, 'writing');
      }
      let jobId;
      try {
        jobId = await r.observed.write(selected, r.desired);
      } catch (error) {
        for (const key of selected) step(key, 'unconfirmed');
        throw error;
      }
      if (jobId) {
        const queued = await this.queueNative({ event: tail, jobId, keys: selected, head });
        if ('status' in queued) return queued;
        r = queued.record;
        continue;
      }
      r = await this.load();
      requireRule(r.head === head && r.parent && digest(r.parent) === hash, 'STALE_HEAD');
      for (const key of selected) {
        requireRule(!r.changes.some((c) => c.key === key), 'READBACK_MISMATCH');
        step(key, 'verified');
      }
    }
    step('complete', 'verified');
    return { ...result, status: 'verified' };
  }
}
