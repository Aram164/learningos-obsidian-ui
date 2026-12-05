import { button } from '../../components';
import type { AppSurface } from '../../app/surface';
import type { ProjectionRecord } from '../../contracts/manifest';
import type { PracticeContextWire } from '../../contracts/generated/responses.types';
import { asLabel, asString, asStrings, errorMessage } from '../../projection/readers';

type PracticePlugin = Pick<
  AppSurface,
  'gateway' | 'mutate' | 'store' | 'openNoteAt' | 'revealContaining' | 'listMaterialFolder' | 'isMaterialFolder'
> & {
  readonly nav: Pick<AppSurface['nav'], 'openRecord'>;
};

type PracticeItem = PracticeContextWire['items'][number];
type SkippedEntry = NonNullable<PracticeContextWire['skipped']>[number];

/**
 * What a person can verify from this screen. `cross-checked` is left out:
 * it needs a stored independent comparison, which nothing produces yet, and
 * a typed digest would only pretend to be one.
 */
const METHODS = [
  ['source-matched', 'official-source', 'Match an official answer'],
  ['confirmed', 'explicit-review', 'Confirm the answer after review'],
  ['disputed', 'explicit-review', 'Mark the answer disputed'],
  ['unverified', 'explicit-review', 'Mark the answer unverified'],
] as const;

/** The reviewer this application records: the app is Aram's own gesture. */
const REVIEWER = 'aram';

/** Bounds on the PDF picker's walk of a folder source. */
const PICKER_DEPTH = 4;
const PICKER_LIMIT = 400;

