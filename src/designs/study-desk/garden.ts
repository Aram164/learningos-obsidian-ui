import { button, disclosure, empty } from '../../components';
import type { GardenScreenHost } from '../screens';
import { deskHead, deskPage, deskTabs, sideGroup, textLink } from './parts';

const GARDEN_FILTERS = [
  ['all', 'All'],
  ['seed', 'Growing'],
  ['review-due', 'Review due'],
  ['harvest-candidate', 'Candidates'],
] as const;

/**
 * Study Desk Garden (Figma F2, 55:7661).
 *
 * Delegates seed planting and card rendering to GardenView so restart-safe
 * drafts, GAR-01 language, and AI delivery application stay single-owned.
 */
export function renderDeskGarden(view: GardenScreenHost): boolean {
  const { plugin } = view;
  const { store, nav } = plugin;
  const root = deskPage(view.contentEl, 'garden', store);
  const entries = store.gardenEntries();
  deskHead(root, [{ label: 'Garden' }], view, (slot) => deskTabs(
    slot, root,
    'Garden filters',
    GARDEN_FILTERS,
    view.filter,
    (value) => view.setFilter(value),
    (value) => (
      value === 'all'
        ? entries.length
        : entries.filter((entry) => String(entry.state || 'seed') === value).length
    ),
  ));

  const head = root.createDiv({ cls: 'sd-title-copy' });
  head.createEl('h1', { cls: 'sd-title', text: 'Garden' });
  head.createDiv({
    cls: 'sd-facts',
    text: 'Ideas can stay messy here until you know what they want to become.',
  });

  const layout = root.createDiv({ cls: 'sd-plan-layout sd-garden-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-garden-side' });

  view.renderComposer(main);

  const listHead = main.createDiv({ cls: 'sd-section-head' });
  listHead.createEl('h2', { cls: 'sd-heading', text: 'Growing ideas' });
  listHead.createSpan({
    cls: 'sd-row-facts',
    text: 'A seed comes back for review when it is due. Until then it just grows here.',
  });

  const visible = view.filter === 'all'
    ? entries
    : entries.filter((entry) => String(entry.state || 'seed') === view.filter);

  if (!visible.length) {
    empty(
      main,
      entries.length ? 'Nothing in this view' : 'No Garden seeds yet',
      entries.length
        ? 'Choose another Garden filter.'
        : 'Plant one above. A seed needs no module, topic, destination, or AI.',
    );
  } else {
    const grid = main.createDiv({ cls: 'los-garden-list sd-garden-grid' });
    for (const target of visible) {
      view.card(grid, target);
    }
    const nextSlot = grid.createDiv({ cls: 'sd-garden-placeholder', attr: { 'aria-hidden': 'true' } });
    nextSlot.createDiv({ cls: 'sd-eyebrow', text: 'Room for the next one' });
    nextSlot.createEl('p', { cls: 'sd-note', text: 'Add a seed above whenever an idea keeps returning.' });
  }

  // Right sidebar (Figma F2): How an idea grows, Not the inbox, collapsed Garden tools.
  const how = sideGroup(side, 'How an idea grows');
  for (const [step, title, detail] of [
    ['1', 'Growing', 'Stays quiet here while you keep noticing links and examples.'],
    ['2', 'Review due', 'Surfaces in Review when it is time to decide what it wants to become.'],
    ['3', 'Harvest candidate', 'Ready to grow into a note, concept, or project when you approve it.'],
  ] as const) {
    const item = how.createDiv({ cls: 'sd-garden-step' });
    item.createSpan({ cls: 'sd-garden-step-num', text: step });
    const copy = item.createDiv({ cls: 'sd-row-copy' });
    copy.createEl('strong', { text: title });
    copy.createDiv({ cls: 'sd-row-facts', text: detail });
  }

  const inbox = sideGroup(side, 'Not the inbox');
  inbox.createEl('p', {
    cls: 'sd-note',
    text: 'Use Capture for incoming links, slides, or files that need filing. Garden is for thoughts that need time.',
  });
  textLink(inbox, 'Open Capture', () => nav.openCapture());

  const tools = disclosure(side, 'Garden tools', 'sd-side-disclosure');
  button(tools, 'Open Garden base', () => plugin.openVaultPath('bases/garden.base'), 'quiet');
  button(tools, 'Refresh projection', () => plugin.generate(), 'quiet');
  return true;
}
