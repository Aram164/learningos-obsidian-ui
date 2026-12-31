import { matchNoteWithReasons, noteTitle } from '../features/atlas/notes-organization';
import { unitLabel } from '../features/module/labels';
import { asString } from '../projection/readers';
import { compareStrings, foldCase } from '../sorting';
import { Modal, type App } from 'obsidian';
import { button, empty } from '../components';
import type { ProjectionRecord } from '../contracts/manifest';
import type { ManifestStore } from '../manifest-store';
import type { ApplicationRouter } from './router';
import type { AtlasLensV1 } from '../contracts/route-v1';
import { makeModalAccessible } from '../accessibility/modal';
import { enableButtonGroupKeyboardNavigation } from '../accessibility/button-group';

type SearchCandidateKind = 'concepts' | 'learning' | 'sources';

interface SearchCandidate {
  id: string;
  title: string;
  aliases: string[];
  authors: string[];
  kind: SearchCandidateKind;
  subtitle: string;
  noteMatch?: boolean;
  open: () => unknown;
}

type SearchFilter =
  | 'all'
  | 'concepts'
  | 'learning'
  | 'sources';

type SearchStore = Pick<
  ManifestStore,
  | 'modules'
  | 'units'
  | 'rows'
  | 'sources'
  | 'topicPacks'
  | 'moduleConceptEdges'
  | 'of'
  | 'get'
  | 'resolveProjectAlias'
>;

type SearchRouter = Pick<
  ApplicationRouter,
  | 'openOverlay'
  | 'updateOverlay'
  | 'clearOverlay'
>;

interface GlobalSearchPlugin {
  readonly router: SearchRouter;
  readonly store: SearchStore;

  openModule(id: string): unknown;
  openProject(id: string): unknown;
  openUnit(id: string): unknown;
  openLibrary(id: string, recordType: string): unknown;
  openTopicPackDetail(id: string): unknown;
  openAtlas(target?: { readonly concept?: string | null; readonly lens?: AtlasLensV1 }): unknown;
  openAtlasSearch(query: string): unknown;
  openAbilitySearch(query: string): unknown;
  openStage(unitId: string, stageId: string): unknown;
  openRecord(record: ProjectionRecord): unknown;
  openFullTextSearch(): unknown;
  fullTextAvailable(): boolean;
}

const GROUP_META: ReadonlyArray<readonly [SearchCandidateKind, string]> = [
  ['concepts', 'Concepts'],
  ['learning', 'Study & notes'],
  ['sources', 'Learning sources'],
];

/**
 * Structural LearningOS search (Figma V3-F).
 *
 * Searches projected concepts and aliases, modules, units, stages, notes,
 * sources, topic packs and linked workspaces. Each hit opens its owning screen.
 * It does not index canonical files and does not replace Omnisearch full-text
 * or OCR search.
 */
export class GlobalSearchModal extends Modal {
  private readonly plugin: GlobalSearchPlugin;
  private query: string;
  private filter: SearchFilter;
  private input!: HTMLInputElement;
  private tabButtons: HTMLElement[] = [];
  private results!: HTMLDivElement;
  private resultButtons: HTMLButtonElement[] = [];
  private activeResultIndex = -1;
  private restoreAccessibility: (() => void) | null = null;

  constructor(
    app: App,
    plugin: GlobalSearchPlugin,
    initialQuery = '',
  ) {
    super(app);
    this.plugin = plugin;
    this.query = String(initialQuery || '');
    this.filter = 'all';
  }

  onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass('los-root', 'los-global-search');
    this.plugin.router.openOverlay({ kind: 'global-search', query: this.query, filter: this.filter });

    const header = root.createDiv({ cls: 'los-search-header' });
    const copy = header.createDiv();
    copy.createDiv({ cls: 'los-kicker', text: 'Search LearningOS' });
    copy.createEl('h2', {
      text: 'Find your learning materials',
      attr: { id: 'los-global-search-heading' },
    });
    this.restoreAccessibility = makeModalAccessible(root, {
      close: () => this.close(),
      hostClass: 'los-modal--global-search',
      initialFocus: () => this.input ?? null,
      labelledBy: 'los-global-search-heading',
    });
    button(header, 'Close', () => this.close(), 'quiet').setAttribute('aria-label', 'Close global search');

