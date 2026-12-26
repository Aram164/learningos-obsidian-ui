import { button } from '../components';
import { formatUnderstoodDate, UNDERSTOOD_OFFERED, type UnderstoodState } from '../application/understood-state';

/** The one button for his private mark. A mark that arrives later changes only this button. */
export function renderUnderstoodButton(
  parent: HTMLElement,
  understood: Pick<UnderstoodState, 'mark' | 'ensureLoaded' | 'toggle'>,
  target: string,
  cls: string,
): void {
  if (!UNDERSTOOD_OFFERED) return;
  const label = (): string => {
    const date = understood.mark(target);
    return date ? `Understood on ${formatUnderstoodDate(date)} · undo` : 'Understood';
  };
  const control = button(
    parent,
    label(),
    () => { void understood.toggle(target, !understood.mark(target)); },
    'quiet',
  );
  control.addClass(cls);
  understood.ensureLoaded(target, () => { control.setText(label()); });
}
