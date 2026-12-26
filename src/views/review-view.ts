import { manifestFreshness } from '../components';
import { withRenderFocus } from '../accessibility/render-focus';
import { makeModalAccessible } from '../accessibility/modal';
import { ItemView, Modal, Notice, type App, type WorkspaceLeaf } from 'obsidian';
import {
  badge,
  button,
  disclosure,
  empty,
  factList,
  filterTabs,
  OWNERSHIP_STATEMENT,
  pageHeader,
  section,
} from '../components';
import { enableButtonGroupKeyboardNavigation } from '../accessibility/button-group';
import { drawDesignScreen } from '../designs/registry';
import type { DiagnosticsTab } from '../designs/screens';
import { clockTime, recordsDate } from '../features/abilities/labels';
import { buildReviewQueue } from '../features/review/queue';
import { renderReviewEntry } from '../features/review/detail';
import type { ReviewHost, ReviewPlugin } from '../features/review/ports';
import { CONTRACT_VERSION, VIEW_DIAGNOSTICS, VIEW_REVIEW } from '../constants';
import type { AppSurface } from '../app/surface';
import type { BuildInfo } from '../infrastructure/build-info';
import { errorMessage } from '../projection/readers';
import {
  canArchiveStaleRecovery,
  gatewayRecoverySummary,
  type GatewayRecoveryState,
} from '../application/gateway-recovery';
import {
  asHealthReport,
  type HealthReportV1,
} from '../contracts/health-report';
import {
  asLegacyArchiveStatus,
  type LegacyArchiveDispositionV1,
  type LegacyArchiveLockV1,
} from '../contracts/legacy-archive';
import {
  asOperationDetail,
  asOperationsList,
  type OperationDetailV1,
  type OperationRowV1,
} from '../contracts/operations';

interface DiagnosticsGenerated {
  readonly contract_version?: string | number;
  readonly schema_sha256?: string;
  readonly generator?: string;
  readonly generated_at?: string;
  readonly snapshot_id?: string;
  readonly source_revision?: string | null;
  readonly source_dirty?: boolean;
}

type DiagnosticsPlugin = Pick<
  AppSurface,
  | 'archivedRecovery'
  | 'archiveStaleRecovery'
  | 'copyText'
  | 'gateway'
  | 'gatewayRecoveryState'
  | 'generate'
  | 'manifest'
  | 'readBuildInfo'
  | 'recoveryWriteUncertainty'
  | 'recoveryStartupFault'
  | 'recheckRestoredEvidence'
  | 'resolvePython'
  | 'retryRecoveredWrite'
  | 'router'
  | 'runtimeBuildIdentity'
  | 'settings'
  | 'store'
  | 'uiVersion'
  | 'vaultIdentity'
>;

/** "26 Dec, 02:23" for a reader; the exact stamp stays with the technical facts. */
function stampWords(stamp: string): string {
  // A stamp names its own zone, sometimes with a remark behind it. He reads his own clock.
  const at = new Date(stamp.split(' ')[0] ?? stamp);
  if (Number.isNaN(at.getTime())) return stamp;
  const two = (value: number) => String(value).padStart(2, '0');
  return `${recordsDate(`${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`)}, ${clockTime(at)}`;
}

/** How each health status reads to a learner (UI audit DIA-01). */
const HEALTH_STATUS_LABEL: Readonly<Record<string, string>> = {
  ok: 'ok',
  error: 'blocking',
  warning: 'advisory',
  unknown: 'not checked',
};

/**
 * Review: one short selection list, and one item open at a time (Figma B2).
 *
 * The list is Core's `review_items`, Core's own ability conflicts, and Aram's
 * unconfirmed ability drafts — nothing reconstructed from counts, status,
 * age or layout, and never an example. The open item shows its claim, its
 * evidence, what confirming it would do, and the actions it supports. Only a
 * draft's "Confirm & record" writes, and it sends exactly the record shown.
 */
export class ReviewView extends ItemView implements ReviewHost {
  readonly plugin: ReviewPlugin;
  private selectedKey: string | null = null;
  sending = false;

  constructor(
    leaf: WorkspaceLeaf,
    plugin: ReviewPlugin,
  ) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return VIEW_REVIEW;
  }

  getDisplayText() {
    return 'LearningOS · Review';
  }

  getIcon() {
    return 'check-check';
  }

  get selected(): string | null {
    return this.selectedKey;
  }

  select(key: string | null): void {
    this.selectedKey = key;
    this.render();
  }

  async setState(state: { item?: unknown } = {}): Promise<void> {
    if (typeof state.item === 'string' && state.item) this.selectedKey = state.item;
    this.render();
  }

  getState(): Record<string, unknown> {
    return { item: this.selectedKey };
  }

  async onOpen(): Promise<void> {
    const state = this.leaf.getViewState().state ?? {};
    if (typeof state.item === 'string' && state.item) this.selectedKey = state.item;
    this.render();
  }

  render(): void {
    withRenderFocus(this.contentEl, () => this.renderContent());
  }

  private renderContent(): void {
    const root = this.contentEl;

    root.empty();
    manifestFreshness(root, this.plugin.store);
    root.addClass(
      'los-root',
      'los-review-view',
    );

    if (!this.plugin.store.ready) {
      pageHeader(
        root,
        'LearningOS',
        'Projection unavailable',
      );

      empty(
        root,
        'The interface contract could not be loaded',
        this.plugin.store.error,
        'Rebuild views',
        () => this.plugin.generate(),
      );

      return;
    }

    if (drawDesignScreen(this.plugin, 'review', this)) return;

    pageHeader(
      root,
      'Review',
      'Review',
      'Select one item to see its claim, evidence and effect.',
    );
    this.renderSummary(root);
    this.renderQueue(root);
  }

  /** What waits for a decision now, and the ability records it was read beside. */
  private waiting() {
    const horizon = this.plugin.abilityHorizon;
    horizon.ensure();
    const brief = horizon.current();
    return {
      brief,
      entries: buildReviewQueue({
        items: this.plugin.store.reviewItems(),
        drafts: this.plugin.listAbilityDrafts(),
        horizon: brief,
      }),
    };
  }

  /** How much waits, and what Core says about recorded work. */
  renderSummary(root: HTMLElement): void {
    const { brief, entries } = this.waiting();
    const summary = root.createDiv({
      cls: 'los-review-summary',
      attr: { role: 'status' },
    });
    summary.createEl('strong', {
      cls: 'los-review-count',
      text: entries.length
        ? `${entries.length} ${entries.length === 1 ? 'item is' : 'items are'} waiting for you`
        : 'Nothing waiting',
    });
    summary.createSpan({
      cls: 'los-micro',
      text: brief
        ? (brief.abilities.some((row) => row.evidence.length)
          ? `${brief.abilities.filter((row) => row.evidence.length).length} ${brief.abilities.filter((row) => row.evidence.length).length === 1 ? 'ability has' : 'abilities have'} recorded work`
          : 'No learner attempt recorded')
        : this.plugin.abilityHorizon.error
          ? 'Ability records unavailable'
          : 'Reading ability records…',
    });
  }

  /** The list of waiting items beside the open one. */
  renderQueue(root: HTMLElement): void {
    const { entries } = this.waiting();
    if (!entries.length) {
      empty(
        root,
        'Nothing waiting',
        'There are no decisions, conflicting ability records or unconfirmed drafts to review.',
      );
      root.createDiv({
        cls: 'los-micro los-review-queue-note',
        text:
          'Only items that require a decision appear here. '
          + 'A Garden seed appears here only when it is due for review.',
      });
      return;
    }

    const selected = entries.find((entry) => entry.key === this.selectedKey)
      ?? entries[0]
      ?? null;

    const split = root.createDiv({ cls: 'los-review-split' });
    const listPane = split.createDiv({ cls: 'los-review-pane' });
    listPane.createEl('h2', {
      cls: 'los-review-list-head',
      text: 'Waiting for you',
    });
    const list = listPane.createDiv({
      cls: 'los-review-items',
      attr: { role: 'group', 'aria-label': 'Review items' },
    });
    enableButtonGroupKeyboardNavigation(list, 'vertical');
    for (const entry of entries) {
      const active = entry.key === selected?.key;
      const row = list.createEl('button', {
        cls: `los-review-item is-clickable is-${entry.kind}${active ? ' is-selected' : ''}`,
        attr: {
          type: 'button',
          'data-review-id': entry.key,
          'aria-pressed': String(active),
        },
      });
      row.createSpan({ cls: 'los-review-item-title', text: entry.title });
      row.createSpan({ cls: 'los-review-item-context', text: entry.context });
      row.addEventListener('click', () => this.select(entry.key));
    }
    listPane.createDiv({
      cls: 'los-micro los-review-queue-note',
      text:
        'Choose another item to inspect its details. '
        + 'A Garden seed appears here only when it is due for review.',
    });

    if (selected) renderReviewEntry(split, this, selected);
  }
}

