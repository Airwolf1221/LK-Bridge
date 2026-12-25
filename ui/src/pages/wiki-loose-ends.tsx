import { useId, useState } from 'react';
import { Badge, Button, ErrorNote, Loading, useAction, useConfirm, RefreshError } from '../components';
import { useLiveApi, includes } from '../reader/live';
import { useProjectApi } from '../project';

/**
 * FB-146, part 2 (issue #272): a revision's loose ends on Review. The line “3 loose ends” opens to what still says the
 * value the revision corrected (each with its words, the old value marked, a link to the passage and one to open it in
 * the editor, and “Fine as it is” with an optional reason), then “Worth reading”, worked out when it is opened. “All
 * fine” closes the whole list after one confirmation that names how many. One goes from the list by itself when its
 * words change. Nothing here changes the wiki's words.
 */

export interface ReviewLooseEnd {
  finding: string;
  item: { kind: string; uid: string };
  page: { uid: string; name: string } | null;
  words: string;
  old: string;
  reason: string;
  href: string | null;
  editHref?: string;
}

interface WorthReading {
  item: { kind: string; uid: string };
  page: { uid: string; name: string } | null;
  words: string;
  old?: string;
  reason: string;
  href: string | null;
}

interface LooseEndsPayload {
  revision: string;
  open: ReviewLooseEnd[];
  worthReading: WorthReading[];
  more: { worthReading: number; reachedLimit: boolean };
}

/** The words with the old value marked (its first appearance; the words as they are when it is not found). */
export function MarkedWords({ words, old }: { words: string; old?: string }) {
  const at = old ? words.toLowerCase().indexOf(old.toLowerCase()) : -1;
  if (!old || at < 0) return <q>{words}</q>;
  return (
    <q>
      {words.slice(0, at)}
      <mark data-testid="old-value">{words.slice(at, at + old.length)}</mark>
      {words.slice(at + old.length)}
    </q>
  );
}

/** The line on a revision with open loose ends, and its list when opened. Nothing when there are none. */
export function LooseEndsLine(props: { revision: string; count: number; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  if (props.count < 1) return null;
  return (
    <details
      className="loose-ends"
      data-testid="loose-ends"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>
        <Badge tone="warn">
          {props.count} loose end{props.count === 1 ? '' : 's'}
        </Badge>{' '}
        <span className="muted small-text">places that still say what this revision corrected</span>
      </summary>
      {open && <LooseEndsList revision={props.revision} onChange={props.onChange} />}
    </details>
  );
}

/** A revision's loose ends shown open (Review's `?revision=` view, which the owner's saved note links to). */
export function LooseEndsOf(props: { revision: string; onChange: () => void }) {
  return <LooseEndsList {...props} hideEmpty />;
}

function LooseEndsList(props: { revision: string; onChange: () => void; hideEmpty?: boolean }) {
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const [done, setDone] = useState('');
  const d = useLiveApi<LooseEndsPayload>(
    `/wiki/review/${props.revision}/loose-ends`,
    (s, data, c) =>
      c.change === 'applied' ||
      c.change === 'reverted' ||
      includes(s.reviews, props.revision) ||
      !!data?.open.some((f) => includes(s.findings, f.finding)),
    () => !!document.querySelector('.loose-ends [data-drafting=true]'),
  );
  if (d.error && d.data === undefined) return <ErrorNote error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  const x = d.data;
  if (props.hideEmpty && !x.open.length && !x.worthReading.length && !done) return null;
  const after = (message: string) => {
    setDone(message);
    d.reload();
    props.onChange();
  };
  const fine = async (f: ReviewLooseEnd, reason: string) => {
    const r = await run(() =>
      api.post<{ message: string }>(`/wiki/findings/${f.finding}/fine`, reason.trim() ? { reason } : {}),
    );
    if (r) after(r.message);
  };
  const allFine = async () => {
    const n = x.open.length;
    const ok = await confirm({
      title: `All ${n} loose end${n === 1 ? '' : 's'} fine as ${n === 1 ? 'it is' : 'they are'}?`,
      message: (
        <p>
          {n === 1 ? 'It is' : `All ${n} are`} closed, and the same words are never raised again for this
          value. Nothing in the wiki changes.
        </p>
      ),
      confirmLabel: 'All fine',
    });
    if (!ok) return;
    const r = await run(() =>
      api.post<{ message: string }>(`/wiki/review/${props.revision}/loose-ends/fine`, {
        count: n,
        confirm: true,
      }),
    );
    if (r) after(r.message);
  };
  return (
    <div className="loose-ends-list">
      <RefreshError of={d} />
      {done && (
        <p className="ok small-text" role="status">
          {done}
        </p>
      )}
      {x.open.length > 0 ? (
        <>
          <ul className="findings" aria-label={`Loose ends of ${x.revision}`} data-testid="loose-ends-open">
            {x.open.map((f) => (
              <LooseEndRow key={f.finding} f={f} busy={busy} onFine={(reason) => void fine(f, reason)} />
            ))}
          </ul>
          <Button className="small" busy={busy} onClick={() => void allFine()}>
            All fine
          </Button>
        </>
      ) : (
        <p className="muted">No loose ends left open.</p>
      )}
      {(x.worthReading.length > 0 || x.more.worthReading > 0) && (
        <section aria-label="Worth reading" data-testid="worth-reading">
          <h4>Worth reading</h4>
          <p className="muted small-text">Things that lean on what changed: they may be right as they are.</p>
          <ul className="changes">
            {x.worthReading.map((w, i) => (
              <li key={`${w.item.kind}:${w.item.uid}:${i}`}>
                <MarkedWords words={w.words} {...(w.old ? { old: w.old } : {})} />
                {w.page && <span className="muted"> · {w.page.name}</span>}
                <span className="muted small-text"> · {w.reason}</span>
                {w.href && (
                  <>
                    {' '}
                    · <a href={w.href}>Read it</a>
                  </>
                )}
              </li>
            ))}
          </ul>
          {x.more.worthReading > 0 && <p className="muted small-text">And {x.more.worthReading} more.</p>}
        </section>
      )}
      {x.more.reachedLimit && (
        <p className="muted small-text">Only the first passages were read; there may be more.</p>
      )}
    </div>
  );
}

function LooseEndRow(props: { f: ReviewLooseEnd; busy: boolean; onFine: (reason: string) => void }) {
  const { f } = props;
  const [reason, setReason] = useState('');
  const id = useId();
  return (
    <li
      className="finding loose-end"
      data-finding={f.finding}
      data-drafting={!!reason}
      data-live-row={f.finding}
    >
      <MarkedWords words={f.words} old={f.old} />
      {f.page && <span className="muted"> · {f.page.name}</span>}
      <span className="row">
        {f.href && <a href={f.href}>Read it</a>}
        {f.editHref && <a href={f.editHref}>Open in the editor</a>}
        <label htmlFor={id} className="visually-hidden">
          Why {f.finding} is fine as it is
        </label>
        <input
          id={id}
          type="text"
          placeholder="Why it is right (optional)"
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
        />
        <Button
          className="small"
          busy={props.busy}
          onClick={() => props.onFine(reason)}
          aria-label={`Fine as it is: ${f.finding}`}
        >
          Fine as it is
        </Button>
      </span>
    </li>
  );
}
