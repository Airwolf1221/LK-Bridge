import type { MarkdownDiff } from './types';

/**
 * v2 C1: a page write's Markdown diff, in hunks; keep regions are one labelled placeholder line each. W7a.5 (ADR 0145):
 * moved here from the Proposals page, which went with the job engine; the wiki's Review page shows its revisions with it.
 */
export function MarkdownDiffView({ diff, title }: { diff: MarkdownDiff; title: string }) {
  return (
    <div className="change" data-path="markdown">
      <h4>{title}</h4>
      <p className="muted small-text">
        {diff.added} line{diff.added === 1 ? '' : 's'} added, {diff.removed} removed. Lines in square brackets
        are keep regions: blocks Markdown cannot show, kept exactly as they are unless the agent dropped them.
        {diff.coarse
          ? ' The page is too large to align line by line here, so the changed part is shown whole.'
          : ''}
      </p>
      {diff.hunks.length === 0 ? (
        <p className="muted">No change to the page’s text.</p>
      ) : (
        diff.hunks.map((h, i) => (
          <div key={i} className="diff" role="group" aria-label={`Markdown changes, part ${i + 1}`}>
            <div className="diff-line muted mono small-text">
              Lines {h.beforeStart}–{h.beforeStart + Math.max(0, h.beforeLines - 1)} before, {h.afterStart}–
              {h.afterStart + Math.max(0, h.afterLines - 1)} after
            </div>
            {h.lines.map((l, j) => (
              <div
                key={j}
                className={`diff-line ${l.kind === 'add' ? 'diff-add' : l.kind === 'del' ? 'diff-del' : ''}`}
                data-kind={l.kind}
              >
                <span
                  className="diff-mark"
                  aria-label={l.kind === 'add' ? 'added' : l.kind === 'del' ? 'removed' : 'unchanged'}
                >
                  {l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}
                </span>
                <span className="mono">{l.text}</span>
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}