/**
 * Diagnostics — everything the learner does not need while studying. Lives
 * under More, never on Home. A green/red badge is not enough for a layer that
 * can be stale, warning, erroring, or talking to no core at all.
 */
type OperationsFilter = 'all' | 'attention' | 'recoveries';

const OPERATIONS_FILTERS: ReadonlyArray<readonly [OperationsFilter, string]> = [
  ['all', 'All'],
  ['attention', 'Needs attention'],
  ['recoveries', 'Recoveries'],
];

export class DiagnosticsView extends ItemView {
  readonly plugin: DiagnosticsPlugin;
  private report = '';
  screen: DiagnosticsTab = 'health';
  private health: HealthReportV1 | null = null;
  private healthLoading = false;
  private healthError = '';
  private legacy: LegacyArchiveLockV1 | null = null;
  private legacyLoaded = false;
  private legacyLoading = false;
  private legacyError = '';
  private operations: readonly OperationRowV1[] = [];
  private operationsLoaded = false;
  private operationsLoading = false;
  private operationsError = '';
  private operationsFilter: OperationsFilter = 'all';
  private viewClosed = false;
  private viewGeneration = 0;
  private refreshSelectedDetail = false;
  private selectedRequest: string | null = null;
  private operationDetail: OperationDetailV1 | null = null;
  private operationDetailGeneration = 0;
  private operationDetailLoading = false;
  private operationDetailError = '';

  constructor(
    leaf: WorkspaceLeaf,
    plugin: DiagnosticsPlugin,
  ) {
    super(leaf);
    this.plugin = plugin;
  }
  getViewType() { return VIEW_DIAGNOSTICS; }
  getDisplayText() { return 'LearningOS · Diagnostics'; }
  getIcon() { return 'activity'; }
  async onOpen(): Promise<void> {
    this.viewClosed = false;
    this.render();
    void this.loadHealth();
  }

  async onClose(): Promise<void> {
    // Presentation continuations (detail, health, legacy and list loaders)
    // settle into a closed view no longer: renders are suppressed and the
    // detail generation is retired. No gateway write is owned here, so
    // nothing durable is abandoned by closing this view.
    this.viewClosed = true;
    this.viewGeneration += 1;
    this.healthLoading = false;
    this.legacyLoading = false;
    this.operationsLoading = false;
    this.operationDetailLoading = false;
    this.operationDetailGeneration += 1;
  }

  private async loadHealth(): Promise<void> {
    if (this.viewClosed || this.healthLoading) return;
    const generation = this.viewGeneration;
    this.healthLoading = true;
    this.healthError = '';
    this.render();
    try {
      const report = asHealthReport(await this.plugin.gateway.healthReport());
      if (generation !== this.viewGeneration) return;
      if (!report) throw new Error('Core returned an invalid health-report response.');
      this.health = report;
    } catch (error: unknown) {
      if (generation !== this.viewGeneration) return;
      this.health = null;
      this.healthError = errorMessage(error);
    } finally {
      if (generation === this.viewGeneration) {
        this.healthLoading = false;
        this.render();
      }
    }
  }

