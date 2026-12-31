import { formulaText } from '../../infrastructure/formula-text';
import { button } from '../../components';
import type { AppSurface } from '../../app/surface';
import type {
  ItemFormState,
  NotePracticeState,
  PracticeItem,
  PreparedVerification,
} from '../../application/practice-state';
import { hasDraftValues } from '../../application/practice-state';
import type { ProjectionRecord } from '../../contracts/manifest';
import type { PracticeContextWire } from '../../contracts/generated/responses.types';
import { asLabel, asString, asStrings } from '../../projection/readers';

type PracticePlugin = Pick<
  AppSurface,
  | 'gateway'
  | 'gatewayRecoveryState'
  | 'isElementMounted'
  | 'mutate'
  | 'openNoteAt'
  | 'practiceState'
  | 'recoveryBlocked'
  | 'store'
  | 'listMaterialFolder'
  | 'isMaterialFolder'
> & {
  readonly nav: Pick<AppSurface['nav'], 'openDiagnostics' | 'openRecord'>;
};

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

const MATH_RUNS = /(?<![\\$])([$]{1,2})(?!\$|\s)((?:\\[\s\S]|[^$\\])+?)\1(?!\$|\d)/g;

// Protect TeX and code while unwrapping emphasis, including **a whole $formula$**.
// The replacement character is itself protected, so original prose round-trips.
const PROTECTED_RUNS = new RegExp(MATH_RUNS.source + '|`([^`\\n]+)`|\\uFFFC', 'g');
function stripMarkdownOutsideMath(text: string): string {
  const spans: string[] = [];
  const protect = (value: string) => { spans.push(value); return '\uFFFC'; };
  const protectedText = text.replace(PROTECTED_RUNS,
    (whole, _delimiter, _math, code) => protect(code ?? whole));
  let index = 0;
  return protectedText
    .replace(/(?<!\w)(\*{1,2}|_{1,2})(?=\S)(.+?)(?<=\S)\1(?!\w)/gu, '$2')
    .replace(/\uFFFC/g, () => spans[index++]!);
}

/**
 * A short, answer-free title for an item: its question without the label
 * and inline emphasis markers outside math runs. Core's `prompt` is the question only.
 */
export function practiceTitle(prompt: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let text = stripMarkdownOutsideMath(prompt).replace(/\s+/g, ' ').trim();
  text = text.replace(new RegExp(`^${escaped}\\b[.):]?\\s*(?:[—–-]\\s*)?`), '').trim();
  if (text.length > 96) {
    let cut = 95;
    for (const match of text.matchAll(MATH_RUNS)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (start < cut && cut < end) {
        cut = start > 0 ? start : end <= 140 ? end : cut;
        break;
      }
    }
    const trimmed = text.slice(0, cut).trimEnd();
    text = `${trimmed || text.slice(0, 95).trimEnd()}…`;
  }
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
  readonly noteId: string;
  readonly bank: string;
  readonly context: PracticeContextWire;
  readonly item: PracticeItem;
  readonly formState: ItemFormState;
  readonly title: string;
  readonly contextUnavailable: boolean;
  readonly listenerToken: object;
  readonly onDraft: (kept: boolean) => void;
}

