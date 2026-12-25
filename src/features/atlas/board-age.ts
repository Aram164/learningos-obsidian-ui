import { button } from '../../components';
import type { BoardCatalogEntry } from './board-controller';
import type { AtlasHost } from './ports';

/**
 * One line where an arranged map is opened: his data has moved on since it was drawn.
 *
 * Nothing is redrawn by itself, because that would move his things.
 */
export function boardAge(
  parent: HTMLElement,
  host: Pick<AtlasHost, 'atlasBoardIsOld' | 'refreshAtlasBoard'>,
  entry: BoardCatalogEntry,
): void {
  // The place is kept at once, so the answer does not land below later rows.
  const place = parent.createDiv({ cls: 'los-board-age' });
  void host.atlasBoardIsOld(entry).then((old) => {
    if (!old) return;
    const line = place.createEl('p', { cls: 'sd-note', text: 'Your data has changed since this map was drawn. ' });
    button(line, 'Refresh board', () => void host.refreshAtlasBoard(entry), 'tertiary');
  });
}
