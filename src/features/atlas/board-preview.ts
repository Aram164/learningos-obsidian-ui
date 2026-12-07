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

/** Reviewed third-digest reconciliation (FIX-03): discloses exact ownership decisions. */
export class BoardReconcileModal extends Modal {
  private cleanup: (() => void) | null = null;

  constructor(
    app: App,
    private readonly title: string,
    private readonly preview: {
      readonly workingSha256: string;
      readonly establishedIds: readonly string[];
      readonly verifiedNewIds: readonly string[];
      readonly ambiguousIds: readonly string[];
      readonly authoredIds: readonly string[];
      readonly geometryDecision: string;
    },
    private readonly apply: () => void,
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
        + 'Your Canvas will not be rewritten. Reconciling archives the recovery evidence and settles ownership exactly as listed below.',
    });
    const list = this.contentEl.createEl('ul');
    list.createEl('li', { text: `Established managed objects: ${p.establishedIds.length}` });
    list.createEl('li', { text: `Verified newly managed objects (content matches the interrupted refresh): ${p.verifiedNewIds.length}${p.verifiedNewIds.length ? ` — ${p.verifiedNewIds.join(', ')}` : ''}` });
    list.createEl('li', { text: `Authored objects preserved: ${p.authoredIds.length}` });
    list.createEl('li', { text: `Geometry baseline: ${p.geometryDecision === 'post-refresh' ? 'post-refresh (verified newly managed objects present)' : 'previous baseline, geometry evidence cleared (ambiguous generation)'}` });
    list.createEl('li', { text: 'Canvas content changes: none' });
    if (p.ambiguousIds.length) {
      this.contentEl.createEl('p', {
        text: `Ambiguous ownership — automatic adoption refused: ${p.ambiguousIds.join(', ')}. `
          + 'These objects match intended generated IDs, but their provenance cannot be established from the available evidence; they stay authored until you resolve them.',
      });
    }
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