  private async loadLegacy(): Promise<void> {
    if (this.viewClosed || this.legacyLoading) return;
    const generation = this.viewGeneration;
    this.legacyLoading = true;
    this.legacyError = '';
    this.render();
    try {
      const status = asLegacyArchiveStatus(
        await this.plugin.gateway.legacyArchiveStatus(),
      );
      if (generation !== this.viewGeneration) return;
      if (!status) throw new Error('Core returned an invalid Legacy Archive status response.');
      this.legacy = status.lock;
      this.legacyLoaded = true;
    } catch (error: unknown) {
      if (generation !== this.viewGeneration) return;
      this.legacy = null;
      this.legacyLoaded = false;
      this.legacyError = errorMessage(error);
    } finally {
      if (generation === this.viewGeneration) {
        this.legacyLoading = false;
        this.render();
      }
    }
  }

  private async loadOperations(): Promise<void> {
    if (this.viewClosed || this.operationsLoading) return;
    const generation = this.viewGeneration;
    this.operationsLoading = true;
    this.operationsError = '';
    this.render();
    try {
      const list = asOperationsList(await this.plugin.gateway.operationsList(30));
      if (generation !== this.viewGeneration) return;
      if (!list) throw new Error('Core returned an invalid operations response.');
      this.operations = list.operations;
      this.operationsLoaded = true;
      const refreshDetail = this.refreshSelectedDetail;
      this.refreshSelectedDetail = false;
      if (refreshDetail && this.selectedRequest !== null) {
        // The list is now a newer observation than any detail fetched before
        // it. Reload the selected detail under a new generation, or drop the
        // selection when its row is gone; never present the old detail as
        // the refreshed answer.
        const selected = this.selectedRequest;
        if (this.operations.some((row) => row.request_id === selected)) {
          void this.loadOperationDetail(selected, true);
        } else {
          this.operationDetailGeneration += 1;
          this.selectedRequest = null;
          this.operationDetail = null;
          this.operationDetailLoading = false;
          this.operationDetailError = '';
        }
      }
    } catch (error: unknown) {
      if (generation !== this.viewGeneration) return;
      this.operations = [];
      this.operationsLoaded = false;
      this.operationsError = errorMessage(error);
    } finally {
      if (generation === this.viewGeneration) {
        this.operationsLoading = false;
        this.render();
      }
    }
  }

  private async loadOperationDetail(requestId: string, force = false): Promise<void> {
    if (this.viewClosed) return;
    // Re-selecting the row whose detail is on screen needs no second round trip.
    // A forced reload (list refresh) always starts a new generation, which is
    // also what retires any detail request still in flight from before it.
    if (!force && requestId === this.selectedRequest && this.operationDetail?.request_id === requestId) return;
    const generation = ++this.operationDetailGeneration;
    this.selectedRequest = requestId;
    this.operationDetail = null;
    this.operationDetailError = '';
    this.operationDetailLoading = true;
    this.render();
    try {
      const detail = asOperationDetail(
        await this.plugin.gateway.operationsDetail(requestId),
      );
      // Returning to a row starts a new request even when the request ID matches.
      if (this.operationDetailGeneration !== generation) return;
      if (!detail) throw new Error('Core returned an invalid operation response.');
      this.operationDetail = detail;
    } catch (error: unknown) {
      if (this.operationDetailGeneration !== generation) return;
      this.operationDetailError = errorMessage(error);
    } finally {
      if (this.operationDetailGeneration === generation) {
        this.operationDetailLoading = false;
        this.render();
      }
    }
  }

  /** Recovery panel entry point (4B): open one request's causal detail. */
  openOperation(requestId: string): void {
    this.screen = 'operations';
    this.selectedRequest = null;
    this.operationDetail = null;
    if (!this.operationsLoaded && !this.operationsLoading) void this.loadOperations();
    void this.loadOperationDetail(requestId);
  }

  private filteredOperations(): readonly OperationRowV1[] {
    if (this.operationsFilter === 'attention') {
      return this.operations.filter((row) => row.needs_attention);
    }
    if (this.operationsFilter === 'recoveries') {
      return this.operations.filter((row) => row.replayed || row.attempts > 1);
    }
    return this.operations;
  }

  private renderOperations(root: HTMLElement): void {
    const header = section(
      root,
      'Operations',
      'Recent causal operations, newest first. Diagnosis, not logs: every row answers what happened, what committed, and what remains.',
    );
    if (this.operationsLoading) {
      empty(header, 'Loading operations', 'Waiting for Core’s bounded operations response.');
      return;
    }
    if (this.operationsError) {
      empty(header, 'Operations unavailable', this.operationsError, 'Try again', () => void this.loadOperations());
      return;
    }
    if (!this.operationsLoaded) {
      empty(header, 'Operations not loaded', 'Load recent operations without opening logs or receipts.', 'Load operations', () => void this.loadOperations());
      return;
    }
    filterTabs(root, 'Operations filters', OPERATIONS_FILTERS, this.operationsFilter, (value) => {
      this.operationsFilter = value;
      this.render();
    }, (value) => value === 'all'
      ? this.operations.length
      : value === 'attention'
        ? this.operations.filter((row) => row.needs_attention).length
        : this.operations.filter((row) => row.replayed || row.attempts > 1).length);
    const rows = this.filteredOperations();
    if (rows.length === 0) {
      empty(root, 'No operations', this.operationsFilter === 'all'
        ? 'No causal operations are on record yet.'
        : 'Nothing matches this filter.');
    }
    for (const row of rows) {
      const glyph = row.recovery_requirement !== 'none'
        ? '!'
        : row.replayed ? '⟳' : row.canonical_outcome === 'COMMITTED' ? '✓' : '✕';
      const label = row.recovery_requirement !== 'none'
        ? 'Ambiguous'
        : row.replayed ? 'Replayed' : row.canonical_outcome === 'COMMITTED' ? 'Settled' : 'Refused';
      const time = row.started_at === null
        ? '--:--'
        : new Date(row.started_at * 1000).toTimeString().slice(0, 5);
      const duration = row.duration_ms === null ? '' : ` · ${Math.round(row.duration_ms)} ms`;
      const item = button(
        root,
        `${time}  ${row.capability}  ${glyph} ${label}${duration}`,
        () => {
          if (row.request_id) void this.loadOperationDetail(row.request_id);
        },
        this.selectedRequest !== null && row.request_id === this.selectedRequest ? 'info' : 'quiet',
      );
      void item;
    }
    const actions = root.createDiv({ cls: 'los-actions' });
    button(actions, 'Refresh operations', () => {
      this.operationsLoaded = false;
      // Invalidate the old detail generation at once, so a detail request
      // started before this refresh can never repopulate it afterwards.
      this.operationDetailGeneration += 1;
      this.operationDetail = null;
      this.operationDetailLoading = false;
      this.operationDetailError = '';
      this.refreshSelectedDetail = true;
      void this.loadOperations();
    }, 'info');
    this.renderOperationDetail(root);
  }