/** Core's diagnostic reasons, said as what happened to the entry. */
const SKIP_REASONS: Readonly<Record<string, string>> = {
  'labeled item has no details answer': 'no answer block was found under this label',
  'duplicate label': 'the same label appears more than once',
  'orphan answer with no question': 'the key has an answer with no matching question',
  'question with no keyed answer': 'the question has no answer in the key',
  'empty prompt or solution': 'the question or its answer is empty',
  'malformed question or key': 'the question or its answer block is malformed',
  'multiple details answers': 'the question has more than one answer block',
  'multiple key formats': 'the note mixes two answer-key formats',
  'incomplete optional exam sections': 'the optional exam sections are incomplete',
  'unsupported markup': 'this note is not laid out as labelled exercises with answers',
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A short, answer-free title for an item: its question without the label
 * and inline emphasis markers. Core's `prompt` is the question only.
 */
export function practiceTitle(prompt: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let text = prompt.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
  text = text.replace(new RegExp(`^${escaped}\\b[.):]?\\s*(?:[—–-]\\s*)?`), '').trim();
  if (text.length > 96) text = `${text.slice(0, 95).trimEnd()}…`;
  return text || label;
}

type AnyField = Field<HTMLInputElement | HTMLSelectElement>;

interface Field<T extends HTMLInputElement | HTMLSelectElement> {
  readonly wrap: HTMLElement;
  readonly input: T;
  readonly error: HTMLElement;
}

let fieldSequence = 0;

function control<T extends 'input' | 'select'>(
  parent: HTMLElement,
  name: string,
  tag: T,
  hint?: string,
): Field<T extends 'input' ? HTMLInputElement : HTMLSelectElement> {
  const wrap = parent.createEl('label', { cls: 'los-atlas-practice-field' });
  wrap.createSpan({ text: name });
  const input = wrap.createEl(tag) as unknown as T extends 'input' ? HTMLInputElement : HTMLSelectElement;
  const id = `los-practice-field-${++fieldSequence}`;
  const described: string[] = [];
  if (hint) {
    wrap.createEl('span', { cls: 'los-micro los-atlas-practice-hint', text: hint, attr: { id: `${id}-hint` } });
    described.push(`${id}-hint`);
  }
  const error = wrap.createEl('span', { cls: 'los-atlas-practice-error', attr: { id: `${id}-error` } });
  error.hidden = true;
  described.push(`${id}-error`);
  input.setAttribute('aria-describedby', described.join(' '));
  return { wrap, input, error };
}

function setError(field: AnyField, message: string | null): void {
  field.error.setText(message ?? '');
  field.error.hidden = !message;
  if (message) field.input.setAttribute('aria-invalid', 'true');
  else field.input.removeAttribute('aria-invalid');
}

/** Every PDF under a folder source, as paths relative to that folder. */
function folderPdfs(plugin: PracticePlugin, folder: string): string[] {
  const found: string[] = [];
  const walk = (path: string, depth: number) => {
    if (depth > PICKER_DEPTH || found.length >= PICKER_LIMIT) return;
    for (const entry of plugin.listMaterialFolder(path)) {
      if (found.length >= PICKER_LIMIT) return;
      if (entry.isDirectory) walk(entry.path, depth + 1);
      else if (/\.pdf$/i.test(entry.name)) found.push(entry.path.slice(folder.length).replace(/^\/+/, ''));
    }
  };
  walk(folder, 0);
  return found;
}

/** The registered alias path (`<source-id>/…`) a `material://` URI names. */
function registeredPath(material: string | null): string {
  return material?.startsWith('material://')
    ? material.slice('material://'.length).split(/[?#]/, 1)[0] ?? ''
    : '';
}

interface ItemContext {
  readonly plugin: PracticePlugin;
  readonly note: ProjectionRecord;
  readonly context: PracticeContextWire;
  readonly item: PracticeItem;
  readonly title: string;
  readonly done: () => Promise<void>;
  /** Called when the form's kept-draft state changes. */
  readonly onDraft: (kept: boolean) => void;
}

interface VerificationForm {
  /** Show the form for editing; a preview never reopens ready to send. */
  open(): void;
  /** Escape: preview → edit (false); edit → may close (true). */
  escape(): boolean;
  hasDraft(): boolean;
  focusFirst(): void;
}

/** Open the note read-only at the item, returning here when its tab closes. */
function openAnswer(ctx: Pick<ItemContext, 'plugin' | 'note' | 'item'>, origin: HTMLElement): void {
  const path = asString(ctx.note.path);
  if (!path) { void ctx.plugin.nav.openRecord(ctx.note); return; }
  void ctx.plugin.openNoteAt(path, { line: ctx.item.line ?? null, mode: 'preview' }, origin, ctx.item.label);
}

function renderVerification(parent: HTMLElement, ctx: ItemContext): VerificationForm {
  const { plugin, note, item, title } = ctx;
  const fields = parent.createDiv({ cls: 'los-atlas-practice-fields' });
  const answer = button(fields, `Open ${item.label}'s answer in the note`, () => {
    openAnswer(ctx, answer);
  }, 'quiet');
  answer.addClass('los-atlas-practice-open-answer');
  fields.createEl('p', {
    cls: 'los-micro',
    text: item.line
      ? `Opens the note read-only at ${item.label}. Closing that tab brings you back here.`
      : `Opens the note read-only; look for ${item.label}. Closing that tab brings you back here.`,
  });

  const method = control(fields, 'Verification method', 'select');
  method.input.createEl('option', { text: 'Choose a method', attr: { value: '' } });
  for (const [status, , label] of METHODS) {
    method.input.createEl('option', { text: label, attr: { value: status } });
  }
  const official = fields.createDiv({ cls: 'los-atlas-practice-fields' });
  official.hidden = true;
  const source = control(official, 'Primary evidence source', 'select');
  source.input.createEl('option', { text: 'Choose a linked source', attr: { value: '' } });
  for (const id of asStrings(note.sources)) {
    const record = plugin.store.get(id);
    if (record?.type !== 'source') continue;
    source.input.createEl('option', { text: asLabel(record, id), attr: { value: id } });
  }
  const picker = control(official, 'PDF in this source', 'select',
    'Choosing a file fills in the path below.');
  picker.wrap.hidden = true;
  const path = control(official, 'PDF path relative to materials', 'input',
    'Filled in from the source or the file you choose; type it only if the file is not listed.');
  const page = control(official, 'Physical PDF page', 'input',
    'The page number your PDF viewer shows, counting the first sheet as 1 — not the number printed on the slide.');
  page.input.setAttrs({ type: 'number', min: '1', step: '1' });
  const quote = control(official, 'Evidence excerpt', 'input',
    'Copy the official answer\'s words exactly; LearningOS looks for them on that page.');
  quote.input.setAttribute('maxlength', '240');

  const draftBar = fields.createDiv({ cls: 'los-actions los-atlas-practice-draft-bar' });
  draftBar.hidden = true;
  draftBar.createSpan({ cls: 'los-micro', text: 'Draft kept from your last visit.' });

  const feedback = parent.createEl('p', { cls: 'los-micro los-atlas-practice-feedback', attr: { role: 'status' } });
  const review = parent.createDiv({ cls: 'los-atlas-practice-review' });
  review.hidden = true;
  let attempted = false;
  const all = [method, source, picker, path, page, quote] as AnyField[];

  const hasDraft = () => Boolean(method.input.value || source.input.value || path.input.value
    || page.input.value || quote.input.value.trim());

  /** Shape checks only: Core checks the file, page and excerpt itself. */
  const validate = (): AnyField[] => {
    const problems: Array<[AnyField, string]> = [];
    if (!METHODS.some(([status]) => status === method.input.value)) {
      problems.push([method, 'Choose a verification method.']);
    } else if (method.input.value === 'source-matched') {
      const pageNumber = Number(page.input.value);
      const excerpt = quote.input.value.trim();
      if (!source.input.value) problems.push([source, 'Choose the source that holds the official answer.']);
      if (!path.input.value.trim()) problems.push([path, 'Choose or enter the PDF that holds the answer.']);
      if (!page.input.value || !Number.isSafeInteger(pageNumber) || pageNumber < 1) {
        problems.push([page, 'Enter the physical page number, 1 or more.']);
      }
      if (!excerpt) problems.push([quote, 'Copy the official answer\'s words from that page.']);
      else if (excerpt.length > 240) problems.push([quote, 'Keep the excerpt to 240 characters.']);
    }
    for (const field of all) setError(field, problems.find(([target]) => target === field)?.[1] ?? null);
    return problems.map(([field]) => field);
  };

  // Feedback follows the fields: any edit clears the old message and, once a
  // preview has been attempted, recomputes every field's error (PRA-08).
  const changed = () => {
    feedback.setText('');
    if (attempted) validate();
    draftBar.hidden = true;
    ctx.onDraft(false);
  };
  for (const field of all) {
    field.input.addEventListener('change', changed);
    field.input.addEventListener('input', changed);
  }
  method.input.addEventListener('change', () => {
    official.hidden = method.input.value !== 'source-matched';
  });
  picker.input.addEventListener('change', () => {
    if (!picker.input.value) return;
    const base = registeredPath(asString(plugin.store.get(source.input.value)?.material));
    path.input.value = `${base.replace(/\/+$/, '')}/${picker.input.value}`;
    changed();
  });
  source.input.addEventListener('change', () => {
    const record = plugin.store.get(source.input.value);
    const alias = registeredPath(asString(record?.material));
    const folder = asString(record?.material_path);
    picker.input.empty();
    picker.wrap.hidden = true;
    path.input.value = /\.pdf$/i.test(alias) ? alias : '';
    if (!path.input.value && folder && plugin.isMaterialFolder(folder)) {
      const pdfs = folderPdfs(plugin, folder);
      if (pdfs.length) {
        picker.input.createEl('option', { text: `Choose one of ${pdfs.length} PDFs`, attr: { value: '' } });
        for (const pdf of pdfs) picker.input.createEl('option', { text: pdf, attr: { value: pdf } });
        picker.wrap.hidden = false;
      }
    }
    page.input.value = '';
    quote.input.value = '';
    changed();
  });

  const focusFirst = () => {
    const firstInvalid = all.find((field) => field.input.getAttribute('aria-invalid') === 'true');
    (firstInvalid ?? method).input.focus?.();
  };
  const showEdit = (focus = true) => {
    review.empty();
    review.hidden = true;
    fields.hidden = false;
    if (focus) focusFirst();
  };

  button(draftBar, 'Discard draft', () => {
    for (const field of all) { field.input.value = ''; setError(field, null); }
    official.hidden = true;
    picker.wrap.hidden = true;
    attempted = false;
    draftBar.hidden = true;
    feedback.setText('Draft discarded.');
    ctx.onDraft(false);
    method.input.focus?.();
  }, 'tertiary');

  button(fields, 'Preview verification', () => {
    attempted = true;
    const invalid = validate();
    if (invalid.length) {
      feedback.setText(invalid.length === 1 ? 'Fix the marked field.' : `Fix the ${invalid.length} marked fields.`);
      invalid[0]?.input.focus?.();
      return;
    }
    const selection = METHODS.find(([status]) => status === method.input.value)!;
    const [new_status, proofMethod, methodTitle] = selection;
    const sourceMatched = new_status === 'source-matched';
    const binding = sourceMatched ? {
      source_id: source.input.value, material_relpath: path.input.value.trim(),
      page: Number(page.input.value), quote: quote.input.value.trim(),
    } : null;
    // The reviewed artifact is the item exactly as Core showed it here; Core
    // refuses the record if the item has changed since. Core also pins the
    // PDF's digest itself, so nobody types a hash.
    const record = {
      item_id: item.item_id,
      expected_old: item.stored_row,
      new_status,
      method: proofMethod,
      concept_ids: item.concept_ids,
      artifact_sha256: item.content_sha256,
      reviewer_id: REVIEWER,
      ...(binding ? { source_binding: binding } : {}),
    };
    feedback.setText('');
    fields.hidden = true;
    review.empty();
    review.hidden = false;
    const heading = review.createEl('h4', {
      cls: 'los-atlas-practice-review-heading',
      text: `Review before recording ${item.label}`,
      attr: { tabindex: '-1' },
    });
    const facts = review.createEl('dl', { cls: 'los-atlas-practice-summary-facts' });
    const fact = (term: string, value: string) => {
      facts.createEl('dt', { text: term });
      facts.createEl('dd', { text: value });
    };
    fact('Item', `${item.label} · ${title}`);
    fact('Result', methodTitle);
    const stored = item.stored_row as { status?: unknown } | null;
    fact('Recorded now', capitalized(asString(stored?.status) ?? 'unverified'));
    if (binding) {
      fact('Source', asLabel(plugin.store.get(binding.source_id), binding.source_id));
      fact('PDF', binding.material_relpath);
      fact('Page', String(binding.page));
      fact('Excerpt', `“${binding.quote}”`);
    }
    review.createEl('p', {
      cls: 'los-atlas-practice-check-note',
      text: sourceMatched
        ? 'Evidence not checked yet. Check and record asks LearningOS to find this PDF, open that page and look for your excerpt on it. If any of these fails, nothing is recorded and this draft stays.'
        : 'This records your own review of the answer, exactly as summarised above.',
    });
    const technical = review.createEl('details', { cls: 'los-atlas-practice-technical' });
    technical.createEl('summary', { text: 'Technical details' });
    const { expected_old: _previous, ...proposed } = record;
    technical.createEl('pre', { text: JSON.stringify(proposed, null, 2) });
    const outcome = review.createEl('p', { cls: 'los-atlas-practice-outcome', attr: { role: 'alert' } });
    const actions = review.createDiv({ cls: 'los-actions' });
    const edit = button(actions, 'Edit', () => showEdit(), 'quiet');
    const confirm = button(actions, sourceMatched ? 'Check and record' : 'Confirm and record', async () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      edit.disabled = true;
      outcome.setText(sourceMatched ? 'Checking the evidence and recording…' : 'Recording verification…');
      try {
        await plugin.mutate(() => plugin.gateway.recordPracticeVerification(record, ctx.context));
      } catch (error: unknown) {
        outcome.setText(`Not recorded: ${errorMessage(error)} Your draft is kept; choose Edit to change it.`);
        confirm.disabled = false;
        edit.disabled = false;
        return;
      }
      await ctx.done();
    }, 'cta');
    // Reading comes before the irreversible action: focus the summary, never
    // the button that records (UI audit PRA-10).
    heading.focus?.();
  }, 'quiet');

  return {
    open() {
      showEdit(false);
      if (hasDraft()) draftBar.hidden = false;
    },
    escape() {
      if (!review.hidden) { showEdit(); return false; }
      return true;
    },
    hasDraft,
    focusFirst,
  };
}

function renderItem(
  list: HTMLElement,
  base: Omit<ItemContext, 'onDraft'>,
  focusItemId?: string,
): HTMLButtonElement | null {
  const { item, title } = base;
  const row = list.createDiv({ cls: 'los-atlas-practice-item', attr: { 'data-practice-item': item.item_id } });
  const head = row.createDiv({ cls: 'los-atlas-practice-head' });
  head.createEl('strong', { cls: 'los-atlas-practice-title', text: `${item.label} · ${title}` });
  const meta = head.createDiv({ cls: 'los-micro los-atlas-practice-meta' });
  meta.createSpan({ text: `${capitalized(item.kind)} · ${capitalized(item.status)}` });
  const draftMark = meta.createSpan({ cls: 'los-atlas-practice-draft', text: ' · Draft kept' });
  draftMark.hidden = true;
  meta.createSpan({ cls: 'los-atlas-practice-id', text: ` · ${item.item_id}` });
  for (const reason of item.ineligibility) row.createEl('p', { cls: 'los-micro', text: reason });

  let verification: VerificationForm | null = null;
  const ctx: ItemContext = { ...base, onDraft: (kept) => { draftMark.hidden = !kept; } };

  const actions = row.createDiv({ cls: 'los-actions los-atlas-practice-actions' });
  const practise = button(actions, `Practise ${item.label}`, () => {
    attempt.hidden = !attempt.hidden;
    practise.setAttribute('aria-expanded', String(!attempt.hidden));
    if (!attempt.hidden) prompt.focus?.();
  }, 'quiet');
  practise.addClass('los-atlas-practice-attempt-toggle');
  practise.setAttribute('aria-label', `Practise ${item.label}: ${title}`);
  practise.setAttribute('aria-expanded', 'false');
  const toggle = button(actions, `Verify ${item.label}`, () => {
    form.hidden = !form.hidden;
    toggle.setAttribute('aria-expanded', String(!form.hidden));
    if (form.hidden) return;
    verification ??= renderVerification(form, ctx);
    verification.open();
    verification.focusFirst();
  }, 'tertiary');
  toggle.addClass('los-atlas-practice-toggle');
  toggle.setAttribute('aria-label', `Verify ${item.label}: ${title}`);
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('data-practice-toggle', item.item_id);

  const attempt = row.createDiv({ cls: 'los-atlas-practice-attempt' });
  attempt.hidden = true;
  const prompt = attempt.createDiv({
    cls: 'los-atlas-practice-prompt',
    text: item.prompt,
    attr: { tabindex: '-1', 'aria-label': `${item.label} question` },
  });
  const attemptActions = attempt.createDiv({ cls: 'los-actions' });
  const check = button(attemptActions, 'Check your answer in the note', () => openAnswer(ctx, check), 'quiet');
  attempt.createEl('p', {
    cls: 'los-micro',
    text: 'Answer first, then open the note: it opens read-only at this question.',
  });

  const form = row.createDiv({ cls: 'los-atlas-practice-form' });
  form.hidden = true;
  form.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation?.();
    if (verification && !verification.escape()) return;
    form.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    draftMark.hidden = !verification?.hasDraft();
    toggle.focus?.({ preventScroll: true });
  });
  return focusItemId && item.item_id === focusItemId ? toggle : null;
}

