/**
 * The one Material row (Figma `Data / Material row`, 35:613): the same shape on
 * the lecture's materials page and in the session.
 *
 * Type icon · title · Best fit / Your pick / Course / Copy missing · one line on
 * what it is for · type, source, pages and where it is · the stages that use it.
 * The row opens the material; the chevron opens the details in place: the full
 * rationale, exact pages, where it is, its source and stages, then Open,
 * Inspect the pages, Show in Library, Choose for this lecture and, against one
 * stage, Rate.
 *
 * Every action is an existing path: `openResource`, the span read Core already
 * answers, the guarded source selection, and the stage feedback write. Nothing
 * here decides what a material is; that is `material-purpose.ts`.
 */
import { button, icon, overflowMenu } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { asLabel } from '../../projection/readers';
import { safeWebUrl } from '../../security/safe-url';
import { renderMaterialCautions } from '../../features/stage-resources';
import { namedNotes } from '../../features/unit/named-notes';
import {
  materialAvailability,
  materialOpener,
  materialOrigin,
  shortLocator,
  shortTitle,
  usedInWords,
  whereLabel,
} from '../../features/unit/lecture-materials';
import {
  inspectRouteSpan,
  renderRouteChoiceButton,
  renderRouteSpan,
  routeSpanStatus,
  type Availability,
  type MaterialCardDeps,
} from '../../features/unit/material-card';
import {
  materialAtStage,
  materialTypeDef,
  placementVariants,
  stageRuns,
  type LectureMaterial,
  type StagePlacementView,
  type StageUse,
} from '../../features/unit/material-purpose';
import type { StageRecordView, UnitRecordView } from '../../features/unit/model';
import { stageResourceRenderer } from '../../features/unit/stage';
import type { UnitScreenHost } from '../screens';

export { shortLocator, shortTitle, usedInWords, whereLabel };

export interface MaterialRowContext {
  readonly view: UnitScreenHost;
  readonly unit: UnitRecordView;
  /** The durable plan's stages, in plan order: what the dots and "Used in" count. */
  readonly stages: readonly StageRecordView[];
  readonly expected: Readonly<Record<string, number>>;
  /** Against one stage (a Stage filter, or the session): its placement is the one rated and inspected. */
  readonly stage: StageRecordView | null;
  /** Row keys whose details are open; owned by the view (materials-state.ts). */
  readonly open: Set<string>;
  /** Redraw after an answer arrives or a row opens. */
  readonly refresh: () => void;
}

export interface MaterialRowMarks {
  readonly bestFit?: boolean;
  /** A flat list has no group headings, so each row names its purpose first. */
  readonly purpose?: string;
  /**
   * Inside one stage (the session, a stage's list on the plan; Figma D1): two
   * lines and no stage dots. The one-line why moves into the opened details.
   */
  readonly compact?: boolean;
}

/* ──────────────────────────────── reading ──────────────────────────────── */

function sourceOf(context: MaterialRowContext, material: LectureMaterial): ProjectionRecord | null {
  return material.sourceId ? context.view.plugin.store.get(material.sourceId) : null;
}

export function availabilityOf(context: MaterialRowContext, material: LectureMaterial): Availability {
  return materialAvailability(context.view.plugin.store, material);
}

/** Where a material opens, in the order the classic card uses; null when it cannot. */
export function openerOf(context: MaterialRowContext, material: LectureMaterial): { readonly label: string; readonly go: () => unknown } | null {
  return materialOpener(context.view.plugin, material);
}

/** The second word on the meta line: the course for its own files, else the source's short name, else the link's host. */
function originOf(context: MaterialRowContext, material: LectureMaterial): string | null {
  return materialOrigin(context.view.plugin.store, context.unit.moduleId, material);
}

/* ─────────────────────────────────── row ───────────────────────────────── */

function tag(parent: HTMLElement, text: string, tone: 'neutral' | 'accent' | 'warning' = 'neutral'): void {
  parent.createSpan({ cls: `sd-tag is-${tone}`, text });
}

