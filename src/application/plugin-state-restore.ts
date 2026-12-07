import { normalizeInterfaceDesign, BASE_VIEWS_DESIGN_ID } from '../app/interface-design';
import type { LearningOSSettings } from '../app/settings-contract';
import { DEFAULT_SETTINGS } from '../constants';
import { sha256Hex } from '../infrastructure/text-hash';
import { asAbilityDraft } from './ability-drafts';
import { criterionKeys, emptyUiDrafts, normalizeUiDrafts, type LearningOSUiDrafts } from './draft-store';
import {
  clearDraftsOwnedBy, makeRestoreBlockedRecord, normalizeGatewayRecoveryArchive,
  parseRestoreBlockedRecord, sameReceiptIdentity,
  validateAiPrepareRecord, validateGatewayRecoveryRecord,
  type GatewayRecoveryEntry, type GatewayRecoveryRecordV3,
  type RestoreVerificationResult, type RestoreVerificationStatus,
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
export type GatewayDisposition = RestoreVerificationStatus;

export interface RestoreEnvironment {
  readonly executableExists: (path: string) => boolean;
  readonly providerIds: ReadonlySet<string>;
  readonly stageCriteria: (unitId: string, stageId: string) => readonly string[] | null;
  readonly verifyGateway: (entry: GatewayRecoveryEntry) => Promise<RestoreVerificationStatus | RestoreVerificationResult>;
  readonly verifyAiPrepare: (record: GatewayRecoveryRecordV3) => Promise<RestoreVerificationStatus | RestoreVerificationResult>;
}

export interface PluginStateRestoreReport {
  readonly restored: string[];
  readonly normalized: string[];
  readonly reset: string[];
  readonly dropped: string[];
  readonly blocked: string[];
  readonly gatewayAction:
    | 'clear'
    | 'history'
    | 'replay-eligible'
    | 'blocked-intent'
    | 'blocked-inconsistent'
    | 'blocked-conflict'
    | 'blocked-unavailable'
    | 'blocked-evidence';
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

export { createExclusiveFile } from '../infrastructure/exclusive-file';

const BACKUP_STATE_PATH = '.obsidian/plugins/learningos-ui/data.json';
export const RESTORE_STAGING_DIR = '.obsidian/learningos-ui-restore';

const SENSITIVE_PLUGIN_STATE_KEYS = new Set([
  'apikey', 'token', 'accesstoken', 'refreshtoken', 'authtoken', 'bearertoken',
  'apitoken', 'secret', 'clientsecret', 'apisecret', 'password', 'passphrase',
  'credential', 'credentials', 'authorization', 'privatekey', 'cookie',
]);
const MAX_JSON_DEPTH = 100;

/** Strict RFC 8259 parser: rejects NaN/Infinity, duplicate keys, excess depth. */
export function strictParseJson(text: string): unknown {
  let i = 0;
  const fail = (): never => { throw new Error('malformed JSON'); };
  const ws = (): void => { while (i < text.length && ' \t\n\r'.includes(text[i]!)) i += 1; };
  function parseValue(depth: number): unknown {
    if (depth > MAX_JSON_DEPTH) fail();
    ws();
    const c = text[i];
    if (c === '{') return parseObject(depth);
    if (c === '[') return parseArray(depth);
    if (c === '"') return parseString();
    if (c === 't') { expect('true'); return true; }
    if (c === 'f') { expect('false'); return false; }
    if (c === 'n') { expect('null'); return null; }
    return parseNumber();
  }
  function expect(lit: string): void {
    if (text.slice(i, i + lit.length) !== lit) fail();
    i += lit.length;
  }
  function parseString(): string {
    if (text[i] !== '"') fail();
    i += 1;
    let out = '';
    while (i < text.length) {
      const c = text[i]!;
      if (c === '"') { i += 1; return out; }
      if (c === '\\') {
        const e = text[i + 1];
        if (e === 'u') {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail();
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else if (e !== undefined && '"\\/bfnrt'.includes(e)) {
          out += ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' } as Record<string, string>)[e];
          i += 2;
        } else fail();
      } else if (c < ' ') fail();
      else { out += c; i += 1; }
    }
    return fail();
  }
  function parseNumber(): number {
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) return fail();
    i += m[0]!.length;
    const n = Number(m[0]);
    if (!Number.isFinite(n)) fail();
    return n;
  }
  function parseObject(depth: number): Record<string, unknown> {
    i += 1;
    const obj: Record<string, unknown> = {};
    ws();
    if (text[i] === '}') { i += 1; return obj; }
    for (;;) {
      ws();
      const key = parseString();
      if (Object.prototype.hasOwnProperty.call(obj, key)) fail();
      const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (SENSITIVE_PLUGIN_STATE_KEYS.has(normalized)) {
        throw new Error('plugin state carries a credential-bearing field');
      }
      ws();
      if (text[i] !== ':') fail();
      i += 1;
      Object.defineProperty(obj, key, {
        value: parseValue(depth + 1), enumerable: true, writable: true, configurable: true,
      });
      ws();
      if (text[i] === ',') { i += 1; continue; }
      if (text[i] === '}') { i += 1; return obj; }
      fail();
    }
  }
  function parseArray(depth: number): unknown[] {
    i += 1;
    const arr: unknown[] = [];
    ws();
    if (text[i] === ']') { i += 1; return arr; }
    for (;;) {
      arr.push(parseValue(depth + 1));
      ws();
      if (text[i] === ',') { i += 1; continue; }
      if (text[i] === ']') { i += 1; return arr; }
      fail();
    }
  }
  const value = parseValue(0);
  ws();
  if (i !== text.length) fail();
  validateEnvelopeJson(value);
  return value;
}

function validateEnvelopeJson(value: unknown): void {
  const pending: unknown[] = [value];
  while (pending.length) {
    const cur = pending.pop();
    if (isRecord(cur)) {
      for (const [k, v] of Object.entries(cur)) {
        if (k === 'envelope_json') {
          if (typeof v !== 'string') throw new Error('malformed JSON');
          const inner = strictParseJsonInner(v);
          if (!isRecord(inner)) throw new Error('malformed JSON');
        } else pending.push(v);
      }
    } else if (Array.isArray(cur)) pending.push(...cur);
  }
}
function strictParseJsonInner(text: string): unknown {
  // Reuse strict parser without recursive envelope expansion loops.
  const saved = text;
  try { return strictParseJson(saved); } catch { throw new Error('malformed JSON'); }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) as string;
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

export interface VerifiedPluginStateOptions {
  readonly expectedContractVersion?: number | null;
}

export function verifiedPluginState(
  manifestText: string,
  stateText: string,
  options: VerifiedPluginStateOptions = {},
): Record<string, unknown> {
  let inventory: unknown;
  let state: unknown;
  try {
    inventory = strictParseJson(manifestText);
    state = strictParseJson(stateText);
  } catch {
    throw new Error('The staged backup manifest or plugin state is malformed or credential-bearing.');
  }
  if (isRecord(inventory) && isRecord(inventory.plugin_state)
    && inventory.plugin_state.coverage === 'excluded-by-operator') {
    throw new Error('This backup excluded plugin state by operator decision; there is no plugin state to restore.');
  }
  if (!isRecord(inventory) || inventory.schema_version !== 1 || inventory.type !== 'backup-manifest'
    || typeof inventory.generated_at !== 'string' || !Number.isFinite(Date.parse(inventory.generated_at))
    || !Array.isArray(inventory.roots)
    || !isRecord(inventory.plugin_state) || inventory.plugin_state.path !== BACKUP_STATE_PATH
    || inventory.plugin_state.declared !== true || inventory.plugin_state.present !== true
    || !Array.isArray(inventory.entries)) {
    throw new Error('The backup inventory does not declare plugin state.');
  }
  const rootSets = ['core,materials,ui', 'core,materials,reading-memory,ui'];
  if (!rootSets.includes([...inventory.roots as string[]].sort().join(','))) {
    throw new Error('The backup inventory roots are not a recognized backup.');
  }
  if (!isRecord(inventory.provenance) || !isRecord(inventory.provenance.core)
    || !isRecord(inventory.provenance.ui)
    || !(typeof inventory.provenance.data_contract_version === 'number'
      || inventory.provenance.data_contract_version === null)) {
    throw new Error('The backup inventory lacks provenance binding.');
  }
  if (options.expectedContractVersion != null
    && inventory.provenance.data_contract_version !== options.expectedContractVersion) {
    throw new Error('The backup data contract does not match this plugin build.');
  }
  const seen = new Set<string>();
  for (const row of inventory.entries as unknown[]) {
    if (!isRecord(row) || !['core', 'materials', 'reading-memory', 'ui'].includes(String(row.root))
      || typeof row.path !== 'string' || !row.path || row.path.startsWith('/')
      || row.path.split('/').includes('..')
      || typeof row.size !== 'number' || !Number.isSafeInteger(row.size) || (row.size as number) < 0
      || typeof row.sha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(row.sha256)) {
      throw new Error('The backup inventory contains a malformed entry.');
    }
    const id = `${row.root}\n${row.path}`;
    if (seen.has(id)) throw new Error('The backup inventory contains duplicate entries.');
    seen.add(id);
  }
  if (typeof inventory.aggregate_sha256 !== 'string'
    || inventory.aggregate_sha256 !== `sha256:${sha256Hex(canonicalJson(inventory.entries))}`) {
    throw new Error('The backup inventory aggregate digest does not match its entries.');
  }
  const rows = (inventory.entries as Record<string, unknown>[]).filter((row) => row.root === 'core' && row.path === BACKUP_STATE_PATH);
  if (rows.length !== 1 || rows[0]!.size !== new TextEncoder().encode(stateText).byteLength
    || rows[0]!.sha256 !== `sha256:${sha256Hex(stateText)}`) {
    throw new Error('The staged plugin state differs from its backup inventory.');
  }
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

function normalizeRestoreVerification(
  outcome: RestoreVerificationStatus | RestoreVerificationResult,
): RestoreVerificationResult {
  if (typeof outcome === 'string') {
    if (outcome === 'committed' || outcome === 'current') return { verdict: outcome };
    if (outcome === 'stale') return { verdict: 'stale' };
    if (outcome === 'conflict') {
      return { verdict: 'conflict', reason: 'Core reported a receipt or identity conflict.' };
    }
    if (outcome === 'unavailable') {
      return { verdict: 'unavailable', reason: 'Core history could not be verified during restore.' };
    }
    return { verdict: 'malformed', reason: 'Core could not verify the restored request.' };
  }
  return outcome;
}

function applyRestoreBlockedClassification(
  settings: LearningOSSettings,
  report: {
    blocked: string[];
    gatewayAction: PluginStateRestoreReport['gatewayAction'];
  },
  classification: 'stale' | 'inconsistent-confirmation' | 'conflict' | 'unavailable' | 'malformed',
  evidence: unknown,
  reason?: string,
): void {
  settings.gatewayRecovery = makeRestoreBlockedRecord(classification, evidence, reason);
  switch (classification) {
    case 'stale':
      report.gatewayAction = 'blocked-intent';
      report.blocked.push('gatewayRecovery (stale context; user intent preserved, reassessment required before any mutation)');
      break;
    case 'inconsistent-confirmation':
      report.gatewayAction = 'blocked-inconsistent';
      report.blocked.push('gatewayRecovery (persisted confirmation has no matching Core receipt; downgraded execution refused)');
      break;
    case 'conflict':
      report.gatewayAction = 'blocked-conflict';
      report.blocked.push('gatewayRecovery (Core receipt conflict; raw evidence preserved for investigation)');
      break;
    case 'unavailable':
      report.gatewayAction = 'blocked-unavailable';
      report.blocked.push('gatewayRecovery (Core history unavailable during restore; re-check Core evidence before continuing)');
      break;
    case 'malformed':
      report.gatewayAction = 'blocked-evidence';
      report.blocked.push('gatewayRecovery (malformed; execution refused, raw evidence preserved for Diagnostics)');
      break;
  }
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
  if (typeof source.learnArea === 'string' && source.learnArea) {
    settings.learnArea = source.learnArea;
    report.restored.push('learnArea');
  } else if ('learnArea' in source && source.learnArea !== undefined) {
    report.reset.push('learnArea');
  }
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

  // Durable non-executable recovery archive: preserve valid entries without promoting execution.
  const rawArchive = source.gatewayRecoveryArchive;
  settings.gatewayRecoveryArchive = normalizeGatewayRecoveryArchive(rawArchive);
  if (Array.isArray(rawArchive) && rawArchive.length > 0) {
    if (settings.gatewayRecoveryArchive.length === rawArchive.length) {
      report.restored.push('gatewayRecoveryArchive');
    } else {
      report.normalized.push('gatewayRecoveryArchive (dropped malformed archive entry)');
    }
  } else if (rawArchive !== undefined && !Array.isArray(rawArchive)) {
    report.normalized.push('gatewayRecoveryArchive (not an array; reset to empty)');
  }
  // Class C: classify historical confirmation before deciding restore eligibility.
  const rawRecovery = source.gatewayRecovery ?? null;
  if (rawRecovery === null) {
    settings.gatewayRecovery = null;
    report.gatewayAction = 'clear';
  } else {
    let recordToInspect: unknown = rawRecovery;
    let preservedBlocked = parseRestoreBlockedRecord(rawRecovery);
    if (preservedBlocked && preservedBlocked.restore_blocked === 'unavailable') {
      recordToInspect = preservedBlocked.evidence;
      preservedBlocked = null;
    }

    if (preservedBlocked) {
      applyRestoreBlockedClassification(
        settings,
        report,
        preservedBlocked.restore_blocked,
        preservedBlocked.evidence,
        preservedBlocked.reason,
      );
    } else if (isRecord(recordToInspect) && recordToInspect.schema_version === 3) {
      const validated = validateAiPrepareRecord(recordToInspect);
      if (!validated.ok) {
        applyRestoreBlockedClassification(settings, report, 'malformed', rawRecovery, validated.error);
      } else {
        const prepare = validated.record;
        const verification = normalizeRestoreVerification(await env.verifyAiPrepare(prepare));
        if (verification.verdict === 'committed') {
          settings.gatewayRecovery = null;
          report.gatewayAction = 'history';
          report.normalized.push('gatewayRecovery (already committed in Core receipts; reconciled as history, not replayed)');
        } else if (verification.verdict === 'current') {
          settings.gatewayRecovery = { ...prepare, phase: 'blocked', last_error: null };
          report.gatewayAction = 'replay-eligible';
          report.blocked.push('gatewayRecovery (current but unresolved; eligible for reviewed replay only, never automatic execution)');
        } else {
          applyRestoreBlockedClassification(settings, report, verification.verdict, rawRecovery, verification.reason);
        }
      }
    } else {
      const validated = await validateGatewayRecoveryRecord(recordToInspect);
      if (!validated.ok) {
        applyRestoreBlockedClassification(settings, report, 'malformed', rawRecovery, validated.error);
      } else {
        const entry = validated.entry;
        const hasConfirmation = entry.record.confirmation !== null;
        const verification = normalizeRestoreVerification(await env.verifyGateway(entry));
        if (verification.verdict === 'committed') {
          if (hasConfirmation && verification.confirmation
              && !sameReceiptIdentity(verification.confirmation, entry.record.confirmation!)) {
            applyRestoreBlockedClassification(
              settings,
              report,
              'conflict',
              rawRecovery,
              'Core receipt differs from the persisted confirmation.',
            );
          } else {
            clearDraftsOwnedBy(
              drafts,
              entry.envelope,
              entry.record.schema_version === 2 ? entry.record.draft_owner : null,
              entry.record.created_at,
              (diag) => {
                report.normalized.push(
                  `uiDrafts.abilityDrafts (${diag.code}: ${diag.reason}${diag.ownerId ? ` for ${diag.ownerId}` : ''}; preserved)`,
                );
              },
            );
            settings.gatewayRecovery = null;
            report.gatewayAction = 'history';
            report.normalized.push('gatewayRecovery (already committed in Core receipts; reconciled as history, not replayed)');
          }
        } else if (hasConfirmation) {
          if (verification.verdict === 'current' || verification.verdict === 'stale') {
            const reason = verification.verdict === 'current'
              ? 'Persisted confirmation has no matching Core receipt (even though Core guards are current); downgraded execution is refused.'
              : 'Persisted confirmation has no matching Core receipt and Core guards are stale; execution is refused.';
            applyRestoreBlockedClassification(settings, report, 'inconsistent-confirmation', rawRecovery, reason);
          } else {
            applyRestoreBlockedClassification(settings, report, verification.verdict, rawRecovery, verification.reason);
          }
        } else if (verification.verdict === 'current') {
          settings.gatewayRecovery = { ...entry.record, phase: 'blocked', confirmation: null, last_error: null };
          report.gatewayAction = 'replay-eligible';
          report.blocked.push('gatewayRecovery (current but unresolved; eligible for reviewed replay only, never automatic execution)');
        } else {
          applyRestoreBlockedClassification(settings, report, verification.verdict, rawRecovery, verification.reason);
        }
      }
    }
  }

  // Whole-file rule: unknown top-level keys are reported, not adopted.
  const known = new Set([...Object.keys(DEFAULT_SETTINGS), 'uiDrafts', 'navigation']);
  for (const key of Object.keys(source)) {
    if (!known.has(key)) report.dropped.push(`${key} (unknown top-level key; quarantined from restored settings)`);
  }
  return { settings, report };
}
