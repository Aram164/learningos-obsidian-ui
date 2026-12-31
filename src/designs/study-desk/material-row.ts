/**
 * The one Material row: the same shape on the lecture's materials page, in a
 * stage's list on the road and in the open book.
 *
 * A small drawing says what it is before a word is read. Then its title, one line
 * on what it is for, and on the right the stages that use it over the word for
 * its type. The whole row opens the material. Resting on it shows the full
 * reason, the pages and where it is kept; the chevron opens the details in place
 * with Open, Inspect the pages, Show in Library, Choose for this lecture and,
 * against one stage, Rate.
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
import { placeWords, readableReason } from '../../features/unit/material-words';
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
import { materialObject } from './objects';
import { peek, type PeekCard } from './peek';

export { shortLocator, shortTitle, usedInWords, whereLabel };

export interface MaterialRowContext {
  readonly view: UnitScreenHost;
  readonly unit: UnitRecordView;
  /** The durable plan's stages, in plan order: what "Stages 2, 5" and "Used in" count. */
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
  readonly alternative?: boolean;
  /** A flat list has no group headings, so each row names its purpose beside its type. */
  readonly purpose?: string;
  /** The type is named above the row, so the row does not repeat it. */
  readonly typed?: boolean;
  /**
   * Inside one stage (the open book, a stage's list on the road): a line icon, and
   * the second line says what it is and where in it. The reason is in the peek
   * and in the opened details.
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

export function hasMaterialAccess(context: MaterialRowContext, material: LectureMaterial): boolean {
  const current = context.stage ? materialAtStage(material, context.stage.id) : material;
  const placements = context.stage ? current.stagePlacements ?? [] : [];
  const accessible = (row: LectureMaterial) => {
    const { kind } = availabilityOf(context, row);
    return Boolean(openerOf(context, row)) ? kind === 'local' || kind === 'remote'
      : namedNotes(row.locator, (id) => context.view.plugin.store.get(id)).length > 0;
  };
  return placements.length > 1 ? placements.some((placement) => accessible(materialForPlacement(current, placement))) : accessible(current);
}

/** The second word on the meta line: the course for its own files, else the source's short name, else the link's host. */
function originOf(context: MaterialRowContext, material: LectureMaterial): string | null {
  return materialOrigin(context.view.plugin.store, context.unit.moduleId, material);
}

/* ─────────────────────────────────── row ───────────────────────────────── */

function tag(parent: HTMLElement, text: string, tone: 'neutral' | 'accent' | 'warning' = 'neutral'): void {
  parent.createSpan({ cls: `sd-tag is-${tone}`, text });
}

/** "Stages 2, 5", or "All stages" when every one of several uses it; nothing when none does. */
export function stageWords(uses: readonly StageUse[]): string {
  const used = uses.filter(Boolean).length;
  if (!used) return '';
  return used > 1 && used === uses.length ? 'All stages' : stageRuns(uses);
}