export function renderStageDots(parent: HTMLElement, uses: readonly StageUse[]): void {
  if (uses.length > 9) {
    parent.createSpan({ cls: 'sd-mrow-stages', text: stageRuns(uses), attr: { title: usedInWords(uses) } });
    return;
  }
  const strip = parent.createSpan({ cls: 'sd-dots', attr: { role: 'img', 'aria-label': usedInWords(uses) } });
  for (const use of uses) strip.createSpan({ cls: `sd-dot is-${use ?? 'none'}` });
}

const detailScopes = new WeakMap<Set<string>, number>();
let lastDetailScope = 0;

/** In-place disclosure updates, keyed by the row element they redraw. */
const disclosureSyncs = new WeakMap<HTMLElement, () => void>();

function detach(el: HTMLElement): void {
  const parent = el.parentElement as (HTMLElement & { children: HTMLElement[] }) | null;
  if (parent && Array.isArray(parent.children)) {
    const index = parent.children.indexOf(el);
    if (index >= 0) parent.children.splice(index, 1);
  }
  el.remove();
}

function detailsIdFor(context: MaterialRowContext, key: string): string {
  // Each pane, unit and stage disclosure scope already owns its open-row set.
  let scope = detailScopes.get(context.open);
  if (scope === undefined) {
    scope = ++lastDetailScope;
    detailScopes.set(context.open, scope);
  }
  const encodedKey = Array.from(key, (character) => character.codePointAt(0)!.toString(36)).join('_');
  const base = `sd-mrow-details-${scope}-${encodedKey}`;
  const root = context.view.contentEl;
  let id = base;
  // Repeated copies of a row in one scope receive distinct IDs in render order.
  for (let copy = 2; typeof root.querySelector === 'function' && root.querySelector(`#${id}`); copy++) {
    id = `${base}-${copy}`;
  }
  return id;
}

function materialForPlacement(material: LectureMaterial, placement: StagePlacementView): LectureMaterial {
  return {
    ...material,
    resource: placement.resource,
    locator: placement.locator,
    why: placement.why,
    detail: placement.detail,
    stagePlacements: [placement],
  };
}

