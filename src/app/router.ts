import {
  LEARN_AREAS, VIEW_ABILITIES, VIEW_ATLAS, VIEW_BOUNDARY, VIEW_DIAGNOSTICS, VIEW_GARDEN,
  VIEW_HOME, VIEW_LIBRARY, VIEW_MODULE, VIEW_NAV, VIEW_PROGRAM, VIEW_PROJECT,
  VIEW_REVIEW, VIEW_SHELVING, VIEW_UNIT,
} from '../constants';
import { BASE_VIEWS_DESIGN_ID } from './interface-design';
import type {
  ApplicationRouteV1,
  NavigationEntryV1,
  NavigationStateV1,
  OverlayStateV1,
} from '../contracts/route-v1';
import {
  asAbilityLayout,
  asAtlasDepth,
  asAtlasLens,
  asLibraryCollection,
  asLibraryFolderLayout,
  asLibraryFolderPath,
  asLibrarySourceFilters,
} from '../contracts/route-v1';

/*
 * Legacy migration input.
 *
 * Persisted Obsidian view state predates the route contract, so it arrives
 * loosely shaped. It stays loose up to `fromLegacy`/`libraryRouteFromState`,
 * which are the only places allowed to turn it into a strict
 * `ApplicationRouteV1`. Everything downstream of them is contract-typed.
 */
type LegacyRouteState = Record<string, unknown>;

interface LegacyViewState {
  type?: unknown;
  state?: unknown;
}

function asLegacyState(value: unknown): LegacyRouteState {
  return value && typeof value === 'object' ? value as LegacyRouteState : {};
}

/** Loose value → required route string. */
function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value ? value : fallback;
}