  private renderOperationDetail(root: HTMLElement): void {
    if (this.selectedRequest === null) return;
    const detail = section(root, 'Operation detail', this.selectedRequest);
    if (this.operationDetailLoading) {
      empty(detail, 'Loading operation', 'Waiting for Core’s diagnosis.');
      return;
    }
    if (this.operationDetailError) {
      empty(detail, 'Operation unavailable', this.operationDetailError);
      return;
    }
    const current = this.operationDetail;
    if (!current || current.request_id !== this.selectedRequest) {
      empty(
        detail,
        'Operation detail unavailable',
        current
          ? `Core answered for request ${current.request_id}, not this one. Select the operation again.`
          : 'Select the operation to load its detail.',
      );
      return;
    }
    const diagnosis = current.diagnosis;
    const status = detail.createDiv({ cls: 'los-diagnostic-status' });
    status.createSpan({
      cls: 'los-diagnostic-glyph',
      text: diagnosis.canonical_outcome === 'COMMITTED'
        ? (current.ui_outcome === 'SETTLED' ? '✓' : '!')
        : diagnosis.canonical_outcome === 'AMBIGUOUS' ? '!' : '✕',
    });
    const copy = status.createDiv();
    copy.createEl('strong', { text: current.capability });
    copy.createDiv({ cls: 'los-micro', text: `Request ${current.request_id}` });
    const outcomes = section(detail, 'Outcomes', 'What the authority plane proves.');
    const heading = outcomes.createDiv({ cls: 'los-health-check-head' });
    heading.createEl('strong', { text: `Canonical: ${diagnosis.canonical_outcome}` });
    badge(heading, current.ui_outcome, current.ui_outcome === 'SETTLED' ? 'status' : 'role');
    factList(outcomes, [
      ['Canonical outcome', diagnosis.canonical_outcome],
      ['UI outcome', current.ui_outcome],
      ['Execution', diagnosis.execution_outcome],
      ['Projection', diagnosis.projection_outcome],
      ['Failure stage', diagnosis.first_failure_stage ?? '—'],
      ['Recovery', diagnosis.recovery_requirement === 'none'
        ? 'None — settled.'
        : diagnosis.recovery_requirement === 'verify-observation'
          ? 'Verify the receipt is observed in the projection.'
          : 'Exact request must be reconciled.'],
    ]);
    if (diagnosis.reasons.length > 0) {
      const why = section(detail, 'Why', 'The resolver’s reasons, verbatim.');
      for (const reason of diagnosis.reasons) {
        why.createEl('p', { text: reason });
      }
    }
    const timeline = section(detail, 'Timeline', 'Causal stages in execution order.');
    for (const row of current.timeline) {
      const glyph = row.state === 'passed' ? '✓' : row.state === 'failed' ? '!' : '–';
      timeline.createEl('p', {
        text: `${glyph} ${row.stage}${row.detail ? ` — ${row.detail}` : ''}`,
      });
    }
    factList(
      section(detail, 'Transaction', 'References only; receipts stay canonical.'),
      [
        ['Transaction', current.facts.transaction_id ?? '—'],
        ['Receipt', current.facts.receipt_path ?? '—'],
        ['Snapshot before', current.facts.snapshot_before ?? '—'],
        ['Snapshot after', current.facts.snapshot_after ?? '—'],
        ['Snapshot seen', current.observed_snapshot ?? '—'],
        ['Attempts', String(diagnosis.attempts.length)],
      ],
    );
    if (diagnosis.authoritative_evidence.length > 0) {
      factList(
        section(detail, 'Authority', 'The evidence the verdict rests on.'),
        diagnosis.authoritative_evidence.map(
          (pointer, index): readonly [string, unknown] => [`Evidence ${index + 1}`, pointer],
        ),
      );
    }
  }

  /** Disclosures the reader opened stay open across a fresh result (DIA-02). */
  private readonly openDisclosures = new Set<string>();

  private disclosureState(key: string): { open: boolean; onToggle(open: boolean): void } {
    return {
      open: this.openDisclosures.has(key),
      onToggle: (open: boolean) => {
        if (open) this.openDisclosures.add(key);
        else this.openDisclosures.delete(key);
      },
    };
  }

  selectScreen(screen: DiagnosticsTab): void {
    this.screen = screen;
    this.render();
    if (screen === 'legacy' && !this.legacyLoaded) void this.loadLegacy();
    if (screen === 'operations' && !this.operationsLoaded) void this.loadOperations();
  }

  buildInfo(): BuildInfo {
    return this.plugin.readBuildInfo();
  }

