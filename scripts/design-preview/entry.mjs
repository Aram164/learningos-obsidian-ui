import { makeApp } from './obsidian-browser.mjs';
import { LearningOSUI } from '../../src/main';
import { answerAbilityRead } from '../../tests/ability-fixtures.js';

const params = new URLSearchParams(location.search);
const darkTheme = params.get('theme') === 'dark';
document.body.classList.toggle('theme-dark', darkTheme);
document.body.classList.toggle('theme-light', !darkTheme);
// Pane geometry for the rendered layout witness (scripts/rendered-check.mjs).
// `nav=0` drops the 216px nav column; `width=<px>` fixes the main pane's width
// (clamped to 280–2400, non-numeric ignored). With neither, the preview is
// exactly what index.html declares.
const widthParam = params.get('width');
const parsedWidth = widthParam !== null && widthParam.trim() !== '' ? Number(widthParam) : NaN;
const paneWidth = Number.isFinite(parsedWidth) ? Math.min(2400, Math.max(280, Math.round(parsedWidth))) : null;
const noNav = params.get('nav') === '0';
if (noNav) document.getElementById('nav').style.display = 'none';
if (paneWidth !== null) document.getElementById('main').style.width = `${paneWidth}px`;
if (noNav || paneWidth !== null) {
  document.body.style.gridTemplateColumns = `${noNav ? '0px' : '216px'} ${paneWidth !== null ? `${paneWidth}px` : 'minmax(0, 1fr)'}`;
}
const manifestText = await (await fetch('manifest.json')).text();
const preview = await (await fetch('preview-config.json')).json();
const app = makeApp(document.getElementById('nav'), document.getElementById('main'), manifestText);
app.savedSettings = {
  uiDesign: params.get('design') ?? 'study-desk',
};
const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'preview', dir: 'preview' });
// The synthetic preview can show the real graph/detail renderers without a
// Core process. Only these fixture reads are answered; every write and every
// unsupported command fails explicitly. A custom manifest never receives
// synthetic evidence or ability state.
plugin.runLos = (args, callback) => {
  const result = preview.synthetic ? answerAbilityRead(args) : null;
  if (result) callback(null, JSON.stringify(result), '');
  else callback(new Error('This read-only design preview has no Core connection for that action.'), '', 'Preview action unavailable');
};
// The preview has no materials folder or host filesystem to inspect.
Object.assign(plugin, {
  listMaterialFolder: () => [],
  isMaterialFolder: () => false,
  materialFolderCount: () => 0,
  readBuildInfo: () => ({
    source_fingerprint: 'preview',
    manifest_contract_version: 25,
    ui_version: 'preview',
    built_at: 'preview',
    core_revision: 'preview',
    core_dirty: false,
    source_dirty: false,
  }),
  resolvePython: () => ({ command: 'python3', source: 'preview', exists: true }),
});
globalThis.__plugin = plugin;
globalThis.__notices = [];
await plugin.onload();