interface VerificationForm {
  /** Synchronize local DOM visibility/badge cleanly when opening or closing. */
  open(): void;
  /** Escape: preview → edit (false); submitting → blocked (false); edit → close (true). */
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

function populatePickerForSource(
  plugin: PracticePlugin,
  picker: Field<HTMLSelectElement>,
  sourceId: string,
): string | null {
  const record = plugin.store.get(sourceId);
  const alias = registeredPath(asString(record?.material));
  const folder = asString(record?.material_path);
  picker.input.empty();
  picker.wrap.hidden = true;
  if (/\.pdf$/i.test(alias)) return alias;
  if (folder && plugin.isMaterialFolder(folder)) {
    const pdfs = folderPdfs(plugin, folder);
    if (pdfs.length) {
      picker.input.createEl('option', { text: `Choose one of ${pdfs.length} PDFs`, attr: { value: '' } });
      for (const pdf of pdfs) picker.input.createEl('option', { text: pdf, attr: { value: pdf } });
      picker.wrap.hidden = false;
    }
  }
  return null;
}

function renderVerification(parent: HTMLElement, ctx: ItemContext): VerificationForm {
  const { plugin, note, noteId, item, formState, title, contextUnavailable, listenerToken } = ctx;
  const locked = formState.phase === 'submitting' || formState.phase === 'uncertain' || formState.removed;
  const fields = parent.createDiv({ cls: 'los-atlas-practice-fields' });
  const answer = button(fields, `Open ${item.label}'s answer in the note`, () => {
    openAnswer(ctx, answer);
  }, 'quiet');
  answer.addClass('los-atlas-practice-open-answer');
  answer.setAttr('aria-label', `Open ${item.label}'s answer in the note · ${ctx.bank}`);
  answer.setAttribute('data-los-focus-id', `practice:${noteId}:${item.item_id}:answer`);
  fields.createEl('p', {
    cls: 'los-micro',
    text: item.line
      ? `Opens the note read-only at ${item.label}. Closing that tab brings you back here.`
      : `Opens the note read-only; look for ${item.label}. Closing that tab brings you back here.`,
  });

  const staleNotice = fields.createEl('p', {
    cls: 'los-micro los-atlas-practice-stale',
    attr: { role: 'alert' },
  });
  const syncStaleNotice = () => {
    staleNotice.setText(formState.staleWarning ?? '');
    staleNotice.hidden = !formState.staleWarning;
  };
  syncStaleNotice();

  const method = control(fields, 'Verification method', 'select');
  method.input.createEl('option', { text: 'Choose a method', attr: { value: '' } });
  for (const [status, , label] of METHODS) {
    method.input.createEl('option', { text: label, attr: { value: status } });
  }
  method.input.value = formState.fields.method;

  const official = fields.createDiv({ cls: 'los-atlas-practice-fields' });
  official.hidden = formState.fields.method !== 'source-matched';
  const source = control(official, 'Primary evidence source', 'select');
  source.input.createEl('option', { text: 'Choose a linked source', attr: { value: '' } });
  for (const id of asStrings(note.sources)) {
    const record = plugin.store.get(id);
    if (record?.type !== 'source') continue;
    source.input.createEl('option', { text: asLabel(record, id), attr: { value: id } });
  }
  source.input.value = formState.fields.sourceId;

  const picker = control(official, 'PDF in this source', 'select',
    'Choosing a file fills in the path below.');
  picker.wrap.hidden = true;
  if (formState.fields.sourceId) {
    populatePickerForSource(plugin, picker, formState.fields.sourceId);
  }

  const path = control(official, 'PDF path relative to materials', 'input',
    'Filled in from the source or the file you choose; type it only if the file is not listed.');
  path.input.value = formState.fields.materialRelpath;

  const page = control(official, 'Physical PDF page', 'input',
    'The page number your PDF viewer shows, counting the first sheet as 1 — not the number printed on the slide.');
  page.input.setAttrs({ type: 'number', min: '1', step: '1' });
  page.input.value = formState.fields.page;

  const quote = control(official, 'Evidence excerpt', 'input',
    'Copy the official answer\'s words exactly; LearningOS looks for them on that page.');
  quote.input.setAttribute('maxlength', '240');
  quote.input.value = formState.fields.quote;

  const draftBar = fields.createDiv({ cls: 'los-actions los-atlas-practice-draft-bar' });
  draftBar.createSpan({ cls: 'los-micro', text: 'Draft kept from your last visit.' });

  const feedback = parent.createEl('p', { cls: 'los-micro los-atlas-practice-feedback', attr: { role: 'status' } });
  feedback.setText(formState.feedback);
  const review = parent.createDiv({ cls: 'los-atlas-practice-review' });
  const all = [method, source, picker, path, page, quote] as AnyField[];

  const hasDraft = () => hasDraftValues({
    method: method.input.value,
    sourceId: source.input.value,
    materialRelpath: path.input.value,
    page: page.input.value,
    quote: quote.input.value,
  });

  const syncDraftBar = () => {
    draftBar.hidden = !(hasDraft() && !formState.draftBannerDismissed);
  };
  syncDraftBar();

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

  if (formState.attempted) validate();

  const focusFirst = () => {
    const firstInvalid = all.find((field) => field.input.getAttribute('aria-invalid') === 'true');
    (firstInvalid ?? method).input.focus?.();
  };

  const showEdit = (focus = true) => {
    plugin.practiceState.returnToEdit(noteId, item, listenerToken);
    review.empty();
    review.hidden = true;
    fields.hidden = false;
    syncStaleNotice();
    syncDraftBar();
    if (focus) focusFirst();
  };

  const renderReviewPanel = (summary: PreparedVerification, focusHeading: boolean): void => {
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
    fact('Result', summary.methodTitle);
    fact('Recorded now', summary.recordedNow);
    if (summary.binding) {
      fact('Source', asLabel(plugin.store.get(summary.binding.source_id), summary.binding.source_id));
      fact('PDF', summary.binding.material_relpath);
      fact('Page', String(summary.binding.page));
      fact('Excerpt', `“${summary.binding.quote}”`);
    }
    review.createEl('p', {
      cls: 'los-atlas-practice-check-note',
      text: summary.sourceMatched
        ? 'Evidence not checked yet. Check and record asks LearningOS to find this PDF, open that page and look for your excerpt on it. If any of these fails, nothing is recorded and this draft stays.'
        : 'This records your own review of the answer, exactly as summarised above.',
    });
    const technical = review.createEl('details', { cls: 'los-atlas-practice-technical' });
    technical.createEl('summary', { text: 'Technical details' });
    const { expected_old: _previous, ...proposed } = summary.record;
    technical.createEl('pre', { text: JSON.stringify(proposed, null, 2) });
    const outcome = review.createEl('p', { cls: 'los-atlas-practice-outcome', attr: { role: 'alert' } });
    outcome.setText(formState.outcome);
    if (formState.uncertainDetail) {
      review.createEl('p', { cls: 'los-micro', text: formState.uncertainDetail });
    }
    const actions = review.createDiv({ cls: 'los-actions' });
    const edit = button(actions, 'Edit', () => {
      if (formState.phase === 'submitting' || formState.phase === 'uncertain') return;
      showEdit();
    }, 'quiet');
    let confirm: HTMLButtonElement;
    const syncReviewControls = () => {
      const cannotEdit = formState.phase === 'submitting' || formState.phase === 'uncertain';
      const cannotSubmit = cannotEdit
        || formState.prepared === null
        || contextUnavailable
        || formState.removed;
      edit.disabled = cannotEdit;
      confirm.disabled = cannotSubmit;
      outcome.setText(formState.outcome);
    };
    confirm = button(
      actions,
      summary.sourceMatched ? 'Check and record' : 'Confirm and record',
      () => {
        if (
          confirm.disabled
          || formState.phase === 'submitting'
          || formState.phase === 'uncertain'
          || !formState.prepared
          || contextUnavailable
          || formState.removed
        ) {
          return;
        }
        const pending = plugin.practiceState.submitVerification(noteId, item, listenerToken);
        syncReviewControls();
        void pending;
      },
      'cta',
    );
    syncReviewControls();
    if (formState.phase === 'uncertain') {
      button(actions, 'Open Diagnostics', () => { void plugin.nav.openDiagnostics(); }, 'quiet');
    } else if (formState.phase === 'refused' && !formState.prepared) {
      // #29: after a stale-snapshot refusal the store snapshot is the stale
      // one, so a plain reload repeats the refusal; rebuild the views first.
      if (formState.refusedStale && plugin.practiceState.canRefreshProjection) {
        button(actions, 'Refresh views and reload items', () => {
          void plugin.practiceState.refreshAndReload(noteId);
        }, 'quiet').setAttr('aria-label', `Refresh views and reload items · ${ctx.bank} · ${item.label}`);
      } else {
        button(actions, 'Reload practice items', () => {
          void plugin.practiceState.loadNote(noteId, { force: true });
        }, 'quiet').setAttr('aria-label', `Reload practice items · ${ctx.bank} · ${item.label}`);
      }
    }
    // Reading comes before the irreversible action: focus the summary, never
    // the button that records (UI audit PRA-10).
    if (focusHeading) heading.focus?.();
  };

  // Feedback follows the fields: any edit clears the old message and, once a
  // preview has been attempted, recomputes every field's error (PRA-08).
  const changed = () => {
    plugin.practiceState.updateFields(noteId, item, {
      method: method.input.value,
      sourceId: source.input.value,
      materialRelpath: path.input.value,
      page: page.input.value,
      quote: quote.input.value,
    }, { clearFeedback: true, sourceToken: listenerToken });
    feedback.setText('');
    syncStaleNotice();
    if (formState.attempted) validate();
    draftBar.hidden = true;
    ctx.onDraft(false);
  };
  for (const field of all) {
    field.input.addEventListener('change', changed);
    field.input.addEventListener('input', changed);
    field.input.disabled = locked;
  }
  method.input.addEventListener('change', () => {
    official.hidden = method.input.value !== 'source-matched';
  });
  picker.input.addEventListener('change', () => {
    if (!picker.input.value) return;
    const base = registeredPath(asString(plugin.store.get(source.input.value)?.material)).replace(/\/+$/, '');
    path.input.value = base ? `${base}/${picker.input.value}` : picker.input.value;
    changed();
  });
  source.input.addEventListener('change', () => {
    const fileAlias = populatePickerForSource(plugin, picker, source.input.value);
    path.input.value = fileAlias ?? '';
    page.input.value = '';
    quote.input.value = '';
    changed();
  });

  const discardBtn = button(draftBar, 'Discard draft', () => {
    if (formState.phase === 'submitting') return;
    plugin.practiceState.discardDraft(noteId, item, listenerToken);
    for (const field of all) { field.input.value = ''; setError(field, null); }
    official.hidden = true;
    picker.wrap.hidden = true;
    draftBar.hidden = true;
    syncStaleNotice();
    feedback.setText('Draft discarded.');
    ctx.onDraft(false);
    method.input.focus?.();
  }, 'tertiary');
  discardBtn.disabled = formState.phase === 'submitting';

  const previewBtn = button(fields, 'Preview verification', () => {
    if (previewBtn.disabled || contextUnavailable || formState.removed) return;
    plugin.practiceState.updateFields(noteId, item, {}, {
      clearFeedback: false,
      attempted: true,
      sourceToken: listenerToken,
    });
    const invalid = validate();
    if (invalid.length) {
      const msg = invalid.length === 1 ? 'Fix the marked field.' : `Fix the ${invalid.length} marked fields.`;
      formState.feedback = msg;
      feedback.setText(msg);
      invalid[0]?.input.focus?.();
      return;
    }
    const selection = METHODS.find(([status]) => status === method.input.value)!;
    const [new_status, proofMethod, methodTitle] = selection;
    const sourceMatched = new_status === 'source-matched';
    const binding = sourceMatched ? {
      source_id: source.input.value,
      material_relpath: path.input.value.trim(),
      page: Number(page.input.value),
      quote: quote.input.value.trim(),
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
    const stored = item.stored_row as { status?: unknown } | null;
    const prepared: PreparedVerification = {
      snapshotId: ctx.context.snapshot_id,
      noteRevision: ctx.context.note_revision,
      practiceIndexRevision: ctx.context.practice_index_revision,
      contentSha256: item.content_sha256,
      expectedOldJson: JSON.stringify(item.stored_row ?? null),
      record,
      binding,
      methodTitle,
      recordedNow: capitalized(asString(stored?.status) ?? 'unverified'),
      sourceMatched,
    };
    feedback.setText('');
    plugin.practiceState.preparePreview(noteId, item, prepared, listenerToken);
    renderReviewPanel(prepared, true);
  }, 'quiet');
  previewBtn.disabled = contextUnavailable
    || formState.removed
    || formState.phase === 'submitting'
    || formState.phase === 'uncertain';

  const summary = formState.prepared ?? formState.reviewSummary;
  if (formState.phase !== 'editing' && summary) {
    renderReviewPanel(summary, false);
  } else {
    review.hidden = true;
    fields.hidden = false;
  }

  return {
    open() {
      syncStaleNotice();
      syncDraftBar();
      if (formState.phase === 'previewing') {
        showEdit(false);
      }
      if (hasDraft()) syncDraftBar();
    },
    escape() {
      if (formState.phase === 'submitting') return false;
      if (!review.hidden) {
        if (formState.phase === 'uncertain') return true;
        showEdit();
        return false;
      }
      return true;
    },
    hasDraft,
    focusFirst,
  };
}

type PracticeMode = 'start' | 'question' | 'index' | 'verify';
interface PracticeRow {
  readonly practise: HTMLButtonElement;
  readonly toggle: HTMLButtonElement;
  readonly prompt: HTMLElement;
  show(mode: PracticeMode, current: boolean): void;
}

function renderItem(
  list: HTMLElement,
  base: Omit<ItemContext, 'onDraft' | 'formState'>,
  index: number,
  change: (mode: PracticeMode, index: number) => void,
): PracticeRow {
  const { plugin, noteId, item, title, listenerToken } = base;
  const formState = plugin.practiceState.formState(noteId, item);
  const row = list.createDiv({ cls: 'los-atlas-practice-item', attr: { 'data-practice-item': item.item_id } });
  const head = row.createDiv({ cls: 'los-atlas-practice-head' });
  const titleText = `${item.label} · ${title}`;
  const titleEl = head.createEl('strong', { cls: 'los-atlas-practice-title', text: titleText });
  let titleRendered = false;
  const meta = head.createDiv({ cls: 'los-micro los-atlas-practice-meta' });
  meta.createSpan({ text: `${capitalized(item.kind)} · ${capitalized(item.status)}` });
  const draftMark = meta.createSpan({ cls: 'los-atlas-practice-draft', text: ' · Draft kept' });
  const updateDraftMark = (openNow: boolean, hasDraftNow: boolean) => {
    draftMark.hidden = openNow || !hasDraftNow;
  };
  updateDraftMark(formState.open, hasDraftValues(formState.fields));
  meta.createSpan({ cls: 'los-atlas-practice-id', text: ` · ${item.item_id}` });
  for (const reason of item.ineligibility) meta.createEl('p', { cls: 'los-micro', text: reason });

  let verification: VerificationForm | null = null;
  const ctx: ItemContext = {
    ...base,
    formState,
    onDraft: (kept) => { draftMark.hidden = !kept; },
  };

  const actions = row.createDiv({ cls: 'los-actions los-atlas-practice-actions' });
  const practise = button(actions, `Practise ${item.label}`, () => change('question', index), 'quiet');
  practise.addClass('los-atlas-practice-attempt-toggle');
  practise.disabled = base.contextUnavailable;
  practise.setAttribute('aria-label', `Practise ${item.label}: ${title} · ${base.bank}`);

  const toggle = button(actions, `Verify ${item.label}`, () => {
    if (!form.hidden && formState.phase === 'submitting') return;
    form.hidden = !form.hidden;
    const open = !form.hidden;
    toggle.setAttribute('aria-expanded', String(open));
    plugin.practiceState.setFormOpen(noteId, item, open, listenerToken);
    if (!open) {
      updateDraftMark(false, verification?.hasDraft() ?? hasDraftValues(formState.fields));
      return;
    }
    verification ??= renderVerification(form, ctx);
    verification.open();
    updateDraftMark(true, verification.hasDraft());
    verification.focusFirst();
  }, 'tertiary');
  toggle.addClass('los-atlas-practice-toggle');
  toggle.setAttribute('aria-label', `Verify ${item.label}: ${title} · ${base.bank}`);
  toggle.setAttribute('aria-expanded', String(formState.open));
  toggle.setAttribute('data-practice-toggle', item.item_id);

  const attempt = row.createDiv({ cls: 'los-atlas-practice-attempt' });
  const count = base.context.items.length;
  const position = `${base.bank} · ${item.label} · ${index + 1} of ${count}`;
  attempt.createDiv({ cls: 'los-atlas-practice-position', text: position });
  const prompt = attempt.createDiv({
    cls: 'los-atlas-practice-prompt',
    attr: { tabindex: '-1', role: 'group', 'aria-label': position, 'data-question-id': item.item_id },
  });
  const check = button(attempt, 'Check your answer in the note', () => openAnswer(ctx, check), 'tertiary');
  check.setAttrs({ 'data-los-focus-id': `practice:${noteId}:${item.item_id}:check`,
    'aria-label': `Check your answer in the note · ${base.bank} · ${item.label}` });
  const attemptActions = attempt.createDiv({ cls: 'los-actions los-practice-paging' });
  const previous = button(attemptActions, 'Previous question', () => change('question', index - 1), 'quiet');
  previous.disabled = !index;
  button(attemptActions, 'All questions', () => change('index', index), 'tertiary')
    .setAttr('aria-label', `All questions · ${base.bank}`);
  const next = button(attemptActions, 'Next question', () => change('question', index + 1), 'cta');
  next.disabled = index + 1 === count;
  previous.setAttr('aria-label', `Previous question · ${position}`);
  next.setAttr('aria-label', `Next question · ${position}`);

  const form = row.createDiv({ cls: 'los-atlas-practice-form' });
  form.hidden = !formState.open;
  if (formState.open) {
    verification = renderVerification(form, ctx);
  }
  form.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation?.();
    if (formState.phase === 'submitting') return;
    if (verification && !verification.escape()) return;
    form.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    plugin.practiceState.setFormOpen(noteId, item, false, listenerToken);
    updateDraftMark(false, verification?.hasDraft() ?? hasDraftValues(formState.fields));
    toggle.focus?.({ preventScroll: true });
  });
  return {
    practise, toggle, prompt,
    show(mode, current) {
      const active = mode === 'question' && current;
      row.hidden = !active && mode !== 'index' && mode !== 'verify';
      head.hidden = actions.hidden = active;
      meta.hidden = mode !== 'verify';
      practise.hidden = mode !== 'index';
      toggle.hidden = mode !== 'verify';
      attempt.hidden = !active;
      form.hidden = mode !== 'verify' || !formState.open;
      practise.setAttr('aria-expanded', String(active));
      if (!titleRendered && !row.hidden && !head.hidden) {
        titleRendered = true;
        void formulaText(titleEl, titleText);
      }
      if (active) void formulaText(prompt, stripMarkdownOutsideMath(item.prompt));
    },
  };
}

