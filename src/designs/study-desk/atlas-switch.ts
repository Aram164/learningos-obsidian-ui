/** The three ways into the Atlas. The same switch stands on all three pages. */
import type { AppNavigator } from '../../app/navigator';
import type { AtlasHost } from '../../features/atlas/ports';
import { deskTabs } from './parts';

type AtlasPlace = 'concepts' | 'domains' | 'abilities';

export function atlasSwitch(
  slot: HTMLElement,
  page: HTMLElement,
  nav: Pick<AppNavigator, 'openAbilities' | 'openAtlas'>,
  active: AtlasPlace,
  go: AtlasHost['go'] = (target) => { void nav.openAtlas(target); },
): void {
  deskTabs<AtlasPlace>(slot, page, 'Atlas views', [['concepts', 'Concepts'], ['domains', 'Notes'], ['abilities', 'Abilities']], active, (next) => {
    if (next === active) return;
    if (next === 'abilities') void nav.openAbilities();
    else go({ concept: null, module: null, lens: next === 'domains' ? 'domains' : 'prerequisites', depth: 1 });
  });
}
