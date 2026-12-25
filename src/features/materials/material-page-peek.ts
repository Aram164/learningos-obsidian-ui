/**
 * Exact-page local PDF peek (S2b). Obsidian's `loadPdfJs()` already ships with
 * the app; this modal adds no dependency. It renders the verified page from
 * the bytes already read for the citation check, optionally draws a normalized
 * `rect` highlight, and destroys the pdf.js document + loading task on close.
 * "Open in system app" re-verifies identity and digest before handing off.
 */
import { Modal, Notice, loadPdfJs, type App } from 'obsidian';
import { MATERIAL_CHANGED_BYTES, type PageRect } from './material-link-core';

export interface MaterialPagePeekRequest {
  readonly relpath: string;
  readonly page: number;
  readonly totalPages: number;
  readonly rect?: PageRect;
  readonly bytes: Uint8Array;
  /** Re-verifies identity and digest, then opens the PDF in the system viewer. */
  readonly openInSystem: () => Promise<boolean>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class MaterialPagePeekModal extends Modal {
  private readonly relpath: string;
  private readonly page: number;
  private readonly totalPages: number;
  private readonly rect: PageRect | undefined;
  private readonly openInSystemHandler: () => Promise<boolean>;
  private bytes: Uint8Array | null;
  private doc: { destroy?(): Promise<void> | void } | null = null;
  private loadingTask: { destroy?(): Promise<void> | void } | null = null;
  private renderTask: { cancel?(): void } | null = null;
  private closed = false;
  private failure: string | null = null;
  private stage: HTMLElement | null = null;

  constructor(app: App, request: MaterialPagePeekRequest) {
    super(app);
    this.relpath = request.relpath;
    this.page = request.page;
    this.totalPages = request.totalPages;
    this.rect = request.rect;
    this.openInSystemHandler = request.openInSystem;
    this.bytes = request.bytes;
  }

  onOpen(): void {
    this.draw();
    void this.loadPage();
  }

  onClose(): void {
    this.closed = true;
    this.renderTask?.cancel?.();
    this.renderTask = null;
    const doc = this.doc;
    const loadingTask = this.loadingTask;
    this.doc = null;
    this.loadingTask = null;
    this.bytes = null;
    this.stage = null;
    this.contentEl.empty();
    // A loaded pdf.js document owns the task. Destroying both doubles teardown.
    const owner = doc?.destroy ? doc : loadingTask;
    void Promise.resolve(owner?.destroy?.()).catch(() => undefined);
  }

  private draw(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('los-root', 'los-material-peek');
    const name = this.relpath.split('/').pop() || this.relpath;
    root.createEl('h2', { cls: 'los-material-peek-title', text: name });
    const paging = this.totalPages > 0
      ? `physical page ${this.page} of ${this.totalPages}`
      : `physical page ${this.page}`;
    root.createEl('p', { cls: 'los-micro', text: this.rect ? paging + ' · Cited area highlighted' : paging });
    const actions = root.createDiv({ cls: 'los-actions los-material-peek-actions' });
    const openButton = actions.createEl('button', {
      cls: 'los-material-peek-open',
      text: 'Open in system app',
    });
    openButton.addEventListener('click', () => {
      void this.openInSystem();
    });

    const stage = root.createDiv({ cls: 'los-material-peek-stage' });
    this.stage = stage;
    if (this.failure) {
      const failure = stage.createEl('p', {
        cls: 'los-material-peek-failure',
        text: this.failure,
        attr: { role: 'alert' },
      });
      failure.setAttr('data-state', 'failed');
    } else {
      stage.createEl('p', { cls: 'los-micro los-material-peek-loading', text: 'Rendering page…' });
    }
  }

  private async openInSystem(): Promise<void> {
    try {
      const opened = await this.openInSystemHandler();
      if (!opened) {
        new Notice(MATERIAL_CHANGED_BYTES);
        return;
      }
      this.close();
    } catch (error) {
      new Notice(messageOf(error));
    }
  }

  private async loadPage(): Promise<void> {
    try {
      const pdfjs = await loadPdfJs();
      if (this.closed) return;
      const bytes = this.bytes;
      if (!bytes) return;
      const loadingTask = pdfjs.getDocument({ data: bytes });
      this.loadingTask = loadingTask;
      const doc = await loadingTask.promise;
      if (this.closed) {
        if (!loadingTask.destroy) await doc.destroy?.();
        return;
      }
      this.bytes = null;
      this.doc = doc;
      const page = await doc.getPage(this.page);
      if (this.closed) return;
      const base = page.getViewport({ scale: 1 });
      const stage = this.stage;
      if (!stage) return;
      // Bound both dimensions, including narrow posters and unusually wide slides.
      const scale = Math.min(2, 900 / Math.max(1, base.width), 1600 / Math.max(1, base.height));
      const viewport = page.getViewport({ scale });
      stage.empty();
      stage.style.position = 'relative';
      const canvas = stage.createEl('canvas', { cls: 'los-material-peek-canvas' });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      stage.style.width = canvas.width + 'px';
      canvas.setAttr('aria-label', 'Physical page ' + this.page + (this.rect ? ', cited area highlighted' : ''));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not create the PDF page canvas.');
      if (this.rect) this.drawRect(stage, this.rect);
      const task = page.render({ canvasContext: context, viewport });
      this.renderTask = task;
      await task.promise;
      this.renderTask = null;
    } catch (error) {
      if (this.closed) return;
      this.failure = messageOf(error);
      this.draw();
    }
  }

  private drawRect(stage: HTMLElement, rect: PageRect): void {
    const [x0, y0, x1, y1] = rect;
    const box = stage.createDiv({ cls: 'los-material-peek-region' });
    box.setAttr('aria-hidden', 'true');
    box.style.position = 'absolute';
    box.style.left = `${x0 * 100}%`;
    box.style.top = `${y0 * 100}%`;
    box.style.width = `${(x1 - x0) * 100}%`;
    box.style.height = `${(y1 - y0) * 100}%`;
    box.style.pointerEvents = 'none';
  }
}
