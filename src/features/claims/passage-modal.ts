/**
 * `EvidencePassageModal` (R2-F03, `F09`): the pinned PDF page, inside Obsidian.
 *
 * External `materials/` PDFs open in Preview without their page, so the
 * passage a claim cites is read here instead, through Core's read-only
 * `material-span --material … --file-sha256 …` (the bytes must still hash to
 * the anchor's digest, or Core refuses). Two views of the same opened bytes:
 *
 * - **Page layout** (`--layout`, `pdftotext -layout`) keeps each line where it
 *   stands on the page, so two tables printed side by side stay apart with
 *   their own rows. Table and number evidence opens here, because token
 *   matching cannot tell which table a value belongs to (MLE-STAR p. 11).
 * - **Text** is the flattened excerpt, for prose quotes.
 *
 * When Core cannot make the layout view it says so, and this modal says so
 * too, pointing at the physical page; it never shows the flattened text under
 * the layout heading.
 */
import { Modal, type App } from 'obsidian';
import {
  defaultPassageTab, highlightSegments, passagePagesArg, type ClaimAnchorView, type PassageTab,
} from './evidence-view';

export interface PassagePort {
  materialPassage(
    material: string, pages: string, fileSha256: string, options: { layout: boolean },
  ): Promise<unknown>;
}

export interface EvidencePassageOptions {
  readonly port: PassagePort;
  readonly anchor: ClaimAnchorView;
  readonly sourceTitle: string;
  readonly statement: string;
  /** Opens the PDF outside Obsidian, saying which physical page to go to. */
  readonly openPdf: () => void;
}

export interface PassageView {
  readonly excerpt: string | null;
  readonly layout: string | null;
  /** Why the layout view is missing, when it is. */
  readonly layoutNote: string | null;
  readonly truncated: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Decode one `material-span` answer, refusing bytes other than the pinned ones. */
export function readPassage(value: unknown, anchor: ClaimAnchorView): PassageView {
  const spans = isRecord(value) && Array.isArray(value.spans) ? value.spans : [];
  const span = spans[0];
  if (!isRecord(span)) throw new Error('LearningOS returned no passage for this page.');
  if (span.file_sha256 !== `sha256:${anchor.materialSha256}`) {
    throw new Error('The material changed since this claim was pinned; its passage is not shown.');
  }
  const excerpt = typeof span.excerpt === 'string' ? span.excerpt : null;
  const layout = span.layout_extraction === 'pdftotext-layout' && typeof span.layout_text === 'string'
    ? span.layout_text : null;
  return {
    excerpt,
    layout,
    layoutNote: layout === null
      ? `The page layout view is unavailable on this machine. Open the PDF at ${anchor.locatorLabel} `
        + 'to check which table, row and column the value is in.'
      : null,
    truncated: span.excerpt_truncated === true || span.layout_truncated === true,
  };
}

export class EvidencePassageModal extends Modal {
  private tab: PassageTab;
  private view: PassageView | null = null;
  private failure: string | null = null;

  constructor(app: App, private readonly options: EvidencePassageOptions) {
    super(app);
    this.tab = defaultPassageTab(options.anchor);
  }

  onOpen(): void {
    this.draw();
    const { anchor, port } = this.options;
    void port.materialPassage(anchor.materialRelpath, passagePagesArg(anchor), `sha256:${anchor.materialSha256}`,
      { layout: true })
      .then((value) => { this.view = readPassage(value, anchor); })
      .catch((error: unknown) => { this.failure = error instanceof Error ? error.message : String(error); })
      .finally(() => this.draw());
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private draw(): void {
    const { anchor, sourceTitle, statement, openPdf } = this.options;
    const root = this.contentEl;
    root.empty();
    root.addClass('los-claim-passage');
    root.createEl('h2', { text: 'Evidence passage' });
    const head = root.createDiv({ cls: 'los-claim-passage-source' });
    head.createEl('strong', { text: sourceTitle });
    head.createDiv({ cls: 'los-micro', text: `${anchor.materialRelpath} · ${anchor.locatorLabel}` });
    head.createDiv({ cls: 'los-micro', text: `Pinned bytes sha256 ${anchor.materialSha256.slice(0, 12)}…` });
    const tabs = root.createDiv({ cls: 'los-claim-passage-tabs', attr: { role: 'tablist' } });
    for (const [key, label] of [['layout', 'Page layout'], ['text', 'Text']] as const) {
      const control = tabs.createEl('button', {
        text: label, cls: key === this.tab ? 'is-active' : '',
        attr: { role: 'tab', 'aria-selected': String(key === this.tab) },
      });
      control.addEventListener('click', () => { this.tab = key; this.draw(); });
    }
    const page = root.createDiv({ cls: 'los-claim-passage-page', attr: { 'aria-live': 'polite' } });
    if (this.failure) {
      page.createEl('p', { cls: 'los-claim-passage-failure', text: this.failure, attr: { role: 'alert' } });
    } else if (!this.view) {
      page.createEl('p', { cls: 'los-micro', text: `Reading ${anchor.locatorLabel}…` });
    } else {
      const body = this.tab === 'layout' ? this.view.layout : this.view.excerpt;
      if (body === null) {
        page.createEl('p', { cls: 'los-claim-passage-failure',
          text: this.tab === 'layout' ? this.view.layoutNote ?? '' : 'No text could be read from this page.' });
      } else {
        const pre = page.createEl('pre', { cls: this.tab === 'layout' ? 'los-claim-passage-layout' : 'los-claim-passage-text' });
        for (const segment of highlightSegments(body, anchor.marks)) {
          if (segment.mark) pre.createEl('mark', { text: segment.text });
          else pre.appendChild(document.createTextNode(segment.text));
        }
        if (this.view.truncated) page.createEl('p', { cls: 'los-micro', text: 'The page text is cut off here.' });
      }
    }
    const claim = root.createDiv({ cls: 'los-claim-passage-claim' });
    claim.createEl('h4', { text: 'The claim this evidence is cited for' });
    claim.createEl('p', { text: statement });
    const actions = root.createDiv({ cls: 'los-actions' });
    const open = actions.createEl('button', { text: `Open PDF (${anchor.locatorLabel})` });
    open.addEventListener('click', () => openPdf());
  }
}
