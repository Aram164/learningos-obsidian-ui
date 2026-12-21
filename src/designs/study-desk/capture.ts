/**
 * Capture in the Study Desk (#22). It used to fall through to the classic
 * page, the one Study Desk screen without the toolbar's Back and Forward, so
 * the pane looked stranded. The design draws the page and its head; the view
 * keeps the forms, the local draft and the guarded write.
 */
import type { CaptureScreenHost } from '../screens';
import { deskHead, deskPage } from './parts';

export function renderDeskCapture(view: CaptureScreenHost): boolean {
  const root = deskPage(view.contentEl, 'capture', view.plugin.store);
  deskHead(root, [{ label: 'Capture' }], view);
  const head = root.createDiv({ cls: 'sd-title-copy' });
  head.createEl('h1', { cls: 'sd-title', text: 'Capture' });
  head.createDiv({ cls: 'sd-facts', text: 'Save incoming material to Inbox. It will be routed later.' });
  view.renderCaptureForms(root.createDiv({ cls: 'sd-capture-main' }));
  return true;
}
