import { Modal, type App } from 'obsidian';
import { makeModalAccessible } from '../../accessibility/modal';
import { button, localFilePath } from '../../components';
import type { PlanTemplate } from '../../contracts/plan-template';
import type { UnitMapImportPreviewV1 } from '../../contracts/generated/responses.types';
import type { UnitMapImportOverrides, UnitMapImportReview } from '../../gateway-client';
import { asString, errorMessage, isRecord } from '../../projection/readers';
import type { MaterialOptionView, StudyMapView } from './model';

function stageIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((row) => asString(row)).filter((row): row is string => Boolean(row))
    : [];
}

function resourceName(row: unknown): string {
  if (!isRecord(row)) return 'an unnamed row';
  return asString(row.label) ?? asString(row.id) ?? 'an unnamed row';
}

/**
 * Render Core's preflight answer, in Core's own terms.
 *
 * The diff is the producer's; this names its fields and counts them, and
 * never restates a rule or computes a consequence of its own. A shape it does
 * not recognise is reported as unreadable rather than rendered as "no
 * changes" — an empty review that looks like a clean one is exactly the
 * failure a preflight exists to prevent.
 */
export function renderImportDiff(
  root: HTMLElement,
  answer: unknown,
  stageTitles: ReadonlyMap<string, string> = new Map(),
): boolean {
  root.empty();
  const payload = isRecord(answer) ? answer : null;
  const diff = payload && isRecord(payload.diff) ? payload.diff : null;
  if (!diff || !Array.isArray(diff.stages_after) || !Array.isArray(diff.content_changes)
    || !Array.isArray(diff.map_changes)
    || !diff.stages_after.every(v => typeof v === 'string' && v.length > 0)
    || payload?.canonical_files_written !== 0) {
    root.createDiv({
      cls: 'los-muted',
      text: 'LearningOS answered in a shape this version cannot read. Do not '
        + 'import on the strength of an unread check.',
    });
    return false;
  }
  const added = stageIds(diff.stages_added);
  const retired = stageIds(diff.stages_retired);
  const preserved = stageIds(diff.preserved_stage_state);
  const after = stageIds(diff.stages_after);
  const before = stageIds(diff.stages_before);
  const replacement = diff.replacement === true;
  const named = (id: string) => stageTitles.get(id) ?? id;
  const order = (ids: readonly string[]) => ids.map(named).join(' → ');

  root.createDiv({
    cls: 'los-kicker',
    text: diff.structural_reason ? 'This adjusts the current map'
      : replacement ? 'This replaces the current map' : 'This creates the first map',
  });
  const list = root.createEl('ul', { cls: 'los-map-import-diff' });
  const line = (text: string) => list.createEl('li', { text });

  if (diff.structural_reason) line(`Reason: ${String(diff.structural_reason)}`);
  if (replacement && order(before) !== order(after)) line(`Previous order: ${order(before)}.`);
  line(`Resulting order: ${order(after)}.`);
  line(`${after.length} stage${after.length === 1 ? '' : 's'} after the import.`);
  if (added.length) line(`Adds: ${added.join(', ')}.`);
  if (retired.length) line(`Retires: ${retired.join(', ')}.`);
  if (!added.length && !retired.length && replacement) {
    line('No stage is added or retired.');
  }
  if (diff.relative_order_changed === true) {
    const reason = asString(diff.intentional_reorder_reason);
    line(`Relative order of surviving stages changes${reason ? `: ${reason}` : ''}.`);
  }
  if (preserved.length) {
    line(`Recorded work carried forward on ${preserved.length} stage`
      + `${preserved.length === 1 ? '' : 's'}.`);
  }
  const resume = asString(diff.resume_stage);
  if (resume) line(`Resumes at ${named(resume)}.`);
  const reset = asString(diff.state_reset_reason);
  if (reset) line(`Recorded stage state is reset: ${reset}.`);
  const evidence = stageIds(diff.retired_stage_evidence);
  if (evidence.length) {
    line(`Evidence exists on retired stage${evidence.length === 1 ? '' : 's'}: `
      + `${evidence.join(', ')}.`);
  }
  for (const value of diff.resource_changes === undefined ? [] : diff.resource_changes as unknown[]) {
    if (!isRecord(value) || typeof value.stage_id !== 'string' || !Array.isArray(value.added)
      || !Array.isArray(value.removed)) return false;
    const stage = named(value.stage_id);
    for (const row of value.added) line(`Adds to ${stage}: ${resourceName(row)}.`);
    for (const row of value.removed) line(`Removes from ${stage}: ${resourceName(row)}.`);
    if (value.reordered === true) line(`Reorders resources in ${stage}.`);
  }
  for (const value of [...diff.content_changes, ...diff.map_changes]) {
    if (!isRecord(value) || ('stage_id' in value && typeof value.stage_id !== 'string') || typeof value.field !== 'string'
      || !('before' in value) || !('after' in value)) return false;
    const change = root.createEl('details');
    const owner = typeof value.stage_id === 'string' ? named(value.stage_id) : 'Map';
    change.createEl('summary', { text: `${owner}: ${value.field.replaceAll('_', ' ')}` });
    change.createEl('div', { text: 'Before' });
    change.createEl('pre', { text: JSON.stringify(value.before, null, 2) });
    change.createEl('div', { text: 'After' });
    change.createEl('pre', { text: JSON.stringify(value.after, null, 2) });
  }
  const written = payload?.canonical_files_written;
  root.createDiv({
    cls: 'los-micro los-muted',
    text: written === 0
      ? 'Checked only — nothing was written.'
      : 'LearningOS did not confirm this was a no-write check.',
  });
  return true;
}

