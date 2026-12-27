#!/usr/bin/env node
/*
 * Rendered layout witness on the design preview — zero dependencies.
 *
 * What it is. Serves the real plugin bundle with the real composed CSS on a
 * real DOM (`scripts/design-preview/serve.mjs`), fixes the main pane's width,
 * opens a surface through the plugin's own navigator, and asserts layout
 * invariants from bounding rectangles and computed styles. It is the gate the
 * simulated harness cannot be: `tests/harness.js` has no layout engine, no
 * cascade, no `:not()` and no Tab order, which is how a two-column card shipped
 * green with three stacked children (defect pass PLAN, Appendix A).
 *
 * What it is NOT. Not a behaviour test double (`tests/harness.js` is that), and
 * not a stand-in for the live app. Residual gap: Obsidian's own stylesheet
 * (`app.css`) and host chrome are absent here (`obsidian-browser.mjs:1-8`), so
 * every computed size below reflects the plugin CSS plus the preview reset
 * only. The final truth for a visual change remains the live check.
 *
 *   node scripts/rendered-check.mjs [--chrome <path>] [--out <dir>]
 *       [--only INV-1,INV-3] [--design study-desk|__base_views__] [--strict] [--keep]
 *
 * Study Desk is the only shipped design (Aram, 2026-11-29), so `--design`
 * defaults to it; the plugin's `__base_views__` test sentinel is the only other
 * value. INV-7 always measures the base feature views, the only renderer of
 * `.los-unit-layout`.
 * Output: one line per invariant, `INV-n  PASS|FAIL|ERROR|SKIP  <measured
 * fact>`, and one PNG per design × width × surface under
 * `<out>/<design>/<width>/<surface>.png` (default `<out>` is a temp dir).
 * Exit 0 when the run passes, 1 when an invariant fails or errors, 2 when the
 * runner itself cannot start (no Chrome, no Node WebSocket, preview down).
 *
 * Known-red ratchet. When `scripts/rendered-check.known-red.txt` exists (one
 * invariant id per line, `#` comments allowed) and `--strict` is not given,
 * the run passes only if the FAILing set equals the known-red set exactly —
 * an unexpected pass fails the run just like an unexpected fail, so the list
 * shrinks only deliberately. `--strict` is the release witness: it fails on
 * any FAIL, on any SKIP of a required (`optional: false`) invariant, and
 * while the known-red register is non-empty. An invariant may declare
 * `onlyDesigns` when it applies to one design only; selecting it for another
 * design executes nothing and therefore certifies nothing. Unknown or empty
 * `--only` selections are refused (exit 2) before Chrome starts. ERROR
 * always fails: an error means the runner or the fixture reach is wrong,
 * never the CSS.
 *
 * Measurement rules: the page only reports numbers (`getBoundingClientRect()`,
 * `getComputedStyle()`, `scrollWidth/clientWidth`, option text); every
 * comparison happens in Node. Surfaces are opened through
 * `globalThis.__plugin.nav.*` and awaited on a DOM predicate, never on a
 * fixed sleep. Arithmetic in the facts uses a 1 CSS-pixel tolerance because
 * rects are sub-pixel.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const KNOWN_RED = path.join(root, 'scripts/rendered-check.known-red.txt');
// Study Desk is the only shipped design; the list stays so every invariant loops
// over `ctx.designs` unchanged.
const DESIGNS = ['study-desk'];
// `__base_views__` is the plugin's test-only sentinel (`BASE_VIEWS_DESIGN_ID` in
// interface-design.ts) that draws the base feature views. Only they render
// `.los-unit-layout` (INV-7).
const BASE_VIEWS = '__base_views__';
const TOLERANCE = 1;
const METHOD_NOTE = 'Obsidian app.css absent: computed sizes are plugin CSS + preview reset only';

/* ────────────────────────────── CLI ────────────────────────────── */

function parseArgs(argv) {
  const options = { chrome: null, out: null, only: null, design: 'study-desk', strict: false, keep: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      index += 1;
      return next;
    };
    if (arg === '--chrome') options.chrome = value();
    else if (arg === '--out') options.out = path.resolve(value());
    else if (arg === '--only') options.only = value().split(',').map((id) => id.trim()).filter(Boolean);
    else if (arg === '--design') options.design = value();
    else if (arg === '--strict') options.strict = true;
    else if (arg === '--keep') options.keep = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  if (![...DESIGNS, BASE_VIEWS].includes(options.design)) {
    throw new Error(`--design must be ${BASE_VIEWS} or one of ${DESIGNS.join(', ')}`);
  }
  return options;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ────────────────────────── Chrome + preview ────────────────────────── */

function resolveChrome(explicit) {
  const tried = [];
  const candidates = [explicit, process.env.CHROME_BIN, 'google-chrome', 'google-chrome-stable', 'chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const candidate of candidates) {
    const full = candidate.includes(path.sep) ? [candidate] : pathDirs.map((dir) => path.join(dir, candidate));
    for (const candidatePath of full) {
      tried.push(candidatePath);
      if (fs.existsSync(candidatePath)) return candidatePath;
    }
  }
  throw new Error(`No Chrome binary found. Tried:\n  ${tried.join('\n  ')}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startPreview() {
  const port = await freePort();
  const child = spawn(process.execPath, ['scripts/design-preview/serve.mjs', '--port', String(port)], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/preview-config.json`);
      if (response.ok) return { child, base: `http://127.0.0.1:${port}` };
    } catch { /* not up yet */ }
    await sleep(100);
  }
  child.kill('SIGTERM');
  throw new Error(`design preview did not answer on port ${port}\n${log.slice(-2000)}`);
}

async function launchChrome(binary) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'los-rendered-chrome-'));
  const child = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Chrome printed no DevTools endpoint within 20s\n${stderr.slice(-2000)}`)), 20_000);
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited with code ${code} before exposing DevTools\n${stderr.slice(-2000)}`)); });
  });
  return { child, profile, wsUrl };
}

/* ────────────────────────────── CDP ────────────────────────────── */

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error(`WebSocket to ${this.ws.url} failed`));
      this.ws.onmessage = (event) => this.receive(event.data);
    });
  }
  receive(data) {
    const message = JSON.parse(data);
    if (message.id !== undefined) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`${waiter.method}: ${JSON.stringify(message.error)}`));
      else waiter.resolve(message.result);
      return;
    }
    this.events.push(message);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  async waitEvent(method, sessionId, since, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.events.findIndex((event, index) => index >= since && event.method === method
        && (sessionId === undefined || event.sessionId === sessionId));
      if (found >= 0) return this.events[found];
      if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs}ms waiting for ${method}`);
      await sleep(25);
    }
  }
  close() { try { this.ws.close(); } catch { /* already closed */ } }
}

class SurfaceError extends Error {
  constructor(label, predicate, bodyText) {
    super(`${label}: DOM predicate never became true within 10s: ${predicate}\n--- document.body.innerText (first 500 chars) ---\n${bodyText}`);
    this.label = label;
  }
}

/** One browser tab: navigation, evaluation, polling, screenshots. */
class Page {
  constructor(cdp, sessionId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
  }
  send(method, params) { return this.cdp.send(method, params, this.sessionId); }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`page exception: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  }
  async poll(predicate, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.evaluate(`Boolean(${predicate})`)) return true;
      await sleep(50);
    }
    throw new Error(`${label ?? 'condition'} not reached within ${timeoutMs}ms: ${predicate}`);
  }
  /** Navigate to the preview with a fixed viewport; resolves once the plugin rendered its root. */
  async load(url, viewportWidth, height = 900) {
    await this.send('Emulation.setDeviceMetricsOverride', { width: viewportWidth, height, deviceScaleFactor: 1, mobile: false });
    const since = this.cdp.events.length;
    const nav = await this.send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`navigation to ${url} failed: ${nav.errorText}`);
    await this.cdp.waitEvent('Page.loadEventFired', this.sessionId, since, 20_000);
    await this.poll('globalThis.__plugin && document.querySelector("#main .los-root")', 10_000, 'plugin boot');
  }
  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  }
  async press(key, modifiers = 0) {
    const codes = { Tab: 9, Enter: 13, ' ': 32, Escape: 27 };
    const base = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: codes[key] ?? 0, modifiers };
    // Chromium's native Enter activation needs the character event as well
    // as the keydown. Tab and Escape have no corresponding text.
    const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : '';
    const down = text ? { type: 'keyDown', text, unmodifiedText: text } : { type: 'rawKeyDown' };
    await this.send('Input.dispatchKeyEvent', { ...base, ...down });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  async clickAt(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
}

