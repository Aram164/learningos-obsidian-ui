import type { AppNavigator } from '../../app/navigator';
import type { AppSurface } from '../../app/surface';
import type { AtlasDepthV1, AtlasLensV1 } from '../../contracts/route-v1';
import type { AtlasFilters, EvidenceBinding } from './graph';

/**
 * The narrow host the Atlas feature needs.
 *
 * Two different surfaces live in this file, and they are not interchangeable:
 * `AtlasPlugin` is the broad host capability pick (gateway, mutate and the
 * open/generate/store members) that feature services such as practice use
 * directly; `AtlasHost` is the view-facing host, which exposes one named
 * method per authored change on top of that plugin access. A view should go
 * through the `AtlasHost` methods, not reach past them to the plugin.
 *
 * The store members are the read boundary; `nav` is the nine destinations a
 * concept can lead to.
 *
 * Until ADR-017 nothing here could write at all — ADR-016 decision 9 made the
 * first release read-only, and a feature that cannot reach the gateway cannot
 * grow an authoring affordance by accident. ADR-017 amends that decision, so
 * the gateway is reachable now. What replaces the old blanket ban is a named
 * surface: one method per authored change, never an unnamed write. A view can
 * only do the things this file lists, and adding a new one is a visible edit
 * to a contract rather than a call site nobody reviews. Navigation is not a
 * plugin member here: views go through the `nav` destinations below, so
 * `router` is deliberately not picked.
 */
export type AtlasPlugin = Pick<
  AppSurface,
  | 'abilityHorizon'
  | 'askAiScoped'
  | 'gateway'
  | 'gatewayRecoveryState'
  | 'generate'
  | 'isElementMounted'
  | 'mutate'
  | 'openMaterialReferencePath'
  | 'openVaultPath'
  | 'openNoteAt'
  | 'practiceState'
  | 'understood'
  | 'recoveryBlocked'
  | 'revealLeafFocus'
  | 'router'
  | 'listMaterialFolder'
  | 'isMaterialFolder'
  | 'settings'
  | 'store'
> & {
  readonly nav: Pick<
    AppNavigator,
    | 'openAbilities'
    | 'openLibraryFolder'
    | 'openLibraryHome'
    | 'openAtlas'
    | 'openDiagnostics'
    | 'openGarden'
    | 'openModule'
    | 'openRecord'
    | 'openSourceDetail'
    | 'openUnit'
  >;
};

/**
 * A relation exactly as Core stores it: optional keys absent, never explicit
 * nulls. The projection turns an absent `context` or `source` into null, so a
 * row rebuilt for an edit has to drop what the projection added.
 */
export interface RelationRow {
  readonly from: string;
  readonly type: string;
  readonly to: string;
  readonly context?: string;
  readonly source?: string;
  /** ADR-024 lifecycle/evidence decoration, present only when authored. */
  readonly origin?: string;
  readonly status?: string;
  readonly pinned?: boolean;
  readonly status_reason?: string;
  readonly evidence_disputed?: boolean;
  readonly evidence?: readonly EvidenceBinding[];
}

/** An in-progress lifecycle action on one relation (veto/retract/restore). */
export interface RelationActionState {
  readonly edgeId: string;
  readonly kind: 'veto' | 'retract' | 'restore';
  reason: string;
  sourceId: string;
  materialRelpath: string;
  fileSha256: string;
  page: string;
  quote: string;
  error: string | null;
}

/** The only three things that may happen to the relation registry. */
export type RelationOperation =
  | { readonly action: 'add'; readonly new: RelationRow }
  | { readonly action: 'replace'; readonly old: RelationRow; readonly new: RelationRow }
  | { readonly action: 'remove'; readonly old: RelationRow };

/** The connection being authored. Working state, never route state. */
export interface RelationDraft {
  readonly mode: 'add' | 'edit';
  from: string;
  type: string;
  to: string;
  context: string;
  source: string;
  /** The exact stored row an edit replaces. Core matches it byte for byte. */
  readonly original: RelationRow | null;
  /** Endpoint being chosen, when the picker is open. */
  picking: 'from' | 'to' | null;
  search: string;
  error: string | null;
}

/** The four route fields, resolved. */
export interface AtlasRouteState {
  readonly concept: string | null;
  readonly module: string | null;
  readonly lens: AtlasLensV1;
  readonly depth: AtlasDepthV1;
}

/**
 * The inspector's tab.
 *
 * View-owned rather than route state: a tab changes attention within one
 * answer. Atlas route changes retain application replacement semantics;
 * the per-leaf Back/Forward trail records concept changes only.
 */
export type AtlasInspectorTab =
  | 'summary'
  | 'connections'
  | 'evidence'
  | 'sources';

/** View-owned attention inside the read-only Domains corpus lens. */
export interface DomainAtlasState {
  query: string;
  selected: string | null;
  collection: 'notes' | 'shelves';
  role: string | null;
  authorship: string | null;
  selectedNote: string | null;
  selectedShelf: string | null;
  readonly limits: Map<string, number>;
  readonly disclosures: Map<string, boolean>;
}

/** Concept browsing and disclosures change attention, never route history. */
export interface ConceptAtlasState {
  homeAxis: 'topics' | 'courses';
  selectedTopic: string | null;
  browseAll: boolean;
  visibleLimit: number;
  domain: string | null;
  subdomain: string | null;
  selected: string | null;
  recentsOnly: boolean;
  readonly disclosures: Map<string, boolean>;
  /** Inspected nodes per exploration centre; inspecting never changes a route. */
  inspections?: Map<string, string>;
}

