import { normalizeInterfaceDesign, BASE_VIEWS_DESIGN_ID } from '../app/interface-design';
import type { LearningOSSettings } from '../app/settings-contract';
import { DEFAULT_SETTINGS } from '../constants';
import { sha256Hex } from '../infrastructure/text-hash';
import { asAbilityDraft } from './ability-drafts';
import { criterionKeys, emptyUiDrafts, normalizeUiDrafts, type LearningOSUiDrafts } from './draft-store';
import {
  clearDraftsOwnedBy, validateAiPrepareRecord, validateGatewayRecoveryRecord,
  type GatewayRecoveryEntry, type GatewayRecoveryRecordV3,
} from './gateway-recovery';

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
  readonly executableExists: (path: string) => boolean;
  readonly providerIds: ReadonlySet<string>;
  readonly stageCriteria: (unitId: string, stageId: string) => readonly string[] | null;
  readonly verifyGateway: (entry: GatewayRecoveryEntry) => Promise<'committed' | 'current' | 'stale' | 'malformed'>;
  readonly verifyAiPrepare: (record: GatewayRecoveryRecordV3) => Promise<'committed' | 'current' | 'stale' | 'malformed'>;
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
  readonly settings: LearningOSSettings;
  readonly report: PluginStateRestoreReport;
}

