/**
 * R1.1 (ADR 0151): the entity page's quieter sidebar. Every section folds, its heading carrying a count of what it holds;
 * each section's state is remembered per browser (the first two open and the rest closed until the owner chooses), and
 * the whole sidebar folds away, giving the document the page's width. Remembering goes through `remembered`, so a
 * browser that refuses storage simply starts from the defaults.
 */
import { useId, type ReactNode } from 'react';
import { useRemembered } from './common';

export function SideSection({
  id,
  title,
  count,
  index,
  children,
  testId,
}: {
  /** The key it is remembered under (`sidebar.<id>`). */
  id: string;
  title: string;
  /** What the heading counts (none for a section that is a set of actions). */
  count?: number;
  /** Its place in the sidebar: the first two start open. */
  index: number;
  children: ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useRemembered(`sidebar.${id}`, index < 2);
  const body = useId();
  return (
    <section
      className={`side-section${open ? '' : ' side-section-closed'}`}
      data-testid={testId ?? `side-${id}`}
    >
      <h2>
        <button
          type="button"
          className="side-toggle"
          aria-expanded={open}
          aria-controls={body}
          onClick={() => setOpen(!open)}
        >
          <span className="side-chevron" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
          {title}
          {count !== undefined && (
            <>
              {' '}
              <span className="side-count">({count})</span>
            </>
          )}
        </button>
      </h2>
      <div id={body} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/** Whether the whole sidebar is shown, remembered per browser. */
export function useSidebarOpen(): [boolean, (v: boolean) => void] {
  return useRemembered('sidebar.open', true);
}
