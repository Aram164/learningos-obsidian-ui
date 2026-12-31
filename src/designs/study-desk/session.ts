/**
 * Working on one stage: an open book. The left page is what to take up, the right
 * page is what proves it. The lecture's road lies above it, and the edges of the
 * book show how many stages are behind you and how many are left.
 */
import { button, disclosure, icon, overflowMenu, plural } from '../../components';
import { openLabelFor, renderPageHint } from '../../features/page-hint';
import { currentWorkResource, type StageResourceView } from '../../features/stage-resources';
import { placeWords } from '../../features/unit/material-words';
import { routeForResource } from '../../features/unit/material-card';
import { materialTypeDef } from '../../features/unit/material-purpose';
import { nextOpenStage, type StageRecordView } from '../../features/unit/model';
import { openMaterialComparison, runStageAction, stageActionFor, stageMenuItems } from '../../features/unit/stage';
import { asLabel, asString, asText } from '../../projection/readers';
import { materialObject } from './objects';
import { chevron, deskHead, deskPage, deskRow, pullDown, stageName, toolButton } from './parts';
import { peek } from './peek';
import { conceptPeeks } from './peek-cards';
import { placedMaterial, renderSessionMaterials } from './stage-materials';
import { placementOpener, showMode, showStageMaterials, stageLook, stageMaterials, unitCrumbs, type UnitContext } from './unit-context';

/** The most page edges drawn on one side of the book. */
const EDGES = 6;

export function renderSession(context: UnitContext): void {
  const { view, unit, studyMap, stage, expected } = context;
  const position = Math.max(studyMap.stages.findIndex((row) => row.id === stage.id), 0);
  const root = deskPage(view.contentEl, 'session', view.plugin.store);
  const actions = deskHead(root, unitCrumbs(context, `Stage ${position + 1}`), view);
  toolButton(actions, 'square-pen', 'Write a note', () => view.plugin.openUnitNote(unit.record, studyMap.record));
  const identity = `${unit.id}:${stage.id}`;
  const returnFocus = () => {
    const current = view.contentEl.querySelector?.<HTMLElement>('[data-session-stage]');
    if (current?.getAttribute('data-session-stage') !== identity) return null;
    return view.contentEl.querySelector<HTMLElement>('.sd-toolbar .los-overflow-trigger') ?? current;
  };
  overflowMenu(actions, [
    ['Materials for this stage', () => showStageMaterials(context)],
    ['Compare its materials', () => openMaterialComparison(view, unit, stage, expected, returnFocus)],
    ['All stages', () => showMode(context, 'plan')],
    ...stageMenuItems(view, unit, stage, expected),
  ], 'More for this stage');
  button(actions, 'End session', () => view.plugin.reviewSessionEnd(), 'quiet');

  renderLine(root, context, position);

  const book = root.createDiv({ cls: 'sd-book-spread' });
  book.style.setProperty('--sd-read', String(Math.min(position, EDGES)));
  book.style.setProperty('--sd-left', String(Math.min(studyMap.stages.length - 1 - position, EDGES)));
  const left = book.createDiv({ cls: 'sd-page-left' });
  const right = book.createDiv({ cls: 'sd-page-right' });
  const opens = renderWork(left, context);
  renderPager(left, context, position);
  renderProof(right, context, opens);
}

/* ─────────────────────────── the road, lying down ───────────────────────── */

