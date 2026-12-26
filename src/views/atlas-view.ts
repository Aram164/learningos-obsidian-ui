import { withRenderFocus } from '../accessibility/render-focus';
import { scrollParent } from '../accessibility/reveal';
import {
  ItemView,
  Notice,
  type WorkspaceLeaf,
} from 'obsidian';
import { errorMessage, projectedLabel } from '../projection/readers';
import { VIEW_ATLAS } from '../constants';
import {
  asAtlasDepth,
  asAtlasLens,
  type AtlasDepthV1,
  type AtlasLensV1,
} from '../contracts/route-v1';
import type {
  AtlasHost,
  DomainAtlasState,
  ConceptAtlasState,
  AtlasInspectorTab,
  AtlasPlugin,
  AtlasRouteState,
} from '../features/atlas/ports';
import { renderAtlas, rememberConcept } from '../features/atlas/shell';
import {
  advancedBoardAvailable,
  type BoardCatalogEntry,
} from '../features/atlas/board-controller';
import { AtlasBoardVault, atlasBoardController } from '../infrastructure/atlas-board-vault';
import { drawDesignScreen } from '../designs/registry';
import {
  editDraft,
  isDecorated,
  rowOf,
  type RelationDraft,
  type RelationOperation,
  type RelationRow,
} from '../features/atlas/relation-editor';
import {
  buildAtlasGraph,
  EMPTY_FILTERS,
  type AtlasEdge,
  type AtlasFilters,
} from '../features/atlas/graph';
import type { RelationActionState } from '../features/atlas/ports';
import { BoardReconcileModal, BoardRefreshModal } from '../features/atlas/board-preview';
import { openEvidenceBinding } from '../features/atlas/evidence';
import {
  claimReviewPayload, type ClaimAnchorView, type ClaimView, type ReviewVerdict,
} from '../features/claims/evidence-view';
import { EvidencePassageModal } from '../features/claims/passage-modal';

/** The artifact every relation change is guarded against, as Core names it. */
const RELATION_REGISTRY = 'registry-concept-relations';

interface AtlasViewState {
  concept?: string | null;
  module?: string | null;
  lens?: AtlasLensV1;
  depth?: AtlasDepthV1;
}

const ATLAS_LOCAL = Symbol('atlas-local-state');

interface AtlasLocalState {
  readonly [ATLAS_LOCAL]: true;
  readonly route: AtlasRouteState;
  readonly query: string;
  readonly domains: DomainAtlasState;
  readonly concepts: ConceptAtlasState;
  readonly tab: AtlasInspectorTab;
  readonly semanticOpen: boolean;
  readonly remainderOpen: boolean;
  readonly edgeId: string | null;
  readonly filters: AtlasFilters;
  readonly boardScope: string | null;
}

function isAtlasLocalState(value: unknown): value is AtlasLocalState {
  return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[ATLAS_LOCAL] === true;
}

interface ConceptAttention {
  readonly query: string;
  readonly browseAll: boolean;
  readonly visibleLimit: number;
  readonly domain: string | null;
  readonly subdomain: string | null;
  readonly selected: string | null;
  readonly recentsOnly: boolean;
  readonly tab: AtlasInspectorTab;
  readonly semanticOpen: boolean;
  readonly remainderOpen: boolean;
  readonly edgeId: string | null;
  readonly disclosures: ReadonlyMap<string, boolean>;
  /** The control that left this attention, so Back lands on it (UI audit ATL-04). */
  readonly trigger: string | null;
}

/**
 * The Concept Atlas leaf (ADR-016).
 *
 * This shell owns persisted route fields and per-leaf attention. Application
 * navigation replaces Atlas selections; the concept trail supplies Back and
 * Forward within this leaf without changing that navigation contract. Search,
 * disclosures and inspector attention stay outside both histories.
 */
export class AtlasView extends ItemView implements AtlasHost {
  readonly plugin: AtlasPlugin;
  private concept: string | null = null;
  private module: string | null = null;
  private lens: AtlasLensV1 = 'prerequisites';
  private depth: AtlasDepthV1 = 1;

  query = '';
  readonly domains: DomainAtlasState = {
    query: '', selected: null, collection: 'notes', role: null, authorship: null,
    selectedNote: null, selectedShelf: null, limits: new Map(), disclosures: new Map(),
  };
  readonly concepts: ConceptAtlasState = {
    homeAxis: 'topics', selectedTopic: null,
    browseAll: false, visibleLimit: 30, domain: null, subdomain: null,
    selected: null, recentsOnly: false, disclosures: new Map(),
  };
  boardScope: string | null = null;

  boardCatalog(): readonly BoardCatalogEntry[] {
    return this.plugin.store.atlasBoards();
  }