function renderSkipped(
  parent: HTMLElement,
  plugin: PracticePlugin,
  note: ProjectionRecord,
  context: PracticeContextWire,
): void {
  const entries: readonly SkippedEntry[] = context.skipped
    ?? context.diagnostics.map((text) => {
      const [label, ...rest] = text.split(': ');
      return rest.length
        ? { label: label ?? null, reason: rest.join(': '), line: null }
        : { label: null, reason: text, line: null };
    });
  if (!entries.length) return;
  const details = parent.createEl('details', { cls: 'los-atlas-practice-skipped' });
  details.createEl('summary', {
    text: entries.length === 1
      ? '1 entry could not be read as an exercise'
      : `${entries.length} entries could not be read as exercises`,
  });
  details.createEl('p', {
    cls: 'los-micro',
    text: 'The exercises listed below are unaffected. To include a skipped entry, fix its layout in the note.',
  });
  const path = asString(note.path);
  for (const entry of entries) {
    const row = details.createDiv({ cls: 'los-atlas-practice-skipped-row' });
    const reason = SKIP_REASONS[entry.reason] ?? entry.reason;
    row.createSpan({ text: entry.label ? `${entry.label}: ${reason}.` : `${capitalized(reason)}.` });
    if (!path) continue;
    const open = button(row, entry.label ? `Open ${entry.label} in the note` : 'Open the note', () => {
      void plugin.openNoteAt(path, { line: entry.line ?? null, mode: 'source' }, open, 'practice');
    }, 'tertiary');
  }
}

