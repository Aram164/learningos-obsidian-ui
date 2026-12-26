/**
 * Diagnostics in the Study Desk: its three tabs stand in the toolbar, like the
 * views of a module. The view keeps every reading and every repair.
 */
import type { DiagnosticsScreenHost, DiagnosticsTab } from '../screens';
import { deskHead, deskPage, deskTabs } from './parts';

const TABS: ReadonlyArray<readonly [DiagnosticsTab, string]> = [
  ['health', 'Health'],
  ['operations', 'Operations'],
  ['legacy', 'Old archive'],
];

export function renderDeskDiagnostics(view: DiagnosticsScreenHost): boolean {
  const root = deskPage(view.contentEl, 'diagnostics', view.plugin.store);
  deskHead(root, [{ label: 'Diagnostics' }], view, (slot) => deskTabs<DiagnosticsTab>(
    slot, root, 'Diagnostics sections', TABS, view.screen, (next) => view.selectScreen(next),
  ));
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Diagnostics' });
  copy.createDiv({ cls: 'sd-facts', text: 'For repairs. Nothing here is needed for studying.' });
  view.renderScreen(root.createDiv({ cls: 'sd-diagnostics-main' }));
  return true;
}
