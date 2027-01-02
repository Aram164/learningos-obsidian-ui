import type { Plugin, WorkspaceLeaf } from 'obsidian';
import {
  LEGACY_VIEW_TYPES,
  NARROW_WINDOW_PX,
  VIEW_ABILITIES,
  VIEW_ATLAS,
  VIEW_BOUNDARY,
  VIEW_DIAGNOSTICS,
  VIEW_GARDEN,
  VIEW_HOME,
  VIEW_LIBRARY,
  VIEW_MODULE,
  VIEW_NAV,
  VIEW_PROGRAM,
  VIEW_PROJECT,
  VIEW_REVIEW,
  VIEW_SHELVING,
  VIEW_UNIT,
} from '../constants';
import type { ApplicationRouteV1 } from '../contracts/route-v1';
import { moduleOfRoute } from './active-place';
import type { AppSurface } from './surface';
import { clearPalette } from './palette';
import { applyInterfaceDesign, clearInterfaceDesign } from './interface-design';
import { LearningOSSettingsTab } from '../settings';
import {
  EVIDENCE_PROTOCOL_ACTION,
  openEvidenceBinding,
  parseEvidenceParams,
} from '../features/atlas/evidence';
import { MATERIAL_PROTOCOL_ACTION } from '../features/materials/material-link-core';
import { openMaterialCitation } from '../features/materials/material-link';
import { createMaterialLinkPorts } from '../infrastructure/material-link-ports';
import { MaterialPagePeekModal } from '../features/materials/material-page-peek';
import { AbilitiesView } from '../views/abilities-view';
import { AtlasView } from '../views/atlas-view';
import { BoundaryView } from '../views/boundary-view';
import { GardenView } from '../views/garden-view';
import { HomeView } from '../views/home-view';
import { LibraryView } from '../views/library-view';
import { ModuleView } from '../views/module-view';
import { NavView } from '../views/nav-view';
import { ProgramView } from '../views/program-view';
import { DiagnosticsView, ReviewView } from '../views/review-view';
import { ShelvingView } from '../views/shelving-view';
import { UnitView } from '../views/unit-view';

export const APPLICATION_VIEW_TYPES = [
  VIEW_HOME,
  VIEW_NAV,
  VIEW_PROGRAM,
  VIEW_MODULE,
  VIEW_UNIT,
  VIEW_LIBRARY,
  VIEW_ATLAS,
  VIEW_ABILITIES,
  VIEW_SHELVING,
  VIEW_BOUNDARY,
  VIEW_REVIEW,
  VIEW_GARDEN,
  VIEW_DIAGNOSTICS,
] as const;

type ApplicationPlugin = Plugin & AppSurface & {
  readonly activeNav: string;
  readonly activeModule: string | null;
  setActiveNav(key: string, route?: ApplicationRouteV1): void;
  isLifecycleActive(): boolean;
  requestManifestRefresh(options?: { ifChanged?: boolean }): void;
};

export function detachLegacyViews(plugin: ApplicationPlugin): void {
  const legacyProjects = plugin.app.workspace.getLeavesOfType(VIEW_PROJECT)
    .map((leaf) => plugin.router.fromLegacy(leaf.getViewState()));
  for (const type of LEGACY_VIEW_TYPES) plugin.app.workspace.detachLeavesOfType(type);
  for (const route of legacyProjects) void plugin.router.navigate(route);
}

function isLearningOSNotePath(path: string | undefined | null): boolean {
  if (!path || !path.startsWith('knowledge/notes/') || !path.endsWith('.md')) return false;
  return !path.split('/').includes('..');
}

function syncNoteLeaf(leaf: WorkspaceLeaf | null | undefined, active = true): void {
  const host = leaf?.view?.contentEl;
  if (!host?.classList) return;
  const isNote = active && isLearningOSNotePath(leaf?.view?.file?.path);
  host.classList.toggle('los-note-leaf', isNote);
}

