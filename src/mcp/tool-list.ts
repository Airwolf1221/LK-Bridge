/**
 * The tool lists' change signal (the owner's report of 20 November 2026: after approving arkona-2026-11-20-f4b, a Claude
 * session connected before the approval kept the old list until the bridge restarted).
 *
 * Every `tools/list` is worked out afresh for its caller (each MCP request gets its own server instance), so the bridge
 * never serves a stale list; but a connected client caches the list it was given and asks again only when told to. This
 * watches everything that can change a list (a pack's rules or approval, a project served or not, a profile's scope or
 * its low-level switch, and since W6.0 whether LK_READ_PROFILES names it), compares a fingerprint of what would be
 * listed, and when it moved tells the transport, which sends `notifications/tools/list_changed` to every connected
 * session listening for it (a 2026-07-28 `subscriptions/listen` stream). A change that leaves every list as it was sends nothing.
 */
export interface ToolListSource {
  /** The tool names listed now for anyone (each tool's own `listed()`, retired tools left out). */
  listed(): readonly string[];
  /** What decides a profile's list besides the tools: each profile's scope and low-level switch. */
  profiles(): readonly {
    readonly id: string;
    readonly scope: string;
    readonly showLowLevelTools: boolean;
    /** W6.0 (ADR 0166): whether the profile may read LegendKeeper (LK_READ_PROFILES names it): it is shown lk_read. */
    readonly lkRead?: boolean;
    /** W6.0b (ADR 0167): whether LK_DRAFT_PROFILES names it: it is shown lk_draft. */
    readonly lkDraft?: boolean;
  }[];
  /**
   * CR-2026-11-R4 (LD-03, LD-04): each connection's profile. A connection the owner moves to another profile has
   * another list (a scope up or down, the low-level tools), so a move tells its sessions too. A connection made or
   * removed tells no one (a new one asks for its list; a removed one has no session left).
   */
  connections?(): readonly { readonly id: string; readonly profileId: string | null }[];
}

export class ToolListWatch {
  private readonly listeners = new Set<() => void>();
  private last: string;
  private lastConnections: Map<string, string | null>;
  private scheduled = false;

  constructor(private readonly source: ToolListSource) {
    this.last = this.fingerprint();
    this.lastConnections = this.connectionMap() ?? new Map<string, string | null>();
  }

  /** Told after every change that moved some list. Returns an unsubscribe function. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Something that may change a list changed: checked once the current turn of the event loop is done. */
  poke(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.check();
    });
  }

  /** Compares now; tells the listeners when a list moved. Returns whether it did. */
  check(): boolean {
    const now = this.fingerprint();
    const connections = this.connectionMap();
    let moved = false;
    if (connections) {
      for (const [id, profile] of connections)
        if (this.lastConnections.has(id) && this.lastConnections.get(id) !== profile) moved = true;
      this.lastConnections = connections;
    }
    if (now === this.last && !moved) return false;
    this.last = now;
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch {
        // A listener that fails never stops the others.
      }
    }
    return true;
  }

  /** Each connection's profile now (null: it could not be read, so no move is judged). */
  private connectionMap(): Map<string, string | null> | null {
    if (!this.source.connections) return null;
    try {
      return new Map(this.source.connections().map((c) => [c.id, c.profileId]));
    } catch {
      return null;
    }
  }

  private fingerprint(): string {
    try {
      const tools = [...this.source.listed()].sort();
      const profiles = [...this.source.profiles()]
        .map(
          (p) =>
            `${p.id}:${p.scope}:${p.showLowLevelTools ? 1 : 0}:${p.lkRead === true ? 1 : 0}:${p.lkDraft === true ? 1 : 0}`,
        )
        .sort();
      return JSON.stringify([tools, profiles]);
    } catch {
      return this.last;
    }
  }
}