export function renderMaterialRow(
  parent: HTMLElement,
  material: LectureMaterial,
  context: MaterialRowContext,
  marks: MaterialRowMarks = {},
): HTMLElement {
  // #23 / M1: against one stage, speak with that stage's own placement(s).
  if (context.stage) material = materialAtStage(material, context.stage.id);
  const stageAssignments = context.stage ? (material.stagePlacements ?? []) : [];
  const multiAssignment = stageAssignments.length > 1;
  const type = materialTypeDef(material.type);
  const availability = availabilityOf(context, material);
  const opener = multiAssignment ? null : openerOf(context, material);
  const isOpen = context.open.has(material.key);
  const detailsId = isOpen ? detailsIdFor(context, material.key) : null;
  const disclosure = {
    'aria-expanded': String(isOpen),
    ...(detailsId ? { 'aria-controls': detailsId } : {}),
  };
  const row = parent.createDiv({
    cls: `sd-mrow${isOpen ? ' is-open' : ''}${material.picked ? ' is-picked' : ''}${marks.compact ? ' is-compact' : ''}${multiAssignment ? ' is-multi-assignment' : ''}`,
    attr: { 'data-material-key': material.key },
  });
  const main = row.createDiv({ cls: 'sd-mrow-main' });
  let details: HTMLElement | null = null;
  let syncDisclosure: () => void = () => {};
  const toggle = () => {
    if (context.open.has(material.key)) context.open.delete(material.key);
    else context.open.add(material.key);
    // A disclosure is UI-local: update every rendered copy of this material
    // in this view in place, never by rebuilding the page. Each peer syncs
    // against its own disclosure scope, so copies sharing this scope move
    // together and copies in another stage/pane scope keep their own state.
    const rootEl = context.view.contentEl;
    let synced = false;
    if (rootEl && typeof rootEl.querySelectorAll === 'function') {
      for (const peer of Array.from(rootEl.querySelectorAll('.sd-mrow'))) {
        if (peer.getAttribute?.('data-material-key') !== material.key) continue;
        const sync = disclosureSyncs.get(peer as HTMLElement);
        if (sync) { sync(); synced = true; }
      }
    }
    if (!synced) syncDisclosure();
  };
  const target = main.createEl('button', {
    cls: 'sd-mrow-open is-clickable',
    attr: {
      type: 'button',
      'aria-label': opener ? `${opener.label}: ${material.title}` : `Details for ${material.title}`,
      ...(opener ? {} : disclosure),
    },
  });
  // Nothing to open: the row still answers, by opening its details.
  target.addEventListener('click', () => { if (opener) opener.go(); else toggle(); });
  icon(target.createSpan({ cls: 'sd-mrow-tile' }), type.icon);
  const body = target.createSpan({ cls: 'sd-mrow-body' });
  const titleLine = body.createSpan({ cls: 'sd-mrow-title-line' });
  titleLine.createSpan({ cls: 'sd-mrow-title', text: material.title });
  if (marks.bestFit) tag(titleLine, 'Best fit', 'accent');
  if (material.picked) tag(titleLine, 'Your pick', 'accent');
  if (material.course) tag(titleLine, 'Course');
  if (availability.kind === 'local-missing') tag(titleLine, 'Copy missing', 'warning');
  if (material.why && !marks.compact && !multiAssignment) body.createSpan({ cls: 'sd-mrow-why', text: material.why });
  const meta = [
    marks.purpose,
    type.singular,
    originOf(context, material),
    multiAssignment
      ? `${stageAssignments.length} assignments`
      : shortLocator(material.locator) ?? (!context.stage && placementVariants(material).length > 1 ? 'pages vary by stage' : null),
    whereLabel(availability),
  ];
  body.createSpan({ cls: 'sd-mrow-meta', text: meta.filter(Boolean).join(' · ') });

  // Practice that lives in named notes gets those notes as links, so nobody
  // has to decode an id range (UI audit STG-02). The locator stays as written.
  const named = opener ? [] : namedNotes(material.locator, (id) => context.view.plugin.store.get(id));
  if (named.length) {
    const list = row.createDiv({ cls: 'sd-mrow-named', attr: { role: 'group', 'aria-label': `Notes named by ${material.title}` } });
    list.createSpan({ cls: 'sd-row-facts', text: `Named here · ${named.length}` });
    for (const note of named) {
      const link = button(list, note.title, () => context.view.plugin.nav.openRecord(note.record), 'tertiary');
      link.addClass('sd-link');
      link.setAttr('aria-label', `Open note: ${note.title}`);
    }
  }

  const right = main.createSpan({ cls: 'sd-mrow-right' });
  if (!marks.compact) renderStageDots(right, material.uses);
  const expand = right.createEl('button', {
    cls: 'sd-mrow-expand is-clickable',
    attr: { type: 'button', ...disclosure, 'aria-label': `${isOpen ? 'Hide' : 'Show'} details: ${material.title}` },
  });
  const chevron = expand.createSpan();
  icon(chevron, isOpen ? 'chevron-up' : 'chevron-down');
  expand.addEventListener('click', toggle);

  // M1: when one stage has multiple placements of the same material, expose
  // each assignment right beneath the canonical row so each range/task opens
  // its own placement directly without collapsing onto placement 1.
  if (multiAssignment) {
    const strip = row.createDiv({
      cls: 'sd-mrow-assignments',
      attr: { role: 'group', 'aria-label': `Assignments for ${material.title}` },
    });
    stageAssignments.forEach((assignment, index) => {
      const item = strip.createDiv({
        cls: 'sd-mrow-assignment',
        attr: {
          'data-assignment-index': String(index),
          ...(assignment.resourceIndex !== undefined ? { 'data-resource-index': String(assignment.resourceIndex) } : {}),
        },
      });
      const copy = item.createSpan({ cls: 'sd-mrow-assignment-copy' });
      const loc = shortLocator(assignment.locator);
      copy.createSpan({
        cls: 'sd-mrow-assignment-label',
        text: loc ? `Assignment ${index + 1} · ${loc}` : `Assignment ${index + 1}`,
      });
      if (assignment.why) {
        copy.createSpan({ cls: 'sd-mrow-assignment-why', text: assignment.why });
      }
      const pOpener = openerOf(context, materialForPlacement(material, assignment));
      if (pOpener) {
        const openBtn = button(item, pOpener.label, () => pOpener.go(), 'quiet');
        openBtn.addClass('sd-mrow-assignment-open');
        openBtn.setAttr('aria-label', `${pOpener.label}: ${material.title} (${loc ?? `Assignment ${index + 1}`})`);
      }
    });
  }

  syncDisclosure = () => {
    const openNow = context.open.has(material.key);
    row.classList.toggle('is-open', openNow);
    if (openNow && !details) {
      details = row.createDiv({
        cls: 'sd-mrow-details',
        attr: { id: detailsIdFor(context, material.key), role: 'region', 'aria-label': `Details: ${material.title}` },
      });
      renderDetails(details, material, context, availability, opener, Boolean(marks.compact));
    } else if (!openNow && details) {
      detach(details);
      details = null;
    }
    const currentId = openNow ? details?.getAttribute('id') : null;
    for (const control of opener ? [expand] : [target, expand]) {
      control.setAttribute('aria-expanded', String(openNow));
      if (currentId) control.setAttribute('aria-controls', currentId);
      else control.removeAttribute('aria-controls');
    }
    expand.setAttribute('aria-label', `${openNow ? 'Hide' : 'Show'} details: ${material.title}`);
    icon(chevron, openNow ? 'chevron-up' : 'chevron-down');
  };
  disclosureSyncs.set(row, syncDisclosure);

  if (detailsId) {
    details = row.createDiv({
      cls: 'sd-mrow-details',
      attr: { id: detailsId, role: 'region', 'aria-label': `Details: ${material.title}` },
    });
    renderDetails(details, material, context, availability, opener, Boolean(marks.compact));
  }
  return row;
}