/** Loose value → nullable route string. */
function asNullableText(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

interface RouteDescriptor {
  type: string;
  state: Record<string, unknown>;
  nav: string;
  pin?: boolean;
}

interface NavigationOptions {
  preferredLeaf?: RouterLeaf;
  preparePane?: (leaf: object) => void;
  preserveOverlay?: boolean;
  remember?: boolean;
  pushHistory?: boolean | ((current: ApplicationRouteV1, context: { readonly paneDesign: boolean }) => boolean);
  scrollTop?: number;
  selectedElementId?: string | undefined;
  restoreScrollTop?: number;
  restoreSelectedElementId?: string | undefined;
  /** Working state captured by `captureLocalState`, restored after the move. */
  restoreLocal?: unknown;
}

/**
 * The only parts of a leaf's view the router reads or restores.
 * `selectedElementId` is an application-owned property on Learning OS views,
 * not part of the host API — the router treats it as optional for that reason.
 */
interface RouterViewSurface {
  getViewType?(): string;
  contentEl?: {
    scrollTop: number;
  };
  selectedElementId?: string | null;
  getState?(): unknown;
  /**
   * Working state that is not route state (a search query, the selected shelf,
   * an open group). Captured when the pane leaves a place and handed back on
   * Back/Forward, so returning restores the exact view (#30 #31 #32 #25).
   * In memory only: it never enters the persisted navigation contract.
   */
  captureLocalState?(): unknown;
  restoreLocalState?(state: unknown): void;
}

/** A pane history entry: the persisted entry shape plus in-memory working state. */
type PaneEntry = NavigationEntryV1 & { readonly local?: unknown };

interface RouterLeaf {
  getViewState?(): LegacyViewState;
  readonly pinned?: boolean;
  /** The tab group holding the leaf; absent in hosts that do not say. */
  readonly parent?: unknown;
  detach?(): void;
  setViewState(state: {
    type: string;
    active: boolean;
    state?: Record<string, unknown>;
  }): void | Promise<void>;
  setPinned?(value: boolean): void;
  view?: RouterViewSurface;
}

function normalizeFolderRoute(route: ApplicationRouteV1): ApplicationRouteV1 {
  return route.name === 'library-folder'
    ? { ...route, path: asLibraryFolderPath(route.path) }
    : route;
}

interface RouterHost {
  app: {
    workspace: {
      getLeavesOfType(type: string): RouterLeaf[];
      getLeaf(newLeaf?: boolean | string): RouterLeaf;
      getLeftLeaf?(split?: boolean): RouterLeaf | null;
      revealLeaf(leaf: RouterLeaf): void | Promise<void>;
      iterateAllLeaves?(callback: (leaf: RouterLeaf) => void): void;
      setActiveLeaf?(leaf: RouterLeaf, options?: { focus?: boolean }): void;
      active?: {
        view?: RouterViewSurface;
      };
      activeLeaf?: RouterLeaf | null;
    };
  };
  settings: {
    navigation?: NavigationStateV1;
    lastView?: unknown;
    pinHome?: boolean;
    reuseReadingTab?: boolean;
    uiDesign?: string;
  };
  store?: {
    get?(id: string): {
      type?: string;
    } | null;
    resolveProjectAlias?(id: string): string;
  };
  /**
   * Navigation shares `data.json` with the drafts and the Gateway recovery
   * record, so it goes through the application's single serialized writer
   * rather than calling `saveData` on its own.
   */
  persistSettings(): Promise<void>;
  setActiveNav(nav: string, route?: ApplicationRouteV1): void;
  /** Absent on narrow test hosts; when present, false retires queued work. */
  isLifecycleActive?(): boolean;
}

/**
 * Explicit application router introduced as a compatibility layer.
 * Product features navigate with route records; only this adapter knows leaves.
 */
export class ApplicationRouter {
  private navigationLane: Promise<unknown> = Promise.resolve();

  /** Serialize whole navigation transactions, history commits included. */
  private enqueueNavigation<T>(task: () => Promise<T>): Promise<T> {
    const run = this.navigationLane.then(task, task);
    this.navigationLane = run.then(() => undefined, () => undefined);
    return run;
  }

  private readonly plugin: RouterHost;
  private readonly paneHistories = new WeakMap<RouterLeaf, { back: PaneEntry[]; forward: PaneEntry[] }>();
  private readonly paneRevisions = new WeakMap<RouterLeaf, number>();
  private studyDeskAttention: RouterLeaf | null = null;
  private lastReadingPane: RouterLeaf | null = null;
  navigation: NavigationStateV1;
  overlay: OverlayStateV1;
  constructor(plugin: RouterHost) {
    this.plugin = plugin;
    const saved = plugin.settings.navigation;
    this.navigation = saved?.version === 1 && saved.current
      ? {
        version: 1,
        current: this.normalizeRoute(saved.current),
        history: (saved.history || []).map((entry) => ({
          ...entry,
          route: this.normalizeRoute(entry.route),
        })),
      }
      : { version: 1, current: this.normalizeRoute(this.fromLegacy(plugin.settings.lastView)), history: [] };
    this.overlay = null;
  }

  normalizeRoute(route: ApplicationRouteV1): ApplicationRouteV1 {
    if (!route || typeof route !== 'object') return { name: 'home' };
    if ((route.name === 'learn' || route.name === 'program') && route.programId === 'program-thesis-projects'
      && !this.usesPaneDesign) {
      return { ...route, programId: 'program-bachelors' };
    }
    if (route.name === 'module-detail') {
      return { ...route, moduleId: this.plugin.store?.resolveProjectAlias?.(route.moduleId) || route.moduleId };
    }
    if (route.name === 'project-list') {
      return { name: 'module-groups' };
    }
    if (route.name === 'project-detail') {
      const rawId = asText(route.projectId);
      const resolvedId = this.plugin.store?.resolveProjectAlias
        ? this.plugin.store.resolveProjectAlias(rawId)
        : rawId;
      return {
        name: 'module-detail',
        moduleId: resolvedId,
        componentId: null,
        tab: null,
      };
    }
    return route;
  }

  fromLegacy(legacy: unknown): ApplicationRouteV1 {
    const input: LegacyViewState = legacy && typeof legacy === 'object' ? legacy as LegacyViewState : {};
    const type = asText(input.type);
    const state = asLegacyState(input.state);
    if (type === VIEW_PROGRAM) {
      const programId = asText(state.programId, LEARN_AREAS[0][0]);
      if (programId === 'inbox') return { name: 'capture' };
      if (programId === 'queue-needs-map') return { name: 'program', programId };
      return this.normalizeRoute({ name: 'learn', programId });
    }
    if (type === VIEW_MODULE) {
      if (state.screen === 'groups') return { name: 'module-groups' };
      if (state.screen === 'list') return { name: 'module-list', groupId: asText(state.groupId), query: asText(state.query) };
      return {
        name: 'module-detail',
        moduleId: asText(state.moduleId),
        componentId: asNullableText(state.componentId),
        tab: asNullableText(state.tab),
      };
    }
    if (type === VIEW_UNIT) return { name: 'unit', unitId: asText(state.unitId), stageId: asNullableText(state.stageId) };
    if (type === VIEW_PROJECT) {
      if (state.projectId) {
        const rawId = asText(state.projectId);
        const resolvedId = this.plugin.store?.resolveProjectAlias
          ? this.plugin.store.resolveProjectAlias(rawId)
          : rawId;
        return {
          name: 'module-detail',
          moduleId: resolvedId,
          componentId: null,
          tab: null,
        };
      }
      return { name: 'module-groups' };
    }
    if (type === VIEW_LIBRARY) return this.libraryRouteFromState(state);
    if (type === VIEW_ATLAS) return {
      name: 'atlas',
      concept: asNullableText(state.concept),
      module: asNullableText(state.module),
      lens: asAtlasLens(state.lens),
      depth: asAtlasDepth(state.depth),
    };
    if (type === VIEW_ABILITIES) return {
      name: 'abilities',
      group: asNullableText(state.group),
      ability: asNullableText(state.ability),
      layout: asAbilityLayout(state.layout),
      detail: state.detail === true,
    };
    if (type === VIEW_SHELVING) return { name: 'shelving', unitId: asNullableText(state.unitId) };
    if (type === VIEW_BOUNDARY) return { name: 'boundary', boundaryId: asText(state.boundaryId) };
    if (type === VIEW_REVIEW) return { name: 'review', item: asNullableText(state.item) };
    if (type === VIEW_GARDEN) return { name: 'garden' };
    if (type === VIEW_DIAGNOSTICS) return { name: 'diagnostics' };
    return { name: 'home' };
  }

  libraryRouteFromState(state: LegacyRouteState = {}): ApplicationRouteV1 {
    if (state.screen === 'folder') return {
      name: 'library-folder',
      path: asLibraryFolderPath(state.folderPath),
      selected: asNullableText(state.folderSelection),
      layout: asLibraryFolderLayout(state.folderLayout),
      query: asText(state.query),
    };
    if (state.screen === 'group') return {
      name: 'library-group',
      collection: asLibraryCollection(state.collection),
      groupId: asText(state.groupId),
      query: asText(state.query),
      facet: asText(state.facet, 'all'),
      filters: asLibrarySourceFilters(state.filters),
    };
    if (state.screen === 'source-detail') return {
      name: 'source-detail',
      resourceId: asText(state.resourceId),
      fromGroupId: asNullableText(state.fromGroupId),
      query: asText(state.query),
      facet: asText(state.facet, 'all'),
      filters: asLibrarySourceFilters(state.filters),
    };
    if (state.screen === 'topic-pack-detail') return {
      name: 'topic-pack-detail', topicPackId: asText(state.topicPackId),
      fromGroupId: asNullableText(state.fromGroupId), query: asText(state.query),
    };
    if (state.screen === 'catalogue-detail') return { name: 'catalogue-detail', catalogueId: asText(state.catalogueId) };
    // #30: the Library home (All sources, Curated packs, …) is a modern screen.
    // Its view state still carries the default `recordType: 'note'`, which the
    // legacy fallback below would read as the compatibility Note records list.
    if (state.screen === 'home') return {
      name: 'library-home',
      collection: asLibraryCollection(state.collection),
      query: asText(state.query),
      filters: asLibrarySourceFilters(state.filters),
    };
    const recordType = asText(state.recordType);
    if (state.screen === 'legacy-list') return {
      name: 'legacy-library-list', recordType: recordType || 'note',
      query: asText(state.query), domain: asText(state.domain),
    };
    const recordId = asText(state.recordId);
    if (recordId) {
      const record = this.plugin.store?.get?.(recordId);
      if (record?.type === 'source' || recordType === 'source') {
        return { name: 'source-detail', resourceId: recordId };
      }
      if (record?.type === 'topic-pack') return { name: 'topic-pack-detail', topicPackId: recordId };
      if (record?.type === 'collection' || recordType === 'collection') {
        return { name: 'catalogue-detail', catalogueId: recordId };
      }
    }
    if (recordType && !['source', 'topic-pack'].includes(recordType)) {
      return { name: 'legacy-library-list', recordType, query: asText(state.query), domain: asText(state.domain) };
    }
    return {
      name: 'library-home',
      collection: recordType === 'topic-pack'
        ? 'topic-packs'
        : 'sources',
      query: asText(state.query),
      filters: asLibrarySourceFilters(state.filters),
    };
  }

  descriptor(route: ApplicationRouteV1): RouteDescriptor {
    route = this.normalizeRoute(route);
    switch (route?.name) {
      case 'home': return { type: VIEW_HOME, state: {}, nav: 'home', pin: true };
      case 'learn': return { type: VIEW_PROGRAM, state: { programId: route.programId }, nav: this.curriculumNav };
      case 'capture': return { type: VIEW_PROGRAM, state: { programId: 'inbox' }, nav: 'capture' };
      case 'review': return { type: VIEW_REVIEW, state: { item: route.item || null }, nav: 'review' };
      case 'garden': return { type: VIEW_GARDEN, state: {}, nav: 'garden' };
      case 'diagnostics': return { type: VIEW_DIAGNOSTICS, state: {}, nav: 'diagnostics' };
      case 'program': return {
        type: VIEW_PROGRAM, state: { programId: route.programId },
        nav: route.programId === 'queue-needs-map' ? 'review' : this.curriculumNav,
      };
      case 'module-groups': return { type: VIEW_MODULE, state: { screen: 'groups' }, nav: 'modules' };
      case 'module-list': return {
        type: VIEW_MODULE,
        state: { screen: 'list', groupId: route.groupId, query: route.query || '' },
        nav: 'modules',
      };
      case 'module-detail': return {
        type: VIEW_MODULE,
        state: {
          screen: 'detail', moduleId: route.moduleId,
          componentId: route.componentId || null,
          tab: route.tab || null,
        },
        nav: 'modules',
      };
      case 'unit': return {
        type: VIEW_UNIT,
        state: { unitId: route.unitId, stageId: route.stageId || null },
        nav: this.curriculumNav,
      };
      case 'library-folder': return {
        type: VIEW_LIBRARY,
        state: {
          screen: 'folder',
          folderPath: asLibraryFolderPath(route.path),
          folderSelection: route.selected || null,
          folderLayout: asLibraryFolderLayout(route.layout),
          query: route.query || '',
        },
        nav: 'library',
      };
      case 'library-home': return {
        type: VIEW_LIBRARY,
        state: {
          screen: 'home',
          collection: route.collection || 'sources',
          query: route.query || '',
          filters: route.filters || asLibrarySourceFilters(null),
        },
        nav: 'library',
      };
      case 'library-group': return {
        type: VIEW_LIBRARY,
        state: {
          screen: 'group',
          collection: route.collection || 'sources',
          groupId: route.groupId,
          query: route.query || '',
          facet: route.facet || 'all',
          filters: route.filters || asLibrarySourceFilters(null),
        },
        nav: 'library',
      };
      case 'source-detail': return {
        type: VIEW_LIBRARY,
        state: {
          screen: 'source-detail',
          resourceId: route.resourceId,
          fromGroupId: route.fromGroupId || null,
          query: route.query || '',
          facet: route.facet || 'all',
          filters: route.filters || asLibrarySourceFilters(null),
        },
        nav: 'library',
      };
      case 'topic-pack-detail': return {
        type: VIEW_LIBRARY,
        state: {
          screen: 'topic-pack-detail', topicPackId: route.topicPackId,
          fromGroupId: route.fromGroupId || null, query: route.query || '',
        },
        nav: 'library',
      };
      case 'catalogue-detail': return {
        type: VIEW_LIBRARY, state: { screen: 'catalogue-detail', catalogueId: route.catalogueId }, nav: 'library',
      };
      case 'legacy-library-list': return {
        type: VIEW_LIBRARY,
        state: { screen: 'legacy-list', recordType: route.recordType, query: route.query || '', domain: route.domain || '' },
        nav: 'library',
      };
      case 'library': {
        const compatible = this.libraryRouteFromState(route);
        return this.descriptor(compatible);
      }
      case 'atlas': return {
        type: VIEW_ATLAS,
        state: {
          concept: route.concept || null,
          module: route.module || null,
          lens: asAtlasLens(route.lens),
          depth: asAtlasDepth(route.depth),
        },
        nav: 'abilities',
      };
      case 'abilities': return {
        type: VIEW_ABILITIES,
        state: {
          group: route.group || null,
          ability: route.ability || null,
          layout: asAbilityLayout(route.layout),
          detail: route.detail === true && Boolean(route.ability),
        },
        nav: 'abilities',
      };
      case 'shelving': return { type: VIEW_SHELVING, state: { unitId: route.unitId || null }, nav: 'review' };
      case 'boundary': return {
        type: VIEW_BOUNDARY, state: { boundaryId: route.boundaryId },
        nav: 'masters',
      };
      default: return { type: VIEW_HOME, state: {}, nav: 'home', pin: true };
    }
  }

  sameRoute(left: unknown, right: unknown): boolean {
    // Route records built by different paths spell the same route with a
    // field absent on one side and null on the other (a unit's stageId from
    // a legacy view state vs a fresh navigation target). Those are one route.
    const canonical = (value: unknown): string => JSON.stringify(
      (function strip(input: unknown): unknown {
        if (Array.isArray(input)) return input.map(strip);
        if (input && typeof input === 'object') {
          return Object.fromEntries(
            Object.entries(input as Record<string, unknown>)
              .filter(([, entry]) => entry !== null && entry !== undefined)
              .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
              .map(([key, entry]) => [key, strip(entry)]),
          );
        }
        return input;
      })(value),
    );
    return canonical(left) === canonical(right);
  }

  private get usesPaneDesign(): boolean {
    return this.plugin.settings.uiDesign !== BASE_VIEWS_DESIGN_ID;
  }

  private get curriculumNav(): string {
    return this.usesPaneDesign ? 'modules' : 'learn';
  }

  /**
   * A leaf's view state, read defensively (#22). A view whose state cannot be
   * read must not take every later navigation down with it: fall back to what
   * the view itself reports, and to "not a LearningOS pane" past that.
   */
  private viewStateOf(leaf: RouterLeaf | null | undefined): LegacyViewState | undefined {
    if (!leaf) return undefined;
    try {
      return leaf.getViewState?.();
    } catch (error) {
      console.error('LearningOS: a pane\u2019s view state could not be read; using the view\u2019s own state.', error);
      try {
        const type = leaf.view?.getViewType?.();
        return typeof type === 'string' ? { type, state: leaf.view?.getState?.() ?? {} } : undefined;
      } catch (_) {
        return undefined;
      }
    }
  }

  private paneEntry(leaf: RouterLeaf | null | undefined): PaneEntry | null {
    const state = this.viewStateOf(leaf);
    if (typeof state?.type !== 'string' || !state.type.startsWith('learningos-') || state.type === VIEW_NAV) return null;
    let local: unknown;
    try { local = leaf?.view?.captureLocalState?.(); } catch (_) { local = undefined; }
    return {
      route: this.fromLegacy({ ...state, state: leaf?.view?.getState?.() ?? state.state }),
      scrollTop: leaf?.view?.contentEl?.scrollTop ?? 0,
      ...(leaf?.view?.selectedElementId ? { selectedElementId: leaf.view.selectedElementId } : {}),
      ...(local !== undefined ? { local } : {}),
    };
  }

  /** Sidebar focus leaves the last reading pane available to the sidebar buttons. */
  noteAttention(leaf: RouterLeaf | null | undefined): void {
    const entry = leaf ? this.paneEntry(leaf) : null;
    if (leaf && entry) {
      this.studyDeskAttention = leaf;
      if (!leaf.pinned && entry.route.name !== 'home') {
        this.lastReadingPane = leaf;
      }
    }
  }

  private reusableReadingPane(): RouterLeaf | null {
    const isReusable = (leaf: RouterLeaf | null | undefined): leaf is RouterLeaf => {
      if (!leaf || leaf.pinned || !this.leafAttached(leaf)) return false;
      const entry = this.paneEntry(leaf);
      return Boolean(entry && entry.route.name !== 'home');
    };
    if (isReusable(this.lastReadingPane)) return this.lastReadingPane;
    const workspace = this.plugin.app.workspace;
    let fallback: RouterLeaf | null = null;
    workspace.iterateAllLeaves?.((candidate) => {
      if (isReusable(candidate)) fallback = candidate;
    });
    return fallback;
  }

  private studyDeskPane(): RouterLeaf | null {
    const workspace = this.plugin.app.workspace;
    const active = (workspace.activeLeaf ?? workspace.active) as RouterLeaf | null | undefined;
    if (active && this.leafAttached(active) && this.paneEntry(active)) return active;
    const last = this.studyDeskAttention;
    const type = this.viewStateOf(last)?.type;
    return last && typeof type === 'string'
      && workspace.getLeavesOfType(type).includes(last) ? last : null;
  }

  attendedRoute(leaf?: RouterLeaf): ApplicationRouteV1 | null {
    return this.paneEntry(leaf ?? this.studyDeskPane())?.route ?? null;
  }

  paneHistoryAvailable(leaf: RouterLeaf, direction: 'back' | 'forward'): boolean {
    return Boolean(this.paneHistories.get(leaf)?.[direction].length);
  }

  /**
   * #25: record the pane's current place before a route-preserving local step
   * (a unit's Session → Materials switch), so Back returns to it with its
   * working state. Study Desk panes only; the persisted history is untouched.
   */
  recordLocalStep(leaf: RouterLeaf): void {
    if (!this.usesPaneDesign || !this.isActive() || !this.leafAttached(leaf)) return;
    const entry = this.paneEntry(leaf);
    if (!entry) return;
    const history = this.paneHistories.get(leaf) ?? { back: [], forward: [] };
    history.back = [...history.back, entry].slice(-50);
    history.forward = [];
    this.paneHistories.set(leaf, history);
  }

  async movePaneHistory(leaf: RouterLeaf, direction: 'back' | 'forward'): Promise<void> {
    return this.enqueueNavigation(() => this.movePaneHistoryNow(leaf, direction));
  }

  private async movePaneHistoryNow(leaf: RouterLeaf, direction: 'back' | 'forward'): Promise<void> {
    if (!this.isActive() || !this.leafAttached(leaf)) return;
    const history = this.paneHistories.get(leaf);
    const current = this.paneEntry(leaf);
    if (!history || !current) return;
    const entry = history[direction].at(-1);
    if (!entry) return;
    // Tentative move: the destination renders its Back/Forward controls
    // from this state, so it must be visible before the host move — and it
    // is restored untouched when the host move does not happen.
    const snapshot = { back: [...history.back], forward: [...history.forward] };
    history[direction].pop();
    history[direction === 'back' ? 'forward' : 'back'].push(current);
    let hostMoved = false;
    try {
      await this.navigateNow(entry.route, {
        preferredLeaf: leaf, pushHistory: false,
        restoreScrollTop: entry.scrollTop, restoreSelectedElementId: entry.selectedElementId,
        ...(entry.local !== undefined ? { restoreLocal: entry.local } : {}),
      }, () => { hostMoved = true; });
    } finally {
      if (!hostMoved) {
        history.back = snapshot.back;
        history.forward = snapshot.forward;
      }
    }
  }

  async openNavigator(): Promise<RouterLeaf | undefined> {
    if (!this.isActive()) return;
    const workspace = this.plugin.app.workspace;
    const leaf = workspace.getLeavesOfType(VIEW_NAV)[0]
      ?? workspace.getLeftLeaf?.(false)
      ?? workspace.getLeaf(true);
    await leaf.setViewState({ type: VIEW_NAV, active: true, state: {} });
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf?.(leaf, { focus: true });
    return leaf;
  }

  async persist() {
    // Persist a snapshot, never the live state: the settings writer reads
    // its object when the queued write runs, and a tentative navigation
    // must not leak into an unrelated save through this shared reference.
    this.plugin.settings.navigation = JSON.parse(JSON.stringify(this.navigation)) as NavigationStateV1;
    delete this.plugin.settings.lastView;
    await this.plugin.persistSettings();
  }

  private isActive(): boolean { return this.plugin.isLifecycleActive?.() !== false; }

  /** Whether the host still holds this leaf; hosts that cannot say assume yes. */
  private leafAttached(leaf: RouterLeaf): boolean {
    const workspace = this.plugin.app.workspace;
    if (typeof workspace.iterateAllLeaves !== 'function') return true;
    let found = false;
    workspace.iterateAllLeaves((candidate) => { if (candidate === leaf) found = true; });
    return found;
  }

  openOverlay(overlay: Exclude<OverlayStateV1, null>) {
    this.overlay = { ...overlay };
    return this.overlay;
  }
  updateOverlay(patch: Partial<Record<string, unknown>>) {
    if (!this.overlay) return null;
    this.overlay = { ...this.overlay, ...patch };
    return this.overlay;
  }
  clearOverlay() { this.overlay = null; }

  /** Replace restorable route state without opening a leaf or adding history. */
  async remember(
    route: ApplicationRouteV1,
    source?: RouterLeaf,
    updatePane?: () => void | Promise<void>,
  ): Promise<ApplicationRouteV1> {
    route = this.normalizeRoute(normalizeFolderRoute(route));
    const view = source?.view;
    const revision = source ? this.paneRevisions.get(source) : undefined;
    return this.enqueueNavigation(async () => {
      if (!this.isActive()) return route;
      // A refinement belongs to the place that rendered the control. Keep
      // the module's native state update in this lane with the settings write.
      if (source && (!this.leafAttached(source) || source.view !== view
        || this.paneRevisions.get(source) !== revision)) return route;
      if (updatePane) await updatePane();
      if (!this.isActive() || (source && !this.leafAttached(source))) return route;
      this.navigation.current = route;
      await this.persist();
      return route;
    });
  }

  async navigate(route: ApplicationRouteV1, options: NavigationOptions = {}) {
    const attended = this.usesPaneDesign && !options.preferredLeaf ? this.studyDeskPane() : null;
    return this.enqueueNavigation(() => this.navigateNow(route, options, undefined, attended));
  }

  private async navigateNow(
    route: ApplicationRouteV1,
    options: NavigationOptions = {},
    onHostMoved?: () => void,
    attended: RouterLeaf | null = null,
  ) {
    if (!this.isActive()) return;
    route = this.normalizeRoute(normalizeFolderRoute(route));
    const descriptor = this.descriptor(route);
    const remember = options.remember !== false;
    const prior = this.navigation.current;
    const studyDesk = this.usesPaneDesign;
    const workspace = this.plugin.app.workspace;
    const preferred = options.preferredLeaf;
    const origin = preferred ?? attended;
    if (origin && !this.leafAttached(origin)) return;

    let pane = origin ?? (studyDesk ? this.studyDeskPane() : null);
    if (!studyDesk) {
      const leaves = workspace.getLeavesOfType(descriptor.type);
      pane = preferred && leaves.includes(preferred) ? preferred : leaves[0] ?? null;
    } else if (!preferred) {
      if (route.name === 'home' && this.plugin.settings.pinHome) {
        const homes = workspace.getLeavesOfType(VIEW_HOME);
        pane = homes.find((leaf) => leaf.pinned) ?? homes[0] ?? null;
      } else if (pane?.pinned && this.paneEntry(pane)?.route.name === 'home') {
        pane = this.plugin.settings.reuseReadingTab !== false
          ? this.reusableReadingPane()
          : null;
      }
    }
    const leaf = pane ?? workspace.getLeaf(true);
    const previous = this.paneEntry(leaf);
    const pushHistory = typeof options.pushHistory === 'function'
      ? options.pushHistory((studyDesk ? previous?.route : null) ?? prior, { paneDesign: studyDesk })
      : options.pushHistory !== false;
    const priorOverlay = this.overlay;
    if (!options.preserveOverlay) this.clearOverlay();

    // Make history available to destination rendering before setViewState.
    // Roll it back on refusal and persist it only after the host has moved.
    const existingPaneHistory = studyDesk ? this.paneHistories.get(leaf) : undefined;
    const priorPaneHistory = existingPaneHistory
      ? { back: [...existingPaneHistory.back], forward: [...existingPaneHistory.forward] }
      : undefined;
    const priorGlobalHistory = this.navigation.history;
    if (studyDesk && remember && pushHistory && previous && !this.sameRoute(previous.route, route)) {
      const history = existingPaneHistory ?? { back: [], forward: [] };
      history.back = [...history.back, previous].slice(-50);
      history.forward = [];
      this.paneHistories.set(leaf, history);
    }
    if (!studyDesk && remember && pushHistory && !this.sameRoute(prior, route)) {
      const activeView = workspace.active?.view;
      const currentScroll = Number(options.scrollTop ?? activeView?.contentEl?.scrollTop ?? 0);
      const selectedElementId = options.selectedElementId || activeView?.selectedElementId || undefined;
      this.navigation.history = [...this.navigation.history, { route: prior, scrollTop: currentScroll, selectedElementId }].slice(-50);
    }
    if (remember) this.navigation.current = route;

    let hostFailure: { error: unknown } | null = null;
    let adopted = false;
    try {
      this.plugin.setActiveNav(descriptor.nav, route);
      options.preparePane?.(leaf);
      try {
        await leaf.setViewState({ type: descriptor.type, active: true, state: descriptor.state });
      } catch (error) {
        const actual = this.paneEntry(leaf);
        const hostState = leaf.getViewState?.();
        const expected = this.fromLegacy(descriptor);
        if (!actual || hostState?.type !== descriptor.type
          || !this.sameRoute(this.fromLegacy(hostState), expected)
          || actual.route.name !== expected.name
          || (previous && this.sameRoute(previous.route, actual.route))) throw error;
        if (remember) this.navigation.current = actual.route;
        hostFailure = { error };
      }
      adopted = true;
    } catch (error) {
      hostFailure = { error };
    }
    const stillOwned = this.isActive() && this.leafAttached(leaf);
    if (!stillOwned || !adopted) {
      this.overlay = priorOverlay;
      if (studyDesk) {
        if (priorPaneHistory && existingPaneHistory) {
          // An outer history move holds the same history object.
          existingPaneHistory.back = priorPaneHistory.back;
          existingPaneHistory.forward = priorPaneHistory.forward;
        } else this.paneHistories.delete(leaf);
      }
      this.navigation.history = priorGlobalHistory;
      this.navigation.current = prior;
      if (!pane && this.leafAttached(leaf)) leaf.detach?.();
      if (this.isActive()) {
        this.plugin.setActiveNav(this.descriptor(prior).nav, prior);
      }
      if (hostFailure && stillOwned) throw hostFailure.error;
      return;
    }

    // The host has adopted the destination, so later presentation failures
    // leave its route and history committed.
    if (!previous || !this.sameRoute(previous.route, route)) {
      this.paneRevisions.set(leaf, (this.paneRevisions.get(leaf) ?? 0) + 1);
    }
    onHostMoved?.();
    try {
      if (studyDesk) this.noteAttention(leaf);
      if (hostFailure) throw hostFailure.error;
      // Working state first: restoring it redraws, and the scroll position
      // below belongs to that redrawn content.
      if (options.restoreLocal !== undefined) leaf.view?.restoreLocalState?.(options.restoreLocal);
      if (Number.isFinite(options.restoreScrollTop) && leaf.view?.contentEl) {
        leaf.view.contentEl.scrollTop = Number(options.restoreScrollTop);
      }
      if (options.restoreSelectedElementId && leaf.view) {
        leaf.view.selectedElementId = options.restoreSelectedElementId;
      }
      if (descriptor.pin && this.plugin.settings.pinHome && !(studyDesk && preferred)) leaf.setPinned?.(true);
      await workspace.revealLeaf(leaf);
      if (!this.isActive() || !this.leafAttached(leaf)) return;
      workspace.setActiveLeaf?.(leaf, { focus: true });
    } catch (error) {
      if (remember && this.leafAttached(leaf) && this.isActive()) {
        try {
          await this.persist();
        } catch (saveError) {
          throw new AggregateError([error, saveError], 'Navigation moved, then both presentation and persistence failed.');
        }
      }
      throw error;
    }
    if (remember) await this.persist();
    return leaf;
  }

  /** The route a LearningOS leaf shows, or null for any other leaf. */
  private leafRoute(leaf: RouterLeaf): string | null {
    const state = this.viewStateOf(leaf);
    if (typeof state?.type !== 'string' || !state.type.startsWith('learningos-') || state.type === VIEW_NAV) {
      return null;
    }
    return JSON.stringify(this.normalizeRoute(normalizeFolderRoute(this.fromLegacy(state))));
  }

  /** A leaf already showing `route`, so a restore can bring it forward. */
  private leafShowing(route: ApplicationRouteV1): RouterLeaf | null {
    const wanted = JSON.stringify(this.normalizeRoute(normalizeFolderRoute(route)));
    const type = this.descriptor(route).type;
    return this.plugin.app.workspace.getLeavesOfType(type)
      .find((leaf) => this.leafRoute(leaf) === wanted) ?? null;
  }

  async restore() {
    return this.enqueueNavigation(async () => {
      if (!this.isActive()) return;
      this.clearOverlay();
      const route = this.navigation.current || { name: 'home' };
      if (route.name !== 'home' && this.plugin.settings.pinHome) {
        const home = await this.navigateNow({ name: 'home' }, { remember: false, pushHistory: false });
        if (!home) return;
        home.setPinned?.(true);
      }
      // Obsidian restores every tab before this runs. Bring the one that already
      // shows the route forward instead of opening the same route again.
      const shown = route.name === 'home' ? null : this.leafShowing(route);
      return this.navigateNow(route, {
        remember: true,
        pushHistory: false,
        ...(shown ? { preferredLeaf: shown } : {}),
      });
    });
  }

  async back() {
    const pane = this.usesPaneDesign ? this.studyDeskPane() : null;
    return this.enqueueNavigation(() => this.backNow(pane));
  }

  private async backNow(pane: RouterLeaf | null) {
    if (!this.isActive() || (pane && !this.leafAttached(pane))) return;
    if (pane) {
      if (this.paneHistoryAvailable(pane, 'back')) return this.movePaneHistoryNow(pane, 'back');
      return this.navigateNow({ name: 'home' }, { pushHistory: false }, undefined, pane);
    }
    const entry = this.navigation.history.at(-1);
    if (!entry) return this.navigateNow({ name: 'home' }, { pushHistory: false });
    const priorHistory = this.navigation.history;
    const route = normalizeFolderRoute(entry.route);
    this.navigation.history = this.navigation.history.slice(0, -1);
    let hostMoved = false;
    try {
      return await this.navigateNow(route, {
        pushHistory: false, restoreScrollTop: entry.scrollTop || 0,
        restoreSelectedElementId: entry.selectedElementId,
      }, () => { hostMoved = true; });
    } finally {
      if (!hostMoved) {
        this.navigation.history = priorHistory;
      }
    }
  }

  snapshot() { return JSON.parse(JSON.stringify({ ...this.navigation, overlay: this.overlay })); }
}