/**
 * The page-side half of measurement: numbers only, no judgement.
 * spec: { key: { sel, all?, props?: string[], sub?: { name: sel }, children?, options? } }
 */
function measureExpression(specs) {
  return `(() => {
    const specs = ${JSON.stringify(specs)};
    const rect = (r) => ({ x: r.x, y: r.y, top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height });
    const out = {};
    for (const [key, spec] of Object.entries(specs)) {
      const nodes = (spec.all ? Array.from(document.querySelectorAll(spec.sel)) : [document.querySelector(spec.sel)])
        .filter((node) => Boolean(node) && (spec.allowHidden || node.getBoundingClientRect().width + node.getBoundingClientRect().height > 0));
      out[key] = nodes.map((node) => {
        const style = getComputedStyle(node);
        const item = { rect: rect(node.getBoundingClientRect()), scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
        for (const prop of spec.props ?? []) item[prop] = style[prop];
        if (spec.sub) {
          item.sub = {};
          for (const [name, sel] of Object.entries(spec.sub)) {
            const inner = node.querySelector(sel);
            item.sub[name] = inner ? rect(inner.getBoundingClientRect()) : null;
          }
        }
        if (spec.children) item.children = Array.from(node.children)
          .map((child) => ({ cls: child.className, rect: rect(child.getBoundingClientRect()), scrollWidth: child.scrollWidth, clientWidth: child.clientWidth }));
        if (spec.options) item.options = Array.from(node.querySelectorAll('option')).map((option) => option.textContent.trim());
        return item;
      });
    }
    return JSON.stringify(out);
  })()`;
}

/* ────────────────────────── helpers ────────────────────────── */

const px = (value) => Number.parseFloat(String(value));
const tracksOf = (gridTemplateColumns) => (String(gridTemplateColumns).match(/-?\d*\.?\d+px/g) ?? []).map(px);
const firstTrack = (gridTemplateColumns) => { const [first] = tracksOf(gridTemplateColumns); return first ?? null; };
const round = (value) => (typeof value === 'number' ? Math.round(value * 10) / 10 : value);
const intersects = (a, b) => a && b && a.left < b.right - TOLERANCE && a.right > b.left + TOLERANCE
  && a.top < b.bottom - TOLERANCE && a.bottom > b.top + TOLERANCE;

const ATLAS_CONCEPT = 'concept-bayes'; // the fixture hub: 3 relations, two with context text
const REVIEW_DRAFT_ID = 'draft-rendered-witness';
const REVIEW_DRAFT = {
  kind: 'claim', id: REVIEW_DRAFT_ID, abilityId: 'ability-fixture-bayes-m2',
  abilityTitle: 'Bayes theorem applied to medical-test reasoning under a long, wrapping title',
  workspace: 'fixture-workspace', activity: 'Worked the medical-test example twice.', result: 'correct', assistance: 'none',
  conditionsMet: ['States the prior'], conditionsNotMet: [], evidenceTags: ['explains-cold'], workRef: '', claim: 'I can rewrite a conditional as a Bayes update.',
  supersedes: null, createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z',
};
const FIRST_UNIT = 'unit-fixture-sad-l02'; // fixture-vault/generated/manifest.json units[0]
const RESUME_UNIT = 'unit-fixture-sad-l04'; // the fixture resume_pointer's unit

const OPEN_ATLAS_CONCEPT = `await globalThis.__plugin.nav.openAtlas({ concept: '${ATLAS_CONCEPT}', lens: 'prerequisites', depth: 1 });`;
const OPEN_ATLAS_ENTRY = "await globalThis.__plugin.nav.openAtlas({ lens: 'prerequisites' });";
const OPEN_HOME = 'await globalThis.__plugin.nav.openHome();';
const OPEN_LIBRARY = "await globalThis.__plugin.nav.openLibraryFolder([], null, 'list');";
const openUnit = (unit) => `await globalThis.__plugin.nav.openUnit('${unit}');`;

/* ────────────────────────── invariants ──────────────────────────
 * W7 (persistent user-content across reload) is deliberately not an INV:
 * the preview harness cannot reload a plugin against persisted vault state,
 * so draft-across-reload stays a named manual native check per release
 * (save a draft, Cmd+R, confirm recovery is offered), backed by the
 * DraftStore unit tests. Do not fake it here. */