/**
 * Apply a study map that has already been reviewed.
 *
 * The SOP gates curriculum plan creation behind a coverage audit
 * (`system/PLAN-CREATION-SOP.md`, Gate 1), and that gate is deliberately a
 * human one. So this dialog does not author a plan: it names the standard the
 * importer will enforce — read from Core, not restated here — and hands one
 * reviewed file to `unit.map.import`, which refuses it whole if it does not
 * meet that standard. Nothing is written by the interface, and nothing
 * partial can land.
 *
 * **Two steps, because naming a file is not approving an import.** Check runs
 * Core's no-write preflight and renders the concrete diff — which stages
 * arrive, which retire, whether the relative order changed, what recorded work
 * is carried forward. Import then applies those same exact bytes. The learner
 * approves *that diff*, and that is what makes this an explicit review rather
 * than a file picker with consequences; it is also what admits the write to a
 * direct gesture at all (review `workbench/audits/repair-review-2026-09-13`,
 * D1). Editing the path after a check discards it: the approval belongs to the
 * bytes that were shown, never to the field.
 */
export class UnitMapImportModal extends Modal {
  private restoreAccessibility: (() => void) | null = null;

  constructor(
    app: App,
    private readonly options: {
      unitId: string;
      unitTitle: string;
      /** True when the unit already has a current map, so this is a replace. */
      replacing: boolean;
      template?: () => Promise<PlanTemplate>;
      preview?: (
        file: string,
        replace: boolean,
        overrides?: UnitMapImportOverrides,
      ) => Promise<UnitMapImportPreviewV1>;
      check: (
        file: string,
        replace: boolean,
        overrides?: UnitMapImportOverrides,
      ) => Promise<UnitMapImportReview>;
      submit: (review: UnitMapImportReview) => Promise<unknown>;
    },
  ) { super(app); }

  /** The exact bytes a rendered preflight approved, or null before one ran. */
  private checked: UnitMapImportReview | null = null;
  private reviewGeneration = 0;

