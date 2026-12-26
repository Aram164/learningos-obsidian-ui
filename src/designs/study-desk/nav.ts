import { icon } from '../../components';
import { enableButtonGroupKeyboardNavigation } from '../../accessibility/button-group';
import { mountNavMore, primaryNavItems, renderNavItems } from '../../app/nav-shared';
import type { ProjectionRecord } from '../../contracts/manifest';
import { asString } from '../../projection/readers';
import type { NavScreenHost } from '../screens';
import { coverOf, moduleName, unitLabel } from './parts';
import { inProgressUnits } from './study-work';
import { setUnitMode } from './unit-mode';

/** The courses still in work: what the sidebar lists under Modules. */
function openCourses(view: NavScreenHost): ProjectionRecord[] {
  const { store } = view.plugin;
  return store.ready
    ? store.openAcademicModules().filter((module) => module.kind === 'academic' && module.is_actionable === true)
    : [];
}

/**
 * The one sidebar: the mark, search, the destinations with the open courses under
 * Modules, the Review count, and maintenance under More.
 *
 * Exactly one row is marked: the course the page belongs to while its row is on
 * show, otherwise the destination. The kit's SF Symbols are not redistributable,
 * so the glyphs are Obsidian's bundled Lucide set.
 */
export function renderDeskNav(view: NavScreenHost): void {
  const { plugin } = view;
  const root = view.contentEl;
  root.empty();
  root.addClass('los-root', 'los-app-nav', 'sd-nav');

  const courses = openCourses(view);
  const course = plugin.activeNav === 'modules' && plugin.settings.navModulesOpen
    ? courses.find((module) => module.id === plugin.activeModule) ?? null
    : null;

  const mark = (item: HTMLElement, active: boolean) => {
    item.toggleClass('is-active', active);
    item.setAttr('aria-current', active ? 'page' : 'false');
  };
  const row = (parent: HTMLElement, iconName: string, label: string, key: string, action: () => unknown, count = 0) => {
    const holder = key === 'modules' ? parent.createDiv({ cls: 'sd-nav-modules' }) : parent;
    const item = holder.createEl('button', { cls: 'sd-nav-item is-clickable', attr: { type: 'button' } });
    mark(item, plugin.activeNav === key && !(key === 'modules' && course));
    icon(item.createSpan({ cls: 'sd-nav-glyph' }), iconName);
    item.createSpan({ cls: 'sd-nav-label', text: label });
    if (count) {
      item.createSpan({ cls: 'sd-nav-count', text: String(count) });
      item.setAttr('aria-label', `${label}, ${count} waiting`);
    }
    item.addEventListener('click', () => action());
    if (key === 'modules' && courses.length) renderCourses(holder, item);
  };

  /** As in a macOS sidebar: the small arrow, or Left and Right on the row, folds the list. */
  const renderCourses = (holder: HTMLElement, item: HTMLElement) => {
    const open = plugin.settings.navModulesOpen;
    holder.toggleClass('is-open', open);
    item.setAttr('aria-expanded', String(open));
    const fold = (next: boolean) => {
      if (next === plugin.settings.navModulesOpen) return;
      plugin.settings.navModulesOpen = next;
      plugin.scheduleDraftSave();
      renderDeskNav(view);
      root.querySelector?.<HTMLElement>('.sd-nav-modules > .sd-nav-item')?.focus?.();
    };
    item.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') fold(true);
      if (event.key === 'ArrowLeft') fold(false);
    });
    const twist = holder.createEl('button', {
      cls: 'sd-nav-twist is-clickable',
      attr: { type: 'button', tabindex: '-1', 'aria-hidden': 'true' },
    });
    twist.createSpan({ cls: 'sd-turn' });
    twist.addEventListener('click', () => fold(!open));
    if (!open) return;
    const list = holder.createDiv({ cls: 'sd-nav-children' });
    for (const module of courses) {
      const child = list.createEl('button', {
        cls: 'sd-nav-item sd-nav-shortcut is-clickable',
        attr: { type: 'button', 'data-cover': coverOf(module) },
      });
      mark(child, module === course);
      child.createSpan({ cls: 'sd-nav-spine' });
      child.createSpan({ cls: 'sd-nav-label', text: moduleName(module) });
      child.addEventListener('click', () => plugin.nav.openModule(asString(module.id) ?? ''));
    }
  };

  root.createDiv({ cls: 'sd-nav-mark', attr: { 'aria-hidden': 'true' } });
  const search = root.createEl('button', {
    cls: 'sd-nav-search is-clickable',
    attr: { type: 'button', 'aria-label': 'Search LearningOS' },
  });
  icon(search.createSpan({ cls: 'sd-nav-search-glyph' }), 'search');
  search.createSpan({ cls: 'sd-nav-search-label', text: 'Search' });
  search.createSpan({ cls: 'sd-nav-search-kbd', text: '⌘K', attr: { 'aria-hidden': 'true' } });
  search.addEventListener('click', () => plugin.nav.openGlobalSearch());

  const primary = root.createDiv({ cls: 'sd-nav-primary' });
  enableButtonGroupKeyboardNavigation(primary, 'vertical');
  renderNavItems(
    primary,
    primaryNavItems(plugin, {
      icons: { modules: 'folder', garden: 'leaf', review: 'circle-check' },
      openLibrary: () => plugin.nav.openLibraryHome('sources'),
      // The clean start page, also from a topic that was left open.
      openAtlas: () => plugin.nav.openAtlasSearch(''),
    }).filter((item) => item.key !== 'learn'),
    row,
  );

  const work = inProgressUnits(plugin.store);
  if (work.length) {
    const list = root.createDiv({ cls: 'sd-nav-work' });
    list.createDiv({ cls: 'sd-eyebrow', text: 'In progress' });
    const shortcuts = list.createDiv({ cls: 'sd-nav-primary' });
    enableButtonGroupKeyboardNavigation(shortcuts, 'vertical');
    for (const { module, unit, unitId, done, total, next } of work) {
      const item = shortcuts.createEl('button', { cls: 'sd-nav-item sd-nav-shortcut', attr: { type: 'button', 'data-cover': coverOf(module) } });
      const title = `${moduleName(module)}, ${unitLabel(unit, module).title}`;
      item.createSpan({ cls: 'sd-nav-spine' });
      item.createSpan({ cls: 'sd-nav-label', text: title, attr: { title } });
      item.createSpan({ cls: 'sd-nav-count', text: `${done}/${total}` });
      item.addEventListener('click', () => {
        void plugin.nav.openUnit(unitId, next?.id, (leaf) => setUnitMode(leaf, unitId, next ? 'session' : 'plan'));
      });
    }
  }

  const foot = root.createDiv({ cls: 'sd-nav-foot' });
  row(foot, 'plus', 'Capture', 'capture', () => plugin.nav.openCapture());

  mountNavMore(foot, plugin, {
    detailsCls: 'sd-nav-more',
    secondaryCls: 'sd-nav-secondary',
    keyboardGroup: true,
    includeCapture: false,
    includeRebuild: false,
    buildSummary: (more) => {
      const summary = more.createEl('summary', { cls: 'sd-nav-item is-clickable' });
      icon(summary.createSpan({ cls: 'sd-nav-glyph' }), 'ellipsis');
      summary.createSpan({ cls: 'sd-nav-label', text: 'More' });
    },
    draw: row,
  });
}