    this.input = root.createEl('input', {
      cls: 'los-search los-global-search-input',
      attr: {
        type: 'search',
        placeholder: 'Search concepts, stages, notes or sources',
        'aria-label': 'Search LearningOS',
        autocomplete: 'off',
      },
    });
    this.input.value = this.query;
    this.input.addEventListener('input', () => {
      this.query = this.input.value;
      this.activeResultIndex = -1;
      this.plugin.router.updateOverlay({ query: this.query });
      this.renderResults();
    });
    this.input.addEventListener('keydown', (event: KeyboardEvent) => {
      if (!this.resultButtons.length) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.setActiveResult((this.activeResultIndex + 1) % this.resultButtons.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const next = this.activeResultIndex <= 0
          ? this.resultButtons.length - 1
          : this.activeResultIndex - 1;
        this.setActiveResult(next);
      } else if (event.key === 'Enter') {
        const index = this.activeResultIndex >= 0 ? this.activeResultIndex : (this.query.trim() ? 0 : -1);
        const chosen = index >= 0 ? this.resultButtons[index] : null;
        if (chosen) {
          event.preventDefault();
          chosen.click();
        }
      }
    });

    const tabs = root.createDiv({ cls: 'los-search-tabs', attr: { role: 'group', 'aria-label': 'Search result type' } });
    enableButtonGroupKeyboardNavigation(tabs);
    this.tabButtons = [];
    for (const [id, label] of [
      ['all', 'All'],
      ['concepts', 'Concepts'],
      ['learning', 'Study & notes'],
      ['sources', 'Learning sources'],
    ] as const) {
      const tab = button(tabs, label, () => {
        this.filter = id;
        this.activeResultIndex = -1;
        this.plugin.router.updateOverlay({ filter: id });
        this.renderTabs();
        this.renderResults();
      }, 'tertiary');
      tab.addClass('los-search-tab');
      tab.setAttrs({ 'data-filter': id, 'aria-pressed': String(this.filter === id) });
      this.tabButtons.push(tab);
    }

