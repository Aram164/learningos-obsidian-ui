import { normalizeInterfaceDesign, BASE_VIEWS_DESIGN_ID } from '../app/interface-design';
import { DEFAULT_SETTINGS } from '../constants';
import { normalizeUiDrafts, type LearningOSUiDrafts } from './draft-store';

/**
 * Plugin-state restore projection (P2a). Turns a backed-up `data.json` into
 * the settings a restored vault may start from, plus a per-family report.
 * Restore-by-loading: drafts and preferences pass through the same
 * normalizers the plugin load path uses; no second implementation lives here.
 * Derived state is dropped and reported. Environment-specific values are
 * reset and reported, never silently trusted. A pending gateway record is
 * never restored as implicit authorization: its disposition is decided by
 * Core receipt evidence supplied by the caller, and maps to exactly one of
 * history (committed), replay-eligible (current, reviewed replay only),
 * blocked-intent (stale) or blocked-evidence (malformed).
 */
export type GatewayDisposition = 'clear' | 'committed' | 'current' | 'stale' | 'malformed';

export interface RestoreEnvironment {
  readonly fileExists: (path: string) => boolean;
  readonly providerIds: ReadonlySet<string>;
  readonly gatewayDisposition: GatewayDisposition;
}

export interface PluginStateRestoreReport {
  readonly restored: string[];
  readonly normalized: string[];
  readonly reset: string[];
  readonly dropped: string[];
  readonly blocked: string[];
  readonly gatewayAction: 'clear' | 'history' | 'replay-eligible' | 'blocked-intent' | 'blocked-evidence';
}

export interface PluginStateRestoreResult {
  readonly settings: Record<string, unknown>;
  readonly report: PluginStateRestoreReport;
}

const PREFERENCE_KEYS = [
  'openHomeOnStartup', 'pinHome', 'collapseSidebars', 'collapseNavigatorWhenNarrow',
  'showAiRecommendation', 'navMoreOpen', 'learnArea', 'atlasAdvancedCanvas',
  'palette', 'uiDesignPalettes',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function projectPluginStateForRestore(
  saved: unknown,
  env: RestoreEnvironment,
): PluginStateRestoreResult {
  const report: {
    restored: string[]; normalized: string[]; reset: string[];
    dropped: string[]; blocked: string[];
    gatewayAction: PluginStateRestoreReport['gatewayAction'];
  } = {
    restored: [], normalized: [], reset: [], dropped: [], blocked: [],
    gatewayAction: 'clear',
  };
  const source = isRecord(saved) ? saved : {};
  if (!isRecord(saved)) report.normalized.push('data.json (unreadable or not an object; defaults applied)');

  // Class A/A-: durable drafts and attestations, via the load-path normalizer.
  const drafts: LearningOSUiDrafts = normalizeUiDrafts(
    isRecord(source.uiDrafts) ? (source.uiDrafts as Partial<LearningOSUiDrafts>) : undefined,
  );
  report.restored.push('uiDrafts.stages', 'uiDrafts.unitNotes', 'uiDrafts.inbox',
    'uiDrafts.garden', 'uiDrafts.abilityDrafts', 'uiDrafts.doneWhen', 'uiDrafts.selectedStages');

  // Class B: durable preferences. Unknown values fall back via normalizers.
  const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const key of PREFERENCE_KEYS) {
    if (key in source) { settings[key] = source[key]; report.restored.push(key); }
  }
  const rawDesign = source.uiDesign;
  settings.uiDesign = rawDesign === BASE_VIEWS_DESIGN_ID
    ? BASE_VIEWS_DESIGN_ID : normalizeInterfaceDesign(rawDesign);
  if (rawDesign !== undefined && rawDesign !== settings.uiDesign) {
    report.normalized.push(`uiDesign (${String(rawDesign)} -> ${String(settings.uiDesign)})`);
  } else if (rawDesign !== undefined) report.restored.push('uiDesign');
  settings.uiDrafts = drafts;

  // Class B/D: environment-coupled values are validated, reset when invalid.
  settings.vaultLabel = typeof source.vaultLabel === 'string' ? source.vaultLabel : '';
  if (source.vaultLabel !== undefined && typeof source.vaultLabel !== 'string') {
    report.reset.push('vaultLabel (not a string)');
  } else if (typeof source.vaultLabel === 'string' && source.vaultLabel) {
    report.restored.push('vaultLabel');
  }
  const pythonPath = typeof source.pythonPath === 'string' ? source.pythonPath : '';
  if (pythonPath && !env.fileExists(pythonPath)) {
    settings.pythonPath = '';
    report.reset.push(`pythonPath (${pythonPath} does not exist in the restored environment)`);
  } else {
    settings.pythonPath = pythonPath;
    if (pythonPath) report.restored.push('pythonPath');
  }
  const provider = typeof source.preferredAiProvider === 'string'
    ? source.preferredAiProvider : DEFAULT_SETTINGS.preferredAiProvider;
  if (provider && !env.providerIds.has(provider)) {
    settings.preferredAiProvider = DEFAULT_SETTINGS.preferredAiProvider;
    report.reset.push(`preferredAiProvider (${provider} unavailable in the restored environment)`);
  } else {
    settings.preferredAiProvider = provider;
    report.restored.push('preferredAiProvider');
  }

  // Class E: derived caches are dropped, never restored into a new vault.
  if ('atlasRecentConcepts' in source) report.dropped.push('atlasRecentConcepts (derived; rebuilds from use)');
  if ('navigation' in source) report.dropped.push('navigation (derived session state; starts from defaults)');
  settings.atlasRecentConcepts = [];
  delete settings.navigation;

  // Class C: pending gateway state, governed by caller-supplied Core evidence.
  const rawRecovery = source.gatewayRecovery ?? null;
  switch (env.gatewayDisposition) {
    case 'clear':
      settings.gatewayRecovery = null;
      report.gatewayAction = 'clear';
      break;
    case 'committed':
      settings.gatewayRecovery = null;
      report.gatewayAction = 'history';
      report.normalized.push('gatewayRecovery (already committed in Core receipts; reconciled as history, not replayed)');
      break;
    case 'current':
      settings.gatewayRecovery = rawRecovery;
      report.gatewayAction = 'replay-eligible';
      report.blocked.push('gatewayRecovery (current but unresolved; eligible for reviewed replay only, never automatic execution)');
      break;
    case 'stale':
      settings.gatewayRecovery = rawRecovery;
      report.gatewayAction = 'blocked-intent';
      report.blocked.push('gatewayRecovery (stale context; user intent preserved, reassessment required before any mutation)');
      break;
    case 'malformed':
      settings.gatewayRecovery = rawRecovery;
      report.gatewayAction = 'blocked-evidence';
      report.blocked.push('gatewayRecovery (malformed; execution refused, raw evidence preserved for Diagnostics)');
      break;
  }

  // Whole-file rule: unknown top-level keys are reported, not adopted.
  const known = new Set([...Object.keys(DEFAULT_SETTINGS), 'uiDrafts', 'navigation', 'palette', 'uiDesignPalettes']);
  for (const key of Object.keys(source)) {
    if (!known.has(key)) report.dropped.push(`${key} (unknown top-level key; quarantined from restored settings)`);
  }
  return { settings, report };
}