  async openAtlasBoard(entry: BoardCatalogEntry, advanced = false): Promise<void> {
    try {
      if (advanced) {
        const installed = await this.app.vault.adapter.exists(
          '.obsidian/plugins/advanced-canvas/manifest.json');
        if (!advancedBoardAvailable(this.plugin.settings.atlasAdvancedCanvas, installed)) {
          new Notice('Advanced board needs the atlasAdvancedCanvas setting and the pinned Advanced Canvas plugin.');
          return;
        }
      }
      const vault = new AtlasBoardVault(this.app);
      const template = await vault.read(entry.template_path);
      const controller = atlasBoardController(this.app);
      const result = await controller.openBoard(entry, template);
      if (!result.ok && result.reconcilable) {
        const preview = await controller.previewReconciliation(entry);
        if (preview.ok) {
          new BoardReconcileModal(this.app, entry.title ?? entry.id, preview, (selectedAdoptionIds) => {
            const decision = { approvedAdoptionIds: selectedAdoptionIds };
            const proposalResult = controller.prepareReconciliationProposal(preview, decision);
            if (!proposalResult.ok) {
              new Notice(proposalResult.reason);
              return;
            }
            void controller.applyReconciliation(preview, decision, proposalResult.proposal)
              .then((settled) => new Notice(settled.ok
                ? 'Board reconciled. You can open it again.'
                : settled.reason))
              .catch((error: unknown) => new Notice(errorMessage(error)));
          }).open();
          return;
        }
        new Notice(preview.reason);
        return;
      }
      if (!result.ok) new Notice(result.reason);
    } catch (error: unknown) {
      new Notice(errorMessage(error));
    }
  }

  async usePortalChild(child: BoardCatalogEntry): Promise<void> {
    const parent = this.boardCatalog().find(
      (entry) => entry.kind === child.parent_kind && entry.id === child.parent_id);
    if (!parent) {
      new Notice('This scope has no parent board to point at it.');
      return;
    }
    try {
      const result = await atlasBoardController(this.app).useEditableChild(parent, child);
      new Notice(result.ok
        ? 'Portals on the parent board now open the editable child.'
        : result.reason);
      this.render();
    } catch (error: unknown) {
      new Notice(errorMessage(error));
    }
  }

  atlasBoardIsOld(entry: BoardCatalogEntry): Promise<boolean> {
    return atlasBoardController(this.app).isOld(entry).catch(() => false);
  }

  async refreshAtlasBoard(entry: BoardCatalogEntry): Promise<void> {
    const controller = atlasBoardController(this.app);
    try {
      const preview = await controller.previewRefresh(entry);
      if (!preview.ok) {
        if (preview.reconcilable) {
          const reconciliation = await controller.previewReconciliation(entry);
          if (reconciliation.ok) {
            new BoardReconcileModal(this.app, entry.title ?? entry.id, reconciliation, (selectedAdoptionIds) => {
              const decision = { approvedAdoptionIds: selectedAdoptionIds };
              const proposalResult = controller.prepareReconciliationProposal(reconciliation, decision);
              if (!proposalResult.ok) {
                new Notice(proposalResult.reason);
                return;
              }
              void controller.applyReconciliation(reconciliation, decision, proposalResult.proposal)
                .then((settled) => new Notice(settled.ok
                  ? 'Board reconciled. Refresh again to review the update.'
                  : settled.reason))
                .catch((error: unknown) => new Notice(errorMessage(error)));
            }).open();
            return;
          }
          new Notice(reconciliation.reason);
          return;
        }
        new Notice(preview.reason);
        return;
      }
      new BoardRefreshModal(this.app, entry.title ?? entry.id, preview, () => {
        void controller.refreshBoard(entry, preview.templateText, preview.workingText, preview.ownershipText)
          .then((result) => {
            new Notice(result.ok ? 'Board refreshed.' : result.reason);
            if (result.ok) this.render();
          })
          .catch((error: unknown) => new Notice(errorMessage(error)));
      }).open();
    } catch (error: unknown) {
      new Notice(errorMessage(error));
    }
  }

  tab: AtlasInspectorTab = 'summary';
  semanticOpen = false;
  remainderOpen = false;
  edgeId: string | null = null;
  private draft: RelationDraft | null = null;
  private editGeneration = 0;
  get editor(): RelationDraft | null { return this.draft; }
  set editor(value: RelationDraft | null) {
    this.editGeneration += 1;
    this.draft = value;
  }
  filters: AtlasFilters = { ...EMPTY_FILTERS };
  relationAction: RelationActionState | null = null;
  inspectorOrigin: string | null = null;
  focusInspector = false;
  restoreFocus = false;
  /** Set when a concept opens: the shell focuses its heading once (ATL-04). */
  focusConceptHeading = false;

  /** The search the concept list was showing, for "Back to results" (ATL-04). */
  get entryQuery(): string {
    return this.conceptAttention.get(null)?.query ?? '';
  }
  private selectedControl: string | null = null;
  /** A restored identity whose control has not been drawn yet. */
  private pendingSelectedFocus = false;

