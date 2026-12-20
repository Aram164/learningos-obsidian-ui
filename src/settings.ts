import {
  Modal,
  Notice,
  PluginSettingTab,
  Setting,
  type App,
  type ButtonComponent,
  type Plugin,
  type TextComponent,
  type ToggleComponent,
} from 'obsidian';
import { button, empty, OWNERSHIP_STATEMENT, pageHeader, section } from './components';
import { asSessionReview } from './contracts/gateway-v1';
import type { SessionReviewV1 } from './contracts/gateway-v1';
import type { AppSurface } from './app/surface';
import type { AppNavigator } from './app/navigator';
import { makeModalAccessible } from './accessibility/modal';

type ToggleSettingKey =
  | 'openHomeOnStartup'
  | 'pinHome'
  | 'reuseReadingTab'
  | 'collapseSidebars'
  | 'collapseNavigatorWhenNarrow'
  | 'showAiRecommendation';

type SettingsPlugin =
  Plugin
  & Pick<
  AppSurface,
  | 'generate'
  | 'persistSettings'
  | 'refreshVaultBadge'
  | 'settings'
  | 'vaultIdentity'
> & {
  readonly nav: Pick<
    AppNavigator,
    | 'openDiagnostics'
  >;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type SessionEndPlugin = Pick<
  AppSurface,
  | 'gateway'
  | 'mutate'
>;

type SessionReview = SessionReviewV1;

export class LearningOSSettingsTab extends PluginSettingTab {
  declare readonly plugin: SettingsPlugin;

  constructor(
    app: App,
    plugin: SettingsPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const root = this.containerEl; root.empty();
    root.createEl('h2', { text: 'LearningOS UI' });
    const toggles:
      ReadonlyArray<
        readonly [
          ToggleSettingKey,
          string,
          string,
        ]
      > = [
      ['openHomeOnStartup', 'Open Home on startup', 'Open the module-first Home view when the vault becomes ready.'],
      ['pinHome', 'Pin Home', 'Keep the Home leaf available while opening units.'],
      ['reuseReadingTab', 'Reuse reading tab from pinned Home', 'When navigating from a pinned Home tab, reuse your existing unpinned LearningOS tab instead of opening a new tab each time.'],
      ['collapseSidebars', 'Collapse the right sidebar', 'Keep the learning workspace visually focused.'],
      ['collapseNavigatorWhenNarrow', 'Collapse the navigator in narrow windows', 'When the window becomes narrower than a half-screen, collapse the left sidebar so the work keeps its width. Reopening it by hand is respected.'],
      ['showAiRecommendation', 'Show scoped AI action', 'Display AI buttons that always include explicit curriculum context.'],
    ];
    for (const [key, name, description] of toggles) {
      new Setting(root).setName(name).setDesc(description).addToggle(
        (toggle: ToggleComponent) => toggle
        .setValue(this.plugin.settings[key]).onChange(
          async (value: boolean) => {
          this.plugin.settings[key] = value;
          await this.plugin.persistSettings();
        }),
      );
    }
    const identity = this.plugin.vaultIdentity();
    new Setting(root).setName('Vault label')
      .setDesc(`Shown in the status bar on every tab and in Diagnostics, so a test vault is never mistaken for the live one. Leave blank: a vault inside a temporary folder is labelled "Test vault" automatically, any other shows none. This vault: ${identity.path || 'unknown'}${identity.label ? ` · currently "${identity.label}"` : ''}.`)
      .addText((text: TextComponent) => text
        .setPlaceholder(identity.kind === 'temporary' ? 'Test vault' : 'No label')
        .setValue(this.plugin.settings.vaultLabel || '')
        .onChange(async (value: string) => {
          this.plugin.settings.vaultLabel = value.trim();
          await this.plugin.persistSettings();
          this.plugin.refreshVaultBadge();
        }));
    new Setting(root).setName('Python interpreter')
      .setDesc('Leave blank to auto-detect: the project virtual environment, then the system Python.')
      .addText((text: TextComponent) => text
        .setValue(this.plugin.settings.pythonPath || '')
        .onChange(async (value: string) => {
          this.plugin.settings.pythonPath = value.trim();
          await this.plugin.persistSettings();
        }));
    new Setting(root).setName('Validate and rebuild').setDesc('Run the canonical core projection pipeline.')
      .addButton(
        (control: ButtonComponent) => control
          .setButtonText('Rebuild')
          .setCta()
          .onClick(() => this.plugin.generate()),
      );
    new Setting(root).setName('Diagnostics').setDesc('Contract versions, projection freshness, interpreter.')
      .addButton(
        (control: ButtonComponent) => control
          .setButtonText('Open')
          .onClick(() => this.plugin.nav.openDiagnostics()),
      );

    // Stated once, here — not repeated under every screen (DESIGN.md).
    root.createEl('h3', { text: 'About LearningOS' });
    root.createEl('p', { cls: 'los-muted', text: OWNERSHIP_STATEMENT });
  }
}

export class SessionEndModal extends Modal {
  private readonly plugin: SessionEndPlugin;
  private readonly review: SessionReview;
  private restoreAccessibility: (() => void) | null = null;

  constructor(
    app: App,
    plugin: SessionEndPlugin,
    review: SessionReview,
    private readonly onCommitted: () => void = () => {},
  ) {
    super(app);
    this.plugin = plugin;
    this.review = review;
  }
  onOpen(): void {
    const root = this.contentEl; root.empty(); root.addClass('los-root', 'los-session-modal');
    pageHeader(root, 'Explicit Git closure', 'End learning session',
      'Only files recorded by guarded learning actions can be staged. Unrelated changes remain untouched.',
      'los-session-end-heading');
    const ownedChanges = this.review.owned_changes || [];
    const hasOwned = ownedChanges.length > 0;
    const owned = section(root, 'Session-owned changes');
    if (!hasOwned) empty(owned, 'No owned changes', 'There is nothing to commit from this session.');
    for (const file of ownedChanges) owned.createEl('code', { text: file });
    const unrelated = section(root, 'Unrelated changes (excluded)');
    if (!(this.review.unrelated_changes || []).length) unrelated.createEl('p', { text: 'None.' });
    for (const file of this.review.unrelated_changes || []) unrelated.createEl('code', { text: file });
    const message = root.createEl('input', {
      cls: 'los-search', attr: { type: 'text', placeholder: 'Commit message', 'aria-label': 'Learning session commit message' },
    });
    message.disabled = !hasOwned;
    const pushRow = root.createDiv({ cls: 'los-row' });
    const push = pushRow.createEl('input', { attr: { type: 'checkbox', 'aria-label': 'Push after commit' } });
    push.disabled = !hasOwned;
    pushRow.createSpan({ text: 'Push after the scoped commit succeeds' });
    const actions = root.createDiv({ cls: 'los-actions' });
    let committing = false;
    const commitButton = button(actions, 'Commit session-owned files', async () => {
      if (committing || !hasOwned) return;
      const commitMessage = message.value.trim();
      if (!commitMessage) { new Notice('Enter a commit message first.'); return; }
      committing = true;
      commitButton.disabled = true;
      commitButton.setText('Committing…');
      try {
        const result = asSessionReview(await this.plugin.mutate(
          () => this.plugin.gateway.endSession(
            commitMessage,
            Boolean(push.checked),
          ),
        ));
        new Notice(result.pushed ? 'Learning session committed and pushed.' : 'Learning session committed.');
        try { this.onCommitted(); } catch { /* sitting cleanup is best-effort */ }
        this.close();
      } catch (error: unknown) {
        committing = false;
        commitButton.setText('Commit session-owned files');
        syncCommitState();
        new Notice(errorMessage(error));
      }
    }, 'cta');
    const closeButton = button(actions, 'Close without committing', () => this.close(), 'quiet');
    const syncCommitState = (): void => {
      commitButton.disabled = committing || !hasOwned || !message.value.trim();
      commitButton.setAttribute('aria-disabled', String(commitButton.disabled));
    };
    message.addEventListener('input', syncCommitState);
    syncCommitState();
    this.restoreAccessibility = makeModalAccessible(root, {
      close: () => this.close(),
      hostClass: 'los-modal--session-end',
      initialFocus: () => (hasOwned ? message : closeButton),
      labelledBy: 'los-session-end-heading',
    });
  }
  onClose(): void {
    this.restoreAccessibility?.();
    this.restoreAccessibility = null;
    this.contentEl.empty();
  }
}
