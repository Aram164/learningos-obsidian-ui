export { MANIFEST_CONTRACT_VERSION as CONTRACT_VERSION } from './contracts/manifest';
export const VIEW_HOME = 'learningos-home';
export const VIEW_NAV = 'learningos-nav';
export const VIEW_PROGRAM = 'learningos-program';
export const VIEW_MODULE = 'learningos-module';
export const VIEW_PROJECT = 'learningos-project';
export const VIEW_UNIT = 'learningos-unit';
export const VIEW_LIBRARY = 'learningos-library';
export const VIEW_ATLAS = 'learningos-atlas';
export const VIEW_ABILITIES = 'learningos-abilities';
export const VIEW_SHELVING = 'learningos-shelving';
export const VIEW_BOUNDARY = 'learningos-boundary';
export const VIEW_REVIEW = 'learningos-review';
export const VIEW_GARDEN = 'learningos-garden';
export const VIEW_DIAGNOSTICS = 'learningos-diagnostics';

/**
 * The six permanent destinations. Areas became sub-areas of Learn and the
 * decision queues became Review, so the sidebar stops presenting the whole
 * system before the learner has done anything. Everything else lives in More.
 */
/* `as const` so the first area is a known-present literal: several call sites
 * fall back to LEARN_AREAS[0][0] as the default area. */
export const LEARN_AREAS = [
  ['program-bachelors', 'Bachelor’s'],
  ['program-skills', 'Skills'],
  ['program-job', 'Job'],
] as const;
export const LEGACY_VIEW_TYPES = [
  'learningos-dashboard', 'learningos-explorer', 'learningos-learning-path',
  'learningos-shelve-review', 'learningos-job-boundary', 'learningos-project',
];

export const DEFAULT_SETTINGS = {
  openHomeOnStartup: true,
  pinHome: true,
  /**
   * When navigating away from a pinned Home tab, reuse an existing unpinned
   * LearningOS reading tab rather than spawning a new tab on every click
   * (UX walkthrough X-01). Can be turned off in Settings when a learner
   * prefers each Home click to open a fresh tab.
   */
  reuseReadingTab: true,
  collapseSidebars: true,
  /**
   * Collapse the left sidebar (the navigator) when the window becomes narrower
   * than `NARROW_WINDOW_PX`, so a half-screen window keeps its width for the
   * work (UI audit PRA-12). Only the change to narrow collapses it; reopening
   * the sidebar by hand is respected until the window widens and narrows again.
   */
  collapseNavigatorWhenNarrow: true,
  /**
   * A name for this vault, shown in the status bar and Diagnostics (UI audit
   * SET-01). Blank: a vault inside a temporary folder is labelled "Test vault"
   * automatically, and any other vault shows no label.
   */
  vaultLabel: '',
  showAiRecommendation: true,
  navMoreOpen: false,
  /** The modules in work, listed under Modules in the sidebar. */
  navModulesOpen: true,
  learnArea: 'program-bachelors',
  /**
   * Concepts the Atlas has been focused on, most recent first. The screen
   * opens on search and these (ADR-016 decision 7), so a learner arrives at
   * something they were already working on rather than at a blank canvas.
   */
  atlasRecentConcepts: [] as string[],
  /**
   * Optional Advanced Canvas portal view over the same editable Atlas
   * boards (ADR-024). Off by default; the ordinary board, list and
   * authoring work without the plugin.
   */
  atlasAdvancedCanvas: false,
  /**
   * Which interface design is on screen (`app/interface-design.ts`). Study Desk
   * is the only design, so this is always `'study-desk'` at runtime: an unknown
   * or retired value (a saved `'focus'` or `'classic'`) falls back to it. The
   * colour scheme needs no setting — the default is the only one, and dark
   * colours follow Obsidian's own light/dark mode.
   */
  uiDesign: 'study-desk',
  pythonPath: '',
  preferredAiProvider: 'manual-bundle',
  /**
   * One unresolved Gateway V2 write, or null. Deliberately `unknown`: a value
   * that fails validation must reach Diagnostics exactly as it was written
   * rather than be narrowed — or worse, normalised away — on the way in.
   */
  gatewayRecovery: null as unknown,
  /** Non-executable archive of reviewed stale intents retired from `gatewayRecovery`. */
  gatewayRecoveryArchive: [] as unknown[],
};

/** Protocols an interface layer may hand to a viewer. Everything else — and
 *  above all `javascript:`, `data:` and `file:` — is refused before it can
 *  reach Electron. */
/** Below this window width (CSS px) the navigator is collapsed, if enabled. */
export const NARROW_WINDOW_PX = 1100;

export const SAFE_URL_PROTOCOLS = ['https:', 'http:'];

export const ICONS = {
  program: 'graduation-cap', module: 'book-open', project: 'briefcase-business', unit: 'layers-3',
  'study-map': 'route', stage: 'list-checks', note: 'file-text',
  concept: 'network', source: 'library', workspace: 'briefcase-business',
  boundary: 'shield', skills: 'wrench', projects: 'flask-conical',
  collection: 'library-big', 'topic-pack': 'notebook-tabs', atlas: 'map',
};