  state(): [string, string, string] {
    if (this.healthLoading) return ['…', 'Checking LearningOS health', 'Checking the current health report. You can keep browsing while this runs.'];
    if (this.health?.status === 'healthy') {
      return ['✓', 'Health checks passed', `All ${this.health.checks.length} checks passed. Checked ${stampWords(this.health.generated_at)}.`];
    }
    if (this.health?.status === 'attention-required') {
      // Blocking and advisory are different instructions (UI audit DIA-01): a
      // warning-only result has passed and must not read like a failure.
      const count = (status: string): number => this.health?.checks.filter((check) => check.status === status).length ?? 0;
      const blocking = count('error');
      const advisory = count('warning');
      const unchecked = count('unknown');
      const parts = [`${blocking} blocking`, `${advisory} advisory`];
      if (unchecked) parts.push(`${unchecked} not checked`);
      const tally = parts.join(' · ');
      if (blocking) {
        return ['!', 'Blocking checks need fixing', `${tally}. Fix the blocking checks before a live canonical change; advisories stay visible and never block.`];
      }
      if (unchecked) {
        return ['?', 'Some checks could not run', `${tally}. Nothing is blocking. Refresh health to try the unchecked ones again.`];
      }
      return ['✓', 'No blocking checks', `${tally}. Advisories stay visible and never block; open a check's details to read them.`];
    }
    if (this.healthError) return ['?', 'Health unavailable', 'The current checks could not be read. Refresh health to try again, or open Technical details to inspect the reported error.'];
    return ['?', 'Health not checked', 'Refresh health to check the current system state.'];
  }

  render(): void {
    if (this.viewClosed) return;
    withRenderFocus(this.contentEl, () => this.renderContent());
  }

  private renderContent(): void {
    const root = this.contentEl;
    root.empty();
    manifestFreshness(root, this.plugin.store);
    root.addClass('los-root', 'los-diagnostics-view');
    const { generated, build, identityMatches } = this.identity();
    this.setIdentityAttributes(root, generated, build, identityMatches);
    if (drawDesignScreen(this.plugin, 'diagnostics', this)) return;

    pageHeader(root, 'More', 'Diagnostics');
    const tabs = root.createDiv({ cls: 'los-subtabs', attr: { 'aria-label': 'Diagnostics sections' } });
    for (const [key, label] of [['health', 'Health'], ['operations', 'Operations'], ['legacy', 'Legacy Archive']] as const) {
      const tab = button(tabs, label, () => this.selectScreen(key), key === this.screen ? 'info' : 'quiet');
      tab.setAttr('aria-pressed', key === this.screen ? 'true' : 'false');
    }
    this.renderScreen(root);
  }

  /** Which Core and which UI build this is, and whether the running code is the installed one. */
  private identity() {
    const generated: DiagnosticsGenerated =
      this.plugin.store.data?._generated ?? {};
    const build = this.buildInfo();
    const runtime = this.plugin.runtimeBuildIdentity();
    // The installed build-info.json and the code actually executing right now
    // can disagree: an old in-memory plugin can go on running after a newer
    // build lands on disk, and only a reload replaces it. Comparing the two
    // fingerprints is the one way to tell which of them Diagnostics is
    // actually looking at.
    const identityMatches = runtime.fingerprint !== 'unavailable'
      && runtime.fingerprint === build.source_fingerprint
      && runtime.contractVersion === build.manifest_contract_version;
    return { generated, build, runtime, identityMatches };
  }

