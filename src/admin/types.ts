import type { LkArchiveView } from '../db/lk-archive-record.js';
import type { WikiRuntime } from '../wiki/runtime.js';
import type { BackgroundRunner } from '../background.js';
import type { ImageService } from '../images/service.js';
import type { AuthServices } from '../auth/services.js';
import type { AdminSettings, Config } from '../config/index.js';
import type { ProjectRegistry } from '../projects/index.js';
import type { Maintenance } from '../maintenance/index.js';
import type { Policy } from '../policy/index.js';
import type { SecretStore } from '../secrets/store.js';
import type { FeedbackExport } from '../wiki/feedback-export.js';
import type { OffsiteService } from '../offsite/service.js';
import type { DiskSpace } from '../observability/disk.js';
import type { ToolCallLog } from '../toolcalls/index.js';

/**
 * What the admin API needs from the running bridge. `Runtime` (src/runtime.ts) satisfies it; tests may build their own.
 */
import type { ConfigSettingsRuntime } from './config-settings.js';

export interface AdminRuntime {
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
  /** v2 D3, FB-072: the binary uploads; optional for tests' runtimes. */
  readonly images?: ImageService;
  /** W2a (ADR 0105): the wiki and its shadow sync (absent in tests of the dashboard alone). */
  readonly wiki?: WikiRuntime;
  /** v2 E3: the tool-call log (the Tool calls page); optional for tests' runtimes. */
  readonly toolCalls?: ToolCallLog;
  /** v2 E1b: the off-site copy to Google Drive (the Off-site copy page, the Overview's warning); optional for tests. */
  readonly offsite?: OffsiteService;
  /** BACKUP-1 (issue #321): free space where the databases live (the Overview's disk line); optional for tests. */
  readonly disk?: DiskSpace;
  /** OPS5 (ADR 0148): the feedback log's export for Google Drive (absent from narrow test runtimes). */
  readonly feedbackExport?: FeedbackExport;
  /** W7a.2 (ADR 0145): where the database copies are (the Off-site copy page lists them); optional for tests' runtimes. */
  readonly localCopiesDir?: string;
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
