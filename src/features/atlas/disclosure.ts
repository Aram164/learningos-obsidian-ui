import type { AtlasHost } from './ports';

function disclosure(
  parent: HTMLElement,
  label: string,
  key: string,
  open: boolean,
  onToggle: (open: boolean) => void,
  cls = '',
): HTMLElement {
  const details = parent.createEl('details', {
    cls: `los-disclosure los-atlas-disclosure ${cls}`.trim(),
  });
  details.createEl('summary', { text: label });
  details.open = open;
  details.setAttribute('data-atlas-disclosure', key);
  // Native toggle fires for mouse, keyboard and programmatic opening alike.
  details.addEventListener('toggle', () => {
    if (details.isConnected !== false) onToggle(details.open);
  });
  return details.createDiv({ cls: 'los-disclosure-body' });
}

/** Native, keyboard-operable disclosure whose attention survives a redraw. */
export function conceptDisclosure(
  parent: HTMLElement,
  host: AtlasHost,
  key: string,
  label: string,
  cls = '',
): HTMLElement {
  return disclosure(
    parent, label, key,
    host.concepts.disclosures.get(key) === true,
    (open) => host.concepts.disclosures.set(key, open),
    cls,
  );
}

/** The depth remainder disclosure, whose attention is `remainderOpen`. */
export function remainderDisclosure(
  parent: HTMLElement,
  host: AtlasHost,
  label: string,
  cls = '',
): HTMLElement {
  return disclosure(
    parent, label, 'remainder',
    host.remainderOpen,
    (open) => { host.remainderOpen = open; },
    cls,
  );
}
