import { Notice } from 'obsidian';
import { button } from '../../components';
import { todayItems } from '../../features/home/focus';
import { candidateModules, resolveResumeTarget } from '../../features/home/model';
import { examSittings, localToday, sittingText, spokenDate } from '../../features/module/sittings';
import { buildReviewQueue } from '../../features/review/queue';
import { semesterLabel } from '../../features/module/logistics';
import { peek } from './peek';
import { lecturePeek, modulePeek } from './peek-cards';
import { moduleBook } from './objects';
import { planWords } from './plan-words';
import type { ProjectionRecord } from '../../contracts/manifest';
import { asLabel, asString, asStrings, errorMessage } from '../../projection/readers';
import type { HomeScreenHost } from '../screens';
import { setUnitMode } from './unit-mode';
import {
  chevron,
  deskHeading,
  deskHead,
  deskPage,
  deskRow,
  moduleName,
  moduleState,
  moreRow,
  sideGroup,
  sideRow,
  stageName,
  toolButton,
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
let checkinId = 0;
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

  const header = root.createDiv({ cls: 'sd-title-copy sd-home-head' });
  header.createEl('h1', {
    cls: 'sd-title',
    text: new Intl.DateTimeFormat('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long',
    }).format(new Date()),
  });
  const subtitleParts = [
    currentSemester ? asLabel(currentSemester).replace(/^WiSe /, 'Winter semester ').replace(/^SoSe /, 'Summer semester ') : null,
    academic.length ? `Open courses and projects across semesters · ${academic.length}` : null,
  ].filter(Boolean);
  if (subtitleParts.length) {
    header.createDiv({ cls: 'sd-facts', text: subtitleParts.join(', ') });
  }

  const layout = root.createDiv({ cls: 'sd-plan-layout sd-home-columns' });
  const main = layout.createDiv({ cls: 'sd-home-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-home-side' });

  const byId = new Map(academic.map((module) => [module.id, module]));
  const plans = store.of('workspace').flatMap((record) => {
    const action = planWords(store, record.next_action, 1600);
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
    const hero = main.createDiv({ cls: 'sd-card sd-hero' });
    if (focusModule?.id) {
      const id = focusModule.id;
      const link = deskRow(hero, 'sd-hero-book', `Open ${asLabel(focusModule)}`, () => nav.openModule(id));
      moduleBook(link, focusModule, asString(focusModule.semester)?.match(/\d{4}/)?.[0]);
    }
    const copy = hero.createDiv({ cls: 'sd-hero-copy' });
    copy.createDiv({ cls: 'sd-hero-kicker', text: 'Continue where you stopped' });
    copy.createEl('h2', { cls: 'sd-heading sd-hero-title', text: stageName(stage.title) });
    copy.createDiv({
      cls: 'sd-row-facts sd-hero-facts',
      text: [
        resume.module && moduleName(resume.module),
        unitLabel(resume.unit, resume.module).place,
        `stage ${position + 1} of ${work.map.stages.length}`,
      ].filter(Boolean).join(', '),
    });
    const proceed = button(hero, 'Continue', () => start(view, resumeId, stage.id), 'cta');
    peek(proceed, () => resume.unit ? lecturePeek(store, resume.unit) : null);
  }

  // Plans are shown for themselves, verbatim (with Markdown links rendered as text),
  // never promoted into a suggestion or used to order anything (UI audit HOME-01).
  const renderPlans = (heading: string) => {
    const shown = plans.slice(0, 3);
    if (!shown.length) return;
    const sheet = main.createDiv({ cls: 'sd-home-plans' });
    deskHeading(sheet, heading);
    for (const { action, record, module } of shown) {
      const title = asLabel(record);
      const row = deskRow(sheet, 'sd-plan-row', `${title}, ${moduleName(module)}. Open full plan on the module page`,
        () => nav.openModule(asString(module.id) ?? ''));
      const copy = row.createDiv({ cls: 'sd-row-copy' });
      copy.createEl('strong', { cls: 'sd-row-strong', text: title });
      copy.createDiv({ cls: 'sd-row-facts sd-one-line sd-plan-action', text: action });
      chevron(row);
      peek(row, () => ({ title, text: action }));
    }
  };
  if (!resumed) renderPlans('Your plans');

  // The module list is the same neutral candidate pool on both paths (HOME-02).
  const pool = candidateModules(store);
  const courses = pool.filter((module) => module !== focusModule);
  const shelf = main.createDiv({ cls: 'sd-home-shelf' });
  deskHeading(shelf, resumed ? 'Continue elsewhere' : 'Modules', () => nav.openModules());
  if (courses.length) {
    const scope = shelf.createDiv({ cls: 'sd-note sd-inset' });
    scope.createSpan({ text: `Showing ${Math.min(courses.length, 5)} of ${courses.length} with study plans. ` });
    textLink(scope, 'Browse all modules', () => nav.openModules());
  }
  const list = shelf.createDiv({ cls: 'sd-home-list' });
  if (courses.length) {
    for (const module of courses.slice(0, 5)) {
      const id = asString(module.id) ?? '';
      const state = moduleState(store, module);
      const progress = store.progress(id);
      const counts = progress.stages_total ? `${progress.stages_complete} of ${progress.stages_total} stages completed` : 'No study plan yet';
      const row = deskRow(list, 'sd-module-row sd-volume', `Open ${asLabel(module)}, ${state}, ${counts}`, () => nav.openModule(id));
      row.setAttr('data-record-id', id);
      const term = asString(module.semester);
      const foot = term ? semesterLabel(term).replace(' semester ', ' ').split('/')[0]
        : module.area_id === 'program-job' ? 'Job' : module.area_id === 'program-skills' ? 'Skills' : 'Project';
      moduleBook(row, module, foot);
      peek(row, () => modulePeek(store, module), 'below');
    }
  } else {
    list.createEl('p', { cls: 'sd-quiet', text: 'No open module work.' });
    textLink(list, 'Browse modules', () => nav.openModules());
  }

  if (resumed) renderPlans('Your plans');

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
    const line = banner.createDiv({ cls: 'sd-checkin-top' });
    line.createEl('h2', {
      cls: 'sd-eyebrow sd-checkin-title',
      text: `How did the ${moduleName(pastExamCandidate)} exam${lastSitting ? ` on ${spokenDate(lastSitting.date)}` : ''} go?`,
    });
    let choice: CheckinChoice | null = null;
    const choices = banner.createDiv({
      cls: 'sd-checkin-choices',
      attr: { role: 'radiogroup', 'aria-label': `Outcome for ${moduleName(pastExamCandidate)}` },
    });
    const radioName = `sd-checkin-${++checkinId}`;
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
    const proceed = button(actions, 'Continue with the agent', () => {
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
    }, 'quiet');
    proceed.disabled = true;
    button(line, 'Later', () => {
      deferred.add(modId);
      renderDeskHome(view);
    }, 'quiet');
  }

  // Keep a thought: inline guarded quick-capture routing straight to Inbox.
  const captureGroup = sideGroup(side, 'Keep a thought', () => nav.openCapture());
  const captureForm = captureGroup.createDiv({ cls: 'sd-quick-capture' });
  const captureInput = captureForm.createEl('input', {
    cls: 'sd-quick-capture-input',
    attr: {
      type: 'text',
      placeholder: 'A question, an idea, a link',
      'aria-label': 'Quick capture to Inbox',
    },
  });
  const previous = quickCaptures.get(view.leaf);
  captureInput.value = previous?.text ?? '';
  captureInput.addEventListener('input', () => { draft.text = captureInput.value; });
  const captureBtn = toolButton(captureForm, 'plus', 'Capture to Inbox', async () => {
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
  });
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

  const upcoming = sideGroup(side, 'Coming up');
  const today = todayItems(view);
  const dates = today.filter((item) => item.actionLabel !== 'Open review');
  if (!dates.length) {
    upcoming.createEl('p', { cls: 'sd-note', text: 'No dates ahead.' });
    if (plugin.settings.showAiRecommendation && academic.length) {
      moreRow(upcoming, 'Tell the agent about one', () => {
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
      if (item.action) sideRow(upcoming, item.title, item.action, { under: item.detail });
      else upcoming.createEl('p', { cls: 'sd-note', text: [item.title, item.detail].filter(Boolean).join(', ') });
    }
  }

  // H-06: Use the exact same Review queue computation as the sidebar badge & Review page.
  plugin.abilityHorizon.ensure();
  const reviewEntries = buildReviewQueue({
    items: store.reviewItems(),
    drafts: plugin.listAbilityDrafts(),
    horizon: plugin.abilityHorizon.current(),
  });
  const reviewGroup = sideGroup(side, 'Review', () => nav.openReview());
  if (reviewEntries.length) {
    const first = reviewEntries[0];
    if (first) sideRow(reviewGroup, first.title, () => nav.openReview(first.key));
    if (reviewEntries.length > 1) moreRow(reviewGroup, `${reviewEntries.length - 1} more`, () => nav.openReview());
  } else {
    reviewGroup.createEl('p', { cls: 'sd-note', text: 'Nothing waiting for your decision.' });
  }

  // Garden preview card.
  const gardenEntries = store.gardenEntries();
  const gardenGroup = sideGroup(side, 'Garden', () => nav.openGarden());
  if (gardenEntries.length) {
    for (const seed of gardenEntries.slice(0, 2)) {
      sideRow(gardenGroup, asLabel(seed, 'Garden seed'), () => nav.openGarden(seed.id));
    }
    if (gardenEntries.length > 2) {
      moreRow(gardenGroup, `${gardenEntries.length - 2} more`, () => nav.openGarden());
    }
  } else {
    gardenGroup.createEl('p', { cls: 'sd-note', text: 'A quiet holding ground for unfinished ideas.' });
  }

  const needsMap = store.units().filter((unit) => unit.needs_study_map === true);
  if (needsMap.length) {
    const group = sideGroup(side, 'Needs a study map');
    for (const unit of needsMap.slice(0, 5)) {
      const module = store.get(asString(unit.module_id) ?? '');
      const row = sideRow(group, unitLabel(unit, module).title, () => nav.openUnit(asString(unit.id) ?? ''));
      peek(row, () => lecturePeek(store, unit));
    }
    if (needsMap.length > 5) {
      group.createEl('p', { cls: 'sd-note', text: `${needsMap.length - 5} more` });
    }
  }
}