function renderLine(root: HTMLElement, context: UnitContext, position: number): void {
  const { view, studyMap, stage } = context;
  const { stages } = studyMap;
  const strip = root.createDiv({
    cls: `sd-strip${stages.length > 5 ? ' is-long' : ''}${stages.length > 10 ? ' is-dense' : ''}`,
    attr: { role: 'group', 'aria-label': 'Stages in this lecture' },
  });
  stages.forEach((row, index) => {
    const look = stageLook(row, stage.id);
    const shown = row.id === stage.id;
    if (index) strip.createSpan({ cls: 'sd-strip-line', attr: { 'aria-hidden': 'true' } });
    const state = look.done ? 'done' : look.tag?.toLowerCase() ?? '';
    const tab = strip.createEl('button', {
      cls: `sd-strip-tab is-clickable${shown ? ' is-current' : ''}${look.done ? ' is-done' : ''}${Math.abs(index - position) <= 1 ? ' is-near' : ''}`,
      attr: { type: 'button', 'aria-pressed': String(shown), 'aria-label': [`Stage ${index + 1}`, stageName(row.title), state].filter(Boolean).join(', ') },
    });
    const ring = tab.createSpan({ cls: 'sd-strip-ring' });
    if (look.done && !shown) icon(ring.createSpan(), 'check');
    else ring.createSpan({ text: String(index + 1) });
    tab.createSpan({ cls: 'sd-strip-title', text: stageName(row.title) });
    tab.addEventListener('click', () => { if (!shown) void view.selectStage(row.id); });
    if (!shown) {
      peek(tab, () => ({
        title: stageName(row.title),
        text: row.objective,
        facts: ([
          ['Stage', [`${index + 1} of ${stages.length}`, state].filter(Boolean).join(', ')],
          ['Materials', row.resources.length ? plural(row.resources.length, 'material') : ''],
        ] as const).filter(([, value]) => value),
      }), 'below');
    }
  });

  // In a narrow pane the line gives way to one pull-down.
  const picker = root.createDiv({ cls: 'sd-compact-stage-picker' });
  pullDown(picker, 'Go to stage', stages.map((row, index) => [row.id, `${index + 1}. ${stageName(row.title)}`, `Stage ${index + 1}: ${stageName(row.title)}`]),
    stage.id, (id) => { if (id && id !== stage.id) void view.selectStage(id); }).addClass('sd-compact-stage-select');
}

function renderPager(page: HTMLElement, context: UnitContext, position: number): void {
  const { view, studyMap: { stages } } = context;
  const pager = page.createDiv({ cls: 'sd-leaf-foot sd-pager' });
  const step = (row: StageRecordView | undefined, label: string, glyph: string) => {
    if (row) toolButton(pager, glyph, label, () => view.selectStage(row.id)).addClass('sd-pager-step');
  };
  step(stages[position - 1], 'Previous stage', 'chevron-left');
  pager.createSpan({ cls: 'sd-row-facts', text: `Stage ${position + 1} of ${stages.length}` });
  step(stages[position + 1], 'Next stage', 'chevron-right');
}

/* ────────────────────────────── the left page ───────────────────────────── */

/** What to take up. Returns the button that opens the first material, if it can be opened. */
function renderWork(page: HTMLElement, context: UnitContext): HTMLButtonElement | null {
  const { stage } = context;
  const { tag, done } = stageLook(stage, stage.id);
  page.createEl('h1', { cls: 'sd-title', text: stageName(stage.title), attr: { tabindex: '-1', 'data-session-stage': `${context.unit.id}:${stage.id}` } });
  const word = done ? 'Done' : tag;
  if (word) page.createSpan({ cls: `sd-tag${done ? ' is-success' : ''}`, text: word });
  if (stage.objective) page.createEl('p', { cls: 'sd-lede', text: stage.objective });
  const current = currentWorkResource(stage.resources);
  const opens = current ? renderStart(page, context, current) : null;
  if (!current) {
    page.createEl('p', {
      cls: 'sd-quiet',
      text: stage.resources.length
        ? 'Nothing is required here. What is below is there to help.'
        : 'No material is placed on this stage. The lecture’s own materials are in the menu at the top.',
    });
  }
  renderSessionMaterials(page, stageMaterials(context, stage), current);
  return opens;
}

