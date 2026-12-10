/**
 * C1.1 (ADR 0098): Edit and apply, the dashboard's answer wherever the bridge cannot make a change by itself. It holds
 * the affected block (or blocks) as Markdown, pre-filled with the suggested change applied as far as it could be, and
 * the reason the automatic plan stopped. Mentions read as [[Name]]; a piece the bridge cannot write (an inline icon) is
 * a ⟦keep N⟧ token, which can be moved but never deleted. Apply writes through the same job path as any Fix (If-Match,
 * journalled, on the Review page with Revert). An empty block is removed.
 */
import { useState } from 'react';
import { ApiError } from '../api';
import { Button, useConfirm } from '../components';

export interface EditDraft {
  readonly pageId: string;
  readonly pageName: string;
  readonly documentId: string;
  readonly reason: string;
  readonly blocks: readonly {
    readonly blockId: string;
    readonly markdown: string;
    readonly suggested: string;
    /** Set when LegendKeeper's API cannot write the block back (an inline icon): shown, never editable here. */
    readonly unwritable?: string;
  }[];
}

export interface EditedBlock {
  readonly blockId: string;
  readonly base: string;
  readonly markdown: string;
}

/** The draft a refusal carries (`NEEDS_EDIT`, or any refusal with a draft), or null. */
export function draftFrom(e: unknown): EditDraft | null {
  if (!(e instanceof ApiError)) return null;
  const details = e.extra.details as { draft?: EditDraft | null } | undefined;
  const d = details?.draft;
  return d && Array.isArray(d.blocks) && d.blocks.length > 0 ? d : null;
}

export function EditAndApply({
  draft,
  onApply,
  onCancel,
  busy,
}: {
  draft: EditDraft;
  onApply: (blocks: readonly EditedBlock[], documentId: string) => Promise<unknown>;
  onCancel: () => void;
  busy?: boolean;
}) {
  const confirm = useConfirm();
  const [text, setText] = useState<readonly string[]>(draft.blocks.map((b) => b.suggested));
  const tokens = (s: string) => s.match(/⟦keep \d+⟧/gu) ?? [];
  const missing = draft.blocks.flatMap((b, i) =>
    b.unwritable ? [] : tokens(b.markdown).filter((t) => !(text[i] ?? '').includes(t)),
  );
  const changed = draft.blocks.some((b, i) => !b.unwritable && (text[i] ?? '') !== b.markdown);
  const writable = draft.blocks.some((b) => !b.unwritable);
  const apply = async () => {
    const yes = await confirm({
      title: 'Apply your text?',
      message: (
        <p>
          The bridge writes {draft.blocks.length === 1 ? 'this block' : 'these blocks'} of{' '}
          <strong>{draft.pageName}</strong> as one job, checked against the page as it is now (If-Match), on
          the Review page with Revert.
        </p>
      ),
      confirmLabel: 'Apply',
    });
    if (!yes) return;
    await onApply(
      draft.blocks.flatMap((b, i) =>
        b.unwritable ? [] : [{ blockId: b.blockId, base: b.markdown, markdown: text[i] ?? '' }],
      ),
      draft.documentId,
    );
  };
  return (
    <section className="card stack" aria-label="Edit and apply" data-edit-apply={draft.pageId}>
      <strong>Edit and apply: {draft.pageName}</strong>
      {draft.reason && (
        <p className="note note-warn small-text">
          Not changed automatically: {draft.reason}. Edit the text below (the suggested change is applied as
          far as it could be), then apply it.
        </p>
      )}
      <p className="small-text muted">
        Markdown: **bold**, *italic*, [text](link). Mentions read as [[Name]]. A ⟦keep N⟧ piece is something
        the bridge cannot write (an inline icon): move it if you like, never delete it. Leave a block empty to
        remove it.
      </p>
      {draft.blocks.map((b, i) => (
        <div key={b.blockId} className="stack">
          {b.unwritable ? (
            <>
              <pre className="wrap small-text">{b.markdown}</pre>
              <p className="note small-text" role="note">
                Not editable here: {b.unwritable}.
              </p>
            </>
          ) : (
            <details className="small-text">
              <summary>As it stands</summary>
              <pre className="wrap">{b.markdown}</pre>
            </details>
          )}
          {!b.unwritable && (
            <textarea
              aria-label={`Block ${i + 1} text`}
              rows={Math.min(12, Math.max(3, Math.ceil(b.markdown.length / 90)))}
              value={text[i] ?? ''}
              onChange={(e) => setText(text.map((t, k) => (k === i ? e.target.value : t)))}
            />
          )}
        </div>
      ))}
      {missing.length > 0 && (
        <p className="small-text" role="alert">
          {missing.join(', ')} is missing: put it back (it is never dropped).
        </p>
      )}
      <div className="row">
        {writable && (
          <Button
            variant="primary"
            busy={busy === true}
            disabled={missing.length > 0 || !changed}
            onClick={() => void apply()}
          >
            Apply…
          </Button>
        )}
        <Button onClick={onCancel}>{writable ? 'Cancel' : 'Close'}</Button>
      </div>
    </section>
  );
}