  onOpen(): void {
    const { replacing, unitTitle } = this.options;
    const root = this.contentEl;
    root.empty();
    root.addClass('los-root', 'los-map-import-modal');
    const heading = root.createEl('h2', {
      text: replacing ? 'Replace study map' : 'Import study map',
    });
    heading.id = 'los-map-import-heading';
    /* UI audit REV-03/REV-04: the dialog reads in the order it is used —
     * choose the file, check it, import it. What the file must contain is
     * help, kept one click away rather than leading the dialog. */
    root.createEl('p', {
      cls: 'los-muted',
      text: replacing
        ? `${unitTitle} already has a current map. Choose the reviewed replacement, check it, and review the changes and the recorded work carried forward before replacing it.`
        : `Choose the reviewed study map for ${unitTitle}. Check shows exactly what would change and writes nothing; Import map applies that change.`,
    });

    const field = root.createDiv({ cls: 'los-map-import-field' });
    field.createEl('label', { text: 'Reviewed map file (.yaml)', attr: { for: 'los-map-import-file' } });
    const file = field.createEl('input', {
      attr: { type: 'text', id: 'los-map-import-file', 'aria-describedby': 'los-map-import-hint' },
    });
    file.placeholder = 'Choose the file, or paste its full path';
    const chooser = field.createEl('input', {
      cls: 'los-map-import-chooser',
      attr: { type: 'file', accept: '.yaml,.yml', tabindex: '-1', 'aria-hidden': 'true' },
    });
    const choose = button(field, 'Choose reviewed YAML…', () => chooser.click(), 'quiet');
    choose.addClass('los-map-import-choose');
    const hint = field.createDiv({
      cls: 'los-micro los-map-import-hint',
      text: 'Choose a reviewed YAML file. Check runs only once a file is named.',
      attr: { id: 'los-map-import-hint' },
    });

    const help = root.createEl('details', { cls: 'los-map-import-help' });
    help.createEl('summary', { text: 'What the file must contain' });
    const standard = help.createDiv({
      cls: 'los-muted los-plan-standard',
      attr: { 'aria-live': 'polite' },
    });
    standard.setText('Reading the plan template from LearningOS…');
    if (!replacing) {
      help.createEl('p', {
        cls: 'los-muted',
        text: 'The coverage audit stays where the SOP puts it; this applies its result.',
      });
    }

    this.restoreAccessibility = makeModalAccessible(root, {
      close: () => this.close(),
      hostClass: 'los-modal--map-import',
      initialFocus: () => file,
      labelledBy: heading.id,
    });

    const overridesPanel = root.createDiv({ cls: 'los-map-import-overrides is-hidden' });
    const reorderField = overridesPanel.createDiv({ cls: 'los-map-import-field is-hidden' });
    reorderField.createEl('label', { text: 'Reason for reordering surviving stages (required)' });
    const reorderReason = reorderField.createEl('input', { attr: { type: 'text' } });
    reorderReason.placeholder = 'Why surviving stages are reordered in this revision';

    const resetField = overridesPanel.createDiv({ cls: 'los-map-import-field is-hidden' });
    const resetLabel = resetField.createEl('label', { text: 'Reason to reset preserved stage and map state' });
    const resetReason = resetField.createEl('input', { attr: { type: 'text' } });
    resetReason.placeholder = 'Required only when discarding preserved stage state or detours';

    const retireField = overridesPanel.createDiv({ cls: 'los-map-import-field is-hidden' });
    retireField.createEl('label', { text: 'Stages to retire (check each explicitly)' });
    const retireStagesList = retireField.createDiv({ cls: 'los-map-import-retire-list' });
    const retireReasonLabel = retireField.createEl('label', { text: 'Reason for retiring removed stages (required)' });
    const retireReason = retireField.createEl('input', { attr: { type: 'text' } });
    retireReason.placeholder = 'What happened to the work on retired stages';
    const retireCheckboxes = new Map<string, HTMLInputElement>();

    const status = root.createDiv({ cls: 'los-draft-status', attr: { 'aria-live': 'polite' } });
    // The outcome leads in one plain sentence; Core's exact refusal stays one
    // click away, collapsed, so the rule that failed is never lost.
    const diagnosticsSlot = root.createDiv({ cls: 'los-map-import-diagnostics-slot' });
    const showStatus = (message: string, raw: string | null = null) => {
      status.setText(message);
      diagnosticsSlot.empty();
      if (!raw) return;
      const diagnostics = diagnosticsSlot.createEl('details', { cls: 'los-map-import-diagnostics' });
      diagnostics.createEl('summary', { text: 'Technical details' });
      diagnostics.createEl('pre', { cls: 'los-map-import-diagnostics-text', text: raw });
    };
    const preview = root.createDiv({
      cls: 'los-map-import-preview', attr: { 'aria-live': 'polite' },
    });
    const actions = root.createDiv({ cls: 'los-actions los-map-import-actions' });

    let submitting = false;
    let submit: HTMLButtonElement;
    const runSubmit = async () => {
      if (submitting) return;
      const path = file.value.trim();
      if (!path || !this.checked || path !== this.checked.file) {
        status.setText('Check the file first; the import applies the diff you were shown.');
        return;
      }
      submitting = true;
      submit.disabled = true;
      status.setText('Importing…');
      try {
        await this.options.submit(this.checked);
        this.close();
      } catch (error: unknown) {
        submitting = false;
        this.checked = null;
        submit.disabled = true;
        // Core's refusal names which rule failed. Keeping it verbatim is the
        // point: a rejected import is the gate working, and the learner needs
        // to know whether to fix the file or the audit.
        showStatus('Study map import did not complete. Check the file again before retrying.',
          errorMessage(error));
      }
    };

    const invalidateReview = (message: string) => {
      this.reviewGeneration += 1;
      this.checked = null;
      submit.disabled = true;
      preview.empty();
      showStatus(message);
    };

    const readOverrides = (): UnitMapImportOverrides => {
      const retireStages = [...retireCheckboxes.entries()]
        .filter(([, input]) => input.checked)
        .map(([stageId]) => stageId);
      const reorder = reorderReason.value.trim();
      const reset = resetReason.value.trim();
      const reason = retireReason.value.trim();
      return {
        ...(reorder ? { intentionalReorder: reorder } : {}),
        ...(reset ? { intentionalStateReset: reset } : {}),
        ...(retireStages.length > 0 ? { retireStages } : {}),
        ...(reason ? { retireReason: reason } : {}),
      };
    };

    const syncOverrideControls = (
      answer: UnitMapImportPreviewV1,
      currentOverrides: UnitMapImportOverrides,
    ) => {
      const decisions = answer.required_decisions;
      const showReorder = decisions.reorder_required || Boolean(currentOverrides.intentionalReorder);
      reorderField.toggleClass('is-hidden', !showReorder);

      const showReset = decisions.state_reset_required
        || decisions.state_reset_optional
        || Boolean(currentOverrides.intentionalStateReset);
      resetLabel.setText(
        decisions.state_reset_required
          ? 'Reason to reset preserved stage and map state (required)'
          : 'Reason to reset preserved stage and map state (optional — leave blank to preserve progress)',
      );
      resetField.toggleClass('is-hidden', !showReset);

      const retiredIds = [...new Set([
        ...(answer.diff.stages_retired ?? []),
        ...decisions.missing_retire_stages,
        ...(currentOverrides.retireStages ?? []),
      ])];
      const selectedSet = new Set(currentOverrides.retireStages ?? []);
      retireCheckboxes.clear();
      retireStagesList.empty();
      for (const stageId of retiredIds) {
        const option = retireStagesList.createEl('label', { cls: 'los-checkbox-row' });
        const box = option.createEl('input', { attr: { type: 'checkbox', value: stageId } });
        box.checked = selectedSet.has(stageId);
        box.addEventListener('change', () => invalidateReview('Replacement decisions changed — check again before importing.'));
        option.createSpan({ text: ` ${stageId}` });
        retireCheckboxes.set(stageId, box);
      }
      const showRetire = retiredIds.length > 0
        || decisions.retire_reason_required
        || Boolean(currentOverrides.retireReason);
      retireReasonLabel.setText(
        decisions.retire_reason_required || retiredIds.length > 0
          ? 'Reason for retiring removed stages (required)'
          : 'Reason for retiring removed stages',
      );
      retireField.toggleClass('is-hidden', !showRetire);
      overridesPanel.toggleClass('is-hidden', !showReorder && !showReset && !showRetire);
    };

    const resetOverrideControls = () => {
      reorderReason.value = '';
      resetReason.value = '';
      retireReason.value = '';
      retireCheckboxes.clear();
      retireStagesList.empty();
      reorderField.addClass('is-hidden');
      resetField.addClass('is-hidden');
      retireField.addClass('is-hidden');
      overridesPanel.addClass('is-hidden');
    };

    for (const input of [reorderReason, resetReason, retireReason]) {
      input.addEventListener('input', () => {
        invalidateReview('Replacement decisions changed — check again before importing.');
      });
    }

    const check = button(actions, 'Check map', async () => {
      const path = file.value.trim();
      if (!path) {
        hint.setText('Choose a reviewed YAML file first.');
        hint.addClass('is-error');
        file.focus();
        return;
      }
      const generation = ++this.reviewGeneration;
      this.checked = null;
      submit.disabled = true;
      check.disabled = true;
      showStatus('Checking — nothing is written…');
      const overrides = readOverrides();
      try {
        if (this.options.preview) {
          const previewAnswer = await this.options.preview(path, replacing, overrides);
          if (generation !== this.reviewGeneration || path !== file.value.trim()) return;
          syncOverrideControls(previewAnswer, overrides);
          if (!renderImportDiff(preview, previewAnswer)) {
            throw new Error('This preview could not be read completely. Check again before importing.');
          }
          if (!previewAnswer.can_apply) {
            showStatus(previewAnswer.problems.length
              ? 'This study map cannot be imported yet. No changes were made.'
              : 'Supply the required replacement reasons above and click Check again.',
            previewAnswer.problems.join('\n') || null);
            return;
          }
        }
        const answer = await this.options.check(path, replacing, overrides);
        if (generation !== this.reviewGeneration || path !== file.value.trim()) return;
        if (answer.file !== path || answer.unitId !== this.options.unitId
          || answer.replace !== replacing || !renderImportDiff(preview, answer.result)) {
          throw new Error('This review could not be read completely. Check again before importing.');
        }
        this.checked = { ...answer, overrides: answer.overrides ?? overrides };
        submit.disabled = false;
        showStatus('Study map check passed. Nothing was written. Review the change below, then import.');
      } catch (error: unknown) {
        if (generation !== this.reviewGeneration) return;
        this.checked = null;
        submit.disabled = true;
        preview.empty();
        showStatus('Study map check failed. No changes were made.', errorMessage(error));
      } finally {
        check.disabled = !file.value.trim();
      }
    });
    check.disabled = true;
    submit = button(actions, replacing ? 'Replace map' : 'Import map', () => { void runSubmit(); }, 'cta');
    submit.disabled = true;

    // The approval is to the bytes that were shown, so changing the path
    // withdraws it rather than silently carrying it to a different file.
    const pathChanged = () => {
      resetOverrideControls();
      invalidateReview(file.value.trim() ? 'File changed — check it again before importing.' : '');
      check.disabled = !file.value.trim();
      hint.removeClass('is-error');
      hint.setText(file.value.trim()
        ? 'Check map reads this file and writes nothing.'
        : 'Choose a reviewed YAML file. Check runs only once a file is named.');
    };
    file.addEventListener('input', pathChanged);
    chooser.addEventListener('change', () => {
      const chosen = chooser.files?.[0];
      const path = chosen ? localFilePath(chosen) : '';
      if (!chosen) return;
      if (!path) {
        hint.setText('This file has no readable local path. Paste its full path instead.');
        hint.addClass('is-error');
        file.focus();
        return;
      }
      file.value = path;
      pathChanged();
      check.focus();
    });

    button(actions, 'Cancel', () => this.close(), 'quiet');

    void this.describeStandard(standard);
  }

