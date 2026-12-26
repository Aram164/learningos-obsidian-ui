/**
 * The peek: a small card that says what a thing is before it is opened.
 *
 * It answers a pointer that rests, and keyboard focus, with facts the page
 * already has. The first card waits a moment, the next one comes at once, so
 * running down a list reads like turning pages. It stays while the pointer is on
 * it, and goes on Escape, a scroll, a click, or when the page is redrawn.
 */
export interface PeekCard {
  readonly title: string;
  readonly text?: string | null;
  readonly facts?: ReadonlyArray<readonly [string, string]>;
}

/** `beside` keeps clear of a list the pointer runs down; `below` of a row it runs along. */
export type PeekPlace = 'beside' | 'below';

const REST_MS = 420;
const LEAVE_MS = 140;
const WARM_MS = 600;
const WIDTH = 320;
/** Narrower than this and the words break too often; the card goes under its target instead. */
const NARROW = 236;
const GAP = 10;
/** The least distance to the edge of the page, and to its top under the toolbar. */
const EDGE = 12;
const TOOLBAR = 60;

let shown: { readonly card: HTMLElement; readonly target: HTMLElement } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let warmUntil = 0;
let peekId = 0;

/** Escape puts the card away wherever the keyboard is, and does nothing else that time. */
function onEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !shown) return;
  event.stopPropagation();
  close();
}

function close(): void {
  clearTimeout(timer);
  if (!shown) return;
  shown.card.ownerDocument.removeEventListener('keydown', onEscape, true);
  shown.card.remove();
  shown.target.removeAttribute('aria-describedby');
  shown = null;
  warmUntil = Date.now() + WARM_MS;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, Math.max(low, high)));
}

/**
 * Put the card next to its target, inside the part of the page that is on screen.
 * Beside a row it stands clear of the list: on the side with room, over the page's
 * other column. Where neither side has room it goes under the target.
 */
function place(card: HTMLElement, target: HTMLElement, page: HTMLElement, wanted: PeekPlace): void {
  const frame = page.getBoundingClientRect();
  const at = target.getBoundingClientRect();
  const left = at.left - frame.left;
  const before = left - GAP - WIDTH;
  const after = at.right - frame.left + GAP;
  const room = frame.width - EDGE - after;
  let side: 'left' | 'right' | 'above' | 'below' = 'below';
  if (wanted === 'beside') side = before >= EDGE ? 'left' : room >= NARROW ? 'right' : 'below';
  const width = side === 'right' ? Math.min(WIDTH, room) : Math.min(WIDTH, frame.width - 2 * EDGE);
  card.style.setProperty('width', `${Math.round(width)}px`);
  const height = card.offsetHeight;
  if (side === 'below' && frame.bottom - at.bottom - GAP < height + EDGE) side = 'above';
  const x = side === 'left' ? before : side === 'right' ? after : left + Math.min(0, at.width - width) / 2;
  const y = side === 'below' ? at.bottom - frame.top + GAP
    : side === 'above' ? at.top - frame.top - GAP - height
      : at.top - frame.top - 14;
  const top = clamp(y, TOOLBAR, frame.height - height - EDGE);
  card.setAttribute('data-side', side);
  card.style.setProperty('left', `${Math.round(clamp(x, EDGE, frame.width - EDGE - width))}px`);
  card.style.setProperty('top', `${Math.round(top + page.scrollTop)}px`);
  card.style.setProperty('--sd-beak', `${Math.round(clamp(at.top - frame.top + at.height / 2 - top, 18, height - 18))}px`);
}

function open(target: HTMLElement, content: () => PeekCard | null, wanted: PeekPlace): void {
  const page = target.closest<HTMLElement>('.sd-page');
  const facts = page ? content() : null;
  if (!page || !facts || !target.isConnected) return;
  close();
  const id = `sd-peek-${++peekId}`;
  const card = page.createDiv({ cls: 'sd-peek', attr: { id, role: 'tooltip' } });
  card.createDiv({ cls: 'sd-peek-title', text: facts.title });
  if (facts.text) card.createEl('p', { cls: 'sd-peek-text', text: facts.text });
  if (facts.facts?.length) {
    const list = card.createDiv({ cls: 'sd-peek-facts' });
    for (const [label, value] of facts.facts) {
      list.createSpan({ text: label });
      list.createSpan({ text: value });
    }
  }
  card.addEventListener('pointerenter', () => clearTimeout(timer));
  card.addEventListener('pointerleave', close);
  shown = { card, target };
  target.setAttribute('aria-describedby', id);
  place(card, target, page, wanted);
  page.addEventListener('scroll', close, { once: true, passive: true });
  page.ownerDocument.addEventListener('keydown', onEscape, true);
}

/** Give a target a peek. `content` is read when the card opens; `null` means there is nothing to add. */
export function peek(target: HTMLElement, content: () => PeekCard | null, wanted: PeekPlace = 'beside'): void {
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => open(target, content, wanted), shown || Date.now() < warmUntil ? 0 : REST_MS);
  };
  target.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') soon(); });
  target.addEventListener('pointerleave', () => {
    clearTimeout(timer);
    timer = setTimeout(close, LEAVE_MS);
  });
  target.addEventListener('focus', () => { if (target.matches(':focus-visible')) soon(); });
  target.addEventListener('blur', close);
  target.addEventListener('pointerdown', close);
}