export interface AtlasHost {
  readonly plugin: AtlasPlugin;
  readonly state: AtlasRouteState;
  readonly domains: DomainAtlasState;
  readonly concepts: ConceptAtlasState;
  /** Search text. Working state, never route state. */
  query: string;
  tab: AtlasInspectorTab;
  /** Whether the inspector's semantic group is expanded. */
  semanticOpen: boolean;
  /** Whether the depth remainder has been expanded into a named list. */
  remainderOpen: boolean;
  edgeId: string | null;
  /** Stable identity of the control that left this pane; the router restores it on Back. */
  selectedElementId: string | null;
  inspectEdge(id: string): void;
  addRenderCleanup(cleanup: () => void): void;
  /** Navigate, merging the given fields over the current route. */
  go(target: Partial<AtlasRouteState>): void;
  /** Open complete concept browsing after route attention has been restored. */
  openConceptBrowser(): void;
  showConceptOverview(domain: string | null, browseAll?: boolean, recentsOnly?: boolean): void;
  /** Per-leaf concept selections, separate from application route history. */
  readonly canConceptBack: boolean;
  readonly canConceptForward: boolean;
  conceptBack(): void;
  conceptForward(): void;
  /** Redraw without navigating — for working state only. */
  render(): void;

  /**
   * Change the state of a question the learner already recorded (ADR-017).
   *
   * Resolving is an explicit act by Aram about his own question. It says he is
   * done asking, and nothing else: not that the concept is understood, not that
   * a stage is complete, not that the graph changed. The note's target and
   * wording are Core's to preserve, and this cannot carry either.
   */
  setQuestionState(noteId: string, state: 'open' | 'resolved'): Promise<void>;

  /**
   * The open connection editor, or null. Working state, never route state: a
   * half-typed connection is not a place Back should return to.
   */
  editor: RelationDraft | null;

  /**
   * Apply exactly the authored operations, and nothing inferred from them
   * (ADR-017 decision 1). A replace or remove binds the exact previous row, so
   * a stale screen is refused rather than allowed to overwrite a change made
   * somewhere else.
   */
  changeRelations(operations: readonly RelationOperation[]): Promise<void>;

  /** Open the editor on the exact stored row fetched via `atlas.context`. */
  editRelation(edge: import('./graph').AtlasEdge): void;
  /** Pin or unpin through an exact-row replace (Core guards pinned rows). */
  togglePin(edge: import('./graph').AtlasEdge): Promise<void>;
  /** Reject a connection in one click; the optional reason defaults in Core. */
  rejectRelation(edge: import('./graph').AtlasEdge, reason?: string): Promise<void>;
  /** Begin composing a veto/retract/restore in the relation inspector. */
  startRelationAction(edge: import('./graph').AtlasEdge, kind: 'veto' | 'retract' | 'restore'): void;
  /** Submit the composed lifecycle action with its exact old row. */
  submitRelationAction(): Promise<void>;

  /** Editable-board scope selection and lifecycle (ADR-024, P3). */
  boardScope: string | null;
  boardCatalog(): readonly import('./board-controller').BoardCatalogEntry[];
  openAtlasBoard(entry: import('./board-controller').BoardCatalogEntry, advanced?: boolean): Promise<void>;
  refreshAtlasBoard(entry: import('./board-controller').BoardCatalogEntry): Promise<void>;
  /** Whether the map he arranged was drawn before his latest changes. */
  atlasBoardIsOld(entry: import('./board-controller').BoardCatalogEntry): Promise<boolean>;
  /** Point the parent board's link at this editable child (step 21). */
  usePortalChild(child: import('./board-controller').BoardCatalogEntry): Promise<void>;

  /** AND-composed list filters (P4 step 25). View-owned, never route state. */
  filters: AtlasFilters;
  /** The lifecycle action being composed in the relation inspector. */
  relationAction: RelationActionState | null;
  /** Open one evidence binding of a relation at its physical page. */
  openEvidence(relationId: string, ordinal: number): void;
  /** Open the pinned page a claim's evidence anchor cites, inside Obsidian (R2-F03). */
  inspectClaimPassage(
    claim: import('../claims/evidence-view').ClaimView,
    anchor: import('../claims/evidence-view').ClaimAnchorView,
  ): void;
  /**
   * Record Aram's judgment on one claim, bound to the revision and digests
   * that were on screen (R2). Resolves false when Core refused it.
   */
  recordClaimReview(
    claim: import('../claims/evidence-view').ClaimView,
    verdict: import('../claims/evidence-view').ReviewVerdict,
    options: { readonly rationale: string; readonly acknowledgeStale: boolean },
  ): Promise<boolean>;
  /** Row key that opened the inspector; focus returns there on dismissal. */
  inspectorOrigin: string | null;
  /** Set by a row activation: the shell focuses the inspector heading once. */
  focusInspector: boolean;
  /** Set on dismissal: the shell returns focus to `inspectorOrigin` once. */
  restoreFocus: boolean;
  /** Set when a concept opens: the shell focuses its heading once (ATL-04). */
  focusConceptHeading: boolean;
  /** The search the concept list was showing, for "Back to results" (ATL-04). */
  readonly entryQuery: string;
}