  /** The open tab: its readings and its repairs. */
  renderScreen(root: HTMLElement): void {
    const { generated, build, runtime, identityMatches } = this.identity();
    if (this.screen === 'legacy') {
      this.renderLegacy(root);
      return;
    }
    if (this.screen === 'operations') {
      this.renderOperations(root);
      return;
    }
    const [glyph, title, detail] = this.state();
    const status = root.createDiv({ cls: 'los-diagnostic-status' });
    status.createSpan({ cls: 'los-diagnostic-glyph', text: glyph });
    const copy = status.createDiv();
    copy.createEl('strong', { text: title });
    copy.createDiv({ cls: 'los-micro', text: detail });

    this.renderGatewayRecovery(root);

    // V3-E' (D-02): Rebuild lives here in plain words rather than in the sidebar.
    const pagesCard = root.createDiv({ cls: 'los-diagnostic-pages' });
    const pagesCopy = pagesCard.createDiv({ cls: 'los-diagnostic-pages-copy' });
    pagesCopy.createEl('strong', { text: 'Pages' });
    pagesCopy.createDiv({
      cls: 'los-micro',
      text: 'Refresh the generated pages after editing files outside LearningOS. Usually automatic; run this if a recent edit has not appeared yet.',
    });
    if (generated.generated_at) {
      pagesCopy.createDiv({
        cls: 'los-micro',
        text: `Last built ${stampWords(generated.generated_at)}`,
      });
    }
    const pagesActions = pagesCard.createDiv({ cls: 'los-actions' });
    button(pagesActions, 'Refresh pages', () => this.plugin.generate(), 'quiet');

    const actions = root.createDiv({ cls: 'los-actions los-diagnostic-actions' });
    const refresh = button(actions, 'Refresh health', () => void this.loadHealth(), 'quiet');
    refresh.disabled = this.healthLoading;

    if (this.health) {
      const checks = section(root, 'Health checks', `Checked ${stampWords(this.health.generated_at)}`);
      for (const check of this.health.checks) {
        const row = checks.createDiv({ cls: 'los-health-check' });
        const heading = row.createDiv({ cls: 'los-health-check-head' });
        heading.createEl('strong', { text: check.summary });
        badge(heading, HEALTH_STATUS_LABEL[check.status] ?? check.status, check.status === 'ok' ? 'status' : 'role');
        if (check.status !== 'ok') {
          row.createEl('p', {
            cls: 'los-health-remedy',
            text: `${check.status === 'warning' ? 'Advisory' : 'Next action'}: ${check.remedy}`,
          });
        }
        const detailBody = disclosure(row, 'Check details', '', this.disclosureState(`check:${check.id}`));
        factList(detailBody, [
          ['Check', check.id],
          ['Owner', check.owner],
          ['Remedy', check.remedy],
        ]);
        for (const [key, label] of [['errors', 'Errors'], ['warnings', 'Warnings']] as const) {
          const lines = check.details?.[key];
          if (!Array.isArray(lines) || !lines.length) continue;
          detailBody.createEl('h4', { text: `${label} · first ${lines.length}` });
          const list = detailBody.createEl('ul', { cls: 'los-health-lines' });
          for (const line of lines) list.createEl('li', { text: String(line) });
        }
      }
    }

    const technical = disclosure(root, 'Technical details · versions, interpreter and report', 'los-diagnostic-technical',
      this.disclosureState('technical'));
    const vault = this.plugin.vaultIdentity();
    if (build.source_dirty || generated.source_dirty) {
      technical.createEl('p', {
        cls: 'los-micro',
        text: `${[build.source_dirty ? 'The UI' : '', generated.source_dirty ? 'Core' : ''].filter(Boolean).join(' and ')} ran from uncommitted sources: this build includes changes that are not in any commit, so the revision alone does not reproduce it. The source fingerprint identifies the exact files.`,
      });
    }
    if (this.healthError) {
      technical.createEl('pre', { cls: 'los-diagnostic-report', text: this.healthError });
    }
    const facts = section(technical, 'Contract and versions');
    const factRows: ReadonlyArray<
      readonly [string, unknown]
    > = [
      ['Vault', vault.label ? `${vault.label} · ${vault.path}` : vault.path || 'unknown'],
      ['Manifest contract', generated.contract_version ?? 'unknown'],
      ['Manifest schema', generated.schema_sha256 ?? 'unknown'],
      ['UI expects contract', CONTRACT_VERSION],
      ['UI version', this.plugin.uiVersion()],
      ['UI source revision', build.source_revision],
      // The projection states its own staleness; before this the interface
      // stated nothing about its own, and a vault quietly ran a build 32
      // commits behind its source for a day.
      ['UI built from', build.source_dirty === null
        ? `${build.source_committed_at} (working tree unknown)`
        : build.source_dirty
          ? `${build.source_committed_at} + uncommitted sources`
          : build.source_committed_at],
      ['UI source fingerprint (installed)', build.source_fingerprint],
      ['UI source fingerprint (running)', runtime.fingerprint],
      ['Running code matches installed build-info', identityMatches
        ? 'yes'
        : 'NO — reload learningos-ui'],
      ['UI bundle fingerprint', build.bundle_sha256],
      ['Build Node', build.node_version],
      ['Generator', generated.generator || 'unknown'],
      ['Projection built', generated.generated_at || 'unknown'],
      ['Snapshot', generated.snapshot_id || 'unknown'],
      ['Core source revision', generated.source_dirty
        ? `${generated.source_revision || 'unknown'} + uncommitted changes`
        : generated.source_revision || 'unknown'],
      ['Python interpreter', this.plugin.resolvePython().path],
      ['Interpreter source', this.plugin.resolvePython().origin],
    ];

    factList(facts, factRows);

    const tools = technical.createDiv({ cls: 'los-actions' });
    button(tools, 'Test the interpreter', () => this.testInterpreter(), 'quiet');
    // One copyable identity for a bug report or a reproduction (UI audit
    // SET-02): which vault, which Core, which UI, and whether either was dirty.
    button(tools, 'Copy build identity', () => this.plugin.copyText(JSON.stringify({
      vault: { label: vault.label, kind: vault.kind, path: vault.path },
      core: {
        source_revision: generated.source_revision ?? null,
        source_dirty: generated.source_dirty ?? null,
        snapshot_id: generated.snapshot_id ?? null,
        generated_at: generated.generated_at ?? null,
      },
      ui: build,
      running_fingerprint: runtime.fingerprint,
    }, null, 2)), 'quiet');
    if (this.report) technical.createEl('pre', { cls: 'los-diagnostic-report', text: this.report });

    const policy = section(root, 'About LearningOS');
    policy.createEl('p', { text: OWNERSHIP_STATEMENT });
  }

  /**
   * The visible facts above, as stable machine-readable attributes.
   *
   * The live-app checker used to *echo back* the SHAs its caller passed on the
   * command line and call that verification, so any wrong pair could be
   * attested as correct. These attributes are what it extracts and compares
   * against instead — read from the running app rather than from its own
   * arguments. Nothing here is payload text or a local path, exactly like the
   * visible facts.
   *
   * Set before the tab branch, so the checker can read identity whichever
   * Diagnostics tab the operator happens to be on. A flag that is not a real
   * boolean reports `unknown` rather than stringifying itself, because the
   * checker treats unknown as "not proven clean" and must never be handed a
   * `"null"` it would have to interpret.
   */
  private setIdentityAttributes(
    root: HTMLElement,
    generated: DiagnosticsGenerated,
    build: BuildInfo,
    identityMatches: boolean,
  ): void {
    const flag = (value: unknown): string =>
      (typeof value === 'boolean' ? String(value) : 'unknown');
    root.setAttr('data-los-manifest-contract', String(generated.contract_version ?? 'unknown'));
    root.setAttr('data-los-runtime-fingerprint-matches', identityMatches ? 'yes' : 'no');
    root.setAttr('data-los-core-revision', String(generated.source_revision || 'unknown'));
    root.setAttr('data-los-ui-revision', String(build.source_revision || 'unknown'));
    /* The installed Obsidian CLI reports plugin ids without versions, so the
       release check cannot ask it which build is enabled. It reads the running
       plugin's own version here instead — a live reading beside the live
       fingerprint, rather than a value echoed back from the request
       (2026-09-05 audit, F15). */
    root.setAttr('data-los-ui-plugin-version', String(build.ui_version || 'unknown'));
    root.setAttr('data-los-core-dirty', flag(generated.source_dirty));
    root.setAttr('data-los-ui-dirty', flag(build.source_dirty));
    root.setAttr(
      'data-los-gateway-recovery-clear',
      this.plugin.gatewayRecoveryState().kind === 'clear' ? 'yes' : 'no',
    );
    root.setAttr(
      'data-los-recovery-write-uncertain',
      this.plugin.recoveryWriteUncertainty()?.kind ?? 'no',
    );
    root.setAttr(
      'data-los-recovery-startup-fault',
      this.plugin.recoveryStartupFault()?.kind ?? 'no',
    );
  }