  private async describeStandard(standard: HTMLElement): Promise<void> {
    if (!this.options.template) {
      standard.setText(
        'This host cannot read the plan template; LearningOS still enforces it on import.',
      );
      return;
    }
    try {
      const template = await this.options.template();
      standard.setText(
        `The file must declare plan_template_version ${template.planTemplateVersion}, `
        + `carry stages numbered from one, and satisfy ${template.schema}. `
        + 'LearningOS refuses the whole import otherwise.',
      );
    } catch (error: unknown) {
      standard.setText(
        `Could not read the plan template: ${errorMessage(error)}. `
        + 'LearningOS still enforces it on import.',
      );
    }
  }

  onClose(): void {
    this.reviewGeneration += 1;
    this.checked = null;
    this.restoreAccessibility?.();
    this.restoreAccessibility = null;
    this.contentEl.empty();
  }
}


/** Stable-ID controls author a small intent; Core supplies the exact result. */
export class StructuralEditModal extends Modal {
  private restoreAccessibility: (() => void) | null = null;
  private checkedReview: UnitMapImportReview | null = null;
  constructor(app: App, private readonly options: {
    studyMap: StudyMapView;
    materials: readonly MaterialOptionView[];
    check: (edit: Record<string, unknown>) => Promise<UnitMapImportReview>;
    submit: (review: UnitMapImportReview) => Promise<unknown>;
    discard?: (review: UnitMapImportReview) => void;
  }) { super(app); }