function renderStart(page: HTMLElement, context: UnitContext, current: StageResourceView): HTMLButtonElement | null {
  const { view, stage } = context;
  const material = placedMaterial(context.materials(), stage.id, current);
  const card = page.createDiv({ cls: 'sd-card sd-start-card' });
  const line = card.createDiv({ cls: 'sd-start-line' });
  if (material) materialObject(line, material.type, material.sourceId ? view.plugin.store.get(material.sourceId) : null);
  const copy = line.createDiv({ cls: 'sd-row-copy' });
  copy.createSpan({ cls: 'sd-here', text: 'Start here' });
  copy.createEl('strong', { cls: 'sd-row-title', text: current.label });
  copy.createDiv({
    cls: 'sd-row-facts',
    text: [material ? materialTypeDef(material.type).singular : '', placeWords(current.locator)].filter(Boolean).join(', '),
  });
  const open = placementOpener(context, current);
  let opens: HTMLButtonElement | null = null;
  if (open) {
    const label = openLabelFor(open.record);
    opens = button(line, label.replace(' in default app', ''), () => open.go(), 'cta');
    if (label.endsWith(' in default app')) {
      opens.addClass('sd-tip');
      opens.setAttr('aria-label', label);
    }
    // A PDF app takes no page, so the page stays on screen beside the open (UI audit MAT-01).
    renderPageHint(copy, open.record, (text) => view.plugin.copyText(text));
  }
  const why = asText(current.record.angle) ?? routeForResource(current, context.options)?.angle ?? null;
  if (why) card.createEl('p', { cls: 'sd-note', text: why });
  return opens;
}

/* ────────────────────────────── the right page ──────────────────────────── */

const FROM_MEMORY = /^reproduce without notes:\s*/i;

function sameWords(left: string, right: string): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return plain(left) === plain(right);
}

/** Most plans ask to reproduce the stage's own sentence. It stands on the left page already, so it is named, not repeated. */
function proofWords(criterion: string, objective: string | null): readonly [string, string | null] {
  return objective && FROM_MEMORY.test(criterion) && sameWords(criterion.replace(FROM_MEMORY, ''), objective)
    ? ['Reproduce it without notes', 'The sentence under the title']
    : [criterion, /\b(?:the )?remaining \d+\s*[.!?]?$/i.test(criterion)
      ? 'This criterion gives a count without naming the remaining items. Check the original assignment before marking it done.'
      : null];
}

/**
 * The proof page. Ticks are the interface's own working state: they never reach
 * Core and they do not gate Complete, which Core alone decides.
 */
