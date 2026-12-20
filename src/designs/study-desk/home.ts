import { Notice } from 'obsidian';
import { button, plural, projectedExcerpt } from '../../components';
import { todayItems } from '../../features/home/focus';
import { candidateModules, resolveResumeTarget } from '../../features/home/model';
import { examSittings, localToday, sittingText } from '../../features/module/sittings';
import { buildReviewQueue } from '../../features/review/queue';
import { currentWorkResource } from '../../features/stage-resources';
import type { ProjectionRecord } from '../../contracts/manifest';
import { asLabel, asString, asStrings, asText, errorMessage } from '../../projection/readers';
import type { HomeScreenHost } from '../screens';
import { setUnitMode } from './unit-mode';
import {
  coverOf,
  deskHead,
  deskPage,
  deskRow,
  moduleName,
  moduleRow,
  sideGroup,
  stageBars,
  textLink,
  unitLabel,
} from './parts';
import { unitWork } from './study-work';

const CHECKIN_CHOICES = [
  ['passed', 'Passed'],
  ['not-passed', 'Not passed'],
  ['did-not-sit', 'Didn’t sit'],
  ['unsure', 'Not sure yet'],
] as const;

type CheckinChoice = typeof CHECKIN_CHOICES[number][0];

/** Session-only dismissal state for past-exam check-in banners (never written to Core). */
const quickCaptures = new WeakMap<object, { text: string; pending: boolean; input: HTMLInputElement; button: HTMLButtonElement }>();
const deferredCheckins = new WeakMap<object, Set<string>>();

function deferredSetFor(host: object): Set<string> {
  let set = deferredCheckins.get(host);
  if (!set) {
    set = new Set<string>();
    deferredCheckins.set(host, set);
  }
  return set;
}

function start(view: HomeScreenHost, unitId: string, stageId: string) {
  return view.plugin.nav.openUnit(unitId, stageId, (leaf) => setUnitMode(leaf, unitId, 'session'));
}