function renderRemovedDraft(
  list: HTMLElement,
  plugin: PracticePlugin,
  noteId: string,
  formState: ItemFormState,
): void {
  const item = formState.lastItem;
  if (!item) return;
  const row = list.createDiv({ cls: 'los-atlas-practice-item is-removed', attr: { 'data-practice-item': item.item_id } });
  const head = row.createDiv({ cls: 'los-atlas-practice-head' });
  head.createEl('strong', { cls: 'los-atlas-practice-title', text: `${item.label} · Removed from note` });
  const meta = head.createDiv({ cls: 'los-micro los-atlas-practice-meta' });
  meta.createSpan({ text: 'Draft kept' });
  meta.createSpan({ cls: 'los-atlas-practice-id', text: ` · ${item.item_id}` });
  row.createEl('p', {
    cls: 'los-micro los-atlas-practice-stale',
    text: formState.staleWarning ?? 'This exercise was removed from the note and cannot be verified.',
    attr: { role: 'alert' },
  });
  const fields = [
    formState.fields.method && `Method: ${formState.fields.method}`,
    formState.fields.sourceId && `Source: ${formState.fields.sourceId}`,
    formState.fields.materialRelpath && `PDF: ${formState.fields.materialRelpath}`,
    formState.fields.page && `Page: ${formState.fields.page}`,
    formState.fields.quote && `Excerpt: ${formState.fields.quote}`,
  ].filter(Boolean);
  if (fields.length) {
    row.createEl('p', { cls: 'los-micro', text: fields.join(' · ') });
  }
  const actions = row.createDiv({ cls: 'los-actions' });
  button(actions, 'Discard draft', () => {
    plugin.practiceState.discardDraft(noteId, item);
  }, 'tertiary');
}

