import { manifestFreshness } from '../components';
import { withRenderFocus } from '../accessibility/render-focus';
import {
  ItemView,
  Notice,
  type WorkspaceLeaf,
} from 'obsidian';
import {
  badge,
  button,
  disclosure,
  empty,
  filterTabs,
  pageHeader,
} from '../components';
import { VIEW_GARDEN } from '../constants';
import {
  renderGardenShelveAction,
} from '../features/ai-actions/action-button';
import type {
  ProjectionRecord,
} from '../contracts/manifest';
import type { AppSurface } from '../app/surface';
import type { AppNavigator } from '../app/navigator';
import { drawDesignScreen } from '../designs/registry';
import { asLabel, asString, errorMessage } from '../projection/readers';

type GardenPlugin = Pick<
  AppSurface,
  | 'aiActions'
  | 'clearGardenDraft'
  | 'copyText'
  | 'gateway'
  | 'generate'
  | 'getGardenDraft'
  | 'mutate'
  | 'openVaultPath'
  | 'router'
  | 'scheduleDraftSave'
  | 'setGardenDraft'
  | 'settings'
  | 'store'
> & {
  readonly nav: Pick<AppNavigator, 'openCapture' | 'openReview'>;
};

type GardenFilter =
  | 'all'
  | 'seed'
  | 'review-due'
  | 'harvest-candidate';

const GARDEN_FILTERS: ReadonlyArray<
  readonly [GardenFilter, string]
> = [
  ['all', 'All'],
  ['seed', 'Growing'],
  ['review-due', 'Review due'],
  ['harvest-candidate', 'Candidates'],
];

/** A seed's state in the words the filters use. */
const GARDEN_STATE_LABEL: Readonly<Record<string, string>> = {
  seed: 'Growing',
  'review-due': 'Review due',
  'harvest-candidate': 'Harvest candidate',
};

/**
 * Garden is a durable holding ground for unfinished ideas.
 *
 * Creating a seed is deliberately mechanical: exact human text crosses the
 * deterministic `garden.seed.create` capability with no classification,
 * routing, maturity judgement, or AI requirement.
 *
 * AI remains a separate, explicit action on an already-existing seed.
 */
export class GardenView extends ItemView {
  readonly plugin: GardenPlugin;
  /** Deliveries whose application is in flight, across every redraw. */
  private readonly applyingDeliveries = new Set<string>();
  private planting = false;
  filter: GardenFilter = 'all';

