import { Modal, type App } from 'obsidian';
import { makeModalAccessible } from '../../accessibility/modal';
import { button } from '../../components';
import type { BoardReconciliationPreview, BoardRefreshPreview } from './board-controller';

export class BoardRefreshModal extends Modal {
  private cleanup: (() => void) | null = null;

  constructor(
    app: App,
    private readonly title: string,
    private readonly preview: BoardRefreshPreview,
    private readonly apply: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const heading = this.contentEl.createEl('h2', {
      text: `Refresh ${this.title}`,
      attr: { id: 'los-atlas-board-review' },
    });
    this.contentEl.createEl('p', {
      text: 'User-customized positions and authored objects carry through the merge. Only the listed managed objects and identity migrations change.',
    });
    if (this.preview.uncertainGeometryIds.length) {
      this.contentEl.createEl('p', {
        text: `Conservative geometry policy active for ${this.preview.uncertainGeometryIds.length} surviving managed object(s); their working positions are preserved across refreshes.`,
      });
    }
    if (this.preview.changes.length) {
      const list = this.contentEl.createEl('ul');
      for (const change of this.preview.changes) list.createEl('li', { text: change });
    } else {
      this.contentEl.createEl('p', { text: 'The generated content matches the working board.' });
    }
    const actions = this.contentEl.createDiv({ cls: 'los-actions' });
    const cancel = button(actions, 'Cancel', () => this.close(), 'quiet');
    button(actions, 'Confirm refresh', () => {
      this.close();
      this.apply();
    }, 'cta');
    this.cleanup = makeModalAccessible(this.contentEl, {
      close: () => this.close(), hostClass: 'los-atlas-board-preview',
      labelledBy: heading.getAttribute('id')!, initialFocus: () => cancel,
    });
  }

  onClose(): void {
    this.cleanup?.();
    this.cleanup = null;
    this.contentEl.empty();
  }
}

/** Reviewed third-digest reconciliation (A04 / O01): explicit opt-in adoption & geometry disclosure. */
export class BoardReconcileModal extends Modal {
  private cleanup: (() => void) | null = null;

  constructor(
    app: App,
    private readonly title: string,
    private readonly preview: Pick<
      BoardReconciliationPreview,
      'workingSha256' | 'establishedIds' | 'adoptionCandidateIds' | 'ambiguousIds' | 'authoredIds' | 'geometryUncertainIds'
    >,
    private readonly apply: (selectedAdoptionIds: string[]) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const heading = this.contentEl.createEl('h2', {
      text: `Reconcile ${this.title}`,
      attr: { id: 'los-atlas-board-reconcile' },
    });
    const p = this.preview;
    this.contentEl.createEl('p', {
      text: `This board changed while a refresh was interrupted (digest ${p.workingSha256.slice(0, 12)}…). `
        + 'Your Canvas will not be rewritten. Reconciling archives the recovery evidence and settles ownership strictly according to your explicit choices below.',
    });
    const list = this.contentEl.createEl('ul');
    list.createEl('li', { text: `Established managed objects: ${p.establishedIds.length}` });
    list.createEl('li', {
      text: `Adoption candidates matching staged refresh evidence (unchecked by default): ${p.adoptionCandidateIds.length}${p.adoptionCandidateIds.length ? ` — ${p.adoptionCandidateIds.join(', ')}` : ''}`,
    });
    list.createEl('li', { text: `Authored objects preserved: ${p.authoredIds.length}` });
    list.createEl('li', {
      text: `Geometry baseline: conservative (pre-existing surviving objects keep uncertain status: ${p.geometryUncertainIds.length})`,
    });
    list.createEl('li', { text: 'Canvas content changes: none' });

    const selectedAdoptionIds = new Set<string>();
    if (p.adoptionCandidateIds.length) {
      const box = this.contentEl.createDiv({ cls: 'los-atlas-reconcile-candidates' });
      box.createEl('p', {
        text: 'Select any matching staged object(s) to adopt into managed ownership (unselected objects remain untouched and unowned):',
      });
      for (const candidateId of p.adoptionCandidateIds) {
        const row = box.createEl('label', { cls: 'los-checkbox-row' });
        const input = row.createEl('input', {
          attr: { type: 'checkbox', 'aria-label': `Adopt ${candidateId} into managed ownership` },
        });
        input.checked = false;
        input.addEventListener('change', () => {
          if (input.checked) selectedAdoptionIds.add(candidateId);
          else selectedAdoptionIds.delete(candidateId);
        });
        row.createSpan({ text: ` Adopt ${candidateId}` });
      }
    }

    if (p.ambiguousIds.length) {
      this.contentEl.createEl('p', {
        text: `Ambiguous ownership — automatic adoption refused: ${p.ambiguousIds.join(', ')}. `
          + 'These objects match intended generated IDs, but their provenance cannot be established from the available evidence; they remain untouched and unowned. Remove or replace them with ordinary non-reserved Canvas cards before the next managed refresh.',
      });
    }
    const actions = this.contentEl.createDiv({ cls: 'los-actions' });
    const cancel = button(actions, 'Cancel', () => this.close(), 'quiet');
    button(actions, 'Reconcile board', () => {
      const chosen = p.adoptionCandidateIds.filter((id) => selectedAdoptionIds.has(id));
      this.close();
      this.apply(chosen);
    }, 'cta');
    this.cleanup = makeModalAccessible(this.contentEl, {
      close: () => this.close(), hostClass: 'los-atlas-board-preview',
      labelledBy: heading.getAttribute('id')!, initialFocus: () => cancel,
    });
  }

  onClose(): void {
    this.cleanup?.();
    this.cleanup = null;
    this.contentEl.empty();
  }
}
