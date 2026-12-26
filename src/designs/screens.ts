/**
 * The screens an interface design may replace.
 *
 * Every member is optional. A design supplies only what it redraws; anything it
 * leaves out, and any screen that returns `false`, falls through to the existing
 * feature renderer, which the design then restyles from its own stylesheet. That
 * is what keeps every capability reachable while a design is only part-built.
 *
 * A screen receives the view it draws into, so it reaches the same store,
 * navigator and gateway as the classic renderer. It adds no write path.
 */
import type { AbilityRouteState } from '../features/abilities/ports';
import type { AtlasHost } from '../features/atlas/ports';
import type { HomeElsewhereHost } from '../features/home/ports';
import type {
  LibraryCollectionsHost,
  LibraryDetailHost,
  LibraryFiltersHost,
  LibraryHomeHost,
} from '../features/library/ports';
import type { ModuleDetailHost, ModuleNavigationHost } from '../features/module/ports';
import type { UnitShellHost, UnitStageHost } from '../features/unit/ports';
import type { ProjectionRecord } from '../contracts/manifest';
import type { AppNavigator } from '../app/navigator';
import type { AppSurface } from '../app/surface';
import type { WorkspaceLeaf } from 'obsidian';

export interface DesignView {
  readonly contentEl: HTMLElement;
  readonly leaf: WorkspaceLeaf;
  /** #25: remember this place in the pane history before a local step. */
  readonly recordStep?: () => void;
}

export type NavScreenPlugin = Pick<
  AppSurface,
  'abilityHorizon' | 'generate' | 'listAbilityDrafts' | 'scheduleDraftSave' | 'store' | 'settings'
> & {
  readonly activeNav: string;
  /** The module the place on screen belongs to, or null outside a module. */
  readonly activeModule: string | null;
  readonly nav: Pick<
    AppNavigator,
    | 'openAtlas' | 'openAtlasSearch' | 'openBoundary' | 'openCapture' | 'openDiagnostics' | 'openGarden' | 'openGlobalSearch'
    | 'openHome' | 'openLearn' | 'openLibrary' | 'openLibraryHome' | 'openModule' | 'openModules' | 'openReview' | 'openUnit'
  >;
};

export interface NavScreenHost extends DesignView {
  readonly plugin: NavScreenPlugin;
}

export type HomeScreenHost = DesignView & HomeElsewhereHost;

export interface LearnScreenHost extends DesignView {
  readonly plugin: Pick<AppSurface, 'store' | 'router'> & {
    readonly nav: Pick<AppNavigator, 'openLearn' | 'openModule' | 'openModules' | 'openUnit' | 'openReview'>;
  };
  readonly programId: string | null;
}

export type ModuleListScreenHost = DesignView & ModuleNavigationHost;
export type ModuleDetailScreenHost = DesignView & ModuleDetailHost;
export type UnitScreenHost = DesignView & UnitShellHost & UnitStageHost;
export type AtlasScreenHost = DesignView & AtlasHost;
export type LibraryScreenHost = DesignView
  & LibraryCollectionsHost
  & LibraryDetailHost
  & LibraryFiltersHost
  & LibraryHomeHost
  & {
    /** The folder browser. A design draws the page around it and says where it goes. */
    renderFinder(root: HTMLElement): unknown;
  };

export interface GardenScreenHost extends DesignView {
  readonly plugin: Pick<AppSurface, 'generate' | 'openVaultPath' | 'router' | 'store'> & {
    readonly nav: Pick<AppNavigator, 'openCapture' | 'openReview'>;
  };
  readonly filter: 'all' | 'seed' | 'review-due' | 'harvest-candidate';
  setFilter(next: 'all' | 'seed' | 'review-due' | 'harvest-candidate'): void;
  renderComposer(root: HTMLElement): void;
  card(parent: HTMLElement, target: ProjectionRecord): HTMLElement;
}

/**
 * Capture (#22): the design draws the page, its head and its Back/Forward;
 * the view keeps the forms, their draft and their write path.
 */
export interface CaptureScreenHost extends DesignView {
  readonly plugin: Pick<AppSurface, 'router' | 'store'>;
  renderCaptureForms(root: HTMLElement): void;
}

/** Review keeps its list, its open item and its one write; a design draws the page around them. */
export interface ReviewScreenHost extends DesignView {
  readonly plugin: Pick<AppSurface, 'router' | 'store'>;
  renderSummary(root: HTMLElement): void;
  renderQueue(root: HTMLElement): void;
}

export type DiagnosticsTab = 'health' | 'operations' | 'legacy';

/** Diagnostics keeps every reading and repair; a design draws the page and its tabs. */
export interface DiagnosticsScreenHost extends DesignView {
  readonly plugin: Pick<AppSurface, 'router' | 'store'>;
  readonly screen: DiagnosticsTab;
  selectScreen(screen: DiagnosticsTab): void;
  renderScreen(root: HTMLElement): void;
}

/** The ability map keeps its drawing, camera and detail; a design draws the page around them. */
export interface AbilitiesScreenHost extends DesignView {
  readonly plugin: Pick<AppSurface, 'abilityHorizon' | 'router' | 'store'> & {
    readonly nav: Pick<AppNavigator, 'openAbilities' | 'openAtlas'>;
  };
  readonly state: AbilityRouteState;
  go(target: Partial<AbilityRouteState>): void;
  renderStamp(root: HTMLElement): void;
  renderMap(root: HTMLElement): void;
}

/** `false` means "draw the classic screen for this state"; anything else means handled. */
type Screen<Host> = (host: Host) => boolean | void;

export interface DesignScreens {
  readonly nav?: Screen<NavScreenHost>;
  readonly home?: Screen<HomeScreenHost>;
  readonly learn?: Screen<LearnScreenHost>;
  readonly moduleList?: Screen<ModuleListScreenHost>;
  readonly moduleDetail?: Screen<ModuleDetailScreenHost>;
  readonly unit?: Screen<UnitScreenHost>;
  readonly library?: Screen<LibraryScreenHost>;
  readonly garden?: Screen<GardenScreenHost>;
  readonly capture?: Screen<CaptureScreenHost>;
  readonly atlas?: Screen<AtlasScreenHost>;
  readonly abilities?: Screen<AbilitiesScreenHost>;
  readonly review?: Screen<ReviewScreenHost>;
  readonly diagnostics?: Screen<DiagnosticsScreenHost>;
}
