import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEFAULT_IMAGE_SETTINGS,
  DEFAULT_SNAPSHOT_SETTINGS,
  loadToolsConfig,
} from '../../src/config/index.js';
import {
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
  DEFAULT_LEGACY_ERA_MAP,
} from '../../src/config/canon-defaults.js';
import { EMPTY_LAYERED_TEXT, effectiveList } from '../../src/config/layered-lists.js';
import { sniffImageType, checkTargetUrl, UploadHttpError } from '../../src/mcp/tools/upload-http.js';
import { BRIDGE_INSTRUCTIONS } from '../../src/mcp/tools/index.js';

describe('tools configuration', () => {
  it('has the documented defaults', () => {
    expect(loadToolsConfig({})).toEqual({
      upload: {
        maxBytes: 10 * 1024 * 1024,
        allowUrlSource: true,
        fetchTimeoutMs: 15_000,
        putTimeoutMs: 120_000,
      },
      outboundExtraPorts: new Set(),
      images: DEFAULT_IMAGE_SETTINGS,
      snapshots: DEFAULT_SNAPSHOT_SETTINGS,
      // v3 F6a.1 (ADR 0061 amendment 1): the hang warnings.
      slowRequestWarnMs: 30_000,
      slowRequestRepeatMs: 60_000,
      eventLoopLagWarnMs: 2_000,
      memoryWarnFraction: 0.7,
      diskWarnGb: 10, // BACKUP-1 (issue #321)
      // I1.2 (ADR 0097): the legacy era dates and the current-canon patterns (W7a.4: the wiki's canon check).
      legacyEraMap: DEFAULT_LEGACY_ERA_MAP,
      // C1.2 (ADR 0100): layered over the defaults; nothing added or removed.
      cleanupHeadingPatterns: EMPTY_LAYERED_TEXT,
      cleanupPhrasePatterns: EMPTY_LAYERED_TEXT,
      // W5a.3 (ADR 0139): an agent's art import, per call.
      wikiArtImportMaxBytes: 64 * 1024 * 1024,
      // OPS5 (ADR 0148): the feedback log's export on Google Drive.
      feedbackDriveExport: true,
      feedbackDriveFolder: 'LK-Bridge feedback',
      // W6.0 (ADR 0166): the profiles that may read LegendKeeper with lk_read.
      lkReadProfiles: 'Claude',
      // W6.0b (ADR 0167): the profiles that may build drafts there with lk_draft.
      lkDraftProfiles: 'Claude',
      wikiArtImportMaxImages: 20,
      wikiEnrichmentCap: 100,
      wikiImageConcurrency: 2,
      // FB-140 (ADR 0162): the days an image waits in the bin.
      wikiImageBinDays: 7,
      // W4b.2 (ADR 0121): the nightly sweep's cap.
      wikiSweepNightlyCap: 50,
      wikiRenderCacheChars: 24_000_000,
    });
    // …and the effective lists they read are the built-in defaults.
    const t = loadToolsConfig({});
    expect(effectiveList('CLEANUP_HEADING_PATTERNS', t.cleanupHeadingPatterns)).toEqual([
      ...DEFAULT_CLEANUP_HEADING_PATTERNS,
    ]);
    expect(effectiveList('CLEANUP_PHRASE_PATTERNS', t.cleanupPhrasePatterns)).toEqual([
      ...DEFAULT_CLEANUP_PHRASE_PATTERNS,
    ]);
    // W7a.5 (ADR 0145): the snapshot store keeps only its directories (the off-site mirror reads it); retention went
    // with the snapshot writer.
    expect(DEFAULT_SNAPSHOT_SETTINGS).toEqual({
      dataDir: null,
      backupDir: null, // R4 A6-01: BACKUP_DIR (unset: backups/ next to the database)
    });
    expect(loadToolsConfig({ SNAPSHOT_DIR: '/srv/snap' }).snapshots).toMatchObject({ dataDir: '/srv/snap' });
    // v2 D3 (ADR 0041): the image settings' defaults, spelled out.
    expect(DEFAULT_IMAGE_SETTINGS).toEqual({
      maxPixels: 100_000_000,
      maxFrames: 300,
      convertTimeoutMs: 60_000,
      dataDir: null,
      ratePerPrincipalPerHour: 1000,
      ratePerIpPerHour: 60,
      bodyTimeoutMs: 120_000,
      idleTimeoutMs: 15_000,
      archiveMaxEntries: 300,
      archiveMaxUncompressedBytes: 2 * 1024 ** 3,
      assetHosts: ['assets.legendkeeper.com', 'assets2.legendkeeper.com'],
    });
    // v2 E5.2: the defaults apply only where LK_ASSET_HOSTS is unset; a set list is kept as it is.
    expect(loadToolsConfig({}).images.assetHosts).toEqual([
      'assets.legendkeeper.com',
      'assets2.legendkeeper.com',
    ]);
    expect(loadToolsConfig({ LK_ASSET_HOSTS: 'assets.legendkeeper.com' }).images.assetHosts).toEqual([
      'assets.legendkeeper.com',
    ]);
    expect(() => loadToolsConfig({ LK_ASSET_HOSTS: 'https://evil.example/x' })).toThrow(/LK_ASSET_HOSTS/);
    expect(
      loadToolsConfig({ LK_ASSET_HOSTS: 'Assets.LegendKeeper.com, cdn.example.org' }).images.assetHosts,
    ).toEqual(['assets.legendkeeper.com', 'cdn.example.org']);
  });
  it('parses OUTBOUND_EXTRA_PORTS_ALLOWLIST and refuses a malformed entry (v1.0.1)', () => {
    expect([
      ...loadToolsConfig({ OUTBOUND_EXTRA_PORTS_ALLOWLIST: 'images.example.org:8443' }).outboundExtraPorts,
    ]).toEqual(['images.example.org:8443']);
    expect(() => loadToolsConfig({ OUTBOUND_EXTRA_PORTS_ALLOWLIST: '*.example.org:8443' })).toThrow(
      /OUTBOUND_EXTRA_PORTS_ALLOWLIST/,
    );
  });
  it('reads overrides and rejects bad values by name only', () => {
    expect(
      loadToolsConfig({ UPLOAD_ALLOW_URL_SOURCE: 'false', UPLOAD_MAX_BYTES: '5000' }).upload,
    ).toMatchObject({
      allowUrlSource: false,
      maxBytes: 5000,
    });
    expect(() => loadToolsConfig({ UPLOAD_MAX_BYTES: 'lots' })).toThrow(ConfigError);
  });
});