  onOpen(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('los-root', 'los-map-import-modal');
    const heading = root.createEl('h2', { text: 'Adjust study plan' });
    heading.id = 'los-structural-heading';
    root.createEl('p', { text: 'Choose one change, check its exact result, then apply. Recorded work stays with its stage.' });
    const select = (label: string, rows: readonly (readonly [string, string])[]) => {
      const field = root.createEl('label', { cls: 'los-map-import-field', text: label });
      const input = field.createEl('select');
      for (const [value, text] of rows) input.createEl('option', { attr: { value }, text });
      input.value = rows[0]?.[0] ?? '';
      return input;
    };
    const action = select('Change', [
      ['stage_move', 'Move stage'],
      ['resource_move', 'Move resource within stage'],
      ['resource_insert', 'Insert material in stage'],
      ['resource_append', 'Append material to stage'],
    ]);
    this.restoreAccessibility = makeModalAccessible(root, {
      close: () => this.close(),
      hostClass: 'los-modal--map-import',
      initialFocus: () => action,
      labelledBy: heading.id,
    });
    const stage = select('Stage', this.options.studyMap.stages.map(s => [s.id, s.title]));
    const resource = select('Resource to move', []);
    const side = select('Position', [['before_id', 'Before'], ['after_id', 'After']]);
    const anchor = select('Relative to', []);
    const route = select('Material', this.options.materials.map(m => [m.routeId, m.title]));
    const kind = select('Activity', [['read', 'Read'], ['watch', 'Watch'], ['practise', 'Practice'], ['reference', 'Reference']]);
    const triage = select('Priority', [['helpful-now', 'Helpful now'], ['required-now', 'Required now'], ['reference-only', 'Reference only']]);
    const addsMaterial = () => action.value === 'resource_insert' || action.value === 'resource_append';
    const groundworkField = root.createEl('label', { cls: 'los-map-import-field', text: 'Groundwork note (optional)' });
    const groundwork = groundworkField.createEl('input', { attr: { type: 'text' } });
    groundwork.placeholder = 'Why this helps when it does not cover the stage topic';
    const reasonField = root.createEl('label', { cls: 'los-map-import-field', text: 'Reason for this change' });
    const reason = reasonField.createEl('input', { attr: { type: 'text' } });
    const status = root.createDiv({ attr: { 'aria-live': 'polite' } });
    const preview = root.createDiv();
    const actions = root.createDiv({ cls: 'los-actions' });
    let generation = 0;
    const dropChecked = () => {
      if (this.checkedReview) {
        try { this.options.discard?.(this.checkedReview); } catch { /* best-effort */ }
      }
      this.checkedReview = null;
    };
    const apply = button(actions, 'Apply reviewed change', async () => {
      if (!this.checkedReview) return;
      const approved = this.checkedReview;
      this.checkedReview = null;
      apply.disabled = true;
      try { await this.options.submit(approved); this.close(); }
      catch (error) { status.setText(errorMessage(error)); }
    }, 'cta');
    apply.disabled = true;
    const invalidate = () => {
      generation += 1; dropChecked(); apply.disabled = true; preview.empty();
      status.setText('Check this change before applying.');
    };
    const populate = () => {
      resource.empty(); anchor.empty();
      const selected = this.options.studyMap.stages.find(s => s.id === stage.value);
      const rows = selected?.resources.filter(r => asString(r.id)) ?? [];
      for (const row of rows) resource.createEl('option', { attr: { value: String(row.id) }, text: String(row.label || row.id) });
      if (action.value === 'stage_move') {
        for (const s of this.options.studyMap.stages) anchor.createEl('option', { attr: { value: s.id }, text: s.title });
      } else {
        for (const row of rows) anchor.createEl('option', { attr: { value: String(row.id) }, text: String(row.label || row.id) });
      }
      resource.value = String(rows[0]?.id ?? '');
      anchor.value = action.value === 'stage_move' ? (this.options.studyMap.stages[0]?.id ?? '') : String(rows[0]?.id ?? '');
      for (const field of [route, kind, triage, groundwork]) field.parentElement?.toggleClass('is-hidden', !addsMaterial());
      resource.parentElement?.toggleClass('is-hidden', action.value !== 'resource_move');
      for (const field of [side, anchor]) field.parentElement?.toggleClass('is-hidden', action.value === 'resource_append');
      invalidate();
    };
    action.addEventListener('change', () => {
      // An append without a chosen activity is a reference placement, not a
      // study obligation (Core's resource_append defaults, OPERATOR
      // boundary 2); explicit choices afterwards are preserved.
      if (action.value === 'resource_append') {
        kind.value = 'reference';
        triage.value = 'reference-only';
      }
      populate();
    });
    stage.addEventListener('change', populate);
    for (const field of [resource, side, anchor, route, kind, triage]) field.addEventListener('change', invalidate);
    for (const field of [groundwork, reason]) field.addEventListener('input', invalidate);
    button(actions, 'Check change', async () => {
      invalidate();
      const ticket = generation;
      const op: Record<string, unknown> = { stage_id: stage.value };
      if (action.value !== 'resource_append') op[side.value] = anchor.value;
      if (action.value === 'resource_move') op.resource_id = resource.value;
      if (addsMaterial()) {
        const note = groundwork.value.trim();
        op.resource = {
          id: `resource-ui-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
          kind: kind.value, scope_triage: triage.value,
          ...(note ? { node_scaffold_note: note } : {}),
          material_ref: { route_id: route.value, inherit: ['label', 'source_id', 'locator', 'angle', 'angle_detail'] },
        };
      }
      status.setText('Checking — nothing is written…');
      try {
        const review = await this.options.check({ reason: reason.value, [action.value]: op });
        if (ticket !== generation) { try { this.options.discard?.(review); } catch { /* best-effort */ } return; }
        const titles = new Map(this.options.studyMap.stages.map(s => [s.id, s.title] as const));
        if (!renderImportDiff(preview, review.result, titles)) {
          try { this.options.discard?.(review); } catch { /* best-effort */ }
          throw new Error('The complete review could not be read.');
        }
        this.checkedReview = review; apply.disabled = false;
        status.setText('Review the exact result below before applying.');
      } catch (error) { if (ticket === generation) status.setText(errorMessage(error)); }
    });
    button(actions, 'Cancel', () => this.close(), 'quiet');
    populate();
  }

  onClose(): void {
    if (this.checkedReview) {
      try { this.options.discard?.(this.checkedReview); } catch { /* best-effort */ }
      this.checkedReview = null;
    }
    this.restoreAccessibility?.(); this.restoreAccessibility = null; this.contentEl.empty();
  }
}
