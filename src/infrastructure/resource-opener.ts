import { foldCase } from '../sorting';
import { shell } from 'electron';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { Notice, type App, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import type { ProjectionRecord } from '../contracts/manifest';
import { safeWebUrl } from '../security/safe-url';
import {
  isDirectMaterialFileTarget,
  isFileShapedPath,
  pageDestination,
  type PageDestination,
} from './resource-target';

export interface ResourceOpenPorts {
  openMaterialPath(path: string, destination?: PageDestination | null): unknown;
  openVaultPath(path: string, destination?: PageDestination | null): unknown;
}

/**
 * Obsidian's PDF view positions itself from a `#page=N` subpath; it ignores
 * a bare `page` (observed in Obsidian 1.15.1, E10 remediation 2026-12-04).
 * `page` stays for any viewer that reads it.
 */
export function pageState(destination: PageDestination): { page: number; subpath: string } {
  return { page: destination.page, subpath: `#page=${destination.page}` };
}

/** How a Markdown note is shown when it is opened at a place in it. */
export interface NoteView {
  /** 1-based line of the file, from Core; null opens at the top. */
  readonly line: number | null;
  /** `preview` is reading view: nothing can be typed into it by accident. */
  readonly mode: 'preview' | 'source';
}

/** Obsidian's Markdown view scrolls to a 0-based `line` ephemeral state. */
export function noteViewState(view: NoteView): {
  active: true;
  state: { mode: 'preview' | 'source' };
  eState?: { line: number };
} {
  return {
    active: true,
    state: { mode: view.mode },
    ...(view.line && view.line > 0 ? { eState: { line: view.line - 1 } } : {}),
  };
}

const CODE_EXTENSIONS = new Set([
  '.c', '.cc', '.cpp', '.cs', '.css', '.go', '.h', '.hpp', '.ini', '.ipynb',
  '.java', '.js', '.jsx', '.json', '.jsonl', '.kt', '.less', '.lua', '.md',
  '.mjs', '.php', '.properties', '.py', '.r', '.rb', '.rs', '.sass', '.scss',
  '.sh', '.sql', '.swift', '.tex', '.toml', '.ts', '.tsx', '.txt', '.xml',
  '.yaml', '.yml', '.zsh',
]);

/** VS Code's file URL keeps spaces, hashes and non-ASCII names attached to the
 * file they belong to instead of letting Electron interpret them as URL syntax. */
export function visualStudioCodeUrl(path: string): string {
  const url = new URL('vscode://file');
  const portable = String(path || '').replace(/\\/g, '/');
  url.pathname = portable.startsWith('/') ? portable : `/${portable}`;
  return url.href;
}

function normalizedVaultPath(value: string): string {
  let path = String(value || '').trim();
  const wiki = path.match(/^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/);
  if (wiki?.[1]) path = wiki[1];
  const markdown = path.match(/^\[[^\]]*\]\((.+)\)$/);
  if (markdown?.[1]) path = markdown[1];
  path = path.replace(/\\/g, '/').replace(/^\.\//, '');
  const subpath = path.search(/[?#]/);
  if (subpath >= 0) path = path.slice(0, subpath);
  try { path = decodeURIComponent(path); } catch (_) { /* Keep the literal path. */ }
  return path;
}

function resolvedWithin(root: string, candidate: string): string | null {
  try {
    const realRoot = fs.realpathSync(root);
    const realCandidate = fs.realpathSync(candidate);
    const relative = nodePath.relative(realRoot, realCandidate);
    return relative.startsWith('..') || nodePath.isAbsolute(relative)
      ? null
      : realCandidate;
  } catch (_) {
    return null;
  }
}

/** All paths and URLs leaving the projection cross this allowlisted adapter. */
export class ResourceOpener {
  constructor(private readonly app: App) {}

  async openVaultPath(
    path: string,
    destination: PageDestination | null = null,
    noteView: NoteView | null = null,
  ): Promise<WorkspaceLeaf | undefined> {
    const target = normalizedVaultPath(path);
    if (!target || target.startsWith('/') || target.split('/').includes('..')) {
      new Notice(`Unsafe vault path refused: ${path || 'unknown path'}`);
      return undefined;
    }
    // Obsidian paths are lexical. Resolve a local symlink before asking the
    // vault to open it so a path cannot tunnel outside the vault.
    const candidate = nodePath.resolve(this.app.vault.adapter.getBasePath(), target);
    if (fs.existsSync(candidate)) {
      try {
        fs.realpathSync(candidate);
      } catch (_) {
        new Notice(`File unavailable: ${target}`);
        return undefined;
      }
      const realPath = resolvedWithin(
        this.app.vault.adapter.getBasePath(),
        candidate,
      );
      if (!realPath) {
        new Notice(`Unsafe vault symlink refused: ${target}`);
        return undefined;
      }
    }
    const file = this.app.vault.getAbstractFileByPath(target);
    if (!file) { new Notice(`File unavailable: ${target}`); return undefined; }
    let existing: WorkspaceLeaf | null = null;
    this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      if (!existing && leaf.view?.file?.path === target) existing = leaf;
    });
    if (existing) {
      this.app.workspace.revealLeaf(existing);
      this.app.workspace.setActiveLeaf?.(existing, { focus: true });
      if (noteView) {
        await (existing as WorkspaceLeaf).openFile(file as never, noteViewState(noteView) as never);
        return existing;
      }
      // An already-open document is the case where the wrong page is most
      // likely: it is sitting wherever it was last left, which is very
      // probably a different stage's assigned location. Reposition it, and
      // say so — revealing the leaf and stopping was silently the same bug
      // F07 reported (review workbench/audits/repair-review-2026-09-13, R2).
      if (destination) {
        await this.repositionLeaf(existing, file, destination);
      }
      return existing;
    }
    const leaf = this.app.workspace.getLeaf(true);
    if (noteView) {
      await leaf.openFile(file as never, noteViewState(noteView) as never);
      return leaf;
    }
    // Obsidian's own viewer can be positioned, so here the destination is
    // honoured rather than described. `eState` is ignored by views that do
    // not understand it, which is the right failure: the file still opens.
    await leaf.openFile(file, destination ? { eState: pageState(destination) } : undefined);
    if (destination) this.announceDestination(leaf, destination);
    return leaf;
  }

  /** The workspace leaf whose view contains `element`, if any. */
  leafContaining(element: HTMLElement): WorkspaceLeaf | null {
    let found: WorkspaceLeaf | null = null;
    this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      const view = leaf.view as { containerEl?: HTMLElement; contentEl?: HTMLElement } | undefined;
      const container = view?.containerEl ?? view?.contentEl;
      if (!found && container?.contains?.(element)) found = leaf;
    });
    return found;
  }

  /** True when `element` still belongs to a live mounted workspace view. */
  isElementMounted(element: HTMLElement | null | undefined): boolean {
    if (!element) return false;
    if ((element as { isConnected?: boolean }).isConnected === false) return false;
    return this.leafContaining(element) !== null;
  }

  private findFocusTarget(root: HTMLElement, focusId: string): HTMLElement | null {
    const queryRoot = root as HTMLElement & { querySelectorAll?: (selector: string) => Iterable<Element> };
    if (typeof queryRoot.querySelectorAll === 'function') {
      for (const candidate of queryRoot.querySelectorAll('[data-los-focus-id]')) {
        if (candidate.getAttribute?.('data-los-focus-id') === focusId) return candidate as HTMLElement;
      }
      return null;
    }
    const visit = (node: HTMLElement): HTMLElement | null => {
      if (node.getAttribute?.('data-los-focus-id') === focusId) return node;
      const children = (node as unknown as { children?: readonly unknown[] }).children;
      if (!Array.isArray(children)) return null;
      for (const child of children) {
        if (!child || typeof child !== 'object') continue;
        const match = visit(child as HTMLElement);
        if (match) return match;
      }
      return null;
    };
    return visit(root);
  }

  /** Reveal `originLeaf` and focus its matching `data-los-focus-id` target if present. */
  revealLeafFocus(originLeaf: WorkspaceLeaf, focusId: string | null = null): boolean {
    let open = false;
    this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      if (leaf === originLeaf) open = true;
    });
    if (!open) return false;
    this.app.workspace.revealLeaf(originLeaf);
    this.app.workspace.setActiveLeaf?.(originLeaf, { focus: true });
    if (focusId) {
      const view = originLeaf.view as { containerEl?: HTMLElement; contentEl?: HTMLElement } | undefined;
      const container = view?.containerEl ?? view?.contentEl;
      const target = container ? this.findFocusTarget(container, focusId) : null;
      target?.focus?.({ preventScroll: false });
    }
    return true;
  }

  /**
   * When `opened` closes, return to `(originLeaf, focusId)` instead of
   * whichever tab Obsidian picks next (UI audit PRA-06): keyed per opened
   * leaf so distinct tabs return independently and reusing a note leaf
   * replaces only that leaf's prior return callback.
   */
  returnWhenClosed(opened: WorkspaceLeaf, originLeaf: WorkspaceLeaf, focusId: string | null = null): void {
    this.pendingReturns.get(opened)?.();
    const workspace = this.app.workspace as unknown as {
      on?: (name: string, callback: () => void) => unknown;
      offref?: (ref: unknown) => void;
    };
    if (typeof workspace.on !== 'function') return;
    let active = true;
    const stillOpen = () => {
      let open = false;
      this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => { if (leaf === opened) open = true; });
      return open;
    };
    const clear = () => {
      if (!active) return;
      active = false;
      if (typeof workspace.offref === 'function') workspace.offref(ref);
      else (ref as { off?: () => void } | null)?.off?.();
      if (this.pendingReturns.get(opened) === clear) this.pendingReturns.delete(opened);
    };
    const ref = workspace.on('layout-change', () => {
      if (!active || stillOpen()) return;
      clear();
      this.revealLeafFocus(originLeaf, focusId);
    });
    this.pendingReturns.set(opened, clear);
  }

  /** Detach all workspace return listeners on plugin unload. */
  clearPendingReturns(): void {
    for (const clear of [...this.pendingReturns.values()]) clear();
    this.pendingReturns.clear();
  }

  private readonly pendingReturns = new Map<WorkspaceLeaf, () => void>();

  /**
   * Move an open document to the assigned location, or say where to go.
   *
   * `setEphemeralState` is how Obsidian's own viewer is repositioned without
   * reloading the file; re-opening it through the leaf is the fallback. Either
   * way the claim made to the learner matches what actually happened: a viewer
   * that cannot be positioned gets an instruction, never an announcement that
   * it landed somewhere.
   */
  private async repositionLeaf(
    leaf: WorkspaceLeaf,
    file: TAbstractFile,
    destination: PageDestination,
  ): Promise<void> {
    const view = leaf.view as { setEphemeralState?: (state: unknown) => void } | undefined;
    if (typeof view?.setEphemeralState === 'function') {
      try {
        view.setEphemeralState(pageState(destination));
      } catch (_) {
        new Notice(`Go to ${destination.label}.`);
        return;
      }
      new Notice(`Page requested — go to ${destination.label} if the viewer did not move.`);
      return;
    }
    try {
      await leaf.openFile(file, { eState: pageState(destination) });
    } catch (_) {
      new Notice(`Go to ${destination.label}.`);
      return;
    }
    this.announceDestination(leaf, destination);
  }

  /** Only a viewer that can be positioned is told it landed there. */
  private announceDestination(leaf: WorkspaceLeaf, destination: PageDestination): void {
    // A viewer method can accept state without honoring it. Until an actual
    // location is observable, carry the instruction instead of claiming a landing.
    void leaf;
    new Notice(`Opened — go to ${destination.label}.`);
  }

  private isCodePath(path: string): boolean {
    if (!fs.existsSync(path)) return false;
    const extension = foldCase(nodePath.extname(path));
    return !extension || CODE_EXTENSIONS.has(extension);
  }

  private async openSystemPath(path: string, successMessage: string): Promise<boolean> {
    const error = await shell.openPath(path);
    if (error) { new Notice(`Could not open file: ${error}`); return false; }
    new Notice(successMessage);
    return true;
  }

  private async openCodePath(path: string): Promise<boolean> {
    try {
      await shell.openExternal(visualStudioCodeUrl(path));
      new Notice('Opened in Visual Studio Code.');
      return true;
    } catch (_) {
      new Notice('Visual Studio Code was unavailable; opening in the system app instead.');
      return this.openSystemPath(path, 'Opened in the system app.');
    }
  }

  private openPreferredLocalPath(
    path: string,
    systemMessage: string,
  ): Promise<boolean> {
    let realPath = '';
    try { realPath = fs.realpathSync(path); } catch (_) {
      new Notice(`File unavailable: ${path || 'unknown path'}`);
      return Promise.resolve(false);
    }
    return this.isCodePath(realPath)
      ? this.openCodePath(realPath)
      : this.openSystemPath(realPath, systemMessage);
  }

  async openExternalPath(path: string, successMessage = 'Opened in the default app.'): Promise<boolean> {
    if (!path || !fs.existsSync(path)) { new Notice(`File unavailable: ${path || 'unknown path'}`); return false; }
    let realPath = '';
    try { realPath = fs.realpathSync(path); } catch (_) {
      new Notice(`File unavailable: ${path || 'unknown path'}`);
      return false;
    }
    return this.openSystemPath(realPath, successMessage);
  }

  /** Evidence records carry a path relative to Core's material lookup root. */
  openMaterialReferencePath(path: string, destination: PageDestination): Promise<boolean> | false {
    if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) {
      new Notice(`Unsafe material reference refused: ${path || 'unknown path'}`);
      return false;
    }

    const vault = this.app.vault.adapter.getBasePath();
    const aliases = nodePath.resolve(nodePath.dirname(vault), 'materials', '.flat');
    let hasAliases: boolean;
    try {
      // As in Core, only a real directory can serve as the alias root.
      hasAliases = fs.lstatSync(aliases, { throwIfNoEntry: false })?.isDirectory() === true;
    } catch (_) {
      new Notice(`Material reference unavailable: ${path}`);
      return false;
    }
    return this.openMaterialPath(nodePath.join(hasAliases ? 'materials/.flat' : 'materials', path), destination);
  }

  /** Resolve one materials-relative file inside `<LearningOS>/materials`, or null if missing/unsafe. */
  resolveContainedMaterialFile(relpath: string): string | null {
    const vault = this.app.vault.adapter.getBasePath();
    const learningRoot = nodePath.dirname(vault);
    const materialsRoot = nodePath.resolve(learningRoot, 'materials');
    const fullPath = nodePath.resolve(materialsRoot, relpath || '');
    const relative = nodePath.relative(materialsRoot, fullPath);
    if (!relpath || relative.startsWith('..') || nodePath.isAbsolute(relative)) {
      return null;
    }
    const realPath = resolvedWithin(materialsRoot, fullPath);
    if (!realPath) return null;
    try {
      return fs.statSync(realPath).isFile() ? realPath : null;
    } catch (_) {
      return null;
    }
  }

  openMaterialPath(
    path: string,
    destination: PageDestination | null = null,
  ): Promise<boolean> | false {
    const vault = this.app.vault.adapter.getBasePath();
    const learningRoot = nodePath.dirname(vault);
    const materialsRoot = nodePath.resolve(learningRoot, 'materials');
    const fullPath = nodePath.resolve(learningRoot, path || '');
    const relative = nodePath.relative(materialsRoot, fullPath);
    if (!path || relative.startsWith('..') || nodePath.isAbsolute(relative)) {
      new Notice(`Unsafe material path refused: ${path || 'unknown path'}`);
      return false;
    }
    const realPath = resolvedWithin(materialsRoot, fullPath);
    if (!realPath) {
      new Notice(`Unsafe material symlink refused: ${path || 'unknown path'}`);
      return false;
    }
    // The system opener takes a path and nothing else, and an external
    // viewer may reopen a PDF wherever it was last left — so the page
    // travels as an instruction rather than a promise. Saying "opened"
    // and stopping is what left the learner on page 1 of 38 with no idea
    // where to go (audit synthetic-learner-2026-09-12, F07).
    return this.openExternalPath(
      realPath,
      destination
        ? `Opened the local material in its default app — go to ${destination.label}.`
        : 'Opened the local material in its default app.',
    );
  }

  openAuthoredPath(path: string): Promise<boolean | WorkspaceLeaf | undefined> | false {
    const extension = foldCase(nodePath.extname(path || ''));
    if (['.md', '.pdf', '.canvas', '.base'].includes(extension)) return this.openVaultPath(path);
    const base = this.app.vault.adapter.getBasePath();
    const fullPath = nodePath.resolve(base, path || '');
    const relative = nodePath.relative(base, fullPath);
    if (!path || relative.startsWith('..') || nodePath.isAbsolute(relative)) {
      new Notice(`Unsafe vault path refused: ${path || 'unknown path'}`);
      return false;
    }
    if (!fs.existsSync(fullPath)) {
      new Notice(`File unavailable: ${path || 'unknown path'}`);
      return false;
    }
    const realPath = resolvedWithin(base, fullPath);
    if (!realPath) {
      new Notice(`Unsafe vault symlink refused: ${path || 'unknown path'}`);
      return false;
    }
    return this.openPreferredLocalPath(
      realPath,
      'Opened the authored file in its default app.',
    );
  }

  openResource(
    resource: ProjectionRecord,
    ports: ResourceOpenPorts = this,
  ): unknown {
    const materialPath = typeof resource.material_path === 'string'
      ? resource.material_path
      : '';
    const destination = pageDestination(resource);
    if (isDirectMaterialFileTarget(resource)) {
      return ports.openMaterialPath(materialPath, destination);
    }
    const vaultPath = typeof resource.vault_path === 'string' ? resource.vault_path : '';
    if (vaultPath.trim()) {
      if (vaultPath.trim().toLowerCase().startsWith('material://')) {
        // A projected local file takes precedence above. An unresolved
        // material URI is not handed to Obsidian, but a safe web target on the
        // same source may still be the correct direct destination.
      } else if (isFileShapedPath(vaultPath)) {
        return ports.openVaultPath(vaultPath, destination);
      }
    }
    if (resource.url) {
      const url = safeWebUrl(resource.url);
      if (!url) { new Notice(`Refused an unsupported link: ${String(resource.url).slice(0, 80)}`); return false; }
      return Promise.resolve(shell.openExternal(url.href)).catch(() => {
        new Notice('Could not open the link in your browser.');
        return false;
      });
    }
    if (materialPath.trim()) {
      new Notice(resource.material_exists === false
        ? `File unavailable: ${materialPath.trim()}`
        : 'Choose an exact file from this material collection.');
    } else if (vaultPath.trim().toLowerCase().startsWith('material://')) {
      new Notice(`Refused an unresolved material link: ${vaultPath.trim().slice(0, 80)}`);
    } else if (vaultPath.trim()) {
      new Notice('Choose an exact file from this vault collection.');
    }
    return false;
  }

  copyText(value: string): void {
    try { void navigator.clipboard.writeText(value); new Notice(`Copied ${value}`); }
    catch (_) { new Notice(value); }
  }
}
