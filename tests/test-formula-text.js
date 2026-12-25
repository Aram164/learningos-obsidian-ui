'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { createSourceModuleLoader } = require('./source-module-loader');
const { El } = require('./harness');
const root = path.dirname(__dirname);
const node = () => Object.assign(new El('p'), {
  isConnected: true,
  replaceChildren(...parts) { this.parts = parts; },
});
const mathNode = (source, display) => ({
  source, display, matches: () => false, querySelector: () => null,
});
const load = (overrides = {}) => createSourceModuleLoader(root, { obsidian: {
  loadMathJax: async () => {},
  renderMath: mathNode,
  finishRenderMath: async () => {},
  ...overrides,
} })('src/infrastructure/formula-text.ts').formulaText;

async function main() {
  const update = load();
  const el = node();
  await update(el, 'Let $x^2$ equal $$y+1$$.');
  assert.deepEqual(el.parts.map(p => typeof p === 'string' ? p : [p.source, p.display]),
    ['Let ', ['x^2', false], ' equal ', ['y+1', true], '.']);
  const links = ['file:///tmp/x', 'javascript:void(0)', 'data:text/plain,x', 'vbscript:x',
    'obsidian://open', '../../.env', 'obsidian://learningos-material', 'https://example.org',
    '../other.md', '#heading'];
  for (const link of links) {
    const prompt = node();
    const text = '[see](' + link + ') $x$';
    await update(prompt, text);
    assert.equal(prompt.parts[0], text.slice(0, -3));
    assert.equal(prompt.parts[1].source, 'x');
  }
  for (const text of ['Price $10', 'price \\$5', '4 < 6', '$x', '$\\href{a}{b}$', '$\\require{html}$']) {
    const prompt = node();
    await update(prompt, text);
    assert.equal(prompt.text, text);
    assert.equal(prompt.parts, undefined);
  }
  const linkMath = load({ renderMath: () => ({ ...mathNode(), querySelector: () => ({}) }) });
  const guarded = node();
  await linkMath(guarded, '$x$');
  assert.equal(guarded.parts, undefined);
  const broken = load({ loadMathJax: async () => { throw Error('unavailable'); } });
  await broken(guarded, '$fallback$');
  assert.equal(guarded.text, '$fallback$');
  const stale = node();
  let resolve;
  const delayed = load({ loadMathJax: () => new Promise(r => { resolve = r; }) });
  const last = delayed(stale, '$old$');
  await delayed(stale, 'new');
  resolve();
  await last;
  assert.equal(stale.text, 'new');
  assert.equal(stale.parts, undefined);
  for (let i=0; i<150; i++) {
    const box = node();
    const done = update(box, '$x$');
    box.isConnected = false;
    await done;
    assert.equal(box.parts, undefined);
  }
  console.log('formula-text OK: inline, display, 10 inert links, blocked output, fallback, 150 detachments, stale redraw');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
