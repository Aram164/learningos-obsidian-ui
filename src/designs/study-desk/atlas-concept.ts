import { button, disclosure, plural } from '../../components';
import {
  conceptLabel,
  evidenceFor,
  filtersActive,
  modulesFor,
  neighbourhood,
  canonicalSentence,
  strictPath,
  type AtlasEdge,
  type AtlasGraph,
} from '../../features/atlas/graph';
import { renderInspector } from '../../features/atlas/inspector';
import { renderFilters, renderResultsInto } from '../../features/atlas/shell';
import { renderPracticeReview } from '../../features/atlas/practice';
import { newDraft, renderRelationEditor } from '../../features/atlas/relation-editor';
import { buildAtlasTopics } from '../../features/atlas/topics';
import type { ModuleConceptEvidence, ProjectionRecord } from '../../contracts/manifest';
import { asLabel, asString, asText, isRecord } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { AtlasScreenHost } from '../screens';
import { coverOf, deskHead, deskPage, moduleName, sideGroup, textLink } from './parts';
import { setUnitMode } from './unit-mode';


const PEER_INITIAL_LIMIT = 12;
const expandedPeersByLeaf = new WeakMap<object, Set<string>>();

function evidenceUnitId(row: ModuleConceptEvidence): string | null {
  return 'unit_id' in row && typeof row.unit_id === 'string' && row.unit_id ? row.unit_id : null;
}

function evidenceStageId(row: ModuleConceptEvidence): string | null {
  return 'stage_id' in row && typeof row.stage_id === 'string' && row.stage_id ? row.stage_id : null;
}

function evidenceNoteId(row: ModuleConceptEvidence): string | null {
  return 'note_id' in row && typeof row.note_id === 'string' && row.note_id ? row.note_id : null;
}

function evidenceSortKey(row: ModuleConceptEvidence): string {
  return [evidenceUnitId(row) ?? '', evidenceStageId(row) ?? '', evidenceNoteId(row) ?? '', row.kind].join(':');
}

/**
 * Study Desk v3 Atlas Concept Page (Figma V3-C, 84:904 & V3-C' Ask the agent, 93:1727).
 *
 * Preserves:
 * - E10 stage evidence buttons with `.los-item`, `data-los-focus-id`, and exact `aria-label`
 * - D15 verbatim prerequisite rationale (`edge.context`) and honest absence
 * - Full ADR-024 relation inspector (pin, veto, retract, restore, edit, evidence bindings, history, questions)
 * - Scoped Codex/Claude agent handoff via `plugin.askAiScoped`
 */
