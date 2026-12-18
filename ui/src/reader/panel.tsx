/**
 * R1.1 (ADR 0151): the tab panel that switches in place. The header, tab bar and sidebar stay mounted; only what is in
 * the panel changes.
 *
 * A view that `waits` (a document, Relationships, Unresolved, Mentioned in) is mounted hidden while it reads; the view
 * before it stays on screen, gently dimmed and marked busy, until the new one says it is ready (`usePanelReady`), then
 * the two change places in one step. A view already read (from the reader's cache) is ready at once, before the browser
 * paints, so a cached switch never shows the old view at all. A view that does not wait (the gallery, the timeline)
 * shows at once with its own loading line.
 */
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface PanelState {
  /** Whether this view is the one on screen (a waiting view is hidden until it is ready). */
  readonly shown: boolean;
  readonly ready: () => void;
}

const SHOWN: PanelState = { shown: true, ready: () => undefined };
const PanelContext = createContext<PanelState>(SHOWN);

/** Whether the view is on screen (false while it reads behind the one before it). */
export const usePanelShown = (): boolean => useContext(PanelContext).shown;

/** Says the view is ready to be shown (its data arrived, or its error). */
export function usePanelReady(isReady: boolean): void {
  const { ready } = useContext(PanelContext);
  useLayoutEffect(() => {
    if (isReady) ready();
  }, [isReady, ready]);
}

export function SwitchingPanel({
  panelKey,
  waits,
  children,
  onShown,
}: {
  panelKey: string;
  /** Whether this view says when it is ready (else it shows at once). */
  waits: boolean;
  children: ReactNode;
  /** Called once a view is on screen and ready (the page then prefetches the rest). */
  onShown?: (key: string) => void;
}) {
  const [shownKey, setShownKey] = useState(panelKey);
  const last = useRef<{ key: string; node: ReactNode }>({ key: panelKey, node: children });
  const pending = shownKey !== panelKey && waits && last.current.key === shownKey;
  // Not waiting (or nothing to keep showing): the new view is the one on screen.
  if (!pending && shownKey !== panelKey) setShownKey(panelKey);
  if (!pending) last.current = { key: panelKey, node: children };

  const readyNew = useCallback(() => setShownKey(panelKey), [panelKey]);
  const readyShown = useCallback(() => onShown?.(panelKey), [onShown, panelKey]);
  const hidden = useMemo<PanelState>(() => ({ shown: false, ready: readyNew }), [readyNew]);
  const shown = useMemo<PanelState>(() => ({ shown: true, ready: readyShown }), [readyShown]);

  // A view that does not wait is on screen as soon as it is shown.
  useLayoutEffect(() => {
    if (!pending && !waits) onShown?.(panelKey);
  }, [pending, waits, panelKey, onShown]);

  if (!pending)
    return (
      <>
        {[
          <div key={panelKey} className="panel-view" data-testid="panel-view">
            <PanelContext.Provider value={shown}>{children}</PanelContext.Provider>
          </div>,
        ]}
      </>
    );
  return (
    <>
      {[
        <div key={shownKey} className="panel-view panel-stale" aria-busy="true" data-testid="panel-stale">
          <PanelContext.Provider value={SHOWN}>{last.current.node}</PanelContext.Provider>
        </div>,
        <div key={panelKey} className="panel-view" hidden data-testid="panel-view">
          <PanelContext.Provider value={hidden}>{children}</PanelContext.Provider>
        </div>,
      ]}
    </>
  );
}