const PREFERENCE_KEYS = [
  'openHomeOnStartup', 'pinHome', 'collapseSidebars', 'collapseNavigatorWhenNarrow',
  'showAiRecommendation', 'navMoreOpen', 'atlasAdvancedCanvas',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const BACKUP_STATE_PATH = '.obsidian/plugins/learningos-ui/data.json';

export function verifiedPluginState(manifestText: string, stateText: string): Record<string, unknown> {
  const inventory: unknown = JSON.parse(manifestText);
  if (!isRecord(inventory) || inventory.schema_version !== 1 || inventory.type !== 'backup-manifest'
    || !isRecord(inventory.plugin_state) || inventory.plugin_state.path !== BACKUP_STATE_PATH
    || inventory.plugin_state.declared !== true || inventory.plugin_state.present !== true
    || !Array.isArray(inventory.entries)) {
    throw new Error('The backup inventory does not declare plugin state.');
  }
  const rows = inventory.entries.filter((row: unknown) => isRecord(row)
    && row.root === 'core' && row.path === BACKUP_STATE_PATH);
  if (rows.length !== 1 || rows[0].size !== new TextEncoder().encode(stateText).byteLength
    || rows[0].sha256 !== `sha256:${sha256Hex(stateText)}`) {
    throw new Error('The staged plugin state differs from its backup inventory.');
  }
  const state: unknown = JSON.parse(stateText);
  if (!isRecord(state)) throw new Error('The staged plugin state must be a JSON object.');
  return state;
}

function verifiedDrafts(value: unknown, env: RestoreEnvironment): LearningOSUiDrafts {
  const source = isRecord(value) ? value : {};
  const drafts = emptyUiDrafts();
  for (const key of ['inbox', 'garden'] as const) {
    const row = source[key];
    if (isRecord(row) && typeof row.title === 'string' && typeof row.text === 'string') {
      drafts[key] = { title: row.title, text: row.text };
    }
  }
  const rows = (key: string) => Object.entries(isRecord(source[key]) ? source[key] : {});
  const strings = (value: unknown) => Object.fromEntries(Object.entries(isRecord(value) ? value : {})
    .filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
  drafts.stages = Object.fromEntries(rows('stages').flatMap(([id, row]) =>
    isRecord(row) && typeof row.text === 'string' ? [[id, { text: row.text }]] : []));
  drafts.unitNotes = Object.fromEntries(rows('unitNotes').flatMap(([id, row]) =>
    isRecord(row) && typeof row.title === 'string' && typeof row.text === 'string' ? [[id, {
      title: row.title, text: row.text, recoveredStages: strings(row.recoveredStages),
      expectedRevisions: Object.fromEntries(Object.entries(isRecord(row.expectedRevisions) ? row.expectedRevisions : {})
        .filter((pair): pair is [string, number] => typeof pair[1] === 'number'
          && Number.isSafeInteger(pair[1]) && pair[1] >= 0)),
    }]] : []));
  drafts.selectedStages = Object.fromEntries(rows('selectedStages').filter((pair): pair is [string, string] =>
    typeof pair[1] === 'string' && env.stageCriteria(pair[0], pair[1]) !== null));
  drafts.doneWhen = Object.fromEntries(rows('doneWhen').flatMap(([id, marks]) => {
    const [unit, stage] = id.split('::');
    const criteria = unit && stage ? env.stageCriteria(unit, stage) : null;
    // Positional attestations lack evidence of the original criterion text.
    if (!criteria || !isRecord(marks)) return [];
    return [[id, Object.fromEntries(criterionKeys(criteria).filter((key) => marks[key] === true)
      .map((key) => [key, true]))]];
  }));
  drafts.abilityDrafts = Object.fromEntries(rows('abilityDrafts').flatMap(([id, value]) => {
    const draft = asAbilityDraft(value);
    return draft?.id === id ? [[id, draft]] : [];
  }));
  return normalizeUiDrafts(drafts);
}

export async function projectPluginStateForRestore(
  saved: unknown,
  env: RestoreEnvironment,
): Promise<PluginStateRestoreResult> {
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
  const drafts = verifiedDrafts(source.uiDrafts, env);
  const rawDrafts = isRecord(source.uiDrafts) ? source.uiDrafts : {};
  for (const key of Object.keys(drafts) as Array<keyof LearningOSUiDrafts>) {
    if (!(key in rawDrafts)) continue;
    const category = JSON.stringify(rawDrafts[key]) === JSON.stringify(drafts[key]) ? 'restored' : 'normalized';
    report[category].push(`uiDrafts.${key}`);
  }

  // Class B: durable preferences. Unknown values fall back via normalizers.
  const settings: LearningOSSettings = { ...DEFAULT_SETTINGS, uiDrafts: drafts };
  for (const key of PREFERENCE_KEYS) {
    const value = source[key];
    if (typeof value === 'boolean') { settings[key] = value; report.restored.push(key); }
    else if (key in source) report.reset.push(key);
  }
  if (typeof source.learnArea === 'string') settings.learnArea = source.learnArea;
  const rawDesign = source.uiDesign;
  settings.uiDesign = rawDesign === BASE_VIEWS_DESIGN_ID
    ? BASE_VIEWS_DESIGN_ID : normalizeInterfaceDesign(rawDesign);
  if (rawDesign !== undefined && rawDesign !== settings.uiDesign) {
    report.normalized.push('uiDesign');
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
  if (pythonPath && !env.executableExists(pythonPath)) {
    settings.pythonPath = '';
    report.reset.push('pythonPath (unavailable in the restored environment)');
  } else {
    settings.pythonPath = pythonPath;
    if (pythonPath) report.restored.push('pythonPath');
  }
  const provider = typeof source.preferredAiProvider === 'string'
    ? source.preferredAiProvider : DEFAULT_SETTINGS.preferredAiProvider;
  if (provider && !env.providerIds.has(provider)) {
    settings.preferredAiProvider = DEFAULT_SETTINGS.preferredAiProvider;
    report.reset.push('preferredAiProvider (unavailable in the restored environment)');
  } else {
    settings.preferredAiProvider = provider;
    report.restored.push('preferredAiProvider');
  }

  // Class E: derived caches are dropped, never restored into a new vault.
  if ('atlasRecentConcepts' in source) report.dropped.push('atlasRecentConcepts (derived; rebuilds from use)');
  if ('navigation' in source) report.dropped.push('navigation (derived session state; starts from defaults)');
  settings.atlasRecentConcepts = [];
  // Class C: validate the saved record before asking Core about its exact intent.
  const rawRecovery = source.gatewayRecovery ?? null;
  let gatewayDisposition: GatewayDisposition = rawRecovery === null ? 'clear' : 'malformed';
  let entry: GatewayRecoveryEntry | null = null;
  let prepare: GatewayRecoveryRecordV3 | null = null;
  if (isRecord(rawRecovery) && rawRecovery.schema_version === 3) {
    const validated = validateAiPrepareRecord(rawRecovery);
    if (validated.ok) {
      prepare = validated.record;
      gatewayDisposition = await env.verifyAiPrepare(prepare);
    }
  } else if (rawRecovery !== null) {
    const validated = await validateGatewayRecoveryRecord(rawRecovery);
    if (validated.ok) {
      entry = validated.entry;
      gatewayDisposition = await env.verifyGateway(entry);
    }
  }
  switch (gatewayDisposition) {
    case 'clear':
      settings.gatewayRecovery = null;
      report.gatewayAction = 'clear';
      break;
    case 'committed':
      if (entry) clearDraftsOwnedBy(drafts, entry.envelope,
        entry.record.schema_version === 2 ? entry.record.draft_owner : null, entry.record.created_at);
      settings.gatewayRecovery = null;
      report.gatewayAction = 'history';
      report.normalized.push('gatewayRecovery (already committed in Core receipts; reconciled as history, not replayed)');
      break;
    case 'current':
      settings.gatewayRecovery = entry
        ? { ...entry.record, phase: 'blocked', confirmation: null, last_error: null }
        : { ...prepare, phase: 'blocked', last_error: null };
      report.gatewayAction = 'replay-eligible';
      report.blocked.push('gatewayRecovery (current but unresolved; eligible for reviewed replay only, never automatic execution)');
      break;
    case 'stale':
      settings.gatewayRecovery = { restore_blocked: 'stale', evidence: rawRecovery };
      report.gatewayAction = 'blocked-intent';
      report.blocked.push('gatewayRecovery (stale context; user intent preserved, reassessment required before any mutation)');
      break;
    case 'malformed':
      settings.gatewayRecovery = { restore_blocked: 'malformed', evidence: rawRecovery };
      report.gatewayAction = 'blocked-evidence';
      report.blocked.push('gatewayRecovery (malformed; execution refused, raw evidence preserved for Diagnostics)');
      break;
  }

  // Whole-file rule: unknown top-level keys are reported, not adopted.
  const known = new Set([...Object.keys(DEFAULT_SETTINGS), 'uiDrafts', 'navigation']);
  for (const key of Object.keys(source)) {
    if (!known.has(key)) report.dropped.push(`${key} (unknown top-level key; quarantined from restored settings)`);
  }
  return { settings, report };
}
