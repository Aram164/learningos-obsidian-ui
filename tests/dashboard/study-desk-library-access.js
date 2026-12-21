'use strict';

/* Phase C (D8): Study Desk Library access filters, direct destination actions,
 * and unified All sources shell (no duplicate Library header or collection tabs). */

const { boot, VIEW, ROOT, check, heading, waitFor, tick } = require('./support');
const { browserDom } = require('./browser-dom');
const { createSourceModuleLoader } = require('../source-module-loader');

function patchAccessFixture(manifest) {
  const base = manifest.records.find((r) => r.id === 'source-fixture-book');
  const mathGroup = 'thematic-group-mathematics';
  const mlGroup = 'thematic-group-machine-learning';
  const addSource = (id, title, extra) => {
    const rec = {
      ...base,
      id,
      title,
      source_type: extra.source_type ?? 'website',
      url: extra.url ?? null,
      material_path: extra.material_path ?? null,
      material_exists: Boolean(extra.material_exists),
      thematic_group_ids: extra.thematic_group_ids ?? [mathGroup],
      topics: extra.topics ?? ['topic-probability'],
      evaluations: [],
    };
    manifest.records.push(rec);
  };

  addSource('source-phasec-local-pdf', 'Abbott — Understanding Analysis', {
    source_type: 'book',
    material_path: 'materials/Books/abbott.pdf',
    material_exists: true,
    thematic_group_ids: [mathGroup],
  });
  addSource('source-phasec-local-folder', 'Lecture Slides Bundle', {
    source_type: 'lecture',
    material_path: 'materials/Slides/lecture-slides',
    material_exists: true,
    thematic_group_ids: [mathGroup],
  });
  addSource('source-phasec-yt-playlist', '3Blue1Brown — Essence of Calculus', {
    source_type: 'video',
    url: 'https://www.youtube.com/playlist?list=PLZHQObOWTQDMsr9K-rj53DwVRMYO3t5Yr',
    thematic_group_ids: [mathGroup],
  });
  addSource('source-phasec-yt-video', 'Derivatives visual intuition', {
    source_type: 'video',
    url: 'https://youtu.be/WUvTyaaNkzM',
    thematic_group_ids: [mathGroup],
  });
  addSource('source-phasec-yt-channel', 'MIT OpenCourseWare Channel', {
    source_type: 'course',
    url: 'https://www.youtube.com/@mitocw',
    thematic_group_ids: [mlGroup],
  });
  addSource('source-phasec-web-pdf', 'Gaussian Processes Web PDF', {
    source_type: 'paper',
    url: 'https://example.org/notes/gp-lecture.pdf',
    thematic_group_ids: [mlGroup],
  });
  addSource('source-phasec-mixed', 'Bishop — Pattern Recognition (Local + Web)', {
    source_type: 'book',
    material_path: 'materials/Books/bishop.pdf',
    material_exists: true,
    url: 'https://example.org/bishop',
    thematic_group_ids: [mlGroup],
  });
  addSource('source-phasec-record-only-channel', 'StatQuest YouTube Channel', {
    source_type: 'video',
    url: null,
    material_path: null,
    material_exists: false,
    thematic_group_ids: [mlGroup],
  });
  addSource('source-phasec-missing-local', 'Missing Local Textbook', {
    source_type: 'book',
    material_path: 'materials/Books/missing.pdf',
    material_exists: false,
    url: null,
    thematic_group_ids: [mathGroup],
  });
  addSource('source-phasec-missing-mixed', 'Missing Local With Website', {
    source_type: 'book',
    material_path: 'materials/Books/missing-mixed.pdf',
    material_exists: false,
    url: 'https://example.org/missing-mixed',
    thematic_group_ids: [mlGroup],
  });
  addSource('source-phasec-yt-search', 'YouTube Calculus Search Results', {
    source_type: 'website',
    url: 'https://www.youtube.com/results?search_query=calculus',
    thematic_group_ids: [mathGroup],
  });
}