export function renderDeskHome(view: HomeScreenHost): void {
  const { plugin } = view;
  const { nav, store } = plugin;
  const root = deskPage(view.contentEl, 'home', store);
  deskHead(root, [{ label: 'Home' }], view);

  const academic = store.openAcademicModules().filter((module) => module.is_actionable === true);
  const currentSemester = store.currentSemester();

  const header = root.createDiv({ cls: 'sd-home-head' });
  header.createEl('h1', {
    cls: 'sd-title',
    text: new Intl.DateTimeFormat('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long',
    }).format(new Date()),
  });
  const subtitleParts = [
    currentSemester ? asLabel(currentSemester) : null,
    academic.length ? `${plural(academic.length, 'open module')}` : null,
  ].filter(Boolean);
  if (subtitleParts.length) {
    header.createDiv({ cls: 'sd-facts', text: subtitleParts.join(' · ') });
  }

  const layout = root.createDiv({ cls: 'sd-home-columns' });
  const main = layout.createDiv({ cls: 'sd-home-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-home-side' });

  // V3-D: Honest past-exam check-in banner (at most one module at a time).
  const todayIso = localToday();
  const deferred = deferredSetFor(view.leaf);
  const deadlines = store.rows('academic_deadlines');
  const pastExamCandidate = academic.find((module) => {
    const id = asString(module.id);
    if (!id || deferred.has(id)) return false;
    const sittings = examSittings(deadlines, id, todayIso);
    return sittings.some((sitting) => !sitting.withdrawn) && sittings.every((sitting) => sitting.past);
  }) ?? null;

  if (pastExamCandidate) {
    const modId = asString(pastExamCandidate.id) ?? '';
    const sittings = examSittings(deadlines, modId, todayIso);
    const lastSitting = sittings.filter((sitting) => !sitting.withdrawn).at(-1);
    const banner = main.createDiv({ cls: 'sd-checkin-card', attr: { role: 'region', 'aria-label': 'Exam check-in' } });
    banner.createDiv({ cls: 'sd-eyebrow sd-checkin-eyebrow', text: 'Check-in' });
    banner.createEl('h2', {
      cls: 'sd-heading sd-checkin-title',
      text: `${moduleName(pastExamCandidate)} exam sitting passed${lastSitting ? ` (${sittingText(lastSitting)})` : ''}`,
    });
    banner.createEl('p', {
      cls: 'sd-note',
      text: `Every announced sitting for ${moduleName(pastExamCandidate)} is in the past, and the module is still open. Choose what to discuss with the agent.`,
    });

    let choice: CheckinChoice | null = null;
    const choices = banner.createDiv({
      cls: 'sd-checkin-choices',
      attr: { role: 'radiogroup', 'aria-label': `Outcome for ${moduleName(pastExamCandidate)}` },
    });
    const radioName = `sd-checkin-${modId}`;
    for (const [value, label] of CHECKIN_CHOICES) {
      const option = choices.createEl('label', { cls: 'sd-checkin-option' });
      const radio = option.createEl('input', {
        attr: { type: 'radio', name: radioName, value },
      });
      option.createSpan({ text: label });
      radio.addEventListener('change', () => {
        if (radio.checked) {
          choice = value;
          proceed.disabled = false;
        }
      });
    }

    const actions = banner.createDiv({ cls: 'sd-checkin-actions' });
    const proceed = button(actions, 'Continue', () => {
      if (!choice) return;
      const chosenLabel = CHECKIN_CHOICES.find(([v]) => v === choice)?.[1] ?? choice;
      void plugin.askAiScoped(
        `Review existing attempts before proposing any exam or plan change for ${moduleName(pastExamCandidate)} (${modId}): the learner reported "${chosenLabel}" after the past exam sittings (${sittings.map(sittingText).join('; ')}).`,
        {
          kind: 'past-exam-checkin',
          module_id: modId,
          module_title: asLabel(pastExamCandidate),
          reported_outcome: choice,
          sittings: sittings.map(sittingText).join('; '),
        },
      );
    }, 'cta');
    proceed.disabled = true;
    button(actions, 'Later', () => {
      deferred.add(modId);
      renderDeskHome(view);
    }, 'quiet');
  }

  const byId = new Map(academic.map((module) => [module.id, module]));
  const plans = store.of('workspace').flatMap((record) => {
    const raw = asText(record.next_action);
    const action = raw ? projectedExcerpt(raw, 1600) : '';
    const module = asStrings(record.module_ids).map((id) => byId.get(id)).find((row) => row !== undefined);
    return action && module && record.is_open === true ? [{ record, module, action }] : [];
  });
  const resume = resolveResumeTarget(store);
  const resumeId = resume.unit ? asString(resume.unit.id) : null;
  const resumeStageId = resume.stage ? asString(resume.stage.id) : null;
  const work = resumeId ? unitWork(store, resumeId) : null;
  const stage = work?.map.stages.find((row) => row.id === resumeStageId);
  let resumed = false;
  let focusModule: ProjectionRecord | null = null;
  if (resumeId && resume.unit && work && stage) {
    resumed = true;
    focusModule = resume.module;
    const position = work.map.stages.indexOf(stage);
    const hero = main.createDiv({
      cls: 'sd-hero',
      attr: focusModule ? { 'data-cover': coverOf(focusModule) } : {},
    });
    const copy = hero.createDiv({ cls: 'sd-hero-copy' });
    const kickerRow = copy.createDiv({ cls: 'sd-hero-top' });
    kickerRow.createDiv({ cls: 'sd-hero-kicker', text: 'Continue where you stopped' });
    if (resume.module) {
      kickerRow.createSpan({ cls: 'sd-hero-module-pill', text: moduleName(resume.module) });
    }
    copy.createEl('h2', { cls: 'sd-hero-title', text: stage.title });
    copy.createDiv({
      cls: 'sd-hero-facts',
      text: [
        resume.module && moduleName(resume.module),
        unitLabel(resume.unit, resume.module).place,
        `Stage ${position + 1} of ${work.map.stages.length}`,
      ].filter(Boolean).join(' · '),
    });
    stageBars(copy, work.map.stages.length, work.done, position);
    const action = hero.createDiv({ cls: 'sd-hero-action' });
    button(action, 'Continue studying', () => start(view, resumeId, stage.id), 'choice').addClass('sd-hero-button');
    if (resume.module?.id) {
      textLink(action, 'Open module', () => nav.openModule(asString(resume.module?.id) ?? ''));
    }
    const material = currentWorkResource(stage.resources);
    if (material) action.createDiv({ cls: 'sd-hero-note', text: `Starts with ${material.label}` });
  }

  // Plans are shown for themselves, verbatim (with Markdown links rendered as text),
  // never promoted into a suggestion or used to order anything (UI audit HOME-01).
  const renderPlans = (heading: string) => {
    const shown = plans.slice(0, 3);
    if (!shown.length) return;
    main.createEl('h2', { cls: 'sd-heading', text: heading });
    const sheet = main.createDiv({ cls: 'sd-sheet sd-home-list sd-home-plans' });
    for (const { action, record, module } of shown) {
      const row = deskRow(sheet, 'sd-today-row sd-plan-row', `${action} (${asLabel(record)}, ${moduleName(module)})`,
        () => nav.openModule(asString(module.id) ?? ''));
      row.setAttr('title', action);
      const copy = row.createDiv({ cls: 'sd-row-copy' });
      copy.createEl('strong', { cls: 'sd-plan-action', text: action });
      copy.createDiv({ cls: 'sd-row-facts', text: `${asLabel(record)} · ${moduleName(module)} · the full plan is on the module page` });
    }
  };
  if (!resumed) renderPlans('Your plans say next');

  // The module list is the same neutral candidate pool on both paths (HOME-02).
  const pool = candidateModules(store);
  const courses = pool.filter((module) => module !== focusModule);
  main.createEl('h2', { cls: 'sd-heading', text: resumed ? 'Continue elsewhere' : 'Modules' });
  const list = main.createDiv({ cls: 'sd-sheet sd-home-list' });
  if (courses.length) {
    for (const module of courses.slice(0, 5)) moduleRow(list, store, module, () => nav.openModule(asString(module.id) ?? ''));
    if (courses.length > 5) textLink(list, 'Browse all modules', () => nav.openModules());
  } else {
    list.createEl('p', { cls: 'sd-quiet', text: 'No open module work.' });
    textLink(list, 'Browse modules', () => nav.openModules());
  }

  if (resumed) renderPlans('Plans suggest');

  // Right sidebar: Needs a study map, Coming up, Review (unified H-06), Quick capture, Garden.
  const needsMap = store.units().filter((unit) => unit.needs_study_map === true);
  if (needsMap.length) {
    const group = sideGroup(side, 'Needs a study map');
    for (const unit of needsMap.slice(0, 5)) {
      const module = store.get(asString(unit.module_id) ?? '');
      textLink(group, unitLabel(unit, module).title, () => nav.openUnit(asString(unit.id) ?? ''));
    }
    if (needsMap.length > 5) {
      group.createEl('p', { cls: 'sd-note', text: `${needsMap.length - 5} more units still need a map.` });
    }
  }

  const upcoming = sideGroup(side, 'Coming up');
  const today = todayItems(view);
  const dates = today.filter((item) => item.actionLabel !== 'Open review');
  if (!dates.length) {
    upcoming.createEl('p', { cls: 'sd-note', text: 'No upcoming dates recorded.' });
    if (plugin.settings.showAiRecommendation && academic.length) {
      textLink(upcoming, 'Tell the agent', () => {
        void plugin.askAiScoped(
          'Help record upcoming exam dates or registration deadlines for my open modules.',
          {
            kind: 'record-upcoming-dates',
            open_modules: academic.map((mod) => `${asLabel(mod)} (${asString(mod.id) ?? ''})`).join(', '),
          },
        );
      });
    }
  } else {
    for (const item of dates) {
      if (item.action) textLink(upcoming, item.title, item.action);
      else upcoming.createSpan({ text: item.title });
      upcoming.createDiv({ cls: 'sd-row-facts', text: item.detail });
    }
  }

  // H-06: Use the exact same Review queue computation as the sidebar badge & Review page.
  plugin.abilityHorizon.ensure();
  const reviewEntries = buildReviewQueue({
    items: store.reviewItems(),
    drafts: plugin.listAbilityDrafts(),
    horizon: plugin.abilityHorizon.current(),
  });
  const reviewGroup = sideGroup(side, reviewEntries.length ? `Review · ${reviewEntries.length}` : 'Review');
  if (reviewEntries.length) {
    const first = reviewEntries[0];
    if (first) {
      textLink(reviewGroup, first.title, () => nav.openReview(first.key));
      reviewGroup.createDiv({ cls: 'sd-row-facts', text: first.context });
    }
    textLink(
      reviewGroup,
      reviewEntries.length === 1 ? 'Open Review' : `Open all ${reviewEntries.length} in Review`,
      () => nav.openReview(),
    );
  } else {
    reviewGroup.createEl('p', { cls: 'sd-note', text: 'Nothing waiting for your decision.' });
  }

  // Keep a thought: inline guarded quick-capture routing straight to Inbox.
  const captureGroup = sideGroup(side, 'Keep a thought');
  const captureForm = captureGroup.createDiv({ cls: 'sd-quick-capture' });
  const captureInput = captureForm.createEl('input', {
    cls: 'sd-quick-capture-input',
    attr: {
      type: 'text',
      placeholder: 'Drop a thought, question, or link…',
      'aria-label': 'Quick capture to Inbox',
    },
  });
  const previous = quickCaptures.get(view.leaf);
  captureInput.value = previous?.text ?? '';
  captureInput.addEventListener('input', () => { draft.text = captureInput.value; });
  const captureBtn = button(captureForm, 'Capture', async () => {
    const text = captureInput.value.trim();
    if (!text || draft.pending) return;
    draft.text = captureInput.value;
    draft.pending = true;
    captureBtn.disabled = true;
    try {
      await plugin.mutate(async () => {
        await plugin.gateway.captureText(text, '');
        await plugin.gateway.call(['generate'], { expectJson: false });
      });
      if (draft.input.value.trim() === text) draft.text = draft.input.value = '';
      new Notice('Captured to the LearningOS inbox.');
    } catch (error: unknown) {
      new Notice(errorMessage(error));
    } finally {
      draft.pending = false;
      draft.button.disabled = false;
    }
  }, 'quiet');
  const draft = previous ?? { text: '', pending: false, input: captureInput, button: captureBtn };
  draft.input = captureInput;
  draft.button = captureBtn;
  captureBtn.disabled = draft.pending;
  quickCaptures.set(view.leaf, draft);
  captureInput.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' && captureInput.value.trim()) {
      event.preventDefault();
      captureBtn.click();
    }
  });
  textLink(captureGroup, 'Open full Capture', () => nav.openCapture());

  // Garden preview card.
  const gardenEntries = store.gardenEntries();
  const gardenGroup = sideGroup(side, gardenEntries.length ? `Garden · ${gardenEntries.length}` : 'Garden');
  if (gardenEntries.length) {
    for (const seed of gardenEntries.slice(0, 2)) {
      textLink(gardenGroup, asLabel(seed, 'Garden seed'), () => nav.openGarden());
    }
    if (gardenEntries.length > 2) {
      gardenGroup.createDiv({ cls: 'sd-row-facts', text: `+ ${gardenEntries.length - 2} more growing` });
    }
  } else {
    gardenGroup.createEl('p', { cls: 'sd-note', text: 'A quiet holding ground for unfinished ideas.' });
    textLink(gardenGroup, 'Open Garden', () => nav.openGarden());
  }
}