/** Register the Obsidian host surface; feature behavior remains in its module. */
export function registerApplication(plugin: ApplicationPlugin): void {
  if (!plugin.isLifecycleActive()) return;
  // Mark the host's rendered sections. A recycled leaf can show an unrelated
  // document next, so the stylesheet follows its current children only, and
  // skips embedded snippets so host notes keep their own look.
  plugin.registerMarkdownPostProcessor?.((element, context) => {
    if (!isLearningOSNotePath(context.sourcePath)) return;
    if (typeof element.closest === 'function' && element.closest('.markdown-embed, .internal-embed')) return;
    element.classList.add('los-note-section');
  });
  plugin.registerView(VIEW_HOME, (leaf: WorkspaceLeaf) => new HomeView(leaf, plugin));
  plugin.registerView(VIEW_NAV, (leaf: WorkspaceLeaf) => new NavView(leaf, plugin));
  plugin.registerView(VIEW_PROGRAM, (leaf: WorkspaceLeaf) => new ProgramView(leaf, plugin));
  plugin.registerView(VIEW_MODULE, (leaf: WorkspaceLeaf) => new ModuleView(leaf, plugin));
  plugin.registerView(VIEW_UNIT, (leaf: WorkspaceLeaf) => new UnitView(leaf, plugin));
  plugin.registerView(VIEW_LIBRARY, (leaf: WorkspaceLeaf) => new LibraryView(leaf, plugin));
  plugin.registerView(VIEW_ATLAS, (leaf: WorkspaceLeaf) => new AtlasView(leaf, plugin));
  plugin.registerView(VIEW_ABILITIES, (leaf: WorkspaceLeaf) => new AbilitiesView(leaf, plugin));
  plugin.registerView(VIEW_SHELVING, (leaf: WorkspaceLeaf) => new ShelvingView(leaf, plugin));
  plugin.registerView(VIEW_BOUNDARY, (leaf: WorkspaceLeaf) => new BoundaryView(leaf, plugin));
  plugin.registerView(VIEW_REVIEW, (leaf: WorkspaceLeaf) => new ReviewView(leaf, plugin));
  plugin.registerView(VIEW_GARDEN, (leaf: WorkspaceLeaf) => new GardenView(leaf, plugin));
  plugin.registerView(VIEW_DIAGNOSTICS, (leaf: WorkspaceLeaf) => new DiagnosticsView(leaf, plugin));

  detachLegacyViews(plugin);

  // Native tab attention is a display fact, not a navigation or persistence action.
  plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', (leaf) => {
    if (!plugin.isLifecycleActive()) return;
    syncNoteLeaf(leaf);
    plugin.router.noteAttention(leaf);
    const state = leaf?.getViewState();
    if (!state || state.type === VIEW_NAV
      || !APPLICATION_VIEW_TYPES.some((type) => type === state.type)) return;
    const route = plugin.router.fromLegacy(state);
    const nav = plugin.router.descriptor(route).nav;
    if (nav !== plugin.activeNav || moduleOfRoute(plugin.store, route) !== plugin.activeModule) {
      plugin.setActiveNav(nav, route);
    }
  }));
  const syncNoteLeaves = (): void => {
    if (!plugin.isLifecycleActive()) return;
    plugin.app.workspace.iterateAllLeaves((leaf) => syncNoteLeaf(leaf));
  };
  // Opening a different file in the same leaf need not change focus or layout.
  plugin.registerEvent(plugin.app.workspace.on('file-open', syncNoteLeaves));
  plugin.registerEvent(plugin.app.workspace.on('layout-change', syncNoteLeaves));

  for (const event of ['create', 'modify', 'delete'] as const) {
    plugin.registerEvent(plugin.app.vault.on(event, (file) => {
      if (file.path === 'generated/manifest.json') plugin.requestManifestRefresh();
    }));
  }
  plugin.registerEvent(plugin.app.vault.on('rename', (file, oldPath) => {
    if (file.path === 'generated/manifest.json' || oldPath === 'generated/manifest.json') {
      plugin.requestManifestRefresh();
    }
  }));
  if (typeof window !== 'undefined') {
    // Focus is a fallback for a missed file event, so it reloads only a
    // manifest that actually changed.
    plugin.registerDomEvent(window, 'focus', () => plugin.requestManifestRefresh({ ifChanged: true }));
  }

  // Evidence deep links carry only a relation identity and a binding
  // ordinal (P4 step 28). Extras, unknown relations and unsupported digests
  // refuse inside the evidence policy; no path ever arrives from outside.
  // API absent in an older host: no registration, and the citation stays
  // visible in the inspector with its Open evidence action (step 28 fallback).
  if (typeof plugin.registerObsidianProtocolHandler === 'function') {
    plugin.registerObsidianProtocolHandler(EVIDENCE_PROTOCOL_ACTION, (params) => {
    const parsed = parseEvidenceParams(params);
    if ('error' in parsed) {
      plugin.notify(parsed.error);
      return;
    }
      openEvidenceBinding({
        store: plugin.store,
        openMaterialReferencePath: (path, destination) => plugin.openMaterialReferencePath(path, destination),
        notify: (message) => plugin.notify(message),
      }, parsed.relationId, parsed.ordinal);
    });
    const materialLinkPorts = createMaterialLinkPorts({
      app: plugin.app,
      resources: plugin.resources,
      openMaterialPath: (path, destination) => plugin.openMaterialPath(path, destination),
      notify: (message) => plugin.notify(message),
      openPagePeek: (request) => {
        new MaterialPagePeekModal(plugin.app, request).open();
        return true;
      },
    });
    plugin.registerObsidianProtocolHandler(MATERIAL_PROTOCOL_ACTION, (params) => {
      void openMaterialCitation(materialLinkPorts, params);
    });
  }

  plugin.addSettingTab(new LearningOSSettingsTab(plugin.app, plugin));
  plugin.addRibbonIcon('route', 'Open LearningOS', () => plugin.nav.openHome());
  plugin.addCommand({ id: 'open-home', name: 'Open Home', callback: () => plugin.nav.openHome() });
  plugin.addCommand({ id: 'open-current-stage', name: 'Open current stage', callback: () => plugin.nav.openResume() });
  plugin.addCommand({ id: 'open-modules', name: 'Open Modules', callback: () => plugin.nav.openModules() });
  plugin.addCommand({ id: 'open-library', name: 'Open Library', callback: () => plugin.nav.openLibrary() });
  plugin.addCommand({ id: 'open-global-search', name: 'Search LearningOS', callback: () => plugin.nav.openGlobalSearch() });
  plugin.addCommand({ id: 'open-ability-map', name: 'Open Atlas (ability map)', callback: () => plugin.nav.openAbilities() });
  plugin.addCommand({ id: 'open-atlas', name: 'Open Atlas', callback: () => plugin.nav.openAtlas({ concept: null, lens: 'prerequisites' }) });
  plugin.addCommand({ id: 'open-garden', name: 'Open Garden', callback: () => plugin.nav.openGarden() });
  plugin.addCommand({ id: 'open-review', name: 'Open Review', callback: () => plugin.nav.openReview() });
  // The live-app verification driver (scripts/check-live-app.mjs) needs a
  // stable command id to open Diagnostics from outside the app — otherwise
  // it can only ever prove Home works. Read-only: it navigates, nothing more.
  plugin.addCommand({ id: 'open-diagnostics', name: 'Open Diagnostics', callback: () => plugin.nav.openDiagnostics() });
  plugin.addCommand({ id: 'rebuild-projection', name: 'Validate and rebuild projection', callback: () => plugin.generate() });
  plugin.addCommand({ id: 'end-learning-session', name: 'End learning session safely', callback: () => plugin.reviewSessionEnd() });

  applyInterfaceDesign([document.body], plugin.settings);

  plugin.app.workspace.onLayoutReady(async () => {
    if (!plugin.isLifecycleActive()) return;
    // Applied again once the layout exists. The call above runs during
    // registration, before any view is mounted; repeating it here costs one
    // attribute write and removes a whole class of "the setting is saved but
    // the screen never changed" that is otherwise invisible to a reader.
    applyInterfaceDesign([document.body], plugin.settings);
    syncNoteLeaves();
    await plugin.router.openNavigator();
    if (!plugin.isLifecycleActive()) return;
    plugin.app.workspace.leftSplit?.setSize?.(280);
    if (plugin.settings.collapseSidebars) plugin.app.workspace.rightSplit?.collapse();
    // UI audit PRA-12: at half-screen width the navigator took 43% of the
    // window. Collapse it on the change to narrow, never on every resize, so
    // a learner who reopens it keeps it open.
    let wasNarrow = false;
    const collapseWhenNarrow = (): void => {
      const width = (globalThis as { innerWidth?: unknown }).innerWidth;
      if (typeof width !== 'number' || !plugin.settings.collapseNavigatorWhenNarrow) return;
      const narrow = width < NARROW_WINDOW_PX;
      if (narrow && !wasNarrow) plugin.app.workspace.leftSplit?.collapse();
      wasNarrow = narrow;
    };
    collapseWhenNarrow();
    plugin.registerEvent(plugin.app.workspace.on('resize', collapseWhenNarrow));
    if (plugin.settings.openHomeOnStartup) await plugin.router.restore();
  });
}

export function detachApplication(plugin: ApplicationPlugin): void {
  clearPalette(document.body);
  clearInterfaceDesign(document.body);
  plugin.app.workspace.iterateAllLeaves((leaf) => syncNoteLeaf(leaf, false));
  for (const type of APPLICATION_VIEW_TYPES) plugin.app.workspace.detachLeavesOfType(type);
}
