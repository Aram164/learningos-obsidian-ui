/**
 * The Abilities page of the Atlas in the Study Desk. The head, the title and the
 * three-way switch are the design's; the map, its camera, its search and its
 * detail stay with the ability feature.
 */
import type { AbilitiesScreenHost } from '../screens';
import { atlasSwitch } from './atlas-switch';
import { deskHead, deskPage } from './parts';

export function renderDeskAbilities(view: AbilitiesScreenHost): boolean {
  const { abilityHorizon, nav, store } = view.plugin;
  const { ability, detail } = view.state;
  const open = ability && detail
    ? abilityHorizon.current()?.abilities.find((row) => row.id === ability)?.title ?? 'Requested ability'
    : null;
  const root = deskPage(view.contentEl, 'abilities', store);
  const atlas = { label: 'Atlas', go: () => nav.openAtlas({ concept: null }) };
  if (open) deskHead(root, [atlas, { label: 'Abilities', go: () => view.go({ detail: false }) }, { label: open }], view);
  else deskHead(root, [atlas, { label: 'Abilities' }], view, (slot) => atlasSwitch(slot, root, nav, 'abilities'));
  if (!open) {
    const copy = root.createDiv({ cls: 'sd-title-copy' });
    copy.createEl('h1', { cls: 'sd-title', text: 'Abilities' });
    view.renderStamp(copy);
  }
  view.renderMap(root.createDiv({ cls: 'sd-abilities-main' }));
  return true;
}