  /**
   * The one place an unresolved write is visible and actionable.
   *
   * Metadata only: no payload text and no file paths, because this screen is
   * the one a learner is most likely to screenshot when asking for help.
   *
   * There is deliberately no discard, delete, reset or "start over". Every one
   * of those would let a learner resolve an ambiguity by declaring it resolved,
   * which is precisely the judgement nobody at this screen can make — the write
   * either landed or it did not, and only Core can say which.
   */
  private renderGatewayRecovery(root: HTMLElement): void {
    const state = this.plugin.gatewayRecoveryState();
    const panel = section(
      root,
      'Gateway recovery',
      'One unresolved canonical write, if there is one.',
    );
    const startupFault = this.plugin.recoveryStartupFault();
    if (startupFault) {
      /* The file this process would write over is the only evidence that
         anything is wrong. Saying "no unresolved Gateway write" while the
         settings themselves failed verification would be a false all-clear. */
      const warning = panel.createDiv({ cls: 'los-recovery-uncertainty' });
      warning.setAttr('data-los-recovery-startup-fault', startupFault.kind);
      warning.createEl('p', {
        text: 'LearningOS could not verify the plugin settings it read at startup. Canonical writes and settings saves are blocked, and the file is preserved exactly as found. Repair or restore the file, then restart Obsidian.',
      });
      factList(warning, [
        ['Failure', startupFault.kind],
        ['Observed at', startupFault.at],
        ['Detail', startupFault.message],
      ]);
    }
    const uncertainty = this.plugin.recoveryWriteUncertainty();
    if (uncertainty) {
      /* A third state, and the one a learner is most likely to meet after a
         crash: the file was replaced, but the bytes it now holds could not be
         proven to authorize the transition that wrote them. Saying "clear"
         here would be a claim nobody can make; saying "unresolved write" would
         point at Core, which has nothing to answer. */
      const warning = panel.createDiv({ cls: 'los-recovery-uncertainty' });
      warning.setAttr('data-los-recovery-write-uncertainty', uncertainty.kind);
      warning.createEl('p', {
        text: 'LearningOS published the settings file but could not verify the recovery authority it wrote. Canonical writes and settings saves are blocked, and the file is preserved exactly as published. Restart Obsidian to re-verify it from disk.',
      });
      factList(warning, [
        ['Failure', uncertainty.kind],
        ['Observed at', uncertainty.at],
        ['Save mode', uncertainty.mode],
        ['Detail', uncertainty.message],
      ]);
    }
    if (state.kind === 'clear') {
      if (!uncertainty && !startupFault) {
        panel.createEl('p', { text: 'No unresolved Gateway write.' });
      }
    } else {
      const rows = gatewayRecoverySummary(state) ?? [];
      factList(panel, rows);
      if (state.kind === 'restore-blocked') {
        const guidance: Record<string, string> = {
          stale: 'Core confirmed no receipt exists and guards have changed. Review details below and confirm archival to clear the active lock without replaying.',
          'inconsistent-confirmation': 'This record carries a prior confirmation receipt that Core does not confirm. Execution and archival are blocked; use Check Core receipt or inspect operation logs.',
          conflict: 'Core reported a receipt or identity conflict. Execution and archival remain blocked pending manual investigation.',
          unavailable: 'Core history was temporarily unavailable. Re-check Core evidence once Core is reachable.',
        };
        panel.createEl('p', { cls: 'los-micro', text: guidance[state.classification] ?? state.error });
      } else if (state.kind === 'malformed' || state.kind === 'archive-corrupt') {
        panel.createEl('p', {
          cls: 'los-micro',
          text: state.kind === 'archive-corrupt'
            ? 'The archived Gateway evidence failed integrity verification. It stays non-executable and blocks every write until the file is repaired.'
            : 'This record failed structural or integrity verification. It remains non-executable and cannot be auto-cleared.',
        });
      }
      const actions = root.createDiv({ cls: 'los-actions' });
      if (state.kind === 'record' || (state.kind === 'restore-blocked' && state.validatedEntry)) {
        const requestId = state.kind === 'record'
          ? state.entry.envelope.request_id
          : state.validatedEntry?.envelope.request_id ?? null;
        if (requestId !== null) {
          button(actions, 'Open operation', () => this.openOperation(requestId), 'info');
        }
      }
      if (state.kind === 'restore-blocked') {
        if (canArchiveStaleRecovery(state)) {
          button(
            actions,
            'Review & archive stale intent',
            () => {
              new StaleRecoveryArchiveModal(this.app, this.plugin, state, () => this.render()).open();
            },
            'info',
          );
        }
        if ((state.classification === 'unavailable' || state.classification === 'inconsistent-confirmation')
          && (state.validatedEntry || state.validatedPrepare)) {
          button(
            actions,
            state.classification === 'unavailable' ? 'Re-check Core evidence' : 'Check Core receipt',
            () => void this.plugin.recheckRestoredEvidence(),
            'info',
          );
        }
      } else if (state.kind === 'record' && state.entry.record.phase !== 'confirmed'
        && state.entry.record.confirmation === null) {
        button(
          actions,
          'Retry exact request',
          () => void this.plugin.retryRecoveredWrite(),
          'info',
        );
      } else if (state.kind === 'record') {
        button(
          actions,
          'Finish confirmed write',
          () => void this.plugin.retryRecoveredWrite(),
          'info',
        );
      } else if (state.kind === 'ai-prepare') {
        button(
          actions,
          'Retry exact request',
          () => void this.plugin.retryRecoveredWrite(),
          'info',
        );
      }
      button(
        actions,
        'Copy recovery summary',
        () => this.plugin.copyText(
          rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
        ),
        'quiet',
      );
    }
    const archived = this.plugin.archivedRecovery();
    if (archived.length > 0) {
      const archiveDetails = disclosure(
        root,
        `Archived non-executable intents (${archived.length})`,
        'Reviewed stale intents kept for audit; never replayable or executable.',
      );
      for (const entry of archived.slice().reverse()) {
        factList(archiveDetails, [
          ['Archive ID', entry.archive_id],
          ['Status', entry.status],
          ['Archived', entry.archived_at],
          ['Capability', entry.capability],
          ['Request ID', entry.request_id ?? 'none'],
          ['Evidence digest', entry.evidence_sha256],
        ]);
      }
    }
  }

