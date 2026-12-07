import { Modal, type App } from 'obsidian';
import { makeModalAccessible } from '../../accessibility/modal';
import { button } from '../../components';
import type { BoardRefreshPreview } from './board-controller';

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

/** Reviewed third-digest reconciliation (R09): shows the diverged digest the operator is accepting. */
export class BoardReconcileModal extends Modal {
  private cleanup: (() => void) | null = null;

  constructor(
    app: App,
    private readonly title: string,
    private readonly workingSha256: string,
    private readonly apply: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const heading = this.contentEl.createEl('h2', {
      text: `Reconcile ${this.title}`,
      attr: { id: 'los-atlas-board-reconcile' },
    });
    this.contentEl.createEl('p', {
      text: `This board changed while a refresh was interrupted, so it matches neither the pre-refresh nor post-refresh state (digest ${this.workingSha256.slice(0, 12)}…). `
        + 'Reconciling archives that evidence, keeps the board exactly as it is, and settles ownership to what the board contains. Nothing is rewritten.',
    });
    const actions = this.contentEl.createDiv({ cls: 'los-actions' });
    const cancel = button(actions, 'Cancel', () => this.close(), 'quiet');
    button(actions, 'Reconcile board', () => {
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