const INVARIANTS = [
  {
    id: 'INV-1', catching: 'F1, F2', optional: false,
    title: 'Atlas relation card lays its stacked children out in one grid track',
    async run(ctx) {
      // Classic shared Atlas shell; Study Desk renders v3 Atlas (INV-19, INV-20).
      const parts = [];
      let pass = true;
      for (const design of [BASE_VIEWS]) {
        const page = await ctx.load(design, 1200);
        await ctx.surface(page, design, 1200, 'atlas-concept-bayes', OPEN_ATLAS_CONCEPT,
          "document.querySelectorAll('#main .los-atlas-connection').length > 0", '#main .los-atlas-connection');
        const { card } = await ctx.measure(page, { card: { sel: '#main .los-atlas-connection', all: true, props: ['gridTemplateColumns'],
          sub: { title: '.los-atlas-connection-title', micro: '.los-micro', context: '.los-atlas-connection-context' } } });
        const first = card[0];
        const tracks = first ? tracksOf(first.gridTemplateColumns) : [];
        const microOk = card.every((c) => !c.sub.micro || !c.sub.title || c.sub.micro.top >= c.sub.title.bottom - TOLERANCE);
        const contextOk = card.every((c) => {
          if (!c.sub.context) return true;
          const above = c.sub.micro ?? c.sub.title;
          return above && c.sub.context.top >= above.bottom - TOLERANCE;
        });
        const oneTrack = card.length > 0 && card.every((c) => tracksOf(c.gridTemplateColumns).length === 1);
        if (!(oneTrack && microOk && contextOk)) pass = false;
        parts.push(`${design}: ${card.length} cards, tracks=${first?.gridTemplateColumns ?? 'none'}, `
          + (first?.sub.micro && first?.sub.title
            ? `micro.top=${round(first.sub.micro.top)} vs title.bottom=${round(first.sub.title.bottom)}`
            : 'micro/title absent')
          + `${first?.sub.context ? `, context.top=${round(first.sub.context.top)}` : ''}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-2', catching: 'F1', optional: false,
    title: 'Atlas relation cards never clip their children and the inspector keeps its 280px floor',
    async run(ctx) {
      // Classic shared Atlas shell; Study Desk renders v3 Atlas (INV-19, INV-20).
      const widths = [981, 1100, 1200, 1440];
      const parts = [];
      let pass = true;
      for (const design of [BASE_VIEWS]) {
        const facts = [];
        for (const width of widths) {
          const page = await ctx.load(design, width);
          await ctx.surface(page, design, width, 'atlas-concept-bayes', OPEN_ATLAS_CONCEPT,
            "document.querySelectorAll('#main .los-atlas-connection').length > 0", '#main .los-atlas-connection');
          const { inspector, card } = await ctx.measure(page, {
            inspector: { sel: '#main .los-atlas-inspector', props: [] },
            card: { sel: '#main .los-atlas-connection', all: true, children: true },
          });
          const inspectorWidth = inspector[0]?.rect.width ?? 0;
          let clipped = 0;
          for (const c of card) {
            const overflow = c.scrollWidth > c.clientWidth + TOLERANCE
              || c.children.some((child) => child.rect.right > c.rect.right + TOLERANCE || child.rect.left < c.rect.left - TOLERANCE);
            if (overflow) clipped += 1;
          }
          if (inspectorWidth < 280 - TOLERANCE || clipped > 0 || card.length === 0) pass = false;
          facts.push(`${width}:inspector=${round(inspectorWidth)}px,${card.length} cards,${clipped} clipped`);
        }
        parts.push(`${design}: ${facts.join(' ')}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-3', catching: 'F7', optional: false,
    title: 'Compact Atlas keeps Recently visited reachable (place rail hidden, select offers it)',
    async run(ctx) {
      // Classic shared Atlas shell; Study Desk renders v3 Atlas (INV-19, INV-20).
      const parts = [];
      let pass = true;
      for (const design of [BASE_VIEWS]) {
        const facts = [];
        const rail = {};
        const optionsAt = {};
        // 900px is a `@container los-view` rule: it measures the root's content box, so the
        // pane needs 900 + 2 × clamp(12px, 4%, 48px) before the rail reappears (1000 → 920).
        for (const width of [880, 1000]) {
          const page = await ctx.load(design, width);
          await ctx.surface(page, design, width, 'atlas-entry', OPEN_ATLAS_ENTRY,
            "document.querySelector('#main select.los-atlas-domain-filter')");
          const { placeRail, select, root } = await ctx.measure(page, {
            placeRail: { sel: '#main .los-atlas-place-rail', props: ['display'], allowHidden: true },
            select: { sel: '#main select.los-atlas-domain-filter', options: true },
            root: { sel: '#main .los-root', props: ['paddingLeft', 'paddingRight'] },
          });
          rail[width] = placeRail[0]?.display ?? 'absent';
          optionsAt[width] = select[0]?.options ?? [];
          const content = root[0] ? root[0].rect.width - px(root[0].paddingLeft) - px(root[0].paddingRight) : 0;
          facts.push(`${width}:rail=${rail[width]},leaf content=${round(content)}px`);
        }
        const hasRecents = optionsAt[880].some((text) => text === 'Recently visited');
        if (!(rail[880] === 'none' && rail[1000] !== 'none' && hasRecents)) pass = false;
        parts.push(`${design}: ${facts.join(' ')},"Recently visited" option at 880=${hasRecents}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-4', catching: 'F9', optional: false,
    title: 'Review collapse (one track, static badge, no reserved eyebrow padding) follows the leaf container in both designs',
    async run(ctx) {
      const parts = [];
      let pass = true;
      // F9 lives in the base cascade (modules 20 and 28), not in a design sheet, so
      // Study Desk and the base views are both measured whatever --design says.
      for (const design of [...new Set([...ctx.designs, BASE_VIEWS])]) {
        // Viewport 1400 > 820 so the viewport media query stays inactive while the
        // 700px pane is inside the 850px leaf container: the disagreement F9 describes.
        const page = await ctx.load(design, 700, 1400);
        await page.evaluate(`(() => {
          const drafts = globalThis.__plugin.settings.uiDrafts.abilityDrafts;
          drafts[${JSON.stringify(REVIEW_DRAFT_ID)}] = ${JSON.stringify(REVIEW_DRAFT)};
          return Boolean(drafts[${JSON.stringify(REVIEW_DRAFT_ID)}]);
        })()`);
        await ctx.surface(page, design, 700, 'review-draft',
          `await globalThis.__plugin.nav.openReview(${JSON.stringify(REVIEW_DRAFT_ID)});`,
          "document.querySelector('#main .los-review-draft-badge')", '#main .los-review-draft-badge');
        const { badge, detail, split, eyebrow } = await ctx.measure(page, {
          badge: { sel: '#main .los-review-draft-badge', props: ['position'] },
          detail: { sel: '#main .los-review-detail', children: true },
          split: { sel: '#main .los-review-split', props: ['gridTemplateColumns'] },
          eyebrow: { sel: '#main .los-review-eyebrow', props: ['paddingRight'] },
        });
        const b = badge[0];
        const siblings = (detail[0]?.children ?? []).filter((child) => !String(child.cls).includes('los-review-draft-badge'));
        const below = siblings.filter((child) => child.rect.top >= b.rect.top - TOLERANCE)
          .sort((x, y) => x.rect.top - y.rect.top);
        const nextBlock = below[0] ?? null;
        const overlaps = siblings.filter((child) => intersects(b.rect, child.rect));
        const staticPosition = b.position === 'static';
        const noOverlap = !nextBlock || b.rect.bottom <= nextBlock.rect.top + TOLERANCE;
        const tracks = split[0] ? tracksOf(split[0].gridTemplateColumns).length : 0;
        if (!(staticPosition && noOverlap && !overlaps.length && px(eyebrow[0].paddingRight) === 0 && tracks === 1)) pass = false;
        parts.push(`${design}: position=${b.position}, badge.bottom=${round(b.rect.bottom)}, `
          + `${overlaps.length} sibling block(s) intersected${overlaps.length ? ` (${overlaps.map((child) => child.cls).join(', ')})` : ''}`
          + `${nextBlock ? `, next block top=${round(nextBlock.rect.top)}` : ', badge is the last block in flow'}`
          + `, eyebrow padding-right=${eyebrow[0]?.paddingRight ?? 'absent'}, review split tracks=${tracks}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-5', catching: 'F8', optional: false,
    title: 'Home h1 size belongs to the design (Study Desk 40px)',
    expected: { 'study-desk': 40 },
    async run(ctx) {
      const parts = [];
      let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 1200);
        await ctx.surface(page, design, 1200, 'home', OPEN_HOME, "document.querySelector('#main .los-root h1')");
        const { h1 } = await ctx.measure(page, { h1: { sel: '#main .los-root h1', props: ['fontSize'] } });
        const size = px(h1[0]?.fontSize);
        const expected = this.expected[design];
        if (size !== expected) pass = false;
        parts.push(`${design}: ${size}px (expected ${expected}px)`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-6', catching: 'Finder CSS reconciliation guard', optional: false,
    title: 'Library folder list stacks its inspector up to 720px of folder content and places it beside at 1400, places never clipped',
    async run(ctx) {
      const parts = [];
      let pass = true;
      // Study Desk measures the inset folder container. Exercise both sides.
      for (const design of ctx.designs) {
        const facts = [];
        for (const width of [480, 640, 760, 980, 1400]) {
          const page = await ctx.load(design, width);
          await ctx.surface(page, design, width, 'library-folder', OPEN_LIBRARY,
            "document.querySelector('#main .los-finder-list') && document.querySelector('#main .los-finder-inspector')");
          const { list, inspector, place, placesList, root } = await ctx.measure(page, {
            list: { sel: '#main .los-finder-list' }, inspector: { sel: '#main .los-finder-inspector', props: ['position'] },
            place: { sel: '#main .los-finder-place', all: true },
            placesList: { sel: '#main .los-finder-places-list', props: ['display', 'gridTemplateColumns'] },
            root: { sel: '#main .sd-folders', props: ['paddingLeft', 'paddingRight'] },
          });
          if (!list[0] || !inspector[0]) { pass = false; facts.push(`${width}:list or inspector absent`); continue; }
          const rootRight = root[0]?.rect.right ?? Infinity;
          const clippedPlaces = place.filter((p) => p.rect.right > rootRight + TOLERANCE).length;
          const stacked = inspector[0].rect.top >= list[0].rect.bottom - TOLERANCE;
          const beside = inspector[0].rect.left >= list[0].rect.right - TOLERANCE;
          // Stacked also means in flow: the base inspector is sticky, and only the
          // container rule's static copy makes the stacked layout behave as one.
          const inFlow = inspector[0].position === 'static';
          if (!root[0]) throw new Error('folder container absent');
          const content = root[0].rect.width - px(root[0].paddingLeft) - px(root[0].paddingRight);
          const expectStacked = content <= 720;
          const ok = expectStacked ? (stacked && inFlow) : beside;
          if (!ok || clippedPlaces > 0) pass = false;
          const listTracks = placesList[0] ? tracksOf(placesList[0].gridTemplateColumns).length : 0;
          facts.push(`${width}(content ${round(content)}px):${ok ? (expectStacked ? 'stacked' : 'beside') : (stacked ? 'stacked' : beside ? 'beside' : 'neither')},`
            + `inspector ${inspector[0].position},${place.length} places,${clippedPlaces} clipped,places-list ${placesList[0]?.display ?? 'absent'}/${listTracks} col`);
        }
        parts.push(`${design}: ${facts.join(' ')}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-7', catching: 'Unit rail inversion', optional: false,
    title: 'Unit layout rail does not widen as the pane narrows from 1000 to 960',
    async run(ctx) {
      // Only the base feature views render `.los-unit-layout`; Study Desk draws
      // its own unit screen (`.sd-page`), so this invariant runs there.
      const parts = [];
      let pass = true;
      for (const design of [BASE_VIEWS]) {
        const first = {};
        for (const width of [1000, 960]) {
          const page = await ctx.load(design, width);
          await ctx.surface(page, design, width, `unit-${FIRST_UNIT}`, openUnit(FIRST_UNIT), "document.querySelector('#main .los-unit-layout')");
          const { layout } = await ctx.measure(page, { layout: { sel: '#main .los-unit-layout', props: ['gridTemplateColumns'] } });
          first[width] = firstTrack(layout[0]?.gridTemplateColumns);
        }
        const ok = first[1000] !== null && first[960] !== null && first[960] <= first[1000] + TOLERANCE;
        if (!ok) pass = false;
        parts.push(`base views: first track ${round(first[1000])}px at 1000 → ${round(first[960])}px at 960`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-8', catching: 'F10', optional: false,
    title: 'Global search modal contains real Tab order and Shift+Tab from the dialog wraps to the last control',
    async run(ctx) {
      const parts = [];
      let pass = true;
      const insideExpr = `(() => { const m = document.querySelector('.modal-container .modal'); return Boolean(m && m.contains(document.activeElement)); })()`;
      const lastExpr = `(() => { const m = document.querySelector('.modal-container .modal'); const a = document.activeElement;
        const controls = [...m.querySelectorAll('input, button, select, textarea, a[href], [tabindex]')].filter((el) => el.tabIndex >= 0 && !el.disabled && el.getAttribute('type') !== 'hidden' && (typeof el.checkVisibility !== 'function' || el.checkVisibility()));
        const last = controls[controls.length - 1];
        return { inside: m.contains(a), isLast: controls.length > 0 && a === last, count: controls.length,
          active: a ? a.tagName + '.' + String(a.className).slice(0, 40) : 'none',
          last: last ? last.tagName + '.' + String(last.className).slice(0, 40) : 'none' }; })()`;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 800);
        await page.evaluate("(() => { globalThis.__plugin.nav.openGlobalSearch(''); return true; })()");
        await page.poll("document.querySelector('.modal-container .modal')", 10_000, 'search modal');
        // Negative controls for the trap's tabbability classification: a
        // tabindex="-1" button and a hidden input appended inside the modal
        // must never be treated as Tab stops. Before the classification fix
        // the trap wraps Shift+Tab onto the injected button and this
        // invariant fails; afterwards it wraps to the real last control.
        await page.evaluate(`(() => { const m = document.querySelector('.modal-container .modal');
          const trap = document.createElement('button'); trap.textContent = 'INV-8 negative control';
          trap.setAttribute('tabindex', '-1'); trap.setAttribute('data-inv8-trap', 'tabindex');
          const hidden = document.createElement('input'); hidden.type = 'hidden'; hidden.setAttribute('data-inv8-trap', 'hidden');
          m.append(trap, hidden); return true; })()`);
        await page.screenshot(ctx.file(design, 800, 'search-modal'));
        const focused = await page.evaluate(`(() => { const m = document.querySelector('.modal-container .modal');
          const first = [...m.querySelectorAll('input, button, select, textarea, a[href], [tabindex]')].find((el) => el.tabIndex >= 0 && !el.disabled && el.getAttribute('type') !== 'hidden');
          first?.focus(); return Boolean(first); })()`);
        let escapedAt = null;
        for (let step = 1; step <= 40; step += 1) {
          await page.press('Tab');
          if (!(await page.evaluate(insideExpr))) { escapedAt = step; break; }
        }
        await page.evaluate("document.querySelector('.modal-container .modal').focus(); true");
        await page.press('Tab', 8);
        const after = await page.evaluate(lastExpr);
        const ok = focused && escapedAt === null && after.inside && after.isLast;
        if (!ok) pass = false;
        parts.push(`${design}: ${after.count} controls, Tab×40 ${escapedAt === null ? 'stayed inside' : `escaped at step ${escapedAt}`}, `
          + `Shift+Tab from dialog ${after.inside ? (after.isLast ? 'wrapped to last control' : `stayed inside but not on last control (active ${after.active}, last ${after.last})`) : 'left the modal'}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-9', catching: 'F12', optional: false, onlyDesigns: DESIGNS,
    title: 'Material disclosure preserves native keyboard activation, focus, scroll and region identity',
    async run(ctx) {
      const parts = [];
      let pass = true;
      for (const design of ctx.designs) {
        const page = ctx.page;
        // Remove the link from one synthetic placement so its real primary
        // button is a disclosure. The stock fixture gives each row an opener.
        const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', {
          source: `(() => {
            const realFetch = globalThis.fetch.bind(globalThis);
            globalThis.fetch = async (input, init) => {
              const response = await realFetch(input, init);
              if (input !== 'manifest.json') return response;
              const manifest = await response.json();
              const material = manifest.study_maps.flatMap((map) => map.stages)
                .flatMap((stage) => stage.resources ?? [])
                .find((entry) => entry.id === 'resource-fixture-bayes-explainer');
              delete material.url;
              return Response.json(manifest);
            };
          })()`,
        });
        try {
          await ctx.load(design, 1000, 1000, 520);
        } finally {
          await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
        }
        await ctx.surface(page, design, 1000, `unit-${RESUME_UNIT}`, openUnit(RESUME_UNIT), "document.querySelector('#main .sd-page')");
        await page.evaluate(`(() => {
          const tab = [...document.querySelectorAll('#main .los-filter-tab')]
            .find((node) => node.textContent.trim() === 'Materials');
          tab?.click();
        })()`);
        await page.poll("[...document.querySelectorAll('#main .sd-mrow-open[aria-expanded]')].some((node) => node.getClientRects().length > 0)",
          10_000, 'visible material row with a primary disclosure');
        const setup = await page.evaluate(`(() => {
          const primary = [...document.querySelectorAll('#main .sd-mrow-open[aria-expanded]')]
            .find((node) => node.getClientRects().length > 0 && (node.checkVisibility?.() ?? true));
          const row = primary.closest('.sd-mrow');
          const chevron = row.querySelector('.sd-mrow-expand');
          const leaf = row.closest('.view-content');
          const key = row.getAttribute('data-material-key');
          const scrollOwners = [];
          for (let el = row.parentElement; el; el = el.parentElement) {
            if (/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)) scrollOwners.push(el);
          }
          if (!scrollOwners.includes(document.scrollingElement)) scrollOwners.push(document.scrollingElement);
          primary.id = 'inv9-primary';
          chevron.id = 'inv9-chevron';
          row.scrollIntoView({ block: 'center', behavior: 'instant' });
          globalThis.__inv9 = { primary, chevron, row, leaf, key, scrollOwners };
          return { key, scrollable: scrollOwners.some((el) => el.scrollHeight > el.clientHeight) };
        })()`);
        await page.screenshot(ctx.file(design, 1000, `unit-${RESUME_UNIT}-materials`));

        const exposed = async (control) => {
          const { root: dom } = await page.send('DOM.getDocument', { depth: 0 });
          const { nodeId } = await page.send('DOM.querySelector', { nodeId: dom.nodeId, selector: `#inv9-${control}` });
          if (!nodeId) return false;
          const { nodes } = await page.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
          return nodes.some((node) => !node.ignored && node.role?.value === 'button' && Boolean(node.name?.value));
        };
        const accessible = await exposed('primary') && await exposed('chevron');
        const state = (control) => page.evaluate(`(() => {
          const { row, leaf, key, scrollOwners, ${control}: selected } = globalThis.__inv9;
          const copies = [...leaf.querySelectorAll('.sd-mrow')].filter((node) => node.getAttribute('data-material-key') === key);
          const region = row.querySelector('.sd-mrow-details');
          return { focused: document.activeElement === selected, connected: selected.isConnected,
            scroll: scrollOwners.map((el) => el.scrollTop),
            expanded: selected.getAttribute('aria-expanded'),
            region: region?.id ?? null, copies: copies.length,
            validControls: copies.every((copy) => {
              const detail = copy.querySelector('.sd-mrow-details');
              const chevron = copy.querySelector('.sd-mrow-expand');
              const primary = copy.querySelector('.sd-mrow-open[aria-expanded]');
              return [chevron, ...(primary ? [primary] : [])].every((button) =>
                button.getAttribute('aria-expanded') === String(Boolean(detail)) &&
                button.getAttribute('aria-controls') === (detail?.id ?? null)) &&
                (!detail || (detail.getAttribute('role') === 'region' && Boolean(detail.getAttribute('aria-label')) &&
                  document.querySelectorAll('[id="' + detail.id + '"]').length === 1));
            }),
            synchronized: copies.every((copy) => copy.querySelector('.sd-mrow-expand')
              .getAttribute('aria-expanded') === selected.getAttribute('aria-expanded')),
          };
        })()`);

        const actions = [
          ['chevron', ' ', true], ['chevron', 'Enter', false],
          ['chevron', 'click', true], ['chevron', 'click', false],
          ['primary', 'Enter', true], ['primary', ' ', false],
        ];
        const failures = [];
        for (const [control, input, open] of actions) {
          const point = await page.evaluate(`(() => {
            const el = globalThis.__inv9.${control};
            el.focus({ preventScroll: true });
            const box = el.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          })()`);
          const before = await state(control);
          if (input === 'click') await page.clickAt(point.x, point.y);
          else await page.press(input);
          await page.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
          const after = await state(control);
          if (before.expanded !== String(!open) || after.expanded !== String(open) ||
            !after.focused || !after.connected || Boolean(after.region) !== open ||
            !after.validControls || !after.synchronized || after.copies < 1 ||
            !after.scroll.every((top, index) => Math.abs(top - before.scroll[index]) <= TOLERANCE)) {
            failures.push(`${control}/${input === ' ' ? 'Space' : input}: ${JSON.stringify({ before, after })}`);
          }
        }
        if (!accessible || !setup.scrollable || failures.length) pass = false;
        parts.push(`${design}: key=${JSON.stringify(setup.key)}, AX buttons=${accessible}, scroll owner=${setup.scrollable}, `
          + (failures.length ? failures.join(' | ') : 'Space, Enter and click kept focus, scroll and valid region targets'));
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-13', catching: 'UI-AUDIT preview boot (1f8b16a) · W6', optional: false,
    title: 'Plugin boots in the browser preview and Home renders (explicit boot witness)',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 1200);
        const booted = await page.evaluate("Boolean(globalThis.__plugin && document.querySelector('#main .los-root'))");
        await ctx.surface(page, design, 1200, 'home', OPEN_HOME, "document.querySelector('#main .los-root h1')");
        if (!booted) pass = false;
        parts.push(`${design}: plugin=${booted}, home rendered`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-14', catching: 'STG-01 · W1', optional: false,
    title: 'All stages are reachable without page overflow at 530px and 320px',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const facts = [];
        for (const width of [530, 320]) {
          const page = await ctx.load(design, width);
          await ctx.surface(page, design, width, `unit-${RESUME_UNIT}`, openUnit(RESUME_UNIT), "document.querySelector('#main .sd-page')");
          await page.evaluate(`(() => {
            const enter = document.querySelector('#main .sd-stop-start button.los-btn--cta');
            enter?.click(); return Boolean(enter);
          })()`);
          await page.poll("document.querySelector('#main .sd-strip')", 10_000, 'stage strip');
          const m = JSON.parse(await page.evaluate(`JSON.stringify((() => {
            const strip = document.querySelector('#main .sd-strip');
            const picker = document.querySelector('#main .sd-compact-stage-select');
            const root = document.querySelector('#main .los-root');
            return { choices: picker?.options.length, visible: picker?.offsetWidth > 0, stripSW: strip?.scrollWidth ?? -1, stripCW: strip?.clientWidth ?? -1,
              rootSW: root?.scrollWidth ?? -1, rootCW: root?.clientWidth ?? -1,
              tabs: strip?.querySelectorAll('.sd-strip-tab').length ?? 0 };
          })())`));
          const ok = m.visible && m.choices === m.tabs && m.tabs > 0 && m.stripSW <= m.stripCW + TOLERANCE && m.rootSW <= m.rootCW + TOLERANCE;
          if (!ok) pass = false;
          facts.push(`${width}: tabs=${m.tabs} choices=${m.choices} visible=${m.visible} strip ${m.stripSW}/${m.stripCW} root ${m.rootSW}/${m.rootCW}`);
        }
        parts.push(`${design}: ${facts.join(' ')}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-15', catching: 'LIB-01..03 · W3', optional: false,
    title: 'Library list precedes its inspector in visual order at narrow width',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 480);
        await ctx.surface(page, design, 480, 'library-folder', OPEN_LIBRARY,
          "document.querySelector('#main .los-finder-list') && document.querySelector('#main .los-finder-inspector')");
        const { list, inspector } = await ctx.measure(page, {
          list: { sel: '#main .los-finder-list' }, inspector: { sel: '#main .los-finder-inspector' },
        });
        const ok = Boolean(list[0] && inspector[0] && list[0].rect.top <= inspector[0].rect.top + TOLERANCE);
        if (!ok) pass = false;
        parts.push(`${design}: list.top=${round(list[0]?.rect.top)} inspector.top=${round(inspector[0]?.rect.top)}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-16', catching: 'ATL focus family · W4/W5', optional: false,
    title: 'Global search modal takes initial focus inside the dialog',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 800);
        await page.evaluate("(() => { globalThis.__plugin.nav.openGlobalSearch(''); return true; })()");
        await page.poll("document.querySelector('.modal-container .modal')", 10_000, 'search modal');
        await sleep(150);
        const inside = await page.evaluate("(() => { const m = document.querySelector('.modal-container .modal'); return Boolean(m && m.contains(document.activeElement)); })()");
        if (!inside) pass = false;
        parts.push(`${design}: initial focus inside modal=${inside}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-17', catching: 'PRA-12/NTS · W2', optional: false,
    title: 'Unit page has no horizontal page overflow at 530px (practice/stage workspace)',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 530);
        await ctx.surface(page, design, 530, `unit-${RESUME_UNIT}`, openUnit(RESUME_UNIT), "document.querySelector('#main .sd-page')");
        const m = JSON.parse(await page.evaluate(`JSON.stringify((() => {
          const el = document.documentElement;
          return { sw: el.scrollWidth, cw: el.clientWidth };
        })())`));
        const ok = m.sw <= m.cw + TOLERANCE;
        if (!ok) pass = false;
        parts.push(`${design}: document ${m.sw}/${m.cw} at 530`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  ...headingGuards(),
  {
    id: 'INV-18', catching: 'X-02 Lamplight dark palette', optional: false, onlyDesigns: DESIGNS,
    title: 'Lamplight dark mode renders true warm dark paper (#1a1614) and readable cream ink (#f4ece3)',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 1200, 1416, 900, '&theme=dark', false);
        await ctx.surface(page, design, 1200, 'home-dark', OPEN_HOME, "document.querySelector('#main .sd-page')");
        const m = JSON.parse(await page.evaluate(`JSON.stringify((() => {
          const root = document.querySelector('#main .sd-page');
          const cs = getComputedStyle(root);
          const el = document.documentElement;
          return { bg: cs.backgroundColor, color: cs.color, sw: el.scrollWidth, cw: el.clientWidth };
        })())`));
        await ctx.surface(page, design, 1200, 'atlas-home-dark', OPEN_ATLAS_ENTRY, "document.querySelector('#main .sd-atlas-topic-card')");
        const ok = m.bg === 'rgb(26, 22, 20)' && m.color === 'rgb(244, 236, 227)' && m.sw <= m.cw + TOLERANCE;
        if (!ok) pass = false;
        parts.push(`${design}: bg=${m.bg} color=${m.color} overflow=${m.sw}/${m.cw}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-19', catching: 'V4-A/V3-B/V3-B’ Atlas Topics & Courses Home, SVG DAG Map, and List view', optional: false, onlyDesigns: DESIGNS,
    title: 'Study Desk v4 Atlas renders topic cards, Courses module revision cards, interactive SVG DAG map, and grouped list without overflow',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 1200, 1416, 900, '', false);
        await ctx.surface(page, design, 1200, 'atlas-v3-home', OPEN_ATLAS_ENTRY, "document.querySelector('#main .sd-atlas-topic-card')");
        await page.evaluate(`(() => {
          const tab = [...document.querySelectorAll('#main .los-filter-tab')].find((el) => el.textContent.trim() === 'Courses');
          tab?.click(); return Boolean(tab);
        })()`);
        await page.poll("document.querySelector('#main .sd-atlas-mod-card')", 10_000, 'atlas course module cards');
        await ctx.surface(page, design, 1200, 'atlas-v3-map',
          "await globalThis.__plugin.nav.openAtlas({ concept: null, module: 'module-fixture-m2', lens: 'prerequisites' });",
          "document.querySelector('#main .sd-concept-map .sd-atlas-node-card')");
        await sleep(120);
        await page.screenshot(ctx.file(design, 1200, 'atlas-v3-map'));
        const mapM = JSON.parse(await page.evaluate(`JSON.stringify((() => {
          const nodes = document.querySelectorAll('#main .sd-atlas-node-card').length;
          const svg = Boolean(document.querySelector('#main svg.sd-concept-arrows'));
          const edges = document.querySelectorAll('#main svg.sd-concept-arrows path[d]').length;
          const root = document.querySelector('#main .sd-page');
          return { nodes, svg, edges, sw: root?.scrollWidth ?? -1, cw: root?.clientWidth ?? -1 };
        })())`));
        await page.evaluate(`(() => {
          const tab = [...document.querySelectorAll('#main .los-filter-tab')].find((el) => el.textContent.trim() === 'List');
          tab?.click(); return Boolean(tab);
        })()`);
        await page.poll("document.querySelector('#main .sd-atlas-list-row')", 10_000, 'atlas list rows');
        await sleep(80);
        await page.screenshot(ctx.file(design, 1200, 'atlas-v3-list'));
        const listRows = await page.evaluate("document.querySelectorAll('#main .sd-atlas-list-row').length");
        const ok = mapM.nodes >= 2 && mapM.svg && mapM.edges >= 1 && listRows >= 2 && mapM.sw <= mapM.cw + TOLERANCE;
        if (!ok) pass = false;
        parts.push(`${design}: dag nodes=${mapM.nodes} edges=${mapM.edges} listRows=${listRows} page=${mapM.sw}/${mapM.cw}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-20', catching: 'V3-C Concept Page neighborhood and narrow collapse', optional: false, onlyDesigns: DESIGNS,
    title: 'Study Desk v3 Concept Page shows 3-col neighborhood at 1200px and collapses cleanly at 640px',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 1200, 1416, 900, '', false);
        await ctx.surface(page, design, 1200, 'atlas-v3-concept', OPEN_ATLAS_CONCEPT,
          "document.querySelector('#main .sd-atlas-def-card') && document.querySelector('#main .sd-atlas-hood-map')");
        const wide = await ctx.measure(page, {
          hood: { sel: '#main .sd-atlas-hood-map', props: ['gridTemplateColumns'] },
          def: { sel: '#main .sd-atlas-def-card' },
          menu: { sel: '#main .sd-agent-menu-trigger' },
        });
        const wideTracks = wide.hood[0] ? tracksOf(wide.hood[0].gridTemplateColumns).length : 0;

        await ctx.load(design, 640);
        await ctx.surface(page, design, 640, 'atlas-v3-concept-narrow', OPEN_ATLAS_CONCEPT,
          "document.querySelector('#main .sd-atlas-hood-map')");
        const narrow = await ctx.measure(page, {
          hood: { sel: '#main .sd-atlas-hood-map', props: ['gridTemplateColumns'] },
        });
        const narrowTracks = narrow.hood[0] ? tracksOf(narrow.hood[0].gridTemplateColumns).length : 0;
        const ov = JSON.parse(await page.evaluate('JSON.stringify({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })'));
        const ok = wideTracks === 3 && narrowTracks === 1 && Boolean(wide.def[0]) && Boolean(wide.menu[0]) && ov.sw <= ov.cw + TOLERANCE;
        if (!ok) pass = false;
        parts.push(`${design}: 1200px=${wideTracks} cols, 640px=${narrowTracks} col, overflow=${ov.sw}/${ov.cw}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-21', catching: 'Stage D full Study Desk screen matrix + compact 520px', optional: false, onlyDesigns: DESIGNS,
    title: 'All redesigned Study Desk screens (Home, Modules, Module Detail, Unit, Library, Garden, Diagnostics, Capture) render with zero horizontal overflow',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 1200, 1416, 900, '', false);
        const surfaces = [
          ['home-full', OPEN_HOME, "document.querySelector('#main .sd-hero')"],
          ['modules', 'await globalThis.__plugin.nav.openModules();', "document.querySelector('#main .sd-module-row')"],
          ['module-detail', "await globalThis.__plugin.nav.openModule('module-fixture-m2');", "document.querySelector('#main .sd-unit-sheet')"],
          ['unit-plan', openUnit(RESUME_UNIT), "document.querySelector('#main .sd-route')"],
          ['library-shelves', "await globalThis.__plugin.nav.openLibraryHome('sources');", "document.querySelector('#main .sd-shelf-card')"],
          ['library-source', "await globalThis.__plugin.nav.openSourceDetail('source-fixture-book');", "document.querySelector('#main .sd-page')"],
          ['garden', 'await globalThis.__plugin.nav.openGarden();', "document.querySelector('#main .sd-garden-layout')"],
          ['diagnostics', 'await globalThis.__plugin.nav.openDiagnostics();', "document.querySelector('#main .los-diagnostic-pages')"],
          ['capture', 'await globalThis.__plugin.nav.openCapture();', "document.querySelector('#main .los-capture-panel')"],
        ];
        const bad = [];
        for (const [name, nav, ready] of surfaces) {
          await ctx.surface(page, design, 1200, name, nav, ready);
          const ov = JSON.parse(await page.evaluate('JSON.stringify({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })'));
          if (ov.sw > ov.cw + TOLERANCE) bad.push(`${name}:${ov.sw}/${ov.cw}`);
        }
        // Also capture C5 Notes tab & D1' Session at 1200px + D4 Compact 520px Session
        await ctx.surface(page, design, 1200, 'unit-notes', openUnit(RESUME_UNIT), "document.querySelector('#main .sd-route')");
        await page.evaluate("([...document.querySelectorAll('#main .los-filter-tab')].find((el) => el.textContent.trim() === 'Notes'))?.click(); true");
        await page.poll("document.querySelector('#main .sd-notes-card')", 10_000, 'unit notes tab');
        await sleep(80);
        await page.screenshot(ctx.file(design, 1200, 'unit-notes'));

        await page.evaluate("([...document.querySelectorAll('#main .los-filter-tab')].find((el) => el.textContent.trim() === 'Stages'))?.click(); true");
        await page.poll("document.querySelector('#main .sd-route')", 10_000, 'unit stages tab');
        await page.evaluate("document.querySelector('#main .sd-stop-start button.los-btn--cta')?.click(); true");
        await page.poll("document.querySelector('#main .sd-book-spread')", 10_000, 'unit session spread');
        await sleep(80);
        await page.screenshot(ctx.file(design, 1200, 'unit-session'));

        await ctx.load(design, 520);
        await ctx.surface(page, design, 520, 'unit-session-520', openUnit(RESUME_UNIT), "document.querySelector('#main .sd-route')");
        await page.evaluate("document.querySelector('#main .sd-stop-start button.los-btn--cta')?.click(); true");
        await page.poll("document.querySelector('#main .sd-book-spread')", 10_000, 'compact session spread');
        await sleep(80);
        await page.screenshot(ctx.file(design, 520, 'unit-session-520'));
        const compactOv = JSON.parse(await page.evaluate('JSON.stringify({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, picker: getComputedStyle(document.querySelector("#main .sd-compact-stage-picker")).display })'));
        if (compactOv.sw > compactOv.cw + TOLERANCE || compactOv.picker === 'none') {
          bad.push(`compact-520:${compactOv.sw}/${compactOv.cw}/picker=${compactOv.picker}`);
        }
        if (bad.length) pass = false;
        parts.push(`${design}: ${surfaces.length + 3} screens checked, issues=${bad.length ? bad.join(', ') : 'none'}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
  {
    id: 'INV-22', catching: 'V3-F Global Search concepts & alias scope', optional: false, onlyDesigns: DESIGNS,
    title: 'Global Search modal renders Concepts tab and returns concept results cleanly without overflow',
    async run(ctx) {
      const parts = []; let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 960);
        await page.evaluate("(() => { globalThis.__plugin.nav.openGlobalSearch('Bayes'); return true; })()");
        await page.poll("document.querySelector('.modal .los-search-result[data-kind=\"concepts\"]')", 10_000, 'concept search result');
        await sleep(80);
        await page.screenshot(ctx.file(design, 960, 'search-v3-concepts'));
        const m = JSON.parse(await page.evaluate(`JSON.stringify((() => {
          const modal = document.querySelector('.modal-container .modal');
          const tabs = modal?.querySelectorAll('.los-search-tab').length ?? 0;
          const concepts = modal?.querySelectorAll('.los-search-result[data-kind="concepts"]').length ?? 0;
          return { tabs, concepts, sw: modal?.scrollWidth ?? -1, cw: modal?.clientWidth ?? -1 };
        })())`));
        const ok = m.tabs === 4 && m.concepts >= 1 && m.sw <= m.cw + TOLERANCE;
        if (!ok) pass = false;
        parts.push(`${design}: tabs=${m.tabs} concepts=${m.concepts} modal=${m.sw}/${m.cw}`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  },
];

/* Check the design's explicit type rules in the cascade. Study Desk's review
 * title and dialog headings share a 26px serif on a 32px line. The feature
 * styles alone set 22px, so merely finding the right modal is insufficient. */
function headingGuards() {
  const open = {
    abilities: (page) => page.evaluate('(async () => { await globalThis.__plugin.nav.openAbilities(); return true; })()'),
    review: async (page) => {
      await page.evaluate(`(() => {
        const drafts = globalThis.__plugin.settings.uiDrafts.abilityDrafts;
        drafts[${JSON.stringify(REVIEW_DRAFT_ID)}] = ${JSON.stringify(REVIEW_DRAFT)};
        return true;
      })()`);
      await page.evaluate(`(async () => { await globalThis.__plugin.nav.openReview(${JSON.stringify(REVIEW_DRAFT_ID)}); return true; })()`);
    },
    // The comparison is a modal opened from the Unit stage: Study Desk enters the
    // stage session and opens the stage menu; the base feature views
    // offer "Compare all" from the stage itself.
    compare: async (page, design) => {
      await page.evaluate(`(async () => { ${openUnit(RESUME_UNIT)} return true; })()`);
      await page.poll("document.querySelector('#main .los-root')", 10_000, 'unit');
      await page.evaluate(`(() => {
        const enter = document.querySelector('#main .sd-stop-start button.los-btn--cta');
        enter?.click(); return Boolean(enter);
      })()`);
      await page.poll("document.querySelector('#main .sd-book-spread')", 10_000, 'comparison stage');
      await page.evaluate("document.querySelector('#main summary[aria-label=\"More for this stage\"]')?.click(); true");
      const clicked = await page.evaluate(`(() => {
        const link = [...document.querySelectorAll('#main button')].find((el) => el.textContent.trim() === 'Compare its materials' && el.closest('details[open]'));
        if (!link) return false; link.click(); return true;
      })()`);
      if (!clicked) throw new Error(`no comparison trigger renders for ${RESUME_UNIT} (${design}) in the preview`);
    },
  };
  const guards = [
    { id: 'INV-10', catching: 'F8 guard', title: 'Ability region heading keeps its 16px', sel: '#main .los-ability-region-head h2', expected: 16, surface: 'abilities', open: open.abilities },
    { id: 'INV-11', catching: 'F8 guard', title: 'Review detail heading uses the 26px Study Desk serif', sel: '#main .los-review-detail > h2', expected: 26, surface: 'review-draft', open: open.review },
    { id: 'INV-12', catching: 'F8 guard', title: 'Material comparison uses the Study Desk dialog heading', sel: '.los-compare-head h1', expected: 26, surface: 'material-compare', open: open.compare },
  ];
  return guards.map((guard) => ({
    id: guard.id, catching: guard.catching, optional: false,
    title: guard.title,
    async run(ctx) {
      const parts = [];
      let pass = true;
      for (const design of ctx.designs) {
        const page = await ctx.load(design, 1200);
        await guard.open(page, design);
        await page.poll(`document.querySelector(${JSON.stringify(guard.sel)})`, 10_000, guard.surface);
        await sleep(100);
        await page.screenshot(ctx.file(design, 1200, guard.surface));
        const { heading } = await ctx.measure(page, { heading: { sel: guard.sel, props: ['fontSize', 'lineHeight'] } });
        const size = px(heading[0]?.fontSize);
        if (size !== guard.expected || (guard.expected === 26 && px(heading[0]?.lineHeight) !== 32)) pass = false;
        parts.push(`${design}: ${size}px on ${heading[0]?.lineHeight} (expected ${guard.expected}px${guard.expected === 26 ? " on 32px" : ""})`);
      }
      return { status: pass ? 'PASS' : 'FAIL', fact: parts.join('; ') };
    },
  }));
}

/* ────────────────────────── known-red ────────────────────────── */

function readKnownRed() {
  if (!fs.existsSync(KNOWN_RED)) return null;
  return fs.readFileSync(KNOWN_RED, 'utf8').split('\n')
    .map((line) => line.replace(/#.*$/, '').trim()).filter(Boolean);
}

/* ────────────────────────── main ────────────────────────── */

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (typeof WebSocket !== 'function') {
    throw new Error(`Node ${process.version} has no global WebSocket; Node >= 22 is required`);
  }
  if (options.only) {
    const known = new Set(INVARIANTS.map((invariant) => invariant.id));
    const unknown = options.only.filter((id) => !known.has(id));
    if (unknown.length) throw new Error(`unknown invariant id(s) in --only: ${unknown.join(', ')} (known: ${[...known].join(', ')})`);
    if (!options.only.length) throw new Error('--only selects no invariants; an empty selection certifies nothing');
  }
  const designs = [options.design];
  const knownRed = readKnownRed();
  const out = options.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'los-rendered-'));
  fs.mkdirSync(out, { recursive: true });

  console.log(`Rendered layout witness · ${METHOD_NOTE}`);
  console.log(`Chrome: ${options.chrome ?? process.env.CHROME_BIN ?? 'auto'}`);
  console.log(`Screenshots: ${out}`);
  console.log(`Known-red: ${knownRed === null ? 'none (any FAIL fails)' : `[${knownRed.join(', ')}]`}${options.strict ? ' (ignored: --strict)' : ''}`);

  const preview = await startPreview();
  let chrome = null;
  let cdp = null;
  let exitCode = 0;
  try {
    chrome = await launchChrome(resolveChrome(options.chrome));
    cdp = new Cdp(chrome.wsUrl);
    await cdp.open();
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(cdp, sessionId);
    await page.send('Page.enable');
    await page.send('Runtime.enable');

    const file = (design, width, surface) => path.join(out, design, String(width), `${surface}.png`);
    const ctx = {
      designs,
      file,
      page,
      load: async (design, width, viewport = width, height = 900, extra = '', hideNav = true) => {
        await page.load(`${preview.base}/?${hideNav ? 'nav=0&' : ''}width=${width}&design=${design}${extra}`, viewport, height);
        return page;
      },
      measure: async (target, specs) => JSON.parse(await target.evaluate(measureExpression(specs))),
      surface: async (target, design, width, name, navExpression, ready, scrollTo) => {
        await target.evaluate(`(async () => { ${navExpression} return true; })()`);
        try {
          await target.poll(ready, 10_000, name);
        } catch (error) {
          const bodyText = await target.evaluate('document.body.innerText.slice(0, 500)');
          throw new SurfaceError(name, ready, bodyText);
        }
        await sleep(100);
        if (scrollTo) {
          // Viewport-only capture: bring the measured element into the picture first.
          // Geometry is compared between elements at one scroll position, so this
          // changes the PNG, never a measurement.
          await target.evaluate(`document.querySelector(${JSON.stringify(scrollTo)})?.scrollIntoView({ block: 'center' }); true`);
          await sleep(100);
        }
        await target.screenshot(file(design, width, name));
      },
    };

    const results = [];
    for (const invariant of INVARIANTS) {
      if (options.only && !options.only.includes(invariant.id)) continue;
      if (invariant.onlyDesigns && !invariant.onlyDesigns.includes(options.design)) continue;
      const started = Date.now();
      let result;
      try {
        result = await invariant.run(ctx);
      } catch (error) {
        result = { status: 'ERROR', fact: error.message.split('\n')[0] };
        if (error instanceof SurfaceError) console.error(`\n${error.message}\n`);
      }
      const elapsed = Date.now() - started;
      results.push({ id: invariant.id, ...result });
      console.log(`${invariant.id.padEnd(5)} ${result.status.padEnd(5)} ${result.fact}  (${elapsed}ms)`);
    }

    const executed = new Set(results.map((r) => r.id));
    const failing = results.filter((r) => r.status === 'FAIL').map((r) => r.id).sort();
    const errored = results.filter((r) => r.status === 'ERROR').map((r) => r.id).sort();
    const skipped = results.filter((r) => r.status === 'SKIP').map((r) => r.id).sort();
    const optionalById = new Map(INVARIANTS.map((invariant) => [invariant.id, invariant.optional]));
    const requiredSkips = skipped.filter((id) => !optionalById.get(id));
    const unexpectedError = errored.length > 0;
    let ratchetOk = true;
    let verdict;
    if (options.strict || knownRed === null) {
      const registerRed = options.strict && knownRed !== null && knownRed.length > 0;
      ratchetOk = failing.length === 0 && requiredSkips.length === 0 && results.length > 0 && !registerRed;
      verdict = options.strict
        ? `strict${registerRed ? ` (known-red register not empty: ${knownRed.join(', ')})` : ''}${requiredSkips.length ? ` (required SKIP: ${requiredSkips.join(', ')})` : ''}${results.length === 0 ? ' (nothing executed)' : ''}`
        : 'no known-red list';
    } else {
      const expected = knownRed.filter((id) => executed.has(id)).sort();
      const same = failing.length === expected.length && failing.every((id, index) => id === expected[index]);
      ratchetOk = same && requiredSkips.length === 0 && results.length > 0;
      verdict = same ? `known-red ratchet matches (${expected.length ? expected.join(', ') : 'none'} red)`
        : `known-red ratchet mismatch: expected [${expected.join(', ')}], measured [${failing.join(', ')}]`;
      if (requiredSkips.length) verdict += ` (required SKIP: ${requiredSkips.join(', ')})`;
      if (results.length === 0) verdict += ' (nothing executed)';
    }
    if (!ratchetOk || unexpectedError) exitCode = 1;
    console.log(`\n${results.length} invariant(s) executed · ${failing.length} FAIL · ${errored.length} ERROR · ${skipped.length} SKIP · ${verdict}`);
    console.log(unexpectedError ? 'RESULT: FAIL (an ERROR means the runner or fixture reach is wrong)' : exitCode === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
  } finally {
    cdp?.close();
    if (chrome) {
      chrome.child.kill('SIGTERM');
      await sleep(300);
      if (chrome.child.exitCode === null) chrome.child.kill('SIGKILL');
      if (!options.keep) fs.rmSync(chrome.profile, { recursive: true, force: true });
      else console.log(`Chrome profile kept: ${chrome.profile}`);
    }
    preview.child.kill('SIGTERM');
  }
  return exitCode;
}

main().then((code) => process.exit(code), (error) => {
  console.error(`rendered-check: ${error.message}`);
  process.exit(2);
});