describe('the bridge’s instructions', () => {
  it('tells agents what the plan requires', () => {
    for (const phrase of [
      // v2 A1
      'list_projects',
      // P1 (ADR 0095): one world, so the project is optional unless several are listed
      'leave it out unless list_projects shows more than one',
      // W7a.2 (ADR 0145): the wiki's guide first; bridge_info says what may be done
      'FIRST call wiki_guide',
      'bridge_info',
    ]) {
      expect(BRIDGE_INSTRUCTIONS).toContain(phrase);
    }
    // W7a.2: no withdrawn tool is named.
    for (const gone of [
      'bridge_estimate',
      'get_bridge_guide',
      'get_markdown_guide',
      'lk_api_',
      'proposal_captured',
    ]) {
      expect(BRIDGE_INSTRUCTIONS).not.toContain(gone);
    }
  });
});

describe('image helpers', () => {
  it('recognises the four image formats by their first bytes', () => {
    expect(sniffImageType(Buffer.from('89504e470d0a1a0a00', 'hex'))).toBe('image/png');
    expect(sniffImageType(Buffer.from('ffd8ffe000', 'hex'))).toBe('image/jpeg');
    expect(sniffImageType(Buffer.from('GIF89a....'))).toBe('image/gif');
    expect(sniffImageType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]))).toBe(
      'image/webp',
    );
    expect(sniffImageType(Buffer.from('<svg></svg>'))).toBeNull();
  });
  it('checks the shape of a target URL', () => {
    expect(() => checkTargetUrl('https://example.com/a')).not.toThrow();
    for (const bad of [
      'http://example.com/',
      'https://u:p@example.com/',
      'https://[::1]/',
      'https://127.0.0.1/',
      'https://169.254.169.254/',
      'ftp://x',
      'nonsense',
    ]) {
      expect(() => checkTargetUrl(bad), bad).toThrow(UploadHttpError);
    }
  });
});