    this.results = root.createDiv({ cls: 'los-search-results', attr: { 'aria-live': 'polite' } });
    const atlas = root.createDiv({ cls: 'los-search-atlas' });
    atlas.createDiv({ cls: 'los-search-elsewhere-head', text: 'Elsewhere' });
    atlas.createEl('p', {
      cls: 'los-muted',
      text: 'Abilities have their own map in Atlas. Searching full text inside PDFs and notes uses Omnisearch.',
    });
    const destinations = atlas.createDiv({ cls: 'los-actions' });
    button(destinations, 'Find concepts in Atlas', () => {
      const text = this.query.trim();
      this.close();
      if (text) void this.plugin.openAtlasSearch(text);
      else void this.plugin.openAtlas({ concept: null, lens: 'prerequisites' });
    }, 'quiet');
    button(destinations, 'Find abilities in Atlas', () => {
      this.close();
      void this.plugin.openAbilitySearch(this.query.trim());
    }, 'quiet');
    if (this.plugin.fullTextAvailable()) {
      button(destinations, 'Open Omnisearch', () => {
        this.close();
        this.plugin.openFullTextSearch();
      }, 'quiet');
    }
    this.renderTabs();
    this.renderResults();
  }

  onClose() {
    this.plugin.router.clearOverlay();
    this.restoreAccessibility?.();
    this.restoreAccessibility = null;
    this.resultButtons = [];
    this.activeResultIndex = -1;
    this.contentEl.empty();
  }

  private setActiveResult(index: number) {
    this.activeResultIndex = index;
    this.resultButtons.forEach((row, current) => {
      row.toggleClass('is-focused', current === index);
    });
    const focused = this.resultButtons[index];
    if (focused && typeof focused.scrollIntoView === 'function') {
      focused.scrollIntoView({ block: 'nearest' });
    }
  }

  renderTabs() {
    for (const tab of this.tabButtons || []) {
      const active = tab.getAttribute('data-filter') === this.filter;
      tab.toggleClass('is-active', active);
      tab.setAttribute('aria-pressed', String(active));
    }
  }

  private matchedAlias(candidate: SearchCandidate): string | null {
    const words = foldCase(this.query).trim().split(/\s+/).filter(Boolean);
    if (!words.length || !candidate.aliases.length) return null;
    const title = foldCase(candidate.title);
    if (words.every((word) => title.includes(word))) return null;
    for (const alias of candidate.aliases) {
      const folded = foldCase(alias);
      if (words.some((word) => folded.includes(word))) return alias;
    }
    return null;
  }

  candidates(): SearchCandidate[] {
    const rows: SearchCandidate[] = [];
    const add = (
      record: ProjectionRecord,
      kind: SearchCandidateKind,
      subtitle: string,
      open: () => unknown,
    ): void => {
      if (!record?.id || !record?.title) return;
      rows.push({
        id: record.id,
        title: record.title,
        aliases: [...(record.aliases || []), ...(aliasesByTarget.get(record.id) || [])],
        authors: [...(record.authors || [])],
        kind,
        subtitle,
        open,
      });
    };

    const aliasesByTarget = new Map<string, string[]>();
    for (const alias of this.plugin.store.of('compatibility-alias')) {
      if (typeof alias.id !== 'string' || typeof alias.target_id !== 'string') continue;
      const aliases = aliasesByTarget.get(alias.target_id) || [];
      aliases.push(alias.id);
      aliasesByTarget.set(alias.target_id, aliases);
    }

    const conceptModules = new Map<string, string[]>();
    for (const edge of this.plugin.store.moduleConceptEdges()) {
      const conceptId = typeof edge.concept_id === 'string' ? edge.concept_id : '';
      const moduleId = typeof edge.module_id === 'string' ? edge.module_id : '';
      if (!conceptId || !moduleId) continue;
      const module = this.plugin.store.get(moduleId);
      const label = typeof module?.code === 'string' && module.code
        ? module.code
        : (typeof module?.title === 'string' && module.title ? module.title : moduleId);
      const list = conceptModules.get(conceptId) || [];
      if (!list.includes(label)) list.push(label);
      conceptModules.set(conceptId, list);
    }

    for (const concept of this.plugin.store.of('concept')) {
      if (!concept.id) continue;
      const mods = conceptModules.get(concept.id) || [];
      const domain = typeof concept.domain_bucket === 'string' && concept.domain_bucket
        ? concept.domain_bucket.replace(/-/g, ' ')
        : '';
      const place = mods.length
        ? mods.slice(0, 3).join(' · ')
        : (domain || 'Atlas');
      add(concept, 'concepts', `Concept · ${place}`, () =>
        this.plugin.openAtlas({ concept: concept.id!, lens: 'prerequisites' }));
    }

    for (const module of this.plugin.store.modules()) {
      if (!module.id) continue;
      const area = module.area_id
        ? this.plugin.store.get(module.area_id)?.title || module.code || 'Module'
        : module.code || 'Module';
      add(module, 'learning', `Module · ${area}`, () => this.plugin.openModule(module.id!));
    }
    for (const unit of this.plugin.store.units()) {
      if (!unit.id || !unit.module_id) continue;
      const module = this.plugin.store.get(unit.module_id);
      const where = unitLabel(unit, module);
      add(unit, 'learning', `Unit · ${module?.title || unit.module_id} · ${where.place}`, () => this.plugin.openUnit(unit.id!));
    }
    for (const stage of this.plugin.store.rows('stages')) {
      const unitId = asString(stage.unit_id);
      const stageId = asString(stage.id);
      if (!unitId || !stageId) continue;
      const unit = this.plugin.store.get(unitId);
      if (!unit?.module_id) continue;
      const module = this.plugin.store.get(unit.module_id);
      const where = unitLabel(unit, module);
      add(stage, 'learning', ['Stage', module?.title ?? unit.module_id, where.place, where.title].filter(Boolean).join(' · '),
        () => this.plugin.openStage(unitId, stageId));
    }
    if (this.query.trim() && (this.filter === 'all' || this.filter === 'learning')) {
      const concepts = new Map(this.plugin.store.of('concept').map((record) => [record.id ?? '', record]));
      for (const note of this.plugin.store.of('note')) {
        if (!note.id) continue;
        const hit = matchNoteWithReasons(note, this.query, concepts, false);
        if (!hit) continue;
        const why = hit.matchedConcepts.length ? `Linked to ${hit.matchedConcepts.join(', ')}`
          : hit.rank === 4 ? 'Summary or metadata' : 'Title';
        rows.push({ id: note.id, title: noteTitle(note), aliases: [], authors: [], kind: 'learning',
          subtitle: `Note · ${why}`, noteMatch: true, open: () => this.plugin.openRecord(note) });
      }
    }
    for (const source of this.plugin.store.sources()) {
      if (!source.id) continue;
      const byline = (source.authors || []).join(', ') || source.organization || source.kind || 'Learning source';
      add(source, 'sources', `Learning source · ${byline}`, () => this.plugin.openLibrary(source.id!, 'source'));
    }
    for (const pack of this.plugin.store.topicPacks()) {
      if (!pack.id) continue;
      add(pack, 'sources', `Topic Pack · ${(pack.entries || []).length} items`,
        () => this.plugin.openTopicPackDetail(pack.id!));
    }
    for (const workspace of this.plugin.store.of('workspace')) {
      const moduleIds: string[] = Array.isArray(workspace.module_ids) ? workspace.module_ids : [];
      let linkedModule = moduleIds.map((id) => this.plugin.store.get(id)).find(Boolean);
      if (!linkedModule && typeof workspace.project_id === 'string' && workspace.project_id) {
        const resolvedId = this.plugin.store.resolveProjectAlias(workspace.project_id);
        linkedModule = this.plugin.store.get(resolvedId);
      }
      if (!linkedModule?.id) continue;
      add(workspace, 'learning', `Workspace · ${linkedModule.title || linkedModule.id}`, () => this.plugin.openModule(linkedModule.id!));
    }
    return rows;
  }

  matches(candidate: SearchCandidate): boolean {
    const words = foldCase(this.query).trim().split(/\s+/).filter(Boolean);
    if (!words.length || candidate.noteMatch) return true;
    const haystack = foldCase([candidate.id, candidate.title, candidate.subtitle,
      ...candidate.aliases, ...candidate.authors]
      .filter(Boolean).join(' '));
    return words.every(
      (word: string) => haystack.includes(word),
    );
  }

  rankedCandidates(): SearchCandidate[] {
    const needle = foldCase(this.query).trim();
    const rankOf = (candidate: SearchCandidate): number => {
      if (!needle) return 3;
      const title = foldCase(candidate.title);
      if (title === needle) return 0;
      if (title.startsWith(needle)) return 1;
      if (candidate.aliases.some((alias) => foldCase(alias) === needle)) return 1;
      if (title.includes(needle)) return 2;
      return 3;
    };
    return this.candidates()
      .filter((candidate) => this.filter === 'all' || candidate.kind === this.filter)
      .filter((candidate) => this.matches(candidate))
      .sort((left, right) => rankOf(left) - rankOf(right) || compareStrings(left.title, right.title));
  }

  private renderRow(list: HTMLElement, row: SearchCandidate): void {
    const aliasMatch = this.matchedAlias(row);
    const result = list.createEl('button', {
      cls: 'los-search-result is-clickable',
      attr: {
        type: 'button',
        'data-kind': row.kind,
        'aria-label': `Open ${row.title}, ${row.subtitle}`,
      },
    });
    const copy = result.createDiv({ cls: 'los-search-result-copy' });
    copy.createEl('strong', { text: row.title });
    const meta = copy.createDiv({ cls: 'los-micro los-search-result-meta' });
    meta.createSpan({ text: row.subtitle });
    if (aliasMatch) {
      meta.createSpan({ cls: 'los-search-alias', text: `matched ${aliasMatch}` });
    }
    result.createSpan({ cls: 'los-search-open', text: 'Open →' });
    result.addEventListener('click', () => {
      this.close();
      row.open();
    });
    this.resultButtons.push(result);
  }

  renderResults() {
    if (!this.results) return;
    this.results.empty();
    this.resultButtons = [];
    const rows = this.rankedCandidates();
    const trimmed = this.query.trim();
    const summary = this.results.createDiv({ cls: 'los-search-summary' });
    summary.createSpan({ text: trimmed ? `${rows.length} result${rows.length === 1 ? '' : 's'}` : 'Browse learning records' });
    summary.createSpan({
      cls: 'los-micro',
      text: 'Concepts, modules, units, stages, sources, topic packs and linked workspaces. Search also checks note titles, summaries and linked concepts.',
    });

    if (!rows.length) {
      empty(this.results, 'No matching learning records',
        `No record in this search matches “${trimmed}”. Try fewer words, search Atlas, or use Omnisearch for full text inside files.`,
        'Clear search', () => {
          this.query = '';
          this.input.value = '';
          this.activeResultIndex = -1;
          this.plugin.router.updateOverlay({ query: '' });
          this.renderResults();
          this.input.focus();
        });
      return;
    }

    const list = this.results.createDiv({ cls: 'los-search-result-list' });
    if (this.filter === 'all') {
      let shown = 0;
      for (const [kind, label] of GROUP_META) {
        const groupRows = rows.filter((row) => row.kind === kind);
        if (!groupRows.length) continue;
        const limit = trimmed ? Math.min(groupRows.length, 10) : Math.min(groupRows.length, 6);
        const head = list.createDiv({ cls: 'los-search-group-head' });
        head.createSpan({ text: label });
        head.createSpan({ cls: 'los-search-group-count', text: String(groupRows.length) });
        for (const row of groupRows.slice(0, limit)) {
          this.renderRow(list, row);
          shown += 1;
        }
      }
      if (rows.length > shown) {
        this.results.createDiv({
          cls: 'los-micro los-search-more',
          text: `${rows.length - shown} more results. Choose a tab or refine the query to see more.`,
        });
      }
    } else {
      for (const row of rows.slice(0, 24)) {
        this.renderRow(list, row);
      }
      if (rows.length > 24) {
        this.results.createDiv({
          cls: 'los-micro los-search-more',
          text: `${rows.length - 24} more results. Refine the query to narrow the list.`,
        });
      }
    }
  }
}
