/**
 * "Ask the agent": what it can be asked on this page, each with a line that says
 * what will happen. What the reader can do himself stands under the line.
 */
export interface AgentMenuItem {
  readonly label: string;
  readonly note: string;
  readonly run: () => unknown;
}

export function agentMenu(
  actions: HTMLElement,
  about: string,
  asks: readonly AgentMenuItem[],
  own: readonly AgentMenuItem[] = [],
): void {
  const menu = actions.createEl('details', { cls: 'sd-agent-menu' });
  const trigger = menu.createEl('summary', { cls: 'los-btn sd-agent-menu-trigger', text: 'Ask the agent' });
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.stopPropagation();
    menu.open = false;
    trigger.focus();
  });
  menu.addEventListener('focusout', (event) => {
    if (!menu.contains(event.relatedTarget as Node | null)) menu.open = false;
  });
  const list = menu.createDiv({ cls: 'sd-agent-menu-list', attr: { role: 'menu', 'aria-label': `Ask the agent about ${about}` } });
  const draw = ({ label, note, run }: AgentMenuItem) => {
    const control = list.createEl('button', { cls: 'sd-agent-menu-item is-clickable', attr: { type: 'button', role: 'menuitem' } });
    control.createEl('strong', { text: label });
    control.createSpan({ cls: 'sd-row-facts', text: note });
    control.addEventListener('click', () => { menu.removeAttribute('open'); run(); });
  };
  asks.forEach(draw);
  if (asks.length && own.length) list.createDiv({ cls: 'sd-agent-menu-sep', attr: { role: 'separator' } });
  own.forEach(draw);
}