function renderProof(page: HTMLElement, context: UnitContext, opens: HTMLButtonElement | null): void {
  const { view, unit, studyMap, stage, expected } = context;
  const { done } = stageLook(stage, stage.id);
  const total = stage.doneWhen.length;
  const leaf = page.createDiv({ cls: 'sd-leaf' });
  const head = leaf.createDiv({ cls: 'sd-leaf-head' });
  head.createEl('h2', { cls: 'sd-heading', text: done ? 'What it asked for' : opens ? 'Then close it and prove it' : 'What proves this stage' });
  const tally = head.createDiv({ cls: 'sd-row-facts sd-proof-tally', attr: { 'aria-live': 'polite' } });
  const foot = page.createDiv({ cls: 'sd-leaf-foot sd-foot-actions' });
  let complete: HTMLButtonElement | null = null;
  const marks = done ? [] : view.plugin.getDoneWhen(unit.id, stage.id, stage.doneWhen);
  const refresh = () => {
    const ticked = marks.filter(Boolean).length;
    const rule = total === 1 ? 'The stage is finished when it is true.' : total === 2 ? 'The stage is finished when both are true.' : `The stage is finished when all ${total} are true.`;
    tally.setText(!total ? 'This stage names no proof.' : done ? 'You finished this stage.' : ticked ? `${ticked} of ${total}. ${rule}` : rule);
    // One filled action: Open until the proofs are all true, then Complete.
    const ready = !done && (total > 0 ? ticked === total : !opens);
    complete?.toggleClass('los-btn--cta', ready);
    opens?.toggleClass('los-btn--cta', !ready && !done);
  };
  if (total && done) {
    const criteria = leaf.createEl('ul', { cls: 'sd-proof-criteria' });
    for (const criterion of stage.doneWhen) {
      const [says, under] = proofWords(criterion, stage.objective);
      const item = criteria.createEl('li', { cls: 'sd-reading', text: says });
      if (under) item.createDiv({ cls: 'sd-row-facts', text: under });
    }
  } else if (total) {
    const proofs = leaf.createDiv({ cls: 'sd-proofs' });
    stage.doneWhen.forEach((criterion, index) => {
      const [says, under] = proofWords(criterion, stage.objective);
      const row = proofs.createEl('label', { cls: `sd-proof${marks[index] ? ' is-checked' : ''}` });
      const box = row.createEl('input', { attr: { type: 'checkbox' } });
      box.checked = Boolean(marks[index]);
      if (marks[index]) box.setAttr('checked', 'checked');
      const copy = row.createSpan({ cls: 'sd-row-copy' });
      copy.createSpan({ cls: 'sd-reading', text: says });
      if (under) copy.createSpan({ cls: 'sd-row-facts', text: under });
      box.addEventListener('change', () => {
        marks[index] = box.checked;
        view.plugin.setDoneWhen(unit.id, stage.id, index, box.checked, stage.doneWhen);
        row.toggleClass('is-checked', box.checked);
        refresh();
      });
    });
  }
  renderAround(leaf, context);

  const next = nextOpenStage(studyMap.stages, stage.id);
  if (done && next) button(foot, `Next: stage ${studyMap.stages.indexOf(next) + 1}, ${stageName(next.title)}`, () => view.selectStage(next.id), 'cta');
  else if (done) button(foot, 'Back to all stages', () => showMode(context, 'plan'), 'cta');
  else {
    const action = stageActionFor(stage);
    complete = button(foot, action.label, () => runStageAction(view, unit, stage, expected));
  }
  refresh();
}

/** What belongs to the stage besides the work: its concepts, your note, and what happened to it. */
function renderAround(leaf: HTMLElement, context: UnitContext): void {
  const { view, unit, studyMap, stage } = context;
  const { store, nav } = view.plugin;
  const list = leaf.createDiv({ cls: 'sd-around' });
  const line = (label: string, says: string, go: () => unknown) => {
    const row = deskRow(list, 'sd-around-row', `${label ? `${label}: ` : ''}${says}`, go);
    row.createSpan({ cls: 'sd-around-label', text: label });
    row.createSpan({ cls: 'sd-row-copy', text: says });
    chevron(row);
    return row;
  };
  const concepts = stage.concepts.flatMap((id) => {
    const record = store.get(id);
    return record ? [{ id, label: asLabel(record) }] : [];
  });
  const card = conceptPeeks(store);
  concepts.forEach(({ id, label }, index) => {
    const row = line(index ? '' : concepts.length > 1 ? 'Concepts' : 'Concept', label, () => nav.openAtlas({ concept: id, lens: 'prerequisites' }));
    peek(row, () => card(id));
  });
  const { text } = view.plugin.getUnitNoteDraft(unit.id, studyMap.stages.map((row) => row.record));
  const draft = typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : '';
  line('Note', draft ? draft.slice(0, 180) : 'Write a takeaway while you work', () => view.plugin.openUnitNote(unit.record, studyMap.record));
  // Only a stage with files, an open detour or feedback has something to unfold here.
  const past = stage.attachments.length || stage.sourceFeedback.length
    || studyMap.detours.some((row) => asString(row.spawned_by_stage) === stage.id);
  if (past) view.renderStageContext(disclosure(leaf, 'Files and history of this stage', 'sd-fold'), unit, studyMap, stage);
}