/** What a resting pointer gets: the whole reason, and where to look. */
function materialPeek(material: LectureMaterial, context: MaterialRowContext, availability: Availability): PeekCard {
  const host = safeWebUrl(material.resource?.record.url ?? material.route?.record.url)?.hostname.replace(/^www\./, '');
  const source = sourceOf(context, material);
  return {
    title: material.title,
    text: material.why ?? (material.detail ? readableReason(material.detail).lead : null),
    facts: ([
      ['Pages', placeWords(material.locator) ?? ''],
      ['From', source ? asLabel(source) : ''],
      ['Kept', availability.kind === 'remote' && host ? host : whereLabel(availability)],
      ['Used', material.uses.some(Boolean) ? usedInWords(material.uses) : ''],
    ] as const).filter(([, value]) => value),
  };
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
  if (marks.compact) icon(target.createSpan({ cls: 'sd-mrow-glyph' }), type.icon);
  else materialObject(target.createSpan({ cls: 'sd-mrow-tile' }), material.type, sourceOf(context, material));
  const body = target.createSpan({ cls: 'sd-mrow-body' });
  const titleLine = body.createSpan({ cls: 'sd-mrow-title-line' });
  titleLine.createSpan({ cls: 'sd-mrow-title', text: material.title });
  if (marks.bestFit) tag(titleLine, hasMaterialAccess(context, material) ? 'Best fit' : 'Best topic match');
  if (marks.alternative) tag(titleLine, 'Available alternative', 'accent');
  if (material.picked) tag(titleLine, 'Your pick', 'accent');
  if (!multiAssignment && availability.kind === 'local-missing') tag(titleLine, 'Copy missing', 'warning');
  if (!multiAssignment && availability.kind === 'remote') tag(titleLine, 'Web link');
  const place = multiAssignment
    ? `${stageAssignments.length} assignments`
    : placeWords(material.locator) ?? (!context.stage && placementVariants(material).length > 1 ? 'pages vary by stage' : null);
  // A course's own files need no origin: their type already says whose they are.
  const origin = material.course ? null : originOf(context, material);
  const says = marks.compact
    ? [type.singular, place ?? origin].filter(Boolean).join(', ')
    : material.why ?? [origin, place].filter(Boolean).join(', ');
  if (says) body.createSpan({ cls: 'sd-mrow-says', text: says });
  peek(target, () => materialPeek(material, context, availability));

  // Practice that lives in named notes gets those notes as links, so nobody
  // has to decode an id range (UI audit STG-02). The locator stays as written.
  const named = opener ? [] : namedNotes(material.locator, (id) => context.view.plugin.store.get(id));
  if (!multiAssignment && !opener && !named.length && availability.kind === 'none') {
    tag(titleLine, 'No registered copy or link', 'warning');
    target.setAttr('aria-label', `Details for ${material.title} · No registered copy or link`);
  }
  if (named.length) {
    const list = row.createDiv({ cls: 'sd-mrow-named', attr: { role: 'group', 'aria-label': `Notes named by ${material.title}` } });
    list.createSpan({ cls: 'sd-row-facts', text: 'Named here' });
    for (const note of named) {
      const link = button(list, note.title, () => context.view.plugin.nav.openRecord(note.record), 'tertiary');
      link.addClass('sd-link');
      link.setAttr('aria-label', `Open note: ${note.title}`);
    }
  }

  const right = main.createSpan({ cls: 'sd-mrow-right' });
  if (!marks.compact) {
    const use = right.createSpan({ cls: 'sd-mrow-use' });
    const stages = stageWords(material.uses);
    if (stages) use.createSpan({ cls: 'sd-mrow-stages', text: stages });
    if (!marks.typed) use.createSpan({ cls: 'sd-mrow-kind', text: marks.purpose && marks.purpose !== type.singular ? `${type.singular}, ${marks.purpose.toLowerCase()}` : type.singular });
  }
  const expand = right.createEl('button', {
    cls: 'sd-mrow-expand is-clickable',
    attr: { type: 'button', ...disclosure, 'aria-label': `${isOpen ? 'Hide' : 'Show'} details: ${material.title}` },
  });
  const chevron = expand.createSpan();
  icon(chevron, 'chevron-down');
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
      const loc = placeWords(assignment.locator) ?? shortLocator(assignment.locator);
      copy.createSpan({
        cls: 'sd-mrow-assignment-label',
        text: loc ?? `Assignment ${index + 1}`,
      });
      if (assignment.why) {
        copy.createSpan({ cls: 'sd-mrow-assignment-why', text: assignment.why });
      }
      const placed = materialForPlacement(material, assignment);
      const pOpener = openerOf(context, placed);
      const access = availabilityOf(context, placed);
      if (access.kind === 'local-missing') tag(copy, 'Copy missing', 'warning');
      if (!pOpener && access.kind === 'none') {
        const notes = namedNotes(assignment.locator, (id) => context.view.plugin.store.get(id));
        if (!notes.length) tag(copy, 'No registered copy or link', 'warning');
        for (const note of notes) button(item, note.title, () => context.view.plugin.nav.openRecord(note.record), 'tertiary');
      }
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

/** One assignment's longer reason, without the sentence already above it. */
function renderReason(parent: HTMLElement, detail: string, shown: string | null | undefined): void {
  const reason = readableReason(detail);
  if (reason.lead !== shown) parent.createEl('p', { cls: 'sd-mrow-rationale', text: reason.lead });
  if (!reason.parts.length) return;
  const facts = parent.createDiv({ cls: 'sd-mrow-facts' });
  for (const [label, text] of reason.parts) fact(facts, label, text);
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
        text: assignment.locator ?? `Assignment ${index + 1}`,
      });
      if (assignment.why) {
        card.createEl('p', { cls: 'sd-mrow-rationale', text: assignment.why });
      }
      if (assignment.detail && assignment.detail !== assignment.why) renderReason(card, assignment.detail, assignment.why);
      if (routeId) renderRouteSpan(card, deps, routeId, spanPlacement);
      const pActions = card.createDiv({ cls: 'sd-mrow-actions' });
      if (pOpener) {
        const btn = button(pActions, pOpener.label, () => pOpener.go(), 'quiet');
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
    fact(facts, 'Kept', [whereLabel(availability), url?.hostname.replace(/^www\./, '')].filter(Boolean).join(', '));
    fact(facts, 'From', source ? asLabel(source) : null);
    fact(facts, 'Used', usedInWords(material.uses));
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
  const reason = material.detail && !(compact && material.detail === material.why) ? readableReason(material.detail) : null;
  if (reason) details.createEl('p', { cls: 'sd-mrow-rationale', text: reason.lead });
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
      list.createEl('li', { text: parts.join(': ') });
    }
  }
  const url = safeWebUrl(material.resource?.record.url ?? material.route?.record.url);
  fact(facts, 'Kept', [whereLabel(availability), url?.hostname.replace(/^www\./, '')].filter(Boolean).join(', '));
  fact(facts, 'From', source ? asLabel(source) : null);
  fact(facts, 'Used', usedInWords(material.uses));
  for (const [label, text] of reason?.parts ?? []) fact(facts, label, text);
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
  if (opener) { button(actions, opener.label, () => opener.go(), 'quiet'); actionCount += 1; }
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