  revealSeed(id: string): void {
    const target = this.plugin.store.gardenEntries().find((entry) => entry.id === id);
    if (!target) return;
    if (this.filter !== 'all' && this.filter !== (target.state ?? 'seed')) this.setFilter('all');
    const card = Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-garden-seed]'))
      .find((entry) => entry.getAttribute('data-garden-seed') === id);
    card?.focus();
    card?.scrollIntoView?.({ block: 'center' });
  }

  setFilter(next: GardenFilter): void {
    this.filter = next;
    this.render();
  }

  constructor(
    leaf: WorkspaceLeaf,
    plugin: GardenPlugin,
  ) {
    super(leaf);
    this.plugin = plugin;
  }

  /*
   * The composer's text lives in the persisted draft rather than in two view
   * fields. It used to be view state, which meant an Obsidian restart during
   * an unresolved seed write lost exactly the text the recovery record exists
   * to protect — the seed might have landed, and the learner had nothing left
   * to compare it against.
   */
  private get seedTitle(): string {
    return this.plugin.getGardenDraft().title;
  }

  private get seedText(): string {
    return this.plugin.getGardenDraft().text;
  }

  getViewType() {
    return VIEW_GARDEN;
  }

  getDisplayText() {
    return 'LearningOS · Garden';
  }

  getIcon() {
    return 'sprout';
  }

  async onOpen() {
    this.render();
  }

  render(): void {
    withRenderFocus(this.contentEl, () => this.renderContent());
  }

  private renderContent(): void {
    if (this.plugin.store.ready && drawDesignScreen(this.plugin, 'garden', this)) return;
    const root = this.contentEl;

    root.empty();
    manifestFreshness(root, this.plugin.store);
    root.addClass(
      'los-root',
      'los-garden-view',
    );

    if (!this.plugin.store.ready) {
      pageHeader(
        root,
        'Garden',
        'Garden unavailable',
      );

      empty(
        root,
        'The interface contract could not be loaded',
        this.plugin.store.error,
        'Rebuild views',
        () => this.plugin.generate(),
      );

      return;
    }

    pageHeader(
      root,
      'Garden · Incubation',
      'Garden',
      'Ideas can stay messy here until you know what they want to become.',
    );

    this.renderComposer(root);

    const entries =
      this.plugin.store.gardenEntries();

    filterTabs(
      root,
      'Garden filters',
      GARDEN_FILTERS,
      this.filter,
      (value) => {
        this.filter = value;
        this.render();
      },
      (value) => (
        value === 'all'
          ? entries.length
          : entries.filter(
            (entry) =>
              String(entry.state || 'seed') === value,
          ).length
      ),
    );

    const listHeader = root.createDiv({
      cls: 'los-garden-list-header',
    });

    listHeader.createEl('h2', {
      text: 'Growing ideas',
    });

    // Plain garden language (UI audit GAR-01): when a seed comes back, not
    // which component decides it.
    listHeader.createSpan({
      cls: 'los-micro',
      text: 'A seed comes back for review when it is due. Until then it just grows here.',
    });

    const visible = this.filter === 'all'
      ? entries
      : entries.filter(
        (entry) =>
          String(entry.state || 'seed') === this.filter,
      );

    if (!visible.length) {
      empty(
        root,
        entries.length
          ? 'Nothing in this view'
          : 'No Garden seeds yet',
        entries.length
          ? 'Choose another Garden filter.'
          : 'Plant one above. A seed needs no module, topic, destination, or AI.',
      );
    } else {
      const list = root.createDiv({
        cls: 'los-garden-list',
      });

      for (const target of visible) {
        this.card(list, target);
      }
    }

    const tools = disclosure(
      root,
      'Garden tools',
      'los-utility-disclosure',
    );

    button(
      tools,
      'Open Garden base',
      () =>
        this.plugin.openVaultPath(
          'bases/garden.base',
        ),
      'info',
    );

    button(
      tools,
      'Refresh projection',
      () => this.plugin.generate(),
      'quiet',
    );
  }

  renderComposer(
    root: HTMLElement,
  ): void {
    const composer = root.createDiv({
      cls: 'los-garden-seed-composer',
    });

    composer.createEl('h2', {
      text: 'Plant something…',
    });

    composer.createEl('p', {
      cls: 'los-muted',
      text:
        'A thought, question, fragment, or connection. '
        + 'No filing required. No AI required.',
    });

    const editor = composer.createEl(
      'textarea',
      {
        cls: 'los-garden-seed-editor',
        attr: {
          rows: '2',
          placeholder:
            'What keeps returning to your mind?',
          'aria-label': 'Garden seed text',
        },
      },
    ) as HTMLTextAreaElement;

    editor.value = this.seedText;

    editor.addEventListener(
      'input',
      () => {
        this.plugin.setGardenDraft(title.value, editor.value);
        syncAddState();
      },
    );

    const actions = composer.createDiv({
      cls:
        'los-actions '
        + 'los-garden-composer-actions',
    });

    const title = actions.createEl(
      'input',
      {
        cls: 'los-garden-seed-title',
        attr: {
          type: 'text',
          placeholder: 'Title optional',
          'aria-label': 'Optional Garden seed title',
        },
      },
    ) as HTMLInputElement;

    title.value = this.seedTitle;

    title.addEventListener(
      'input',
      () => {
        this.plugin.setGardenDraft(title.value, editor.value);
        syncAddState();
      },
    );

    const add = button(
      actions,
      this.planting
        ? 'Adding…'
        : 'Add seed',
      () => {
        void this.plantSeed();
      },
      'cta',
    );

    const syncAddState = (): void => {
      add.disabled =
        this.planting
        || !this.seedText.trim();
      add.setAttribute(
        'aria-disabled',
        String(add.disabled),
      );
    };

    syncAddState();
  }

  async plantSeed(): Promise<void> {
    if (this.planting) {
      return;
    }

    const text = this.seedText;
    const title = this.seedTitle.trim();

    if (!text.trim()) {
      new Notice(
        'Write something before adding the seed.',
      );
      return;
    }

    this.planting = true;
    this.render();

    try {
      await this.plugin.mutate(
        () =>
          this.plugin.gateway.createGardenSeed(
            text,
            title,
          ),
      );

      // Idempotent by design: the confirmed write already cleared this draft
      // if it was still the text that was sent, and `match` is what stops a
      // repeat from discarding something the learner typed since.
      this.plugin.clearGardenDraft({ title, text });

      new Notice('Garden seed added.');
    } catch (error: unknown) {
      new Notice(errorMessage(error));
    } finally {
      this.planting = false;
      this.render();
    }
  }

  card(
    parent: HTMLElement,
    target: ProjectionRecord,
  ): HTMLElement {
    const targetId = asString(target.id);
    const targetState = asString(target.state) || 'seed';
    const targetPath = asString(target.path);
    const card = parent.createDiv({
      cls:
        `los-card los-garden-card `
        + `los-garden-${targetState}`,
    });
    if (targetId) card.setAttrs({ 'data-garden-seed': targetId, tabindex: '-1' });

    const top = card.createDiv({
      cls: 'los-card-top',
    });

    top.createEl('h2', {
      text: asLabel(target, 'Garden seed'),
    });

    badge(
      top,
      GARDEN_STATE_LABEL[targetState] ?? targetState,
      targetState,
    );

    // The stored file is metadata, reachable from Open original and here,
    // not the card's second line (UI audit GAR-01).
    const stored = disclosure(card, 'Details', 'los-garden-details');
    stored.createDiv({
      cls: 'los-micro',
      text: targetPath ? `Stored at ${targetPath}` : 'No stored file is recorded for this seed.',
    });

    if (target.tags?.length) {
      const tags = card.createDiv({
        cls: 'los-garden-tags',
      });

      for (const tag of target.tags) {
        badge(
          tags,
          `#${tag}`,
          'role',
        );
      }
    }

    const latest = targetId
      ? this.plugin.store.latestAiRequest(targetId)
      : null;

    if (latest) {
      const bundlePath = asString(latest.bundle_path);
      const status = card.createDiv({
        cls: 'los-ai-request-status',
      });

      status.createEl('strong', {
        text:
          `AI request · ${latest.status}`,
      });

      status.createDiv({
        cls: 'los-micro',
        text:
          `${latest.provider || 'manual-bundle'} · ${latest.id}`,
      });

      if (bundlePath) {
        status.createDiv({
          cls: 'los-micro',
          text: bundlePath,
        });
      }

      const statusActions =
        status.createDiv({
          cls: 'los-actions',
        });

      if (bundlePath) {
        button(
          statusActions,
          'Copy bundle path',
          () =>
            this.plugin.copyText(
              bundlePath,
            ),
          'quiet',
        );
      }

      if (
        latest.delivery_id
        && latest.status === 'delivery-ready'
        && !latest.receipt_id
      ) {
        const deliveryId = latest.delivery_id;
        const applyBtn = button(
          statusActions,
          'Apply approved delivery',
          async () => {
            // Keyed to the delivery on the view, not the render closure: a
            // redraw mid-apply builds a fresh button, and a closure flag would
            // let that one start a second application (CL-04).
            if (this.applyingDeliveries.has(deliveryId)) return;
            this.applyingDeliveries.add(deliveryId);
            applyBtn.disabled = true;
            try {
              await this.plugin.aiActions
                .applyApprovedDelivery(
                  deliveryId,
                );

              new Notice(
                'Approved AI delivery applied and projection refreshed.',
              );
            } catch (error: unknown) {
              new Notice(
                errorMessage(error),
              );
            } finally {
              this.applyingDeliveries.delete(deliveryId);
              this.render();
            }
          },
          'success',
        );
        if (this.applyingDeliveries.has(deliveryId)) applyBtn.disabled = true;
      }

      if (latest.receipt_id) {
        badge(
          status,
          `receipt ${latest.receipt_id}`,
          'complete',
        );
      }
    }

    const actions = card.createDiv({
      cls: 'los-garden-actions',
    });

    if (targetPath) {
      button(actions, 'Open original', () => this.plugin.openVaultPath(targetPath), 'info')
        .setAttr('title', targetPath);
    }

    if (target.transcription_path) {
      const transcriptionPath = target.transcription_path;
      button(
        actions,
        'Open AI transcription',
        () =>
          this.plugin.openVaultPath(
            transcriptionPath,
          ),
        'info',
      );
    }

    if (targetId) {
      renderGardenShelveAction(actions, this.plugin, target, () => this.render());
    }

    return card;
  }
}
