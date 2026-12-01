import { z } from 'zod';
import { appendCheck } from '../core/ledger.js';
import type { Json, LedgerEvent } from '../core/types.js';
import { canonicalJson, digest } from '../core/values.js';

export type LedgerFormat = 'code' | 'table';
const name = z.string().regex(/\S/u, 'Expected non-empty text.');
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const json: z.ZodType<Json> = z.lazy(() =>
  z.union([z.string(), z.boolean(), z.null(), z.array(json), z.record(z.string(), json)]),
);
export const ledgerEventSchema = z.strictObject({
  eventId: name,
  seq: z.string().regex(/^[1-9][0-9]*$/),
  prevHash: hash.nullable(),
  type: name,
  kumikanDate: name,
  inputs: json,
  attestations: z.array(
    z.strictObject({ requirement: name, decidedBy: z.literal('owner'), evidence: z.array(name).min(1) }),
  ),
  stateDigest: hash,
  supersedes: name.optional(),
});

export function ledgerEventOf({ supersedes, ...event }: z.infer<typeof ledgerEventSchema>): LedgerEvent {
  return { ...event, ...(supersedes === undefined ? {} : { supersedes }) };
}

type Block = {
  kind: string;
  content?: unknown[];
  language?: string;
  text?: string;
  children?: Block[];
};
const paragraph = (text: string): Block => ({ kind: 'paragraph', content: [{ text }] });
const textOf = (b: Block | undefined): string | undefined =>
  b?.kind === 'paragraph' && Array.isArray(b.content) && b.content.length === 1
    ? (b.content[0] as { text?: string } | null)?.text
    : undefined;

function summary(event: LedgerEvent): string {
  return `${event.seq}. ${event.type} · ${event.kumikanDate} · ${event.eventId} · SHA-256 ${digest(event)}`;
}

/** Put the display text first without changing the event's key order or bytes. */
function codeText(line: unknown, payload: string): string {
  return line === undefined ? payload : `{"summary":${canonicalJson(line)},${payload.slice(1)}`;
}

function readEvent(payload: unknown): LedgerEvent {
  return ledgerEventOf(ledgerEventSchema.parse(payload));
}

interface LedgerCodec {
  write(summary: string, payload: string): Block;
  read(block: Block): { line: unknown; event: LedgerEvent; canonical: boolean };
}

const codecs: Record<LedgerFormat, LedgerCodec> = {
  code: {
    write: (line, payload) => ({ kind: 'code', language: 'json', text: codeText(line, payload) }),
    read(block) {
      if (block.kind !== 'code' || block.language !== 'json' || typeof block.text !== 'string')
        throw new Error('Expected a JSON code block.');
      const { summary: line, ...payload } = z
        .looseObject({ summary: z.unknown().optional() })
        .parse(JSON.parse(block.text));
      const event = readEvent(payload);
      return { line, event, canonical: codeText(line, canonicalJson(event)) === block.text };
    },
  },
  table: {
    write: (line, payload) => ({
      kind: 'table',
      children: [
        {
          kind: 'tableRow',
          children: [line, payload].map((text) => ({
            kind: 'tableCell',
            children: [paragraph(text)],
          })),
        },
      ],
    }),
    read(block) {
      const row = block.children?.[0];
      if (
        block.kind !== 'table' ||
        block.children?.length !== 1 ||
        row?.kind !== 'tableRow' ||
        row.children?.length !== 2 ||
        row.children.some((cell) => cell?.kind !== 'tableCell' || cell.children?.length !== 1)
      )
        throw new Error('Expected a table with one row and two text cells.');
      const line = textOf(row.children[0]?.children?.[0]);
      const payload = textOf(row.children[1]?.children?.[0]);
      if (typeof line !== 'string' || typeof payload !== 'string')
        throw new Error('Expected text in the summary and the JSON payload.');
      const event = readEvent(JSON.parse(payload));
      return { line, event, canonical: canonicalJson(event) === payload };
    },
  },
};

export function eventBlock(format: LedgerFormat, event: LedgerEvent): Block {
  return codecs[format].write(summary(event), canonicalJson(event));
}

export interface LedgerIssue {
  block: number;
  eventId?: string;
  message: string;
}

export function checkLedgerAppend(events: readonly LedgerEvent[], event: LedgerEvent) {
  const result = appendCheck({ events }, event);
  if (result === 'append' && event.supersedes) {
    if (
      !events.some((e) => e.eventId === event.supersedes) ||
      events.some((e) => e.supersedes === event.supersedes)
    )
      throw new Error('Correction target is absent or superseded.');
  }
  return result;
}

export function parseLedger(format: LedgerFormat, blocks: readonly unknown[]) {
  const events: LedgerEvent[] = [];
  const issues: LedgerIssue[] = [];
  const warnings: LedgerIssue[] = [];
  const ids = new Set<string>();
  let tail: LedgerEvent | null = null;
  for (const [index, raw] of blocks.entries()) {
    let event: LedgerEvent | undefined;
    try {
      const entry = codecs[format].read(raw as Block);
      event = entry.event;
      if (!entry.canonical) throw new Error('The ledger entry is not in canonical JSON form.');
      if (summary(event) !== entry.line)
        warnings.push({
          block: index + 1,
          eventId: event.eventId,
          message: 'The stored summary does not match the summary generated from the event.',
        });
      if (ids.has(event.eventId)) throw new Error('Duplicate event id in stored ledger.');
      appendCheck(tail, event);
      if (
        event.supersedes &&
        (!ids.has(event.supersedes) || events.some((e) => e.supersedes === event!.supersedes))
      )
        throw new Error('Correction target is absent or superseded.');
      ids.add(event.eventId);
      events.push(event);
    } catch (error) {
      issues.push({
        block: index + 1,
        ...(event ? { eventId: event.eventId } : {}),
        message: (error as Error).message,
      });
    }
    tail = event ?? tail;
  }
  return { events, issues, warnings };
}
