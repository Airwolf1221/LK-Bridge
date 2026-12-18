import type { LkArchiveView } from '../db/lk-archive-record.js';
import type { WikiRuntime } from '../wiki/runtime.js';
import type { BackgroundRunner } from '../background.js';
import type { ImageService } from '../images/service.js';
import type { Lifecycle } from '../lifecycle/index.js';
import type { OutfitStore } from '../art/store.js';
import type { Chronology } from '../chronology/index.js';
import type { AuthServices } from '../auth/services.js';
import type { AdminSettings, Config } from '../config/index.js';
import type { JobEngine } from '../jobs/index.js';
import type { ProjectRegistry } from '../projects/index.js';
import type { Maintenance } from '../maintenance/index.js';
import type { Policy } from '../policy/index.js';
import type { AssetService } from '../assets/index.js';
import type { TreeService } from '../tree/index.js';
import type { SecretStore } from '../secrets/store.js';
import type { Registry } from '../registry/index.js';
import type { SnapshotService } from '../snapshots/service.js';
import type { Restores } from '../snapshots/restores.js';
import type { Rehearsals } from '../snapshots/rehearsal.js';
import type { FeedbackExport } from '../wiki/feedback-export.js';
import type { OffsiteService } from '../offsite/service.js';
import type { ToolCallLog } from '../toolcalls/index.js';
import type { ReviewService } from '../review/service.js';
import type { RevertService } from '../review/revert.js';

/**
 * What the admin API needs from the running bridge. `Runtime` (src/runtime.ts) satisfies it; tests may build their own.
 */
import type { OutcomeReconciler } from '../jobs/reconcile.js';
import type { ConfigSettingsRuntime } from './config-settings.js';

export interface AdminRuntime {
  readonly hiddenDocument?: (name: unknown) => boolean;
  readonly engine: JobEngine;
  /**
   * v3 F6a.1 (ADR 0076 amendment 1): background work an action starts ("Run audit now", "Check now"), owned by the
   * runtime so a stop waits for it (or aborts it) before the database closes.
   */
  readonly background?: BackgroundRunner;
  /** OPS4 (ADR 0137): the LegendKeeper-era archive (its record, and where an archived job, proposal or entry went). */
  readonly lkArchive?: LkArchiveView;
  /** The projects this bridge serves (v2 A1): each one's governor, flags and whether it is served now. */
  readonly projects: ProjectRegistry;
  /** OPS2: the encrypted secret store (its state is shown; values never leave it here). */
  readonly secrets: SecretStore;
  readonly policy: Policy;
  /** Maintenance registry, scheduler and owner commands (chunk 6). */
  readonly maintenance: Maintenance;
  /** v2 A2: the repository tree of each project. */
  readonly tree: TreeService;
  /** v2 A3: the type registry and taxonomy of each project. */
  readonly registry: Registry;
  /** v2 A4: the asset tree of each project. */
  readonly assets: AssetService;
  /** v3 F7 (ADR 0070, G3): each character's outfits (seeding, aliases); optional for tests' runtimes. */
  readonly outfits?: OutfitStore;
  /** v2 C2c: the page lifecycle (settings, the lifecycle record, the link index); optional for tests' runtimes. */
  readonly lifecycle?: Lifecycle;
  /** v2 D1: chronology sync (settings, records, the check); optional for tests' runtimes. */
  readonly chronology?: Chronology;
  /** v2 D3: the image pipeline (the Staging page); optional for tests' runtimes. */
  readonly images?: ImageService;
  /** v2 E1a: snapshots, restores and the rehearsal (the Snapshots page); optional for tests' runtimes. */
  readonly snapshots?: SnapshotService;
  /** W2a (ADR 0105): the wiki and its shadow sync (absent in tests of the dashboard alone). */
  readonly wiki?: WikiRuntime;
  readonly restores?: Restores;
  readonly rehearsals?: Rehearsals;
  /** v2 E3: the tool-call log (the Tool calls page); optional for tests' runtimes. */
  readonly toolCalls?: ToolCallLog;
  /** v2 E1b: the off-site copy to Google Drive (the Off-site copy page, the Overview's warning); optional for tests. */
  readonly offsite?: OffsiteService;
  /** OPS5 (ADR 0148): the feedback log's export for Google Drive (absent from narrow test runtimes). */
  readonly feedbackExport?: FeedbackExport;
  /** W7a.2 (ADR 0145): where the database copies are (the Off-site copy page lists them); optional for tests' runtimes. */
  readonly localCopiesDir?: string;
  /** v3 F3.4 (ADR 0055): the review queue of direct writes (the Review page); optional for tests' runtimes. */
  readonly review?: ReviewService;
  /** v3 F3.4 (ADR 0055): Revert of a direct-write job (the Review and Jobs pages); optional for tests' runtimes. */
  readonly reverts?: RevertService;
  /** v3 F5a (ADR 0067, H10): the reconciliation of writes whose outcome is unknown (absent in some tests). */
  readonly outcomes?: OutcomeReconciler;
  /** The configuration the running components were built from (environment plus the dashboard's stored values). */
  readonly config: Config;
  /** The environment's values alone: what clearing a stored setting falls back to. */
  readonly envConfig: Config;
  /** v3 F8 (ADR 0073): the Settings page's dashboard values and the restart control; optional for tests' runtimes. */
  readonly configSettings?: ConfigSettingsRuntime;
}

export interface AdminDeps {
  readonly runtime: AdminRuntime;
  readonly services: AuthServices;
  readonly settings: AdminSettings;
  readonly version: string;
  /** Directory of the built dashboard (`ui/dist`). When it does not exist `/ui` explains that it was not built. */
  readonly uiDir: string;
  readonly now?: () => number;
}
