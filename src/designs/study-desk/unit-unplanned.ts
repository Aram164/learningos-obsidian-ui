/**
 * A lecture that has no study map yet, or a map without stages. It keeps the
 * page of every other lecture and says one thing: what is missing, and the ways
 * to get it. Core decides whether a map is owed; the agent proposes one; the
 * import stays the gate.
 */
import { button } from '../../components';
import { renderMaterialOverview } from '../../features/unit/materials';
import type { UnitRecordView } from '../../features/unit/model';
import { missingMapWords, openMapImport } from '../../features/unit/shell';
import { stageMaterialOptions } from '../../features/unit/stage';
import { asString } from '../../projection/readers';
import type { UnitScreenHost } from '../screens';
import { deskHead, deskHeading, deskPage, moduleName, unitLabel } from './parts';
import { renderKit } from './unit-context';

export function renderUnplannedUnit(view: UnitScreenHost, unit: UnitRecordView, hasMap: boolean): boolean {
  const { nav, store } = view.plugin;
  const module = store.get(unit.moduleId);
  const project = store.projectForUnit(unit.record);
  const label = unitLabel(unit.record, module);
  const options = stageMaterialOptions(view, unit);
  const synthesis = store.materialSynthesisForUnit(unit.id);
  const hasMaterials = unit.knowledgeNodes.length > 0 || options.length > 0 || synthesis !== null;
  const root = deskPage(view.contentEl, 'plan', store);
  deskHead(root, [
    { label: 'Modules', go: () => nav.openModules() },
    { label: moduleName(module), go: () => nav.openModule(unit.moduleId) },
    { label: label.place },
  ], view);
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: label.title });
  copy.createDiv({
    cls: 'sd-facts', attr: { role: 'status' },
    text: `Not studying here yet: this unit has ${hasMap ? 'a study map without stages' : 'no study map'}.`,
  });
  const layout = root.createDiv({ cls: 'sd-plan-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side' });
  // Without a map the materials are the whole account of what the lecture offers.
  if (hasMaterials) renderMaterialOverview(view, main, unit, options, synthesis, true);
  const card = main.createDiv({ cls: 'sd-card sd-unplanned' });
  if (hasMap) {
    deskHeading(card, 'This study map has no stages yet');
    card.createEl('p', { cls: 'sd-note', text: 'Stages are written in the core. Import a map, or add stages there and rebuild the views.' });
  } else {
    const words = missingMapWords(unit.needsStudyMap, hasMaterials);
    deskHeading(card, words.title);
    card.createEl('p', { cls: 'sd-note', text: words.text });
    const actions = card.createDiv({ cls: 'los-actions' });
    button(actions, words.action, () => view.plugin.askAiScoped(words.request, {
      moduleId: unit.moduleId, projectId: asString(project?.id) ?? undefined,
      unitId: unit.id, componentId: unit.componentId ?? undefined,
    }), 'quiet');
    openMapImport(view, actions, unit, false);
    if (!hasMaterials && !project) {
      button(actions, 'Open module resources', () => nav.openModuleDetail(unit.moduleId, null, 'resources'), 'quiet')
        .addClass('los-unit-module-resources');
    }
  }
  renderKit(side, { view, unit });
  return true;
}
