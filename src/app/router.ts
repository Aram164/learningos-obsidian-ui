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
  pushHistory?: boolean;
  scrollTop?: number;
  selectedElementId?: string | undefined;
  restoreScrollTop?: number;
  restoreSelectedElementId?: string | undefined;
}

/**
 * The only parts of a leaf's view the router reads or restores.
 * `selectedElementId` is an application-owned property on Learning OS views,
 * not part of the host API — the router treats it as optional for that reason.
 */
interface RouterViewSurface {
  contentEl?: {
    scrollTop: number;
  };
  selectedElementId?: string | null;
  getState?(): unknown;
}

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
  setActiveNav(nav: string): void;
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
  private readonly paneHistories = new WeakMap<RouterLeaf, { back: NavigationEntryV1[]; forward: NavigationEntryV1[] }>();
  private studyDeskAttention: RouterLeaf | null = null;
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
              .sort(([a], [b]) => a.localeCompare(b))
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

  private paneEntry(leaf: RouterLeaf | null | undefined): NavigationEntryV1 | null {
    const state = leaf?.getViewState?.();
    if (typeof state?.type !== 'string' || !state.type.startsWith('learningos-') || state.type === VIEW_NAV) return null;
    return {
      route: this.fromLegacy({ ...state, state: leaf?.view?.getState?.() ?? state.state }),
      scrollTop: leaf?.view?.contentEl?.scrollTop ?? 0,
      ...(leaf?.view?.selectedElementId ? { selectedElementId: leaf.view.selectedElementId } : {}),
    };
  }

  /** Sidebar focus leaves the last reading pane available to the sidebar buttons. */
  noteAttention(leaf: RouterLeaf | null | undefined): void {
    if (leaf && this.paneEntry(leaf)) this.studyDeskAttention = leaf;
  }

  private studyDeskPane(): RouterLeaf | null {
    const workspace = this.plugin.app.workspace;
    const active = (workspace.activeLeaf ?? workspace.active) as RouterLeaf | null | undefined;
    if (active && this.paneEntry(active)) return active;
    const last = this.studyDeskAttention;
    const type = last?.getViewState?.().type;
    return last && typeof type === 'string'
      && workspace.getLeavesOfType(type).includes(last) ? last : null;
  }

  attendedRoute(leaf?: RouterLeaf): ApplicationRouteV1 | null {
    return this.paneEntry(leaf ?? this.studyDeskPane())?.route ?? null;
  }

  currentRoute(leaf?: RouterLeaf): ApplicationRouteV1 {
    return (this.usesPaneDesign ? this.attendedRoute(leaf) : null) ?? this.navigation.current;
  }

  paneHistoryAvailable(leaf: RouterLeaf, direction: 'back' | 'forward'): boolean {
    return Boolean(this.paneHistories.get(leaf)?.[direction].length);
  }

  async movePaneHistory(leaf: RouterLeaf, direction: 'back' | 'forward'): Promise<void> {
    return this.enqueueNavigation(() => this.movePaneHistoryNow(leaf, direction));
  }

  private async movePaneHistoryNow(leaf: RouterLeaf, direction: 'back' | 'forward'): Promise<void> {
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
      }, () => { hostMoved = true; });
    } catch (error) {
      if (!hostMoved) {
        history.back = snapshot.back;
        history.forward = snapshot.forward;
      }
      throw error;
    }
  }

  async openLeaf(
    type: string,
    state: Record<string, unknown> = {},
    side: 'main' | 'left' = 'main',
    preferredLeaf?: RouterLeaf,
  ): Promise<RouterLeaf> {
    const leaves = this.plugin.app.workspace.getLeavesOfType(type);
    let leaf = preferredLeaf && leaves.includes(preferredLeaf) ? preferredLeaf : leaves[0];
    if (!leaf) {
      leaf = side === 'left'
        ? this.plugin.app.workspace.getLeftLeaf?.(false) ?? this.plugin.app.workspace.getLeaf(true)
        : this.plugin.app.workspace.getLeaf(true);
    }
    await leaf.setViewState({ type, active: true, state });
    await this.plugin.app.workspace.revealLeaf(leaf);
    this.plugin.app.workspace.setActiveLeaf?.(leaf, { focus: true });
    return leaf;
  }

  async openNavigator() { return this.openLeaf(VIEW_NAV, {}, 'left'); }

  async persist() {
    this.plugin.settings.navigation = this.navigation;
    delete this.plugin.settings.lastView;
    await this.plugin.persistSettings();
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
  async remember(route: ApplicationRouteV1): Promise<ApplicationRouteV1> {
    route = this.normalizeRoute(normalizeFolderRoute(route));
    this.navigation.current = route;
    await this.persist();
    return route;
  }

  async navigate(route: ApplicationRouteV1, options: NavigationOptions = {}) {
    return this.enqueueNavigation(() => this.navigateNow(route, options));
  }

  private async navigateNow(
    route: ApplicationRouteV1,
    options: NavigationOptions = {},
    onHostMoved?: () => void,
  ) {
    route = this.normalizeRoute(normalizeFolderRoute(route));
    if (!options.preserveOverlay) this.clearOverlay();
    const descriptor = this.descriptor(route);
    const remember = options.remember !== false;
    const pushHistory = options.pushHistory !== false;
    const prior = this.navigation.current;
    const studyDesk = this.usesPaneDesign;
    const workspace = this.plugin.app.workspace;
    let pane = options.preferredLeaf ?? (studyDesk ? this.studyDeskPane() : null);
    const panePrior = studyDesk ? this.paneEntry(pane) : null;
    const pinHome = route.name === 'home' && this.plugin.settings.pinHome && !options.preferredLeaf;
    if (studyDesk && !options.preferredLeaf) {
      if (pinHome) {
        const homes = workspace.getLeavesOfType(VIEW_HOME);
        pane = homes.find((leaf) => leaf.pinned) ?? homes[0] ?? workspace.getLeaf(true);
      } else if (!pane || (panePrior?.route.name === 'home' && pane.pinned)) {
        pane = workspace.getLeaf(true);
      }
    }
    // Tentative commit: history and the remembered route become visible
    // before the host move, because the destination renders its history
    // controls from them. They are rolled back if the host move does not
    // happen, and persisted only once it has.
    const existingPaneHistory = studyDesk && pane ? this.paneHistories.get(pane) : undefined;
    const priorPaneHistory = existingPaneHistory
      ? { back: [...existingPaneHistory.back], forward: [...existingPaneHistory.forward] }
      : undefined;
    const priorGlobalHistory = this.navigation.history;
    if (studyDesk && pane && remember && pushHistory) {
      const previous = this.paneEntry(pane);
      if (previous && !this.sameRoute(previous.route, route)) {
        const history = this.paneHistories.get(pane) ?? { back: [], forward: [] };
        history.back = [...history.back, previous].slice(-50);
        history.forward = [];
        this.paneHistories.set(pane, history);
      }
    }
    if (!studyDesk && remember && pushHistory && prior && !this.sameRoute(prior, route)) {
      const activeView = this.plugin.app.workspace.active?.view;
      const currentScroll = Number(options.scrollTop ?? activeView?.contentEl?.scrollTop ?? 0);
      const selectedElementId = options.selectedElementId || activeView?.selectedElementId || undefined;
      this.navigation.history = [...this.navigation.history, { route: prior, scrollTop: currentScroll, selectedElementId }].slice(-50);
    }
    if (remember) this.navigation.current = route;
    this.plugin.setActiveNav(descriptor.nav);
    if (pane) options.preparePane?.(pane);
    let leaf: RouterLeaf;
    try {
      leaf = studyDesk && pane
        ? await this.showPane(pane, descriptor)
        : await this.openLeaf(descriptor.type, descriptor.state, 'main', options.preferredLeaf);
    } catch (error) {
      if (studyDesk && pane) {
        // Restore in place: an outer history move holds this same object.
        if (priorPaneHistory && existingPaneHistory) {
          existingPaneHistory.back = priorPaneHistory.back;
          existingPaneHistory.forward = priorPaneHistory.forward;
          this.paneHistories.set(pane, existingPaneHistory);
        } else if (priorPaneHistory) this.paneHistories.set(pane, priorPaneHistory);
        else this.paneHistories.delete(pane);
      }
      this.navigation.history = priorGlobalHistory;
      if (remember) {
        this.navigation.current = prior;
        this.plugin.setActiveNav(this.descriptor(prior).nav);
      }
      throw error;
    }
    onHostMoved?.();
    if (Number.isFinite(options.restoreScrollTop) && leaf?.view?.contentEl) {
      leaf.view.contentEl.scrollTop = Number(options.restoreScrollTop);
    }
    if (options.restoreSelectedElementId && leaf?.view) {
      leaf.view.selectedElementId = options.restoreSelectedElementId;
    }
    if (descriptor.pin && this.plugin.settings.pinHome && !(studyDesk && options.preferredLeaf)) leaf.setPinned?.(true);
    // Persistence failing from here cannot un-move the visible view, so the
    // tentative route stands as the remembered route and the error surfaces.
    if (remember) await this.persist();
    return leaf;
  }

  private async showPane(leaf: RouterLeaf, descriptor: RouteDescriptor): Promise<RouterLeaf> {
    await leaf.setViewState({ type: descriptor.type, active: true, state: descriptor.state });
    await this.plugin.app.workspace.revealLeaf(leaf);
    this.plugin.app.workspace.setActiveLeaf?.(leaf, { focus: true });
    this.noteAttention(leaf);
    return leaf;
  }

  /** The route a LearningOS leaf shows, or null for any other leaf. */
  private leafRoute(leaf: RouterLeaf): string | null {
    const state = leaf.getViewState?.();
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
      this.clearOverlay();
      const route = this.navigation.current || { name: 'home' };
      if (route.name !== 'home' && this.plugin.settings.pinHome) {
        const home = await this.navigateNow({ name: 'home' }, { remember: false, pushHistory: false });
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
    return this.enqueueNavigation(() => this.backNow());
  }

  private async backNow() {
    const pane = this.usesPaneDesign ? this.studyDeskPane() : null;
    if (pane) {
      if (this.paneHistoryAvailable(pane, 'back')) return this.movePaneHistoryNow(pane, 'back');
      return this.navigateNow({ name: 'home' }, { pushHistory: false });
    }
    const entry = this.navigation.history.at(-1);
    if (!entry) return this.navigateNow({ name: 'home' }, { pushHistory: false });
    const priorHistory = this.navigation.history;
    const priorCurrent = this.navigation.current;
    const route = normalizeFolderRoute(entry.route);
    this.navigation.history = this.navigation.history.slice(0, -1);
    this.navigation.current = route;
    let hostMoved = false;
    try {
      const leaf = await this.navigateNow(route, {
        remember: false, pushHistory: false, restoreScrollTop: entry.scrollTop || 0,
        restoreSelectedElementId: entry.selectedElementId,
      }, () => { hostMoved = true; });
      if (hostMoved) await this.persist();
      return leaf;
    } catch (error) {
      if (!hostMoved) {
        this.navigation.history = priorHistory;
        this.navigation.current = priorCurrent;
      }
      throw error;
    }
  }

  snapshot() { return JSON.parse(JSON.stringify({ ...this.navigation, overlay: this.overlay })); }
}