  private renderLegacy(root: HTMLElement): void {
    const header = section(
      root,
      'Legacy Archive',
      'Read-only disposition and verification status. Archived records never become normal manifest content here.',
    );
    if (this.legacyLoading) {
      empty(header, 'Checking archive lock', 'Waiting for Core’s bounded archive-status response.');
      return;
    }
    if (this.legacyError) {
      empty(header, 'Legacy Archive unavailable', this.legacyError, 'Try again', () => void this.loadLegacy());
      return;
    }
    if (!this.legacyLoaded) {
      empty(header, 'Archive status not loaded', 'Load the reviewed archive lock without opening archived content.', 'Load archive status', () => void this.loadLegacy());
      return;
    }
    if (!this.legacy) {
      empty(header, 'No approved archive lock', 'Core reports that no reviewed Legacy Archive disposition lock is available. Archived content remains sealed.');
      const actions = root.createDiv({ cls: 'los-actions' });
      button(actions, 'Refresh archive status', () => void this.loadLegacy(), 'info');
      return;
    }

    const lock = this.legacy;
    const status = root.createDiv({ cls: 'los-diagnostic-status' });
    status.createSpan({
      cls: 'los-diagnostic-glyph',
      text: lock.verification.status === 'verified' ? '✓' : '!',
    });
    const copy = status.createDiv();
    copy.createEl('strong', {
      text: lock.verification.status === 'verified'
        ? 'Archive lock verified'
        : 'Archive lock needs attention',
    });
    copy.createDiv({
      cls: 'los-micro',
      text: `Verified ${lock.verification.verified_at}. ${lock.excluded.count} excluded item${lock.excluded.count === 1 ? '' : 's'} remain sealed and were not inspected.`,
    });

    const dispositions: LegacyArchiveDispositionV1[] = [
      'canonicalized', 'byte-preserved', 'superseded-system', 'historical-only', 'unresolved',
    ];
    const counts = Object.fromEntries(dispositions.map((disposition) => [
      disposition,
      lock.entries.filter((entry) => entry.disposition === disposition).length,
    ]));
    const facts = section(root, 'Disposition summary');
    factList(facts, [
      ['Reviewed entries', lock.entries.length],
      ['Canonicalized', counts.canonicalized],
      ['Byte preserved', counts['byte-preserved']],
      ['Superseded system', counts['superseded-system']],
      ['Historical only', counts['historical-only']],
      ['Unresolved', counts.unresolved],
      ['Excluded', `${lock.excluded.count} · sealed, not inspected`],
    ]);

    if (lock.verification.issues?.length) {
      const issues = section(root, 'Issues');
      for (const issue of lock.verification.issues) {
        issues.createDiv({ cls: 'los-health-check', text: issue });
      }
    }
    const actions = root.createDiv({ cls: 'los-actions' });
    button(actions, 'Refresh archive status', () => void this.loadLegacy(), 'info');
  }

  async testInterpreter(): Promise<void> {
    const resolved = this.plugin.resolvePython();
    try {
      // --no-validate: this tests the interpreter, not the repository. A full
      // status exits 1 whenever validation finds errors, which would report a
      // working interpreter as failed; the unreadable-file refusal still runs.
      const result: unknown = await this.plugin.gateway.call(['status', '--json', '--no-validate']);
      this.report = `${resolved.path} (${resolved.origin})\nCore answered: ${JSON.stringify(result).slice(0, 400)}`;
    } catch (error: unknown) {
      this.report = `${resolved.path} (${resolved.origin})\nFailed: ${errorMessage(error)}\nTried: ${resolved.attempted.join(', ')}`;
    }
    this.render();
  }
}

class StaleRecoveryArchiveModal extends Modal {
  private restoreAccessibility: (() => void) | null = null;
  private archiving = false;
  private showingDetails = false;

  constructor(
    app: App,
    private readonly plugin: DiagnosticsPlugin,
    private readonly state: Extract<GatewayRecoveryState, { kind: 'restore-blocked' }>,
    private readonly onDone: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('los-root', 'los-stale-archive-modal');
    const heading = root.createEl('h2', {
      text: 'Review & archive stale unresolved request',
      attr: { id: 'los-stale-archive-heading' },
    });
    root.createEl('p', {
      text: 'Archiving stores this stale intent locally as abandoned non-executable evidence (never creating a Core receipt or write) and clears the active recovery block.',
    });
    factList(root, gatewayRecoverySummary(this.state) ?? []);

    const detailsContainer = root.createDiv({ cls: 'los-stale-archive-details' });
    const renderDetails = () => {
      detailsContainer.empty();
      if (!this.showingDetails) return;
      const pre = detailsContainer.createEl('pre', { cls: 'los-micro' });
      pre.setText(JSON.stringify(this.state.evidence, null, 2));
    };

    const actions = root.createDiv({ cls: 'los-actions' });
    const toggleBtn = button(actions, 'Show stored request details', () => {
      this.showingDetails = !this.showingDetails;
      toggleBtn.setText(this.showingDetails ? 'Hide stored request details' : 'Show stored request details');
      renderDetails();
    }, 'quiet');
    const confirmBtn = button(actions, 'Confirm & archive stale intent', async () => {
      if (this.archiving) return;
      this.archiving = true;
      confirmBtn.disabled = true;
      confirmBtn.setText('Archiving…');
      try {
        await this.plugin.archiveStaleRecovery();
        this.close();
        this.onDone();
      } catch (error: unknown) {
        this.archiving = false;
        confirmBtn.disabled = false;
        confirmBtn.setText('Confirm & archive stale intent');
        new Notice(errorMessage(error));
      }
    }, 'cta');
    const cancelBtn = button(actions, 'Cancel', () => this.close(), 'quiet');

    this.restoreAccessibility = makeModalAccessible(root, {
      close: () => this.close(),
      hostClass: 'los-modal--stale-archive',
      initialFocus: () => cancelBtn,
      labelledBy: heading.id,
    });
  }

  onClose(): void {
    this.restoreAccessibility?.();
    this.restoreAccessibility = null;
    this.contentEl.empty();
  }
}