/* ─────────────────────────────── details ───────────────────────────────── */

function fact(parent: HTMLElement, label: string, value: string | null): void {
  if (!value) return;
  const cell = parent.createDiv({ cls: 'sd-mrow-fact' });
  cell.createDiv({ cls: 'sd-mrow-fact-label', text: label });
  cell.createDiv({ cls: 'sd-mrow-fact-value', text: value });
}

function renderDetails(
  details: HTMLElement,
  material: LectureMaterial,
  context: MaterialRowContext,
  availability: Availability,
  opener: ReturnType<typeof openerOf>,
  compact: boolean,
): void {
  const { view, unit, stage } = context;
  const stageAssignments = stage ? (material.stagePlacements ?? []) : [];
  const multiAssignment = stageAssignments.length > 1;
  const deps: MaterialCardDeps = {
    plugin: view.plugin,
    unitId: unit.id,
    ...(stage ? { stageId: stage.id } : {}),
    renderer: {},
    refresh: context.refresh,
  };
  const routeId = material.route?.routeId ?? null;
  const source = sourceOf(context, material);

  if (multiAssignment && stage) {
    // M1: render each placement in this stage as its own independent assignment
    // with its own locator, rationale, angle_detail, span inspection, open, and rate.
    renderMaterialCautions(details, material.route?.record ?? material.resource?.record ?? {});
    const cards = details.createDiv({
      cls: 'sd-mrow-assignment-details',
      attr: { role: 'group', 'aria-label': `Stage assignments for ${material.title}` },
    });
    const renderer = stageResourceRenderer(view, unit, stage, context.expected, material.route ? [material.route] : []);
    stageAssignments.forEach((assignment, index) => {
      const pMaterial = materialForPlacement(material, assignment);
      const pAvailability = availabilityOf(context, pMaterial);
      const pOpener = openerOf(context, pMaterial);
      const spanPlacement = assignment.resourceIndex !== undefined
        ? { stageId: assignment.stageId, resourceIndex: assignment.resourceIndex } : undefined;
      const card = cards.createDiv({
        cls: 'sd-mrow-assignment-card',
        attr: {
          'data-assignment-index': String(index),
          ...(assignment.resourceIndex !== undefined ? { 'data-resource-index': String(assignment.resourceIndex) } : {}),
        },
      });
      const locText = assignment.locator ?? `Assignment ${index + 1}`;
      card.createDiv({
        cls: 'sd-mrow-fact-label',
        text: assignment.locator ? `Assignment ${index + 1} · Pages ${assignment.locator}` : `Assignment ${index + 1}`,
      });
      if (assignment.why) {
        card.createEl('p', { cls: 'sd-mrow-rationale', text: assignment.why });
      }
      if (assignment.detail && assignment.detail !== assignment.why) {
        card.createEl('p', { cls: 'sd-mrow-rationale sd-mrow-assignment-detail-text', text: assignment.detail });
      }
      if (routeId) renderRouteSpan(card, deps, routeId, spanPlacement);
      const pActions = card.createDiv({ cls: 'sd-mrow-actions' });
      if (pOpener) {
        const btn = button(pActions, pOpener.label, () => pOpener.go(), 'cta');
        btn.setAttr('aria-label', `${pOpener.label}: ${material.title} (${locText})`);
      }
      if (routeId && pAvailability.kind === 'local') {
        const status = routeSpanStatus(deps, routeId, spanPlacement);
        const inspect = button(
          pActions,
          status === 'ready' ? 'Inspect again' : 'Inspect the pages',
          () => inspectRouteSpan(deps, routeId, spanPlacement),
          'quiet',
        );
        inspect.disabled = status === 'loading';
        inspect.setAttr('aria-label', `${status === 'ready' ? 'Inspect again' : 'Inspect the pages'}: ${locText}`);
      }
      if (assignment.resource.sourceId) {
        const rated = assignment.resource;
        const rate = (verdict: string) => renderer.rateResource?.(rated.sourceId ?? '', rated.id, verdict);
        overflowMenu(pActions, [
          ['Helpful', () => rate('helpful')],
          ['Too advanced', () => rate('too-advanced')],
          ['Useful for review', () => rate('useful-for-review')],
        ], `Rate ${material.title} (${locText})`);
      }
    });

    const facts = details.createDiv({ cls: 'sd-mrow-facts' });
    const url = safeWebUrl(material.resource?.record.url ?? material.route?.record.url);
    fact(facts, 'Where', [whereLabel(availability), url?.hostname.replace(/^www\./, '')].filter(Boolean).join(' · '));
    fact(facts, 'Source', source ? asLabel(source) : null);
    fact(facts, 'Used in', usedInWords(material.uses));
    const sharedActions = details.createDiv({ cls: 'sd-mrow-actions' });
    const sourceId = material.sourceId;
    if (sourceId && source) button(sharedActions, 'Show in Library', () => view.plugin.nav.openLibrary(sourceId), 'quiet');
    const route = material.route;
    if (route?.canChoose && route.sourceId && route.locator) {
      renderRouteChoiceButton(sharedActions, view.plugin, unit.id, route, context.expected, {
        label: route.selected ? 'Remove choice' : 'Choose for this lecture',
        variant: 'quiet',
      });
    }
    return;
  }

  // A compact row kept its why for here; the full rationale follows when it says more.
  if (compact && material.why && !(material.detail ?? '').includes(material.why)) details.createEl('p', { cls: 'sd-mrow-rationale', text: material.why });
  if (material.detail && !(compact && material.detail === material.why)) details.createEl('p', { cls: 'sd-mrow-rationale', text: material.detail });
  renderMaterialCautions(details, material.route?.record ?? material.resource?.record ?? {});

  const facts = details.createDiv({ cls: 'sd-mrow-facts' });
  fact(facts, 'Pages', material.locator);
  // #23 / M2: in the unfiltered list a deck assigned differently per stage lists
  // every assignment (locator, rationale, and distinct detail), so no stage stands for the rest.
  const variants = stage ? [] : placementVariants(material);
  if (variants.length > 1) {
    const byStage = details.createDiv({ cls: 'sd-mrow-variants', attr: { role: 'group', 'aria-label': `${material.title} by stage` } });
    byStage.createDiv({ cls: 'sd-mrow-fact-label', text: 'By stage' });
    const list = byStage.createEl('ul');
    for (const variant of variants) {
      const names = variant.stageIds
        .map((id) => context.stages.findIndex((s) => s.id === id))
        .filter((index) => index >= 0)
        .map((index) => `Stage ${index + 1}`);
      const detailNote = variant.detail && variant.detail !== variant.why ? variant.detail : null;
      const parts = [names.join(', '), variant.locator ? `pp. ${variant.locator}` : null, variant.why, detailNote].filter(Boolean);
      list.createEl('li', { text: parts.join(' — ') });
    }
  }
  const url = safeWebUrl(material.resource?.record.url ?? material.route?.record.url);
  fact(facts, 'Where', [whereLabel(availability), url?.hostname.replace(/^www\./, '')].filter(Boolean).join(' · '));
  fact(facts, 'Source', source ? asLabel(source) : null);
  fact(facts, 'Used in', usedInWords(material.uses));
  if (availability.kind === 'none' || availability.kind === 'local-missing') {
    details.createDiv({ cls: 'sd-mrow-gap', text: availability.detail });
  }

  // Against one stage, that stage's own placement is the one inspected and rated.
  const placement = stage ? (stageAssignments[0] ?? material.placements.find((row) => row.stageId === stage.id) ?? null) : null;
  const spanPlacement = placement && placement.resource.resourceIndex !== undefined
    ? { stageId: placement.stageId, resourceIndex: placement.resource.resourceIndex } : undefined;
  if (routeId) renderRouteSpan(details, deps, routeId, spanPlacement);

  const actions = details.createDiv({ cls: 'sd-mrow-actions' });
  let actionCount = 0;
  if (opener) { button(actions, opener.label, () => opener.go(), 'cta'); actionCount += 1; }
  if (routeId && availability.kind === 'local') {
    const status = routeSpanStatus(deps, routeId, spanPlacement);
    const inspect = button(actions, status === 'ready' ? 'Inspect again' : 'Inspect the pages', () => inspectRouteSpan(deps, routeId, spanPlacement), 'quiet');
    inspect.disabled = status === 'loading';
    actionCount += 1;
  }
  const sourceId = material.sourceId;
  if (sourceId && source) { button(actions, 'Show in Library', () => view.plugin.nav.openLibrary(sourceId), 'quiet'); actionCount += 1; }
  const route = material.route;
  if (route?.canChoose && route.sourceId && route.locator) {
    renderRouteChoiceButton(actions, view.plugin, unit.id, route, context.expected, {
      label: route.selected ? 'Remove choice' : 'Choose for this lecture',
      variant: 'quiet',
    });
    actionCount += 1;
  }
  if (stage && placement?.resource.sourceId) {
    actions.createSpan({ cls: 'sd-mrow-actions-gap' });
    const renderer = stageResourceRenderer(view, unit, stage, context.expected, material.route ? [material.route] : []);
    const rated = placement.resource;
    const rate = (verdict: string) => renderer.rateResource?.(rated.sourceId ?? '', rated.id, verdict);
    overflowMenu(actions, [
      ['Helpful', () => rate('helpful')],
      ['Too advanced', () => rate('too-advanced')],
      ['Useful for review', () => rate('useful-for-review')],
    ], rated.id ? `Rate ${material.title}` : `Rate ${material.title} (whole source)`);
    actionCount += 1;
  }
  if (!actionCount) actions.createSpan({ cls: 'sd-quiet', text: 'Nothing to open here yet; the details above say what is missing.' });
}