function renderSkipped(
  parent: HTMLElement,
  plugin: PracticePlugin,
  note: ProjectionRecord,
  noteId: string,
  context: PracticeContextWire,
  state: NotePracticeState,
  listenerToken: object,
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
  if (state.skippedOpen) details.open = true;
  details.addEventListener('toggle', () => {
    plugin.practiceState.setSkippedOpen(noteId, Boolean(details.open), listenerToken);
  });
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
  entries.forEach((entry, index) => {
    const row = details.createDiv({ cls: 'los-atlas-practice-skipped-row' });
    const reason = SKIP_REASONS[entry.reason] ?? entry.reason;
    row.createSpan({ text: entry.label ? `${entry.label}: ${reason}.` : `${capitalized(reason)}.` });
    if (!path) return;
    const open = button(row, entry.label ? `Open ${entry.label} in the note` : 'Open the note', () => {
      void plugin.openNoteAt(path, { line: entry.line ?? null, mode: 'source' }, open, entry.label ?? 'skipped entry');
    }, 'tertiary');
    open.setAttribute('data-los-focus-id', `practice:${noteId}:skipped:${index}:${entry.label ?? 'unlabeled'}`);
  });
}

export function renderPracticeReview(
  parent: HTMLElement, plugin: PracticePlugin, note: ProjectionRecord,
  onSelection?: (item: PracticeItem | null, bank: string) => void,
): void {
  const noteId = asString(note.id);
  if (!noteId || (note.role !== 'exercise-bank' && note.role !== 'mock-exam')) return;

  const title = asLabel(note, 'Practice bank');
  const duplicates = plugin.store.of('note').filter((row) => asLabel(row) === title);
  const bank = duplicates.length > 1 ? `${title} · bank ${duplicates.findIndex((row) => row.id === noteId) + 1}` : title;
  const listenerToken = {};
  const result = parent.createDiv({ cls: 'los-atlas-practice-results', attr: { 'aria-live': 'polite' } });
  const loadButton = button(parent, 'Load practice items', () => {
    void plugin.practiceState.loadNote(noteId, { force: true });
  }, 'tertiary');

  loadButton.addClass('los-atlas-practice-load');
  loadButton.setAttr('aria-label', `Load practice items · ${bank}`);
  let mode: PracticeMode = 'start';
  const renderResult = () => {
    result.empty();
    const state = plugin.practiceState.noteState(noteId);
    loadButton.disabled = state.loading || state.refreshing;
    // #29: one clear recovery action — the failure panel owns it while shown.
    loadButton.hidden = state.loadError !== null && !state.loading && !state.refreshing;

    if (state.refreshing) {
      result.createEl('p', { cls: 'los-micro', text: 'Rebuilding the views, then loading current practice items…' });
      return;
    }

    if (state.loading) {
      result.createEl('p', {
        cls: 'los-micro',
        text: state.loadingRecorded ? 'Verification recorded. Refreshing items…' : 'Loading practice items…',
      });
      return;
    }

    const hasError = state.loadError !== null;
    if (hasError) {
      const failure = result.createDiv({ cls: 'los-atlas-practice-failure', attr: { role: 'alert' } });
      const recordedPrefix = state.loadErrorAfterRecord ? 'Verification recorded. ' : '';
      const newer = !plugin.store.stale && plugin.store.snapshotId && plugin.store.snapshotId !== state.loadingSnapshotId;
      if (state.loadErrorStale && newer) {
        failure.createEl('p', { text: `${recordedPrefix}The views have changed. Reload this bank from the current views.` });
        button(failure, 'Reload questions', () => void plugin.practiceState.loadNote(noteId, { force: true }), 'quiet')
          .setAttr('aria-label', `Reload questions · ${bank}`);
      } else if (state.loadErrorStale && plugin.practiceState.canRefreshProjection) {
        // #29: retrying against the same snapshot cannot succeed. Say why in
        // plain words, keep Core's reason available, and offer the one action
        // that can: rebuild the views, then load against the new snapshot.
        failure.createEl('p', {
          text: `${recordedPrefix}The study records changed since these views were built, so the questions shown could be out of date.`,
        });
        failure.createEl('p', { cls: 'los-micro', text: `Details: ${state.loadError}` });
        button(failure, 'Refresh views and try again', () => {
          void plugin.practiceState.refreshAndReload(noteId);
        }, 'quiet').setAttr('aria-label', `Refresh views and try again · ${bank}`);
      } else {
        failure.createEl('p', {
          text: `${recordedPrefix}Practice items could not be loaded: ${state.loadError}`,
        });
        button(failure, 'Try again', () => {
          void plugin.practiceState.loadNote(noteId, { force: true });
        }, 'quiet').setAttr('aria-label', `Try again · ${bank}`);
      }
    }

    const context = state.context;
    if (!context) return;

    if (!hasError && state.recordedNotice) {
      result.createEl('p', { cls: 'los-micro', text: 'Verification recorded.' });
    }

    const skippedCount = context.skipped?.length ?? context.diagnostics.length;
    const verified = context.items.filter((item) => item.checked).length;
    const count = context.items.length;
    const summary = [`${count} ${count === 1 ? 'exercise' : 'exercises'} ready`, `${verified} verified`];
    if (skippedCount) summary.push(`${skippedCount} skipped`);
    result.createEl('p', { cls: 'los-atlas-practice-summary', text: summary.join(' · ') });
    if (count) {
      result.createEl('p', {
        cls: 'los-micro',
        text: 'Answers stay in the note. Practising leaves your record unchanged.',
      });
    }
    renderSkipped(result, plugin, note, noteId, context, state, listenerToken);
    if (!count && !skippedCount) {
      result.createEl('p', { cls: 'los-micro', text: 'No supported practice items in this note.' });
    }
    // Listed items are clean by construction: a diagnostic names an item
    // Core did not extract, so it never blocks the items shown here.
    const focusItemId = !hasError && state.recordedNotice ? plugin.practiceState.consumePendingFocus(noteId) : null;
    const controls = result.createDiv({ cls: 'los-actions los-practice-controls' });
    controls.hidden = !count;
    const start = button(controls, 'Start practice', () => change('question', 0), 'quiet');
    start.disabled = hasError;
    const all = button(controls, 'All questions', () => change('index', 0), 'tertiary');
    const verify = button(controls, 'Verify stored answers', () => change('verify', 0), 'tertiary');
    start.setAttr('aria-label', `Start practice · ${bank}`);
    all.setAttr('aria-label', `All questions · ${bank}`);
    verify.setAttr('aria-label', `Verify stored answers · ${bank}`);
    const list = result.createDiv({ cls: 'los-atlas-practice-list' });
    const rows: PracticeRow[] = [];
    function change(next: PracticeMode, index: number, initial = false) {
      if (!context || state.context !== context) return;
      const item = context.items[index];
      if (!item && next === 'question') return;
      mode = next;
      if (!initial) {
        const selected = next === 'question' ? item ?? null : null;
        plugin.practiceState.selectQuestion(state.noteId, selected, listenerToken);
        onSelection?.(selected, bank);
      }
      start.hidden = all.hidden = next === 'question';
      all.setAttr('aria-pressed', String(next === 'index'));
      verify.setAttr('aria-pressed', String(next === 'verify'));
      rows.forEach((row, i) => row.show(next, i === index));
      if (initial) return;
      const row = rows[index];
      const target = next === 'question' ? row?.prompt : next === 'index' ? row?.practise : row?.toggle;
      target?.focus?.();
    }
    context.items.forEach((item, index) => {
      rows.push(renderItem(list, {
        plugin, note, noteId, bank, context, item, title: practiceTitle(item.prompt, item.label),
        contextUnavailable: state.contextUnavailable || hasError, listenerToken,
      }, index, change));
    });
    const active = context.items.findIndex((item) => item.item_id === state.selectedQuestion);
    const restore = context.items.findIndex((item) => item.item_id === focusItemId);
    const editing = [...state.forms.values()].some((form) => form.open || form.removed || hasDraftValues(form.fields));
    const initialMode = restore >= 0 ? 'verify' : active >= 0 && !hasError ? 'question'
      : editing ? 'verify' : mode === 'question' ? 'index' : mode;
    change(initialMode, Math.max(0, active), true);
    for (const formState of state.forms.values()) {
      if (formState.removed && hasDraftValues(formState.fields)) {
        renderRemovedDraft(list, plugin, noteId, formState);
      }
    }
    if (focusItemId !== null) {
      (rows[restore]?.toggle ?? loadButton).focus?.({ preventScroll: true });
    }
  };

  plugin.practiceState.prepareRender(noteId);
  plugin.practiceState.subscribe(noteId, result, listenerToken, renderResult);
  renderResult();
}