module.exports = async function run() {
  heading('Phase C (D8, L1–L3): Study Desk Library access filters, direct actions, YouTube narrowing, and single-pass render');
  // Pure L1 + L2 classifier checks (including unknown availability and non-video YouTube URLs).
  {
    const load = createSourceModuleLoader(ROOT);
    const { classifySourceAccess, matchesAccessFilter } = load('src/features/library/access.ts');
    const unknownLocal = classifySourceAccess({
      title: 'Unknown Local Copy',
      materialPath: 'materials/Books/unverified.pdf',
      materialExists: false,
      url: 'https://example.org/unverified',
      sourceType: 'book',
      record: { material_exists: null },
    });
    check('L1: unknown local availability preserves uncertainty alongside online access',
      unknownLocal.local?.availability === 'unknown'
      && unknownLocal.localUnknown === true
      && unknownLocal.isRecordOnly === false
      && unknownLocal.badges.join('|') === 'Local availability unknown|Website'
      && unknownLocal.actions.map((a) => a.label).join(',') === 'Visit site'
      && matchesAccessFilter(unknownLocal, 'local-unavailable')
      && !matchesAccessFilter(unknownLocal, 'record-only'),
      JSON.stringify({ local: unknownLocal.local, badges: unknownLocal.badges }));

    const ytCases = [
      ['https://www.youtube.com/watch?v=WUvTyaaNkzM', 'video', 'Watch'],
      ['https://youtu.be/WUvTyaaNkzM', 'video', 'Watch'],
      ['https://www.youtube.com/shorts/abC_12-3456', 'video', 'Watch'],
      ['https://www.youtube.com/live/WUvTyaaNkzM', 'video', 'Watch'],
      ['https://www.youtube.com/embed/WUvTyaaNkzM', 'video', 'Watch'],
      ['https://www.youtube.com/playlist?list=PL123', 'playlist', 'Watch playlist'],
      ['https://www.youtube.com/@3blue1brown', 'channel', 'Open channel'],
      ['https://www.youtube.com/results?search_query=calculus', 'page', 'Open on YouTube'],
      ['https://www.youtube.com/feed/subscriptions', 'page', 'Open on YouTube'],
      ['https://www.youtube.com/watch', 'page', 'Open on YouTube'],
      ['https://www.youtube.com/watch?v=invalid', 'page', 'Open on YouTube'],
      ['https://www.youtube.com/watch?v=WUvTyaaNkzM&v=invalid', 'page', 'Open on YouTube'],
      ['https://www.youtube.com/playlist', 'page', 'Open on YouTube'],
      ['https://www.youtube.com/playlist?list=%20', 'page', 'Open on YouTube'],
      ['https://youtu.be/arbitrary-path', 'page', 'Open on YouTube'],
      ['https://youtu.be/WUvTyaaNkzM/extra', 'page', 'Open on YouTube'],
      ['https://www.youtube.com/embed/short', 'page', 'Open on YouTube'],
      ['https://www.youtube.com/results?list=PL123', 'page', 'Open on YouTube'],
    ];
    for (const [url, expectedKind, expectedLabel] of ytCases) {
      const acc = classifySourceAccess({
        title: 'YT test', materialPath: null, materialExists: false, url, sourceType: 'video',
      });
      check(`L2: YouTube URL ${url} classifies as ${expectedKind} (${expectedLabel})`,
        acc.youtubeKind === expectedKind && acc.actions[0]?.label === expectedLabel,
        `got ${acc.youtubeKind} / ${acc.actions[0]?.label}`);
    }
  }

  const { app, plugin } = await boot({
    settings: { uiDesign: 'study-desk', pinHome: false },
    patchManifest: patchAccessFixture,
  });

  const openedLocal = [];
  const openedOnline = [];
  let folderCheckCount = 0;
  plugin.isMaterialFolder = (p) => {
    folderCheckCount += 1;
    return p === 'materials/Slides/lecture-slides';
  };
  plugin.openMaterialPath = (p) => { openedLocal.push(p); };
  plugin.openResource = (target) => { openedOnline.push(target.url ?? target.id ?? ''); };

  try {
    const view = () => app.workspace.getLeavesOfType(VIEW.library)[0]?.view;
    const leaf = () => app.workspace.getLeavesOfType(VIEW.library)[0];
    const root = () => browserDom(view().contentEl);
    const rows = () => root().find('sd-library-source-row');
    const rowById = (id) => rows().find((r) => r.getAttribute('data-record-id') === id);
    const pillByFilter = (id) => root().find('sd-library-access-pill')
      .find((p) => p.getAttribute('data-access-filter') === id);

    // 1. Open Shelves home and jump directly into YouTube via "Open right now" quick bar.
    await plugin.nav.openLibraryHome('sources');
    await waitFor(() => view()?.screen === 'home');
    check('Shelves landing exposes quick-access jump strip with YouTube count = 4',
      pillByFilter('youtube')?.allText().includes('YouTube · 4'),
      pillByFilter('youtube')?.allText());

    folderCheckCount = 0;
    pillByFilter('youtube').fire('click');
    await waitFor(() => view().homeMode === 'all' && view().accessFilter === 'youtube');
    const availableLocalSources = plugin.store.sources().filter((s) => s.material_path && s.material_exists).length;
    check('L3: one All sources render calls isMaterialFolder at most once per available local source',
      folderCheckCount === availableLocalSources,
      `calls=${folderCheckCount}, availableLocal=${availableLocalSources}`);

    // 2. Unified All sources shell: single <h1>Library</h1> and zero duplicate los-collection-switch.
    const h1s = root().find('sd-title');
    check('All sources renders a single Library heading and zero duplicate los-collection-switch',
      h1s.length === 1 && h1s[0].allText() === 'Library'
      && root().find('los-collection-switch').length === 0
      && root().find('los-filter-tabs').length === 1,
      `h1=${h1s.length}, switch=${root().find('los-collection-switch').length}`);

    // 3. Match YouTube URLs, including neutral search pages, and exclude a title alone.
    const ytIds = rows().map((r) => r.getAttribute('data-record-id'));
    check('YouTube filter matches all 4 YouTube URLs and excludes record-only channel title',
      ytIds.length === 4
      && ytIds.includes('source-phasec-yt-playlist')
      && ytIds.includes('source-phasec-yt-video')
      && ytIds.includes('source-phasec-yt-channel')
      && ytIds.includes('source-phasec-yt-search')
      && !ytIds.includes('source-phasec-record-only-channel'),
      JSON.stringify(ytIds));

    // Direct destination labels on YouTube rows (L2: search page uses neutral "Open on YouTube", never "Watch").
    const playlistActions = rowById('source-phasec-yt-playlist').find('sd-library-dest-action').map((b) => b.allText());
    const videoActions = rowById('source-phasec-yt-video').find('sd-library-dest-action').map((b) => b.allText());
    const channelActions = rowById('source-phasec-yt-channel').find('sd-library-dest-action').map((b) => b.allText());
    const searchActions = rowById('source-phasec-yt-search').find('sd-library-dest-action').map((b) => b.allText());
    check('YouTube rows expose exact direct actions (Watch playlist / Watch / Open channel / Open on YouTube)',
      playlistActions.join(',') === 'Watch playlist'
      && videoActions.join(',') === 'Watch'
      && channelActions.join(',') === 'Open channel'
      && searchActions.join(',') === 'Open on YouTube',
      JSON.stringify({ playlistActions, videoActions, channelActions, searchActions }));

    // Clicking "Watch playlist" opens the URL without navigating away from All sources.
    rowById('source-phasec-yt-playlist').find('sd-library-dest-action')[0].fire('click');
    check('clicking Watch playlist opens the real playlist URL directly',
      openedOnline.at(-1) === 'https://www.youtube.com/playlist?list=PLZHQObOWTQDMsr9K-rj53DwVRMYO3t5Yr'
      && view().screen === 'home');

    // 4. Back from Source Detail restores All sources + active YouTube access pill.
    rowById('source-phasec-yt-playlist').find('sd-library-source-main')[0].fire('click');
    await waitFor(() => view().screen === 'source-detail');
    check('Source Detail for YouTube playlist shows Watch playlist CTA',
      root().find('los-btn').some((b) => b.allText() === 'Watch playlist'));
    await plugin.router.movePaneHistory(leaf(), 'back');
    await waitFor(() => view().screen === 'home');
    check('Back from Source Detail restores All sources and the active YouTube access pill',
      view().homeMode === 'all' && view().accessFilter === 'youtube' && rows().length === 4,
      `mode=${view().homeMode} access=${view().accessFilter} rows=${rows().length}`);

    // 5. Switch to All access to verify mixed local+online, Local folder, Web PDF, and Record only.
    pillByFilter('all').fire('click');
    await waitFor(() => view().accessFilter === 'all');

    const mixedRow = rowById('source-phasec-mixed');
    const mixedActions = mixedRow.find('sd-library-dest-action').map((b) => b.allText());
    check('mixed local PDF + Website source renders BOTH Open PDF and Visit site actions',
      mixedActions.join(',') === 'Open PDF,Visit site'
      && mixedRow.getAttribute('data-access') === 'Local PDF|Website',
      `${mixedActions.join(',')} / ${mixedRow.getAttribute('data-access')}`);

    mixedRow.find('sd-library-dest-action')[0].fire('click');
    mixedRow.find('sd-library-dest-action')[1].fire('click');
    check('mixed row direct buttons invoke openMaterialPath and openResource separately',
      openedLocal.at(-1) === 'materials/Books/bishop.pdf'
      && openedOnline.at(-1) === 'https://example.org/bishop');

    const folderRow = rowById('source-phasec-local-folder');
    check('local folder source shows Local folder badge and Browse files action',
      folderRow.getAttribute('data-access') === 'Local folder'
      && folderRow.find('sd-library-dest-action').map((b) => b.allText()).join(',') === 'Browse files');

    const webPdfRow = rowById('source-phasec-web-pdf');
    check('web PDF source shows Web PDF badge and Open web PDF action',
      webPdfRow.getAttribute('data-access') === 'Web PDF'
      && webPdfRow.find('sd-library-dest-action').map((b) => b.allText()).join(',') === 'Open web PDF');

    const recordOnlyRow = rowById('source-phasec-record-only-channel');
    const missingLocalRow = rowById('source-phasec-missing-local');
    const missingMixedRow = rowById('source-phasec-missing-mixed');
    check('L1: Record only and missing local sources show zero fake open buttons, and missing local + Website retains BOTH badges',
      recordOnlyRow.getAttribute('data-access') === 'Record only'
      && recordOnlyRow.find('sd-library-dest-action').length === 0
      && missingLocalRow.getAttribute('data-access') === 'Local copy missing'
      && missingLocalRow.find('sd-library-dest-action').length === 0
      && missingMixedRow.getAttribute('data-access') === 'Local copy missing|Website'
      && missingMixedRow.find('sd-library-dest-action').map((b) => b.allText()).join(',') === 'Visit site',
      `${missingLocalRow.getAttribute('data-access')} / ${missingMixedRow.getAttribute('data-access')}`);

    // 6. Access filter pills: Local folders, Local unavailable vs Record only, plus conjunctive Domain facet.
    pillByFilter('local-folder').fire('click');
    await waitFor(() => view().accessFilter === 'local-folder');
    check('Local folders pill isolates the folder bundle',
      rows().map((r) => r.getAttribute('data-record-id')).join(',') === 'source-phasec-local-folder');

    pillByFilter('local-unavailable').fire('click');
    await waitFor(() => view().accessFilter === 'local-unavailable');
    const unavailIds = rows().map((r) => r.getAttribute('data-record-id')).sort();
    check('L1: Local unavailable pill surfaces both missing-local-only and missing-local-with-website, excluding pure Record only',
      unavailIds.join(',') === 'source-phasec-missing-local,source-phasec-missing-mixed',
      JSON.stringify(unavailIds));

    pillByFilter('record-only').fire('click');
    await waitFor(() => view().accessFilter === 'record-only');
    const roIds = rows().map((r) => r.getAttribute('data-record-id'));
    check('L1: Record only pill strictly contains records with neither local path nor URL',
      roIds.join(',') === 'source-phasec-record-only-channel',
      JSON.stringify(roIds));

    // Conjunctive combination: Local PDFs + Machine Learning domain -> only Bishop (mixed).
    pillByFilter('local-pdf').fire('click');
    await waitFor(() => view().accessFilter === 'local-pdf');
    const domainSelect = root().find('los-library-facet-select')
      .find((s) => s.getAttribute('data-facet') === 'domain');
    domainSelect.value = 'thematic-group-machine-learning';
    domainSelect.fire('change');
    await tick(); await tick();
    const comboIds = rows().map((r) => r.getAttribute('data-record-id'));
    check('Local PDFs + Machine Learning domain combines conjunctively and finds mixed PDF',
      comboIds.includes('source-phasec-mixed')
      && !comboIds.includes('source-phasec-local-pdf'),
      JSON.stringify(comboIds));

    // Clear all restores All access and clears facets.
    root().findText('los-btn', 'Clear all').fire('click');
    await tick(); await tick();
    check('Clear all resets access pill and peer facets',
      view().accessFilter === 'all' && view().filters.domain === '');

    // 7. Search "youtube" matches 3Blue1Brown playlist even though title omits "YouTube".
    const search = root().find('los-library-global-search')[0];
    search.value = 'youtube';
    search.fire('input');
    await tick(); await tick();
    const searchIds = rows().map((r) => r.getAttribute('data-record-id'));
    check('searching "youtube" finds a playlist URL whose title omits "YouTube"',
      searchIds.includes('source-phasec-yt-playlist')
      && searchIds.includes('source-phasec-yt-video')
      && searchIds.includes('source-phasec-yt-channel'),
      JSON.stringify(searchIds));

    // 8. Source Detail for Record only has zero destination actions and honest copy.
    await plugin.nav.openSourceDetail('source-phasec-record-only-channel');
    await waitFor(() => view().screen === 'source-detail');
    check('Source Detail for Record only has zero destination buttons and states no link/file recorded',
      root().find('los-btn').filter((b) => b.getAttribute('data-access-action')).length === 0
      && root().allText().includes('Record only — no local file or URL is recorded.'));

    // 9. Shelf page exposes access pills and direct actions.
    await plugin.nav.openLibraryGroup('sources', 'thematic-group-mathematics');
    await waitFor(() => view().screen === 'group');
    check('Shelf page renders access pills with Mathematics counts',
      pillByFilter('youtube')?.allText().includes('YouTube · 3')
      && pillByFilter('local-folder')?.allText().includes('Local folders · 1'),
      `${pillByFilter('youtube')?.allText()} / ${pillByFilter('local-folder')?.allText()}`);
    pillByFilter('youtube').fire('click');
    await tick();
    check('clicking YouTube pill on Mathematics shelf filters to the 3 Mathematics YouTube sources',
      rows().length === 3
      && rows().some((r) => r.getAttribute('data-record-id') === 'source-phasec-yt-playlist'));
  } finally {
    plugin.onunload();
  }
};