export function renderPracticeReview(parent: HTMLElement, plugin: PracticePlugin, note: ProjectionRecord): void {
  const noteId = asString(note.id);
  if (!noteId || (note.role !== 'exercise-bank' && note.role !== 'mock-exam')) return;

  const result = parent.createDiv({ cls: 'los-atlas-practice-results', attr: { 'aria-live': 'polite' } });
  const load = async (recorded = false, focusItemId?: string): Promise<void> => {
    loadButton.disabled = true;
    result.empty();
    result.createEl('p', { cls: 'los-micro', text: recorded ? 'Verification recorded. Refreshing items…' : 'Loading practice items…' });
    try {
      const snapshot = plugin.store.snapshotId;
      if (!snapshot || plugin.store.stale) throw new Error('Rebuild the current views before reviewing practice.');
      const context = await plugin.gateway.practiceContext(noteId, snapshot);
      if (plugin.store.snapshotId !== snapshot || plugin.store.stale) throw new Error('The LearningOS snapshot changed. Reload practice items.');
      result.empty();
      if (recorded) result.createEl('p', { cls: 'los-micro', text: 'Verification recorded.' });
      const skippedCount = context.skipped?.length ?? context.diagnostics.length;
      const verified = context.items.filter((item) => item.checked).length;
      const count = context.items.length;
      const summary = [`${count} ${count === 1 ? 'exercise' : 'exercises'} ready`, `${verified} verified`];
      if (skippedCount) summary.push(`${skippedCount} skipped`);
      result.createEl('p', { cls: 'los-atlas-practice-summary', text: summary.join(' · ') });
      if (count) {
        result.createEl('p', {
          cls: 'los-micro',
          text: 'Practise shows a question; its answer stays in the note until you open it. Verify records whether the stored answer is right. Spaced repetition happens in LearnKit: a flashcard verified against an official PDF can be exported there.',
        });
      }
      renderSkipped(result, plugin, note, context);
      if (!count && !skippedCount) {
        result.createEl('p', { cls: 'los-micro', text: 'No supported practice items in this note.' });
      }
      // Listed items are clean by construction: a diagnostic names an item
      // Core did not extract, so it never blocks the items shown here.
      const list = result.createDiv({ cls: 'los-atlas-practice-list' });
      let restoreTarget: HTMLButtonElement | null = null;
      for (const item of context.items) {
        const target = renderItem(list, {
          plugin, note, context, item, title: practiceTitle(item.prompt, item.label),
          done: () => load(true, item.item_id),
        }, focusItemId);
        restoreTarget ??= target;
      }
      if (recorded) (restoreTarget ?? loadButton).focus?.({ preventScroll: true });
    } catch (error: unknown) {
      result.empty();
      const failure = result.createDiv({ cls: 'los-atlas-practice-failure', attr: { role: 'alert' } });
      failure.createEl('p', {
        text: `${recorded ? 'Verification recorded. ' : ''}Practice items could not be loaded: ${errorMessage(error)}`,
      });
      button(failure, 'Try again', () => load(), 'quiet');
    } finally {
      loadButton.disabled = false;
    }
  };
  const loadButton = button(parent, 'Load practice items', () => load(), 'tertiary');
}