export function renderDeskAtlasConcept(
  view: AtlasScreenHost,
  graph: AtlasGraph,
  conceptId: string,
): boolean {
  const { plugin } = view;
  const { store, nav } = plugin;
  const concept = graph.conceptById.get(conceptId) ?? null;
  const title = concept?.label ?? conceptLabel(graph, conceptId);
  const record = concept?.record ?? null;
  const moduleContextId = view.state.module;
  const moduleContext = moduleContextId ? store.get(moduleContextId) : null;

  const root = deskPage(view.contentEl, 'atlas-concept', store);
  const crumbs = [
    { label: 'Atlas', go: () => view.go({ concept: null, module: null, lens: 'prerequisites' }) },
    ...(moduleContext && moduleContextId
      ? [{ label: moduleName(moduleContext), go: () => view.go({ concept: null, module: moduleContextId, lens: 'prerequisites' }) }]
      : []),
    { label: title },
  ];
  const actions = deskHead(root, crumbs, view);

  // Concept-trail Back/Forward buttons (preserves AtlasView focus logic).
  const cBack = button(actions, '‹ Prev concept', () => view.conceptBack(), 'quiet');
  cBack.disabled = !view.canConceptBack;
  cBack.setAttr('data-los-tab', 'concept-back');
  const cFwd = button(actions, 'Next concept ›', () => view.conceptForward(), 'quiet');
  cFwd.disabled = !view.canConceptForward;
  cFwd.setAttr('data-los-tab', 'concept-forward');

  const prereqEdges = graph.prerequisiteEdges.get(conceptId) ?? [];
  const depEdges = graph.dependentEdges.get(conceptId) ?? [];
  const semanticEdges = graph.semanticEdges.get(conceptId) ?? [];
  const conceptModules = modulesFor(graph, conceptId).map((mod) => mod.id);
  const moduleNames = conceptModules.map((id) => {
    const rec = store.get(id);
    return rec ? moduleName(rec) : id;
  });

  // V3-C' Ask the agent pull-down menu (93:1727)
  const agentMenu = actions.createEl('details', { cls: 'sd-agent-menu' });
  agentMenu.createEl('summary', { cls: 'los-btn los-btn--cta sd-agent-menu-trigger', text: 'Ask the agent ▾' });
  const menuList = agentMenu.createDiv({ cls: 'sd-agent-menu-list', attr: { role: 'menu', 'aria-label': `Ask the agent about ${title}` } });
  const closeAndAsk = (request: string, kind: string) => {
    agentMenu.removeAttribute('open');
    void plugin.askAiScoped(request, {
      kind,
      concept_id: conceptId,
      concept_title: title,
      modules: moduleNames.join(', '),
      aliases: (concept?.aliases ?? []).join(', '),
      prerequisites: prereqEdges.map((e) => e.prerequisiteId ?? e.from).join(', '),
      dependents: depEdges.map((e) => e.dependentId ?? e.to).join(', '),
    });
  };
  const addMenuItem = (label: string, note: string, run: () => void) => {
    const item = menuList.createEl('button', {
      cls: 'sd-agent-menu-item is-clickable',
      attr: { type: 'button', role: 'menuitem' },
    });
    item.createEl('strong', { text: label });
    item.createSpan({ cls: 'sd-row-facts', text: note });
    item.addEventListener('click', run);
  };
  addMenuItem(
    'Draft definition',
    'Write a short cited definition grounded in your module materials.',
    () => closeAndAsk(`Draft a concise, cited definition for the concept "${title}" (${conceptId}) using my linked materials.`, 'atlas-draft-definition'),
  );
  addMenuItem(
    'Check connections',
    'Review prerequisite and semantic links around this concept.',
    () => closeAndAsk(`Review the prerequisites, dependents, and semantic links for "${title}" (${conceptId}) and suggest any missing or misordered connections.`, 'atlas-check-connections'),
  );
  addMenuItem(
    'Explain in chat',
    'Walk through this idea in the context of your lectures.',
    () => closeAndAsk(`Explain "${title}" (${conceptId}) in the context of my modules (${moduleNames.join(', ') || 'Atlas'}).`, 'atlas-explain-concept'),
  );
  addMenuItem(
    'Audit aliases',
    'Check alternative names and potential duplicates in the registry.',
    () => closeAndAsk(`Audit the aliases and possible duplicate concept entries for "${title}" (${conceptId}). Current aliases: ${(concept?.aliases ?? []).join(', ') || 'none'}.`, 'atlas-audit-aliases'),
  );
  menuList.createDiv({ cls: 'sd-agent-menu-sep', attr: { role: 'separator' } });
  addMenuItem(
    'Connect manually',
    'Open the inline relation editor to author a connection yourself.',
    () => {
      agentMenu.removeAttribute('open');
      view.editor = newDraft(conceptId);
      view.render();
    },
  );

  // Page Title & Facts (Figma V4-B: primary topic kicker + "Also in" secondary topics)
  const topicsModel = buildAtlasTopics(store, graph);
  const conceptTopics = topicsModel.topicsByConcept.get(conceptId) ?? [];
  const primaryTopic = conceptTopics[0] ?? null;
  const secondaryTopics = conceptTopics.slice(1);
  const openTopic = (topicId: string) => {
    view.concepts.homeAxis = 'topics';
    view.concepts.selectedTopic = topicId;
    view.go({ concept: null, module: null, lens: 'prerequisites' });
  };

  const head = root.createDiv({ cls: 'sd-title-copy' });
  if (primaryTopic) {
    const kicker = head.createDiv({ cls: 'sd-atlas-topic-kicker' });
    const primaryBtn = textLink(kicker, primaryTopic.title, () => openTopic(primaryTopic.id));
    primaryBtn.addClass('sd-eyebrow', 'sd-atlas-primary-topic');
    primaryBtn.setAttr('data-primary-topic', primaryTopic.id);
    if (primaryTopic.domainTitle) {
      kicker.createSpan({ cls: 'sd-row-facts', text: `· ${primaryTopic.domainTitle}` });
    }
  }
  const heading = head.createEl('h1', { cls: 'sd-title', text: title });
  heading.setAttr('data-atlas-focus-heading', 'true');
  head.createDiv({
    cls: 'sd-facts',
    text: [
      !primaryTopic ? 'Unassigned topic' : null,
      plural(conceptModules.length, 'module'),
      plural(prereqEdges.length, 'prerequisite'),
      plural(depEdges.length, 'dependent'),
      semanticEdges.length ? `${plural(semanticEdges.length, 'related link')}` : null,
    ].filter(Boolean).join(' · '),
  });
  if (secondaryTopics.length) {
    const alsoIn = head.createDiv({ cls: 'sd-atlas-also-in' });
    alsoIn.createSpan({ cls: 'sd-row-facts', text: 'Also in' });
    for (const topic of secondaryTopics) {
      const tag = button(alsoIn, topic.title, () => openTopic(topic.id), 'quiet');
      tag.addClass('sd-concept-chip', 'sd-atlas-topic-tag');
      tag.setAttr('data-secondary-topic', topic.id);
    }
  }

  if (concept?.deprecatedRecord) {
    const repId = asString(concept.deprecatedRecord.replaced_by);
    const callout = root.createDiv({ cls: 'sd-callout' });
    callout.createSpan({ text: `This concept is marked deprecated in the registry.${repId ? ' Replacement: ' : ''}` });
    if (repId) {
      textLink(callout, conceptLabel(graph, repId), () => view.go({ concept: repId, module: null }));
    }
  }

  if (view.editor) {
    renderRelationEditor(root, view, graph, view.editor);
  }

  const layout = root.createDiv({ cls: 'sd-plan-layout sd-atlas-concept-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-atlas-concept-side' });

  // 1. DEFINITION (leads the Concept Page; compact 1-line bar when missing per Figma V4-B)
  const description = asText(record?.description);
  const defCard = main.createDiv({ cls: `sd-card sd-atlas-def-card${description ? '' : ' is-compact'}` });
  if (description) {
    defCard.createDiv({ cls: 'sd-eyebrow', text: 'Definition' });
    defCard.createEl('p', { cls: 'sd-reading', text: description });
    const bindings = Array.isArray(record?.description_evidence)
      ? record.description_evidence.filter(isRecord)
      : [];
    if (bindings.length) {
      const evList = defCard.createDiv({ cls: 'sd-atlas-def-evidence' });
      for (const binding of bindings) {
        const quote = asString(binding.quote);
        const sourceId = asString(binding.source_id);
        const page = typeof binding.page === 'number' ? `p. ${binding.page}` : '';
        const item = evList.createDiv({ cls: 'sd-atlas-def-quote' });
        if (quote) item.createEl('p', { cls: 'sd-note', text: `“${quote}”` });
        const meta = [sourceId, page].filter(Boolean).join(' · ');
        if (meta) item.createDiv({ cls: 'sd-row-facts', text: meta });
        if (sourceId && store.get(sourceId)?.type === 'source') {
          textLink(item, 'Open source', () => nav.openSourceDetail(sourceId));
        }
      }
    }
  } else {
    const compact = defCard.createDiv({ cls: 'sd-atlas-def-compact-row' });
    const copy = compact.createDiv({ cls: 'sd-row-copy' });
    copy.createSpan({ cls: 'sd-eyebrow', text: 'Definition' });
    copy.createSpan({ cls: 'sd-note', text: 'No definition is written for this concept yet.' });
    if (plugin.settings.showAiRecommendation) {
      button(compact, 'Ask the agent to draft it', () => {
        closeAndAsk(`Draft a concise, cited definition for "${title}" (${conceptId}) using my linked materials.`, 'atlas-draft-definition');
      }, 'quiet');
    }
  }

  // 2. WHERE IT SITS (3-column visual neighborhood + depth 2 + semantic + learning path)
  const hood = neighbourhood(graph, conceptId, { depth: view.state.depth });
  const sits = main.createDiv({ cls: 'sd-atlas-sits' });
  const sitsHead = sits.createDiv({ cls: 'sd-section-head' });
  sitsHead.createEl('h2', { cls: 'sd-heading', text: 'Where it sits' });
  const sitsControls = sitsHead.createDiv({ cls: 'sd-title-tools' });

  const twoStepsLabel = sitsControls.createEl('label', { cls: 'sd-atlas-toggle' });
  const twoStepsBox = twoStepsLabel.createEl('input', { attr: { type: 'checkbox' } });
  twoStepsBox.checked = view.state.depth === 2;
  if (view.state.depth === 2) twoStepsBox.setAttr('checked', 'checked');
  twoStepsLabel.createSpan({ text: 'Show two steps' });
  twoStepsBox.addEventListener('change', () => {
    view.go({ depth: twoStepsBox.checked ? 2 : 1 });
  });

  const pathOpen = view.state.lens === 'path';
  const pathBtn = button(sitsControls, pathOpen ? 'Hide learning path' : 'Learning path', () => {
    view.go({ lens: pathOpen ? 'prerequisites' : 'path' });
  }, 'quiet');
  pathBtn.setAttr('aria-pressed', String(pathOpen));

  const grid = sits.createDiv({ cls: 'sd-atlas-hood' });

  const drawRelationCard = (parent: HTMLElement, edge: AtlasEdge, targetId: string) => {
    const card = parent.createDiv({ cls: 'sd-atlas-rel-card' });
    const jump = card.createEl('button', {
      cls: 'sd-atlas-rel-jump is-clickable',
      attr: { type: 'button', 'aria-label': `Open concept: ${conceptLabel(graph, targetId)}` },
    });
    jump.createEl('strong', { text: conceptLabel(graph, targetId) });
    jump.createSpan({ cls: 'sd-row-facts', text: canonicalSentence(graph, edge) });
    // D15: authored rationale verbatim.
    if (edge.context) {
      jump.createDiv({ cls: 'sd-note sd-atlas-rel-why', text: edge.context });
    }
    jump.addEventListener('click', () => view.go({ concept: targetId }));

    const foot = card.createDiv({ cls: 'sd-atlas-rel-foot' });
    const state = edge.evidenceDisputed ? 'disputed' : edge.evidenceState;
    const evLabel = state === 'verified'
      ? 'Verified'
      : state === 'stale'
        ? 'Stale citation'
        : state === 'disputed'
          ? 'Disputed'
          : 'Uncited';
    foot.createSpan({
      cls: `sd-chip${state === 'verified' ? ' is-success' : ''}`,
      text: evLabel,
    });
    const inspectBtn = textLink(foot, 'Inspect', () => {
      view.inspectorOrigin = `relation:${edge.id}`;
      view.focusInspector = true;
      view.inspectEdge(edge.id);
    });
    inspectBtn.addClass('sd-atlas-rel-inspect');
    inspectBtn.setAttrs({
      'data-relation-id': edge.id,
      'data-row-key': `relation:${edge.id}`,
    });
  };

  // Column 1: LEARN FIRST (recorded prerequisites only — D10 never infers)
  const colPre = grid.createDiv({ cls: 'sd-atlas-hood-col' });
  colPre.createDiv({ cls: 'sd-eyebrow', text: `Learn first · ${prereqEdges.length}` });
  if (prereqEdges.length) {
    for (const edge of prereqEdges) {
      const targetId = edge.prerequisiteId ?? edge.from;
      drawRelationCard(colPre, edge, targetId);
    }
  } else {
    colPre.createEl('p', { cls: 'sd-note', text: 'No prerequisite recorded.' });
  }

  // Column 2: THIS CONCEPT (center)
  const colCenter = grid.createDiv({ cls: 'sd-atlas-hood-col is-center' });
  colCenter.createDiv({ cls: 'sd-eyebrow', text: 'This concept' });
  const centerCard = colCenter.createDiv({ cls: 'sd-atlas-center-card' });
  centerCard.createEl('strong', { cls: 'sd-heading', text: title });
  if (moduleNames.length) {
    centerCard.createDiv({ cls: 'sd-row-facts', text: moduleNames.join(' · ') });
  }

  // Column 3: BUILDS ON IT (dependents)
  const colDep = grid.createDiv({ cls: 'sd-atlas-hood-col' });
  colDep.createDiv({ cls: 'sd-eyebrow', text: `Builds on it · ${depEdges.length}` });
  if (depEdges.length) {
    for (const edge of depEdges) {
      const targetId = edge.dependentId ?? edge.to;
      drawRelationCard(colDep, edge, targetId);
    }
  } else {
    colDep.createEl('p', { cls: 'sd-note', text: 'Nothing in the registry builds on this yet.' });
  }

  // Optional 2-step expansion
  if (view.state.depth === 2) {
    const directIds = new Set<string>([
      conceptId,
      ...prereqEdges.map((e) => e.prerequisiteId ?? e.from),
      ...depEdges.map((e) => e.dependentId ?? e.to),
    ]);
    const step2Pre = hood.strictEdges.filter((e) => e.prerequisiteId && !directIds.has(e.prerequisiteId));
    const step2Dep = hood.strictEdges.filter((e) => e.dependentId && !directIds.has(e.dependentId));
    if (step2Pre.length || step2Dep.length) {
      const twoWrap = sits.createDiv({ cls: 'sd-atlas-tray' });
      twoWrap.createDiv({ cls: 'sd-eyebrow', text: 'Two steps away' });
      const chips = twoWrap.createDiv({ cls: 'sd-concept-chips' });
      const seen = new Set<string>();
      for (const id of [
        ...step2Pre.map((e) => e.prerequisiteId!),
        ...step2Dep.map((e) => e.dependentId!),
      ]) {
        if (seen.has(id)) continue;
        seen.add(id);
        button(chips, conceptLabel(graph, id), () => view.go({ concept: id }), 'quiet').addClass('sd-concept-chip');
      }
    }
  }

  // Inline Learning Path when toggled
  if (pathOpen) {
    const pathBox = sits.createDiv({ cls: 'sd-card sd-atlas-path-box' });
    pathBox.createDiv({ cls: 'sd-eyebrow', text: 'Learning path to this concept' });
    const path = strictPath(graph, conceptId);
    if (!path.ok) {
      pathBox.createEl('p', { cls: 'sd-note', text: `Cycle detected: ${path.cycle.join(' → ')}.` });
    } else if (path.total === 1) {
      pathBox.createEl('p', { cls: 'sd-note', text: 'No authored prerequisites, so the path is this concept alone.' });
    } else {
      const list = pathBox.createEl('ol', { cls: 'los-atlas-path-steps' });
      for (const layer of path.layers) {
        for (const stepConcept of layer) {
          const li = list.createEl('li', { cls: 'los-atlas-path-step' });
          const btn = li.createEl('button', {
            cls: 'los-atlas-path-step-button is-clickable',
            attr: { type: 'button' },
          });
          btn.createSpan({ text: stepConcept.label });
          const incoming = graph.prerequisiteEdges.get(stepConcept.id) ?? [];
          if (!incoming.length) btn.createDiv({ cls: 'sd-row-facts', text: 'Starting prerequisite' });
          for (const edge of incoming) {
            const evidence = edge.evidenceDisputed ? 'disputed' : edge.evidenceState;
            btn.createDiv({
              cls: 'sd-row-facts',
              text: `${canonicalSentence(graph, edge)} · evidence ${evidence}`,
            });
          }
          btn.addEventListener('click', () => view.go({ concept: stepConcept.id }));
        }
      }
    }
  }

  // Deduplicated RELATED, NO LEARNING ORDER
  if (semanticEdges.length) {
    const relByNeighbor = new Map<string, AtlasEdge[]>();
    for (const edge of semanticEdges) {
      const other = edge.from === conceptId ? edge.to : edge.from;
      const list = relByNeighbor.get(other) ?? [];
      list.push(edge);
      relByNeighbor.set(other, list);
    }
    const tray = sits.createDiv({ cls: 'sd-atlas-tray' });
    tray.createDiv({ cls: 'sd-eyebrow', text: `Related, no learning order · ${relByNeighbor.size}` });
    const list = tray.createDiv({ cls: 'sd-atlas-sem-list' });
    for (const [neighborId, edges] of relByNeighbor.entries()) {
      const phrases = edges.map((e) => canonicalSentence(graph, e)).join(' · ');
      const why = edges.find((e) => e.context)?.context ?? '';
      const row = list.createEl('button', {
        cls: 'sd-atlas-sem-row is-clickable',
        attr: { type: 'button', 'aria-label': `Open related concept: ${conceptLabel(graph, neighborId)} (${phrases})` },
      });
      row.createEl('strong', { text: conceptLabel(graph, neighborId) });
      row.createSpan({ cls: 'sd-chip', text: phrases });
      if (why) row.createDiv({ cls: 'sd-row-facts', text: why });
      row.addEventListener('click', () => view.go({ concept: neighborId }));
    }
  }

  // ALSO IN LECTURE (shared unit membership — explicitly non-ordering per ADR-016)
  const teachingUnits = new Set<string>();
  for (const modId of conceptModules) {
    for (const row of evidenceFor(graph, modId, conceptId)) {
      const uid = evidenceUnitId(row);
      if (uid) teachingUnits.add(uid);
    }
  }
  const sameLectureIds = new Set<string>();
  for (const modId of conceptModules) {
    for (const otherId of graph.conceptsByModule.get(modId) ?? []) {
      if (otherId === conceptId
          || prereqEdges.some((edge) => edge.to === otherId || edge.prerequisiteId === otherId)
          || depEdges.some((edge) => edge.from === otherId || edge.dependentId === otherId)
          || semanticEdges.some((edge) => edge.from === otherId || edge.to === otherId)) continue;
      if (evidenceFor(graph, modId, otherId).some((row) => {
        const uid = evidenceUnitId(row);
        return Boolean(uid && teachingUnits.has(uid));
      })) {
        sameLectureIds.add(otherId);
      }
    }
  }
  if (sameLectureIds.size) {
    const peers = [...sameLectureIds];
    let expandedSet = expandedPeersByLeaf.get(view.leaf);
    if (!expandedSet) {
      expandedSet = new Set();
      expandedPeersByLeaf.set(view.leaf, expandedSet);
    }
    const expandedForLeaf = expandedSet;
    const tray = sits.createDiv({ cls: 'sd-atlas-tray is-dashed' });
    tray.createDiv({ cls: 'sd-eyebrow', text: `Also in the same lecture · ${peers.length}` });
    tray.createDiv({ cls: 'sd-row-facts', text: 'Shared lecture only — no prerequisite order is implied.' });
    const chips = tray.createDiv({ cls: 'sd-concept-chips' });
    // #34: expose remaining same-lecture peers on demand rather than silently truncating at 12.
    const drawPeers = (focusTarget?: 'first-new' | 'toggle') => {
      chips.empty();
      const expanded = expandedForLeaf.has(conceptId);
      const visible = expanded ? peers : peers.slice(0, PEER_INITIAL_LIMIT);
      const rendered: HTMLButtonElement[] = [];
      for (const id of visible) {
        const chip = button(chips, conceptLabel(graph, id), () => view.go({ concept: id }), 'quiet');
        chip.addClass('sd-concept-chip');
        chip.setAttr('data-peer-concept', id);
        rendered.push(chip);
      }
      if (peers.length > PEER_INITIAL_LIMIT) {
        const remaining = peers.length - PEER_INITIAL_LIMIT;
        const toggle = button(
          chips,
          expanded ? 'Show fewer' : `Show ${remaining} more`,
          () => {
            if (expanded) {
              expandedForLeaf.delete(conceptId);
              drawPeers('toggle');
            } else {
              expandedForLeaf.add(conceptId);
              drawPeers('first-new');
            }
          },
          'quiet',
        );
        toggle.addClass('sd-concept-chip', 'sd-concept-chip-more');
        toggle.setAttr('aria-expanded', String(expanded));
        if (focusTarget === 'toggle') toggle.focus({ preventScroll: true });
      }
      if (focusTarget === 'first-new') {
        rendered[PEER_INITIAL_LIMIT]?.focus({ preventScroll: true });
      }
    };
    drawPeers();
  }

  // 3. STUDY IT (Teaching evidence + Linked notes + Practice)
  const studySection = main.createDiv({ cls: 'sd-atlas-study' });
  studySection.createEl('h2', { cls: 'sd-heading', text: 'Study it' });
  let hasStudyEvidence = false;
  for (const modId of conceptModules) {
    const rows = [...evidenceFor(graph, modId, conceptId)].sort((a, b) =>
      compareStrings(evidenceSortKey(a), evidenceSortKey(b)),
    );
    if (!rows.length) continue;
    hasStudyEvidence = true;
    const modRec = store.get(modId);
    const modTitle = modRec ? asLabel(modRec) : modId;
    const group = studySection.createDiv({ cls: 'sd-card sd-atlas-study-group' });
    const gHead = group.createDiv({ cls: 'sd-section-head' });
    gHead.createEl('strong', { text: modTitle });
    textLink(gHead, 'Open module', () => nav.openModule(modId));

    const items = group.createDiv({ cls: 'sd-atlas-study-items' });
    for (const row of rows) {
      const stageId = evidenceStageId(row);
      const unitId = evidenceUnitId(row);
      const noteId = evidenceNoteId(row);
      if (stageId && unitId) {
        const stageRec = store.stage(stageId) ?? store.get(stageId);
        const unitRec = store.get(unitId);
        const stageTitle = stageRec ? asLabel(stageRec) : stageId;
        const unitTitle = unitRec ? asLabel(unitRec) : unitId;
        const focusId = `evidence:${modId}:${unitId}:${stageId}`;
        const btn = items.createEl('button', {
          cls: 'los-item sd-atlas-study-row is-clickable',
          attr: {
            type: 'button',
            'data-los-focus-id': focusId,
            'aria-label': `${modTitle}: stage ${stageTitle}`,
          },
        });
        const copy = btn.createDiv({ cls: 'sd-row-copy' });
        copy.createEl('strong', { text: stageTitle });
        copy.createDiv({ cls: 'sd-row-facts', text: `Stage tag · ${unitTitle}` });
        btn.addEventListener('click', () => {
          view.selectedElementId = focusId;
          void nav.openUnit(unitId, stageId, (leaf) => setUnitMode(leaf, unitId, 'session'));
        });
      } else if (noteId) {
        const noteRec = store.get(noteId);
        const noteTitle = noteRec ? asLabel(noteRec) : noteId;
        const focusId = `evidence:${modId}:note:${noteId}`;
        const btn = items.createEl('button', {
          cls: 'los-item sd-atlas-study-row is-clickable',
          attr: {
            type: 'button',
            'data-los-focus-id': focusId,
            'aria-label': `${modTitle}: note ${noteTitle}`,
          },
        });
        const copy = btn.createDiv({ cls: 'sd-row-copy' });
        copy.createEl('strong', { text: noteTitle });
        copy.createDiv({ cls: 'sd-row-facts', text: row.kind.replaceAll('-', ' ') });
        btn.addEventListener('click', () => {
          view.selectedElementId = focusId;
          if (noteRec) void nav.openRecord(noteRec);
        });
      }
    }
  }

  // Linked notes & practice exercises
  const linkedNotes = store.of('note').filter((note) =>
    Array.isArray(note.concepts) && note.concepts.includes(conceptId),
  );
  const practiceNotes = linkedNotes.filter((note) => {
    const role = asString(note.role);
    return role === 'exercise-bank' || role === 'mock-exam';
  });
  if (linkedNotes.length) {
    hasStudyEvidence = true;
    const notesCard = studySection.createDiv({ cls: 'sd-card sd-atlas-study-group' });
    notesCard.createDiv({ cls: 'sd-eyebrow', text: `Linked notes · ${linkedNotes.length}` });
    const authorshipLabel = (raw: string | null): string | null => {
      if (raw === 'user') return 'Mine';
      if (raw === 'mixed') return 'Mixed';
      if (raw === 'operator-drafted') return 'agent';
      if (raw === 'external') return 'External';
      return null;
    };
    const sortedNotes = [...linkedNotes].sort((left, right) => {
      const rank = (n: ProjectionRecord) => (n.authorship === 'user' ? 0 : n.authorship === 'mixed' ? 1 : 2);
      return rank(left) - rank(right) || compareStrings(asLabel(left), asLabel(right));
    });
    for (const note of sortedNotes) {
      const noteRow = notesCard.createDiv({ cls: 'sd-atlas-linked-note-row' });
      textLink(noteRow, asLabel(note), () => nav.openRecord(note));
      const badge = authorshipLabel(asString(note.authorship));
      if (badge) noteRow.createSpan({ cls: 'sd-chip', text: badge });
      if (practiceNotes.includes(note)) {
        renderPracticeReview(noteRow, plugin, note);
      }
    }
  }
  if (!hasStudyEvidence) {
    studySection.createEl('p', { cls: 'sd-quiet', text: 'No lecture stages or notes are linked to this concept yet.' });
  }

  // 4. WHAT YOU SHOULD BE ABLE TO DO (live abilities from abilityHorizon)
  const abilitiesWrap = main.createDiv({ cls: 'sd-atlas-abilities' });
  abilitiesWrap.createEl('h2', { cls: 'sd-heading', text: 'What you should be able to do' });
  plugin.abilityHorizon.ensure();
  const brief = plugin.abilityHorizon.current();
  const matchingAbilities = brief
    ? brief.abilities.filter((row) => row.concept_ids.includes(conceptId))
    : [];
  if (matchingAbilities.length) {
    const sheet = abilitiesWrap.createDiv({ cls: 'sd-sheet' });
    for (const ability of matchingAbilities) {
      const row = sheet.createEl('button', {
        cls: 'sd-row is-clickable sd-atlas-ability-row',
        attr: { type: 'button', 'aria-label': `Open ability: ${ability.title}` },
      });
      const copy = row.createSpan({ cls: 'sd-row-copy' });
      copy.createSpan({ cls: 'sd-unit-title', text: ability.title });
      copy.createSpan({
        cls: 'sd-row-facts',
        text: ability.evidence.length
          ? `${plural(ability.evidence.length, 'recorded attempt')} · ${ability.state}`
          : `No recorded attempt · ${ability.state}`,
      });
      row.addEventListener('click', () => nav.openAbilities({ ability: ability.id, detail: true }));
    }
  } else {
    abilitiesWrap.createEl('p', {
      cls: 'sd-note',
      text: brief
        ? 'No abilities in the registry name this concept yet.'
        : plugin.abilityHorizon.error
          ? 'Ability records are unavailable right now.'
          : 'Reading ability records…',
    });
    textLink(abilitiesWrap, 'Open Ability map', () => nav.openAbilities());
  }

  // RIGHT SIDEBAR
  const topicGroup = sideGroup(side, `Topics · ${conceptTopics.length}`);
  if (conceptTopics.length) {
    const chips = topicGroup.createDiv({ cls: 'sd-concept-chips' });
    for (const topic of conceptTopics) {
      const chip = button(chips, topic.title, () => openTopic(topic.id), 'quiet');
      chip.addClass('sd-concept-chip');
      chip.setAttr('data-side-topic', topic.id);
    }
  } else {
    topicGroup.createEl('p', { cls: 'sd-note', text: 'Unassigned — no topic recorded yet.' });
  }

  const modGroup = sideGroup(side, `In your modules · ${conceptModules.length}`);
  if (conceptModules.length) {
    for (const modId of conceptModules) {
      const rec = store.get(modId);
      const row = modGroup.createDiv({ cls: 'sd-atlas-side-mod', attr: rec ? { 'data-cover': coverOf(rec) } : {} });
      row.createSpan({ cls: 'sd-atlas-side-dot', attr: { 'aria-hidden': 'true' } });
      textLink(row, rec ? moduleName(rec) : modId, () => view.go({ concept: null, module: modId, lens: 'prerequisites' }));
    }
  } else {
    modGroup.createEl('p', { cls: 'sd-note', text: 'Not assigned to a module yet.' });
  }

  const aliasGroup = sideGroup(side, 'Also called');
  if (concept?.aliases.length) {
    const chips = aliasGroup.createDiv({ cls: 'sd-concept-chips' });
    for (const alias of concept.aliases) {
      chips.createSpan({ cls: 'sd-chip', text: alias });
    }
  } else {
    aliasGroup.createEl('p', { cls: 'sd-note', text: 'No aliases recorded.' });
  }

  const matchingBoards = view.boardCatalog().filter((entry) =>
    (entry.kind === 'module' && conceptModules.includes(entry.id))
    || (entry.kind === 'unit' && teachingUnits.has(entry.id)),
  );
  if (matchingBoards.length) {
    const boardsGroup = sideGroup(side, 'Boards');
    for (const board of matchingBoards.slice(0, 4)) {
      textLink(boardsGroup, `Open ${board.title || board.id}`, () => void view.openAtlasBoard(board));
    }
  }

  const gardenSeeds = store.gardenEntries().filter((entry: ProjectionRecord) => {
    const text = foldCase(`${asLabel(entry)} ${asString(entry.summary) ?? ''}`);
    return text.includes(foldCase(title));
  });
  const gardenGroup = sideGroup(side, 'Garden');
  if (gardenSeeds.length) {
    for (const seed of gardenSeeds.slice(0, 2)) {
      textLink(gardenGroup, asLabel(seed, 'Garden seed'), () => nav.openGarden());
    }
  } else {
    gardenGroup.createEl('p', { cls: 'sd-note', text: 'Keep unfinished questions or analogies in Garden.' });
    textLink(gardenGroup, 'Open Garden', () => nav.openGarden());
  }

  // Full ADR-024 relation inspector, filters & history inside a disclosure
  // (auto-opened when inspecting an edge or filtering connections)
  const historyOpen = Boolean(view.edgeId || view.relationAction || filtersActive(view.filters));
  const sourcesBox = disclosure(side, 'Sources, relations & history', 'sd-side-disclosure', {
    open: historyOpen,
    onToggle: () => {},
  });
  const connectAction = button(sourcesBox, 'Connect this concept', () => {
    view.inspectorOrigin = 'connect-action';
    view.editor = newDraft(conceptId);
    view.render();
  }, 'quiet');
  connectAction.setAttr('data-row-key', 'connect-action');
  renderFilters(sourcesBox, view, graph);
  const filteredResults = sourcesBox.createDiv({ cls: 'sd-atlas-filtered-results' });
  renderResultsInto(filteredResults, view, graph);
  renderInspector(sourcesBox, view, graph, hood);

  return true;
}
