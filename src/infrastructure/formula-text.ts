import { finishRenderMath, loadMathJax, renderMath } from 'obsidian';

// Prose stays text. Only complete TeX runs are sent to the native math engine.
// A redraw owns its new element. Stale work never replaces newer text.
const pending = new WeakMap<HTMLElement, { text: string }>();
const runs = /(?<![\\$])([$]{1,2})(?!\$|\s)((?:\\[\s\S]|[^$\\])+?)\1(?!\$|\d)/g;
const active = /\\(?:href|url|html\w*|cssId|class|style|includegraphics|require|def|let|newcommand|renewcommand|unicode)\b/i;

export async function formulaText(el: HTMLElement, text: string): Promise<void> {
  if (pending.get(el)?.text === text) return;
  pending.delete(el);
  el.setText(text);
  if (!text.includes('$') || typeof renderMath !== 'function') return;
  const matches = Array.from(text.matchAll(runs));
  if (!matches.length) return;
  const work = { text };
  pending.set(el, work);
  try {
    await loadMathJax();
    if (pending.get(el) !== work) return;
    if (!el.isConnected) {
      pending.delete(el);
      return;
    }
    const parts: (string | HTMLElement)[] = [];
    let at = 0;
    for (const match of matches) {
      const source = match[2]!;
      if (source.length > 2000 || active.test(source)) continue;
      const math = renderMath(source, match[1] === '$$');
      if (math.matches('a') || math.querySelector('a, img, iframe, object, mjx-merror')) continue;
      parts.push(text.slice(at, match.index), math);
      at = match.index + match[0].length;
    }
    if (!at) return;
    el.replaceChildren(...parts, text.slice(at));
    await finishRenderMath();
  } catch {
    if (pending.get(el) === work) {
      pending.delete(el);
      el.setText(text);
    }
  }
}
