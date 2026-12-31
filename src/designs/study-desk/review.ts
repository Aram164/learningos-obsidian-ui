/**
 * Review in the Study Desk: the same head as every other page. The view keeps
 * the list, the open item and the one write that a confirmed draft makes.
 */
import type { ReviewScreenHost } from '../screens';
import { deskHead, deskPage } from './parts';

export function renderDeskReview(view: ReviewScreenHost): boolean {
  const root = deskPage(view.contentEl, 'review', view.plugin.store);
  deskHead(root, [{ label: 'Review' }], view);
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Review' });
  copy.createDiv({ cls: 'sd-note', text: 'Decide what to keep, change or confirm. For practice questions, open a concept in Atlas.' });
  view.renderSummary(copy);
  view.renderQueue(root.createDiv({ cls: 'sd-review-main' }));
  return true;
}