  /**
   * The router records this identity when the pane navigates away and
   * assigns it back after Back or Forward redraws the pane. Assignment
   * returns keyboard focus to the redrawn control with the same identity.
   */
  get selectedElementId(): string | null {
    return this.selectedControl;
  }

  set selectedElementId(id: string | null) {
    this.selectedControl = id;
    this.pendingSelectedFocus = Boolean(id);
    // The router assigns the identity only when Back or Forward redraws this
    // pane, and then activates the pane with focus: the control takes it.
    this.focusSelectedControl(true);
    // Re-assert once if the host's activation left focus on the pane itself.
    if (id) globalThis.setTimeout?.(() => this.focusSelectedControl(false), 0);
  }

  private focusSelectedControl(restoring: boolean): void {
    const id = this.selectedControl;
    if (!id || this.viewClosed) return;
    const target = Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-los-focus-id]'))
      .find((node) => node.getAttribute('data-los-focus-id') === id);
    if (!target) return;
    const doc = this.contentEl.ownerDocument ?? globalThis.document;
    const now = doc?.activeElement as HTMLElement | null;
    if (now === target) return;
    // Later attempts never take focus from a control the learner reached.
    const fromPane = !now || now === doc.body || !now.isConnected || now.contains(this.contentEl);
    if (!restoring && !fromPane) return;
    const top = this.contentEl.scrollTop;
    target.focus({ preventScroll: true });
    this.contentEl.scrollTop = top;
    this.pendingSelectedFocus = false;
  }

  openEvidence(relationId: string, ordinal: number): void {
    openEvidenceBinding({
      store: this.plugin.store,
      openMaterialReferencePath: (path, destination) => this.plugin.openMaterialReferencePath(path, destination),
      notify: (message) => new Notice(message),
    }, relationId, ordinal);
  }

  inspectClaimPassage(claim: ClaimView, anchor: ClaimAnchorView): void {
    const source = this.plugin.store.get(anchor.sourceId);
    new EvidencePassageModal(this.app, {
      port: this.plugin.gateway,
      anchor,
      statement: claim.statement,
      sourceTitle: projectedLabel(source, anchor.sourceId),
      openPdf: () => {
        void this.plugin.openMaterialReferencePath(anchor.materialRelpath,
          { page: anchor.pageStart, label: anchor.locatorLabel });
      },
    }).open();
  }

  /**
   * Record Aram's judgment on one claim (R2). The payload carries the claim
   * and evidence digests he saw and the guard carries the note revision, so a
   * claim edited or re-pinned since the screen was drawn is refused.
   */
  async recordClaimReview(
    claim: ClaimView,
    verdict: ReviewVerdict,
    options: { readonly rationale: string; readonly acknowledgeStale: boolean },
  ): Promise<boolean> {
    const epoch = this.asyncEpoch;
    const owns = () => this.ownsContext(epoch);
    const revision = this.plugin.store.artifactRevision(claim.noteId);
    const payload = claimReviewPayload(claim, revision, verdict, options);
    const applied = await this.write(
      () => this.plugin.gateway.recordClaimReview({ ...payload }, this.plugin.store.artifactGuard(claim.noteId)),
      owns,
    );
    if (applied && owns()) this.render();
    return applied;
  }

  /** The exact stored row for one projected edge, via `atlas.context`. */
  private async exactRow(edge: AtlasEdge): Promise<
    | { readonly ok: true; readonly row: RelationRow | null }
    | { readonly ok: false; readonly error: string }
  > {
    try {
      const value = await this.plugin.gateway.atlasContext(edge.from, {
        expectedSnapshot: this.plugin.store.snapshotId,
      }) as { relations?: unknown } | null;
      if (!value || typeof value !== 'object' || !Array.isArray(value.relations)) {
        return { ok: false, error: 'Malformed atlas context response.' };
      }
      const match = value.relations.find((row): row is RelationRow => {
        const candidate = row as RelationRow | null;
        return Boolean(candidate)
          && candidate?.from === edge.from
          && candidate?.type === edge.type
          && candidate?.to === edge.to;
      });
      return { ok: true, row: match ?? null };
    } catch (error: unknown) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  editRelation(edge: AtlasEdge): void {
    const epoch = this.asyncEpoch;
    const edit = ++this.editGeneration;
    void (async () => {
      const lookup = await this.exactRow(edge);
      // A lookup answering for a context the learner has left (another
      // concept, or a closed view) opens nothing and says nothing.
      if (!this.ownsContext(epoch) || edit !== this.editGeneration) return;
      if (!lookup.ok) {
        new Notice(`The exact stored connection could not be read (${lookup.error}), so it was not opened for editing.`);
        return;
      }
      const exact = lookup.row;
      if (!exact && isDecorated(edge)) {
        new Notice('The exact stored connection could not be read, so it was not opened for editing.');
        return;
      }
      this.editor = editDraft(edge, exact ?? undefined);
      this.render();
    })();
  }

  async rejectRelation(edge: AtlasEdge, reason = ''): Promise<void> {
    const epoch = this.asyncEpoch;
    const lookup = await this.exactRow(edge);
    if (!this.ownsContext(epoch)) return;
    if (!lookup.ok) {
      new Notice(`The exact stored connection could not be read (${lookup.error}), so nothing was rejected.`);
      return;
    }
    const exact = lookup.row;
    if (!exact && isDecorated(edge)) {
      new Notice('The exact stored connection could not be read, so nothing was rejected.');
      return;
    }
    const old = exact ?? rowOf(edge);
    const trimmed = reason.trim().slice(0, 400);
    const next: RelationRow = trimmed
      ? { ...old, status: 'vetoed', status_reason: trimmed }
      : { ...old, status: 'vetoed' };
    await this.changeRelations([{ action: 'replace', old, new: next }]);
  }

  async togglePin(edge: AtlasEdge): Promise<void> {
    const epoch = this.asyncEpoch;
    const lookup = await this.exactRow(edge);
    // The mutation has not been dispatched yet; a stale context dispatches
    // nothing. A mutation already dispatched settles through the gateway
    // regardless of this view (see write()).
    if (!this.ownsContext(epoch)) return;
    if (!lookup.ok) {
      new Notice(`The exact stored connection could not be read (${lookup.error}), so nothing was pinned or unpinned.`);
      return;
    }
    const exact = lookup.row;
    if (!exact && isDecorated(edge)) {
      new Notice('The exact stored connection could not be read, so nothing was pinned or unpinned.');
      return;
    }
    const old = exact ?? rowOf(edge);
    await this.changeRelations([{
      action: 'replace', old, new: { ...old, pinned: !old.pinned },
    }]);
  }

  startRelationAction(edge: AtlasEdge, kind: 'veto' | 'retract' | 'restore'): void {
    this.editGeneration += 1;
    this.edgeId = edge.id;
    this.relationAction = {
      edgeId: edge.id, kind, reason: '', sourceId: '', materialRelpath: '',
      fileSha256: '', page: '', quote: '', error: null,
    };
    this.render();
  }

  async submitRelationAction(): Promise<void> {
    const action = this.relationAction;
    if (!action) return;
    // The projected edge, for status and endpoint identity.
    const graph = buildAtlasGraph(this.plugin.store);
    const projected = graph.relationByIdentity.get(action.edgeId);
    if (!projected) {
      this.relationAction = { ...action, error: 'That connection is no longer published.' };
      this.render();
      return;
    }
    const reason = action.reason.trim();
    if ((action.kind === 'veto' || action.kind === 'retract')
      && (reason.length < 1 || reason.length > 400)) {
      this.relationAction = { ...action, error: 'Give a reason of 1–400 characters.' };
      this.render();
      return;
    }
    const needsBinding = action.kind === 'restore' && projected.status === 'vetoed';
    const page = Number(action.page);
    if (needsBinding && (!action.sourceId.trim() || !action.materialRelpath.trim()
      || !/^[0-9a-f]{64}$/.test(action.fileSha256.trim())
      || !Number.isInteger(page) || page < 1 || !action.quote.trim())) {
      this.relationAction = {
        ...action,
        error: 'Restoring a vetoed connection needs one complete evidence binding from a previously unused source.',
      };
      this.render();
      return;
    }
    const epoch = this.asyncEpoch;
    const edgeId = this.edgeId;
    const tab = this.tab;
    const edit = this.editGeneration;
    const ownsAction = () => this.ownsContext(epoch) && this.relationAction === action
      && this.editGeneration === edit && this.edgeId === edgeId && this.tab === tab;
    const lookup = await this.exactRow(projected);
    if (!ownsAction()) return;
    if (!lookup.ok) {
      this.relationAction = { ...action, error: lookup.error };
      this.render();
      return;
    }
    const exact = lookup.row;
    if (!exact && isDecorated(projected)) {
      this.relationAction = { ...action, error: 'The exact stored connection could not be read.' };
      this.render();
      return;
    }
    const old = exact ?? rowOf(projected);
    const next: Record<string, unknown> = { ...old };
    if (action.kind === 'veto') {
      next.status = 'vetoed';
      next.status_reason = reason;
    } else if (action.kind === 'retract') {
      next.status = 'retracted';
      next.status_reason = reason;
    } else {
      next.status = 'active';
      delete next.status_reason;
      if (needsBinding) {
        const evidence = Array.isArray(old.evidence) ? [...old.evidence] : [];
        evidence.push({
          source_id: action.sourceId.trim(),
          material_relpath: action.materialRelpath.trim(),
          file_sha256: action.fileSha256.trim(),
          page,
          quote: action.quote.trim(),
        });
        next.evidence = evidence;
      }
    }
    const applied = await this.write(
      () => this.plugin.gateway.changeConceptRelations(
        [{ action: 'replace', old, new: next as unknown as RelationRow }],
        this.plugin.store.artifactGuard(RELATION_REGISTRY),
      ),
      ownsAction,
      (message) => { action.error = message; },
    );
    if (applied && ownsAction()) {
      this.relationAction = null;
      this.edgeId = action.edgeId;
      this.render();
    }
  }
  private mutationPending = false;
  /** Bumped whenever the presented context changes or the view closes. */
  private asyncEpoch = 0;
  private viewClosed = false;
  private ownsContext(epoch: number): boolean {
    return !this.viewClosed && epoch === this.asyncEpoch;
  }
  private renderCleanups: Array<() => void> = [];
  private conceptAttention = new Map<string | null, ConceptAttention>();
  private pendingConceptBrowse: symbol | null = null;
  private pendingConceptPlace: { domain: string | null; browseAll: boolean; recentsOnly: boolean } | null = null;
  private routeAdopted = false;
  /** The last move brought this pane here from another place in the Atlas. */
  private arrived = false;
  private readonly conceptPast: AtlasRouteState[] = [];
  private readonly conceptFuture: AtlasRouteState[] = [];
  private pendingConceptTraversal: { direction: 'back' | 'forward'; target: AtlasRouteState } | null = null;

  addRenderCleanup(cleanup: () => void): void {
    this.renderCleanups.push(cleanup);
  }

  inspectEdge(id: string): void {
    this.edgeId = id;
    this.tab = 'connections';
    this.render();
  }

  private clearRenderEffects(): void {
    for (const cleanup of this.renderCleanups.splice(0)) cleanup();
  }

  async onClose(): Promise<void> {
    this.viewClosed = true;
    this.asyncEpoch += 1;
    this.clearRenderEffects();
  }

  constructor(
    leaf: WorkspaceLeaf,
    plugin: AtlasPlugin,
  ) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return VIEW_ATLAS;
  }

  getDisplayText() {
    // Both variants share one native view; the in-pane heading names its lens.
    // A focused concept or selected note leads the title, so two Atlas tabs
    // can be told apart once truncated (UI audit PRA-06).
    const focus = this.lens === 'domains' ? this.domains.selectedNote : this.concept;
    const record = focus ? this.plugin.store.get(focus) : null;
    const label = record ? projectedLabel(record, focus ?? '') : focus;
    return label ? `${label} · Atlas` : 'LearningOS · Atlas';
  }

  getIcon() {
    return 'map';
  }

  get state(): AtlasRouteState {
    return {
      concept: this.concept,
      module: this.module,
      lens: this.lens,
      depth: this.depth,
    };
  }

  go(target: Partial<AtlasRouteState>): void {
    this.navigateConcept(target);
  }

  private navigateConcept(target: Partial<AtlasRouteState>, retire?: () => void): void {
    const next = { ...this.state, ...target };
    void this.plugin.nav.openAtlas({
      concept: next.concept,
      module: next.module,
      lens: next.lens,
      depth: next.depth,
    }, this.leaf).then((leaf) => {
      if (!leaf) retire?.();
    }).catch((error: unknown) => {
      retire?.();
      if (!this.viewClosed) new Notice(errorMessage(error));
    });
  }

  openConceptBrowser(): void {
    const browse = Symbol();
    this.pendingConceptBrowse = browse;
    this.navigateConcept({ concept: null, lens: 'prerequisites' }, () => {
      if (this.pendingConceptBrowse === browse) this.pendingConceptBrowse = null;
    });
  }

  showConceptOverview(domain: string | null, browseAll = false, recentsOnly = false): void {
    const place = { domain, browseAll, recentsOnly };
    this.pendingConceptPlace = place;
    this.navigateConcept({ concept: null, lens: 'prerequisites' }, () => {
      if (this.pendingConceptPlace === place) this.pendingConceptPlace = null;
    });
  }

  /**
   * Enter a clean global concept search from another surface (e.g. Library),
   * clearing any pre-existing module/domain/browse/connection filters.
   */
  startSearch(query: string): void {
    // A chosen topic is a place of its own: Back returns to it from the clean start page.
    if (this.concepts.selectedTopic && !this.arrived) this.plugin.router.recordLocalStep(this.leaf);
    this.query = query;
    this.module = null;
    this.concepts.selectedTopic = null;
    this.concepts.domain = null;
    this.concepts.subdomain = null;
    this.concepts.selected = null;
    this.concepts.recentsOnly = false;
    this.concepts.browseAll = false;
    this.filters = { ...EMPTY_FILTERS };
    this.edgeId = null;
    this.relationAction = null;
    this.render();
    this.contentEl.scrollTop = 0;
  }

  get canConceptBack(): boolean { return !this.pendingConceptTraversal && this.conceptPast.length > 0; }
  get canConceptForward(): boolean { return !this.pendingConceptTraversal && this.conceptFuture.length > 0; }

  conceptBack(): void { this.traverseConcept('back'); }
  conceptForward(): void { this.traverseConcept('forward'); }

  private traverseConcept(direction: 'back' | 'forward'): void {
    if (this.pendingConceptTraversal) return;
    const target = (direction === 'back' ? this.conceptPast : this.conceptFuture).at(-1);
    if (!target) return;
    const traversal = { direction, target };
    this.pendingConceptTraversal = traversal;
    this.navigateConcept(target, () => {
      // A move adopted by setState has already consumed the traversal,
      // even if the router later reports a reveal or persistence failure.
      if (this.pendingConceptTraversal !== traversal) return;
      this.pendingConceptTraversal = null;
      this.render();
    });
  }

  /**
   * Adopt one route state. Unknown lens and depth values are coerced by the
   * route contract rather than refused, so a stale deep link opens the Atlas on
   * its default instead of failing to open it (ADR-016 decision 8).
   */
  private adopt(state: AtlasViewState): void {
    const previousRoute = this.state;
    const previous = this.concept;
    const attention: ConceptAttention = {
      query: this.query, browseAll: this.concepts.browseAll, visibleLimit: this.concepts.visibleLimit,
      domain: this.concepts.domain, subdomain: this.concepts.subdomain,
      selected: this.concepts.selected, recentsOnly: this.concepts.recentsOnly,
      tab: this.tab, semanticOpen: this.semanticOpen, remainderOpen: this.remainderOpen,
      edgeId: this.edgeId, disclosures: new Map(this.concepts.disclosures),
      trigger: this.focusedRowKey(),
    };

    if (typeof state.concept === 'string' || state.concept === null) {
      this.concept = state.concept;
    }
    if (typeof state.module === 'string' || state.module === null) {
      if (this.module !== state.module) this.boardScope = null;
      this.module = state.module;
    }
    this.lens = asAtlasLens(state.lens);
    this.depth = asAtlasDepth(state.depth);
    if (this.concept !== previous || this.module !== previousRoute.module
      || this.lens !== previousRoute.lens || this.depth !== previousRoute.depth) {
      this.asyncEpoch += 1;
    }

    if (this.concept !== previous) {
      if (this.routeAdopted) {
        const traversal = this.pendingConceptTraversal;
        if (traversal && this.concept === traversal.target.concept
          && this.module === traversal.target.module && this.lens === traversal.target.lens
          && this.depth === traversal.target.depth) {
          if (traversal.direction === 'back') {
            this.conceptPast.pop();
            this.conceptFuture.push(previousRoute);
          } else {
            this.conceptFuture.pop();
            this.conceptPast.push(previousRoute);
          }
        } else {
          this.conceptPast.push(previousRoute);
          this.conceptFuture.length = 0;
        }
      }
      this.conceptAttention.set(previous, attention);
      const restored = this.conceptAttention.get(this.concept);
      // Attention belongs to the inspected record (or the entry browser), so
      // Back restores its search/disclosures while a new neighbour starts quiet.
      this.query = restored?.query ?? '';
      this.concepts.browseAll = restored?.browseAll ?? false;
      this.concepts.visibleLimit = restored?.visibleLimit ?? 30;
      this.concepts.domain = restored ? restored.domain : attention.domain;
      this.concepts.subdomain = restored ? restored.subdomain : attention.subdomain;
      this.concepts.selected = restored?.selected ?? this.concept;
      this.concepts.recentsOnly = restored?.recentsOnly ?? false;
      this.concepts.disclosures.clear();
      for (const [key, open] of restored?.disclosures ?? []) this.concepts.disclosures.set(key, open);
      this.edgeId = restored?.edgeId ?? null;
      this.tab = restored?.tab ?? 'summary';
      this.semanticOpen = restored?.semanticOpen ?? false;
      this.remainderOpen = restored?.remainderOpen ?? false;
      this.editor = null;
      this.relationAction = null;
      // Returning lands on the exact control that left; arriving at a concept
      // lands on its heading, never on the document (UI audit ATL-04).
      // Per-leaf Back/Forward keep attention on the history control itself.
      const traversed = Boolean(this.pendingConceptTraversal);
      if (this.routeAdopted && !traversed && restored?.trigger) {
        this.inspectorOrigin = restored.trigger;
        this.restoreFocus = true;
      } else if (this.routeAdopted && !traversed && this.concept) {
        this.focusConceptHeading = true;
      }
      if (this.concept) this.plugin.settings.atlasRecentConcepts = rememberConcept(
        this.plugin.settings.atlasRecentConcepts, this.concept,
      );
    }
    this.routeAdopted = true;
    this.pendingConceptTraversal = null;
    if (this.pendingConceptPlace && this.concept === null) {
      const place = this.pendingConceptPlace;
      this.pendingConceptPlace = null;
      Object.assign(this.concepts, place, { selected: null, visibleLimit: 30 });
      if (!place.browseAll) this.concepts.subdomain = null;
      this.query = '';
    }
    // Explicit exploration takes precedence over remembered entry attention.
    // Applying it before adopting the route would be overwritten on re-centre.
    if (this.pendingConceptBrowse && this.concept === null && this.lens === 'prerequisites') {
      this.pendingConceptBrowse = null;
      this.query = '';
      this.concepts.browseAll = true;
      this.concepts.visibleLimit = 30;
      this.concepts.domain = null;
      this.concepts.subdomain = null;
      this.concepts.selected = null;
      this.concepts.recentsOnly = false;
    }
  }

  async setState(
    state: AtlasViewState = {},
  ): Promise<void> {
    const previous = this.state;
    const wasAdopted = this.routeAdopted;
    this.adopt(state);
    this.render();
    // #35: navigating to a new Atlas destination (home, module map, concept,
    // or a different corpus lens) starts at the top so its toolbar, heading,
    // and controls are in view. Same-page updates (depth 1 ↔ 2, toggling the
    // inline learning path on the same concept) and redraws keep their scroll,
    // and Back/Forward restore the saved scrollTop right after setViewState.
    const isCorpus = (lens: AtlasLensV1): boolean =>
      lens === 'domains' || lens === 'bridges' || lens === 'diagnostics';
    const destinationChanged = wasAdopted && (
      this.concept !== previous.concept
      || this.module !== previous.module
      || isCorpus(this.lens) !== isCorpus(previous.lens)
      || (isCorpus(this.lens) && this.lens !== previous.lens)
    );
    this.arrived = destinationChanged;
    if (destinationChanged) {
      this.contentEl.scrollTop = 0;
      const parent = scrollParent(this.contentEl);
      if (parent && parent !== this.contentEl) parent.scrollTop = 0;
    }
  }

  getState(): AtlasViewState {
    return {
      concept: this.concept,
      module: this.module,
      lens: this.lens,
      depth: this.depth,
    };
  }

  /**
   * #30 #31 #32: the working state the pane history keeps beside the route —
   * search text, the Notes & shelves selection (domain, tab, shelf, note,
   * filters) and the concept browser's place — so Back returns to exactly
   * what was on screen. Never persisted; never route state.
   */
  captureLocalState(): AtlasLocalState {
    return {
      [ATLAS_LOCAL]: true,
      route: this.state,
      query: this.query,
      domains: { ...this.domains, limits: new Map(this.domains.limits), disclosures: new Map(this.domains.disclosures) },
      concepts: { ...this.concepts, disclosures: new Map(this.concepts.disclosures) },
      tab: this.tab,
      semanticOpen: this.semanticOpen,
      remainderOpen: this.remainderOpen,
      edgeId: this.edgeId,
      filters: { ...this.filters },
      boardScope: this.boardScope,
    };
  }

  restoreLocalState(state: unknown): void {
    if (!isAtlasLocalState(state)) return;
    // Only restore onto the place it was captured from.
    const here = this.state;
    if (state.route.concept !== here.concept || state.route.module !== here.module
      || state.route.lens !== here.lens) return;
    this.query = state.query;
    Object.assign(this.domains, state.domains, {
      limits: new Map(state.domains.limits), disclosures: new Map(state.domains.disclosures),
    });
    Object.assign(this.concepts, state.concepts, { disclosures: new Map(state.concepts.disclosures) });
    this.tab = state.tab;
    this.semanticOpen = state.semanticOpen;
    this.remainderOpen = state.remainderOpen;
    this.edgeId = state.edgeId;
    this.filters = { ...state.filters };
    this.boardScope = state.boardScope;
    this.render();
  }

  async onOpen(): Promise<void> {
    this.viewClosed = false;
    this.adopt(this.leaf.getViewState().state ?? {});
    this.render();
  }

  /**
   * The Atlas's one write, routed like every other write in the app.
   *
   * It goes through the plugin-wide queue rather than straight to the gateway,
   * so two clicks in two views cannot race the same `--expected-snapshot`, and
   * it carries the note's current revision so a stale screen is refused instead
   * of overwriting a change made elsewhere. On confirmation `mutate` reloads
   * the projection, so the redraw shows what Core actually recorded rather than
   * what this view assumed.
   */
  async setQuestionState(
    noteId: string,
    state: 'open' | 'resolved',
  ): Promise<void> {
    const epoch = this.asyncEpoch;
    const ownsQuestion = () => this.ownsContext(epoch);
    const applied = await this.write(() => this.plugin.gateway.saveAtlasQuestion(
      { id: noteId, state },
      this.plugin.store.artifactGuard(noteId),
    ), ownsQuestion);
    if (applied && ownsQuestion()) this.render();
  }

  /**
   * Apply exactly the operations Aram authored (ADR-017 decision 1).
   *
   * A refusal keeps the draft on screen. A stale edit and a rejected cycle are
   * both things he should be able to correct without retyping his explanation,
   * so the error is shown against the form rather than replacing it.
   */
  async changeRelations(
    operations: readonly RelationOperation[],
  ): Promise<void> {
    const epoch = this.asyncEpoch;
    const draft = this.editor;
    const edit = this.editGeneration;
    const action = this.relationAction;
    const edgeId = this.edgeId;
    const tab = this.tab;
    const ownsEdit = () => this.ownsContext(epoch) && this.editGeneration === edit
      && this.relationAction === action && this.edgeId === edgeId && this.tab === tab;
    const applied = await this.write(
      () => this.plugin.gateway.changeConceptRelations(
        operations,
        this.plugin.store.artifactGuard(RELATION_REGISTRY),
      ),
      ownsEdit,
      (message) => { if (draft) draft.error = message; },
    );
    if (!applied || !ownsEdit()) return;

    // Show the result rather than announcing it: the connection just authored
    // is the one selected, and a removed one selects nothing.
    const [operation] = operations;
    this.editor = null;
    this.edgeId = operation && 'new' in operation
      ? `${operation.new.from}--${operation.new.type}--${operation.new.to}`
      : null;
    if (this.edgeId) this.tab = 'connections';
    this.render();
  }

  /**
   * One write, routed like every other write in the app: through the
   * plugin-wide queue, so two clicks in two views cannot race the same
   * `--expected-snapshot`. Resolves true only when Core confirmed.
   */
  private async write(
    action: () => Promise<unknown>,
    ownsPresentation: () => boolean,
    onRefusal?: (message: string) => void,
  ): Promise<boolean> {
    if (this.mutationPending) {
      new Notice('A LearningOS write is already running.');
      return false;
    }

    if (this.plugin.gateway.isBusy) {
      new Notice('Queued behind the running LearningOS write.');
    }

    this.mutationPending = true;
    try {
      await this.plugin.mutate(action);
      return true;
    } catch (error: unknown) {
      if (ownsPresentation()) {
        const message = errorMessage(error);
        onRefusal?.(message);
        new Notice(message);
        this.render();
      }
      return false;
    } finally {
      this.mutationPending = false;
    }
  }

  render(): void {
    if (this.viewClosed) return;
    const doc = this.contentEl.ownerDocument ?? globalThis.document;
    const focused = doc?.activeElement as HTMLElement | null;
    const historyKey = focused && this.contentEl.contains(focused)
      ? focused.getAttribute('data-los-tab') : null;
    const filterKey = focused && this.contentEl.contains(focused)
      ? focused.getAttribute('data-atlas-filter') : null;
    const identity = focused && this.contentEl.contains(focused)
      ? focused.getAttribute('data-los-focus-id') : null;
    withRenderFocus(this.contentEl, () => this.renderContent());
    // A control with a stable identity keeps focus across the redraw, and a
    // control restored by Back receives it once it has been drawn.
    const wanted = identity ?? (this.pendingSelectedFocus ? this.selectedControl : null);
    if (wanted) {
      const now = doc.activeElement as HTMLElement | null;
      const learnerMoved = now && now !== focused && this.contentEl.contains(now);
      const lost = !now || now === doc.body || !now.isConnected || now === focused
        || now.contains(this.contentEl);
      if (identity ? lost : !learnerMoved) {
        const replacement = Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-los-focus-id]'))
          .find((node) => node.getAttribute('data-los-focus-id') === wanted);
        if (replacement) {
          const top = this.contentEl.scrollTop;
          replacement.focus({ preventScroll: true });
          this.contentEl.scrollTop = top;
          if (wanted === this.selectedControl) this.pendingSelectedFocus = false;
        }
      }
    }
    // Filter selects are native controls outside the search/button-group
    // focus machinery: keep the learner on the filter they just changed.
    if (filterKey) {
      const now = doc.activeElement;
      if (!now || now === doc.body || !now.isConnected) {
        const replacement = Array.from(
          this.contentEl.querySelectorAll<HTMLElement>('[data-atlas-filter]'),
        ).find((node) => node.getAttribute('data-atlas-filter') === filterKey);
        replacement?.focus({ preventScroll: true });
      }
    }
    // Exhausting one direction disables its native button. Keep keyboard
    // attention on the remaining direction rather than a removed control.
    if (historyKey === 'concept-back' || historyKey === 'concept-forward') {
      const now = doc.activeElement;
      if (!now || now === focused || now === doc.body || !now.isConnected) {
        const fallback = Array.from(this.contentEl.querySelectorAll<HTMLButtonElement>('button'))
          .find((node) => !node.disabled && node.getAttribute('data-los-tab')
            === (historyKey === 'concept-back' ? 'concept-forward' : 'concept-back'));
        fallback?.focus({ preventScroll: true });
      }
    }
  }

  /** The `data-row-key` of the focused control inside this leaf, if any. */
  private focusedRowKey(): string | null {
    const doc = this.contentEl.ownerDocument ?? globalThis.document;
    const focused = doc?.activeElement as HTMLElement | null;
    return focused && this.contentEl.contains(focused)
      ? focused.getAttribute('data-row-key')
      : null;
  }

  private renderContent(): void {
    (this.leaf as { updateHeader?: () => void }).updateHeader?.();
    this.clearRenderEffects();
    if (drawDesignScreen(this.plugin, 'atlas', this)) return;
    renderAtlas(this.contentEl, this);
  }
}
