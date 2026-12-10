/**
 * Obsidian Vault adapter for Atlas working boards (P3). Public APIs only:
 * Vault reads/creates, the atomic Vault.process transform, and leaf scans
 * that include pop-outs via iterateAllLeaves.
 *
 * Obsidian's vault index skips every path with a dot-segment, so the
 * ownership records under `boards/atlas/.state/` are invisible to
 * `getAbstractFileByPath`, `vault.create` returns null for them, and a second
 * `createFolder` throws "Folder already exists." (observed in Obsidian
 * 1.15.1, 2026-11-23). Hidden paths therefore go through the vault's
 * DataAdapter, whose `exists`/`read`/`write`/`mkdir`/`process` reach them.
 */
import * as fs from 'node:fs';
import { open } from 'node:fs/promises';
import * as nodePath from 'node:path';
import { Notice, type App, type TFile, type WorkspaceLeaf } from 'obsidian';
import { BoardController, type BoardVaultPort } from '../features/atlas/board-controller';
import {
  compareAndReplaceFileAtomically,
  createExclusiveFile,
  ensureExistingRegularFileDurable,
  ensureSafeVaultPath,
  readRegularFileNoFollow,
  resolveExistingSafeVaultPath,
} from './exclusive-file';

const RECOVERY_EVIDENCE_RE = /^boards\/atlas\/\.state\/[a-z]+\/[a-z0-9][a-z0-9._-]*\.evidence-[a-f0-9]{64}\.json$/;
const RECOVERY_JOURNAL_RE = /^boards\/atlas\/\.state\/[a-z]+\/[a-z0-9][a-z0-9._-]*\.settlement\.json$/;
const OWNERSHIP_SIDECAR_RE = /^boards\/atlas\/\.state\/[a-z]+\/[a-z0-9][a-z0-9._-]*\.json$/;

function isOwnershipSidecarPath(path: string): boolean {
  return OWNERSHIP_SIDECAR_RE.test(path)
    && !RECOVERY_EVIDENCE_RE.test(path)
    && !RECOVERY_JOURNAL_RE.test(path);
}

export interface AtlasBoardVaultOptions {
  /** Cooperative-writer test seam for post-publication durability failures. */
  readonly syncDirectory?: (dirPath: string) => Promise<void>;
  readonly verifyRead?: (targetPath: string) => Promise<string>;
}

function isRecoveryArtifactPath(path: string): boolean {
  return RECOVERY_EVIDENCE_RE.test(path) || RECOVERY_JOURNAL_RE.test(path);
}

async function readExistingRegularVaultFile(basePath: string, relativePath: string): Promise<string | null> {
  const baseStat = fs.lstatSync(basePath);
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
    throw new Error('Vault base path is a symlink or not a directory.');
  }
  const realBase = fs.realpathSync(basePath);
  const segments = relativePath.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..' || s.includes('\\') || s.includes('\0'))) {
    throw new Error(`Unsafe vault-relative path: ${relativePath}`);
  }
  let cursor = realBase;
  for (const dirSegment of segments.slice(0, -1)) {
    cursor = nodePath.join(cursor, dirSegment);
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Refusing recovery read through symlinked or non-directory segment: ${dirSegment}`);
    }
  }
  const resolvedParent = fs.realpathSync(cursor);
  if (resolvedParent !== realBase && !resolvedParent.startsWith(`${realBase}${nodePath.sep}`)) {
    throw new Error('Resolved vault path escapes vault base directory.');
  }
  const target = nodePath.join(resolvedParent, segments[segments.length - 1]!);
  const targetStat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!targetStat) return null;
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new Error(`Refusing recovery read from symlinked or non-regular file: ${relativePath}`);
  }
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const handle = await open(target, flags);
  try {
    const openedStat = await handle.stat();
    if (!openedStat.isFile()) {
      throw new Error(`Recovery target is not a regular file: ${relativePath}`);
    }
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

const controllers = new WeakMap<App, BoardController>();

export function atlasBoardController(app: App): BoardController {
  const existing = controllers.get(app);
  if (existing) return existing;
  const controller = new BoardController(new AtlasBoardVault(app));
  controllers.set(app, controller);
  return controller;
}

/** Whether Obsidian's vault index ignores this path (any dot-segment). */
export function hiddenVaultPath(path: string): boolean {
  return path.split('/').some((segment) => segment.startsWith('.'));
}

function parentFolder(path: string): string {
  return path.split('/').slice(0, -1).join('/');
}

export class AtlasBoardVault implements BoardVaultPort {
  constructor(
    private readonly app: App,
    private readonly durability: AtlasBoardVaultOptions = {},
  ) {}

  private file(path: string): TFile | null {
    const found = this.app.vault.getAbstractFileByPath(path);
    return found && 'extension' in found ? (found as TFile) : null;
  }

  private get durabilityOptions(): {
    syncDirectory?: (dirPath: string) => Promise<void>;
    verifyRead?: (targetPath: string) => Promise<string>;
  } {
    return {
      ...(this.durability.syncDirectory !== undefined
        ? { syncDirectory: this.durability.syncDirectory } : {}),
      ...(this.durability.verifyRead !== undefined
        ? { verifyRead: this.durability.verifyRead } : {}),
    };
  }

  private desktopBasePath(): string {
    const basePath = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
    if (typeof basePath !== 'string' || !basePath.trim()) {
      throw new Error('Durable Atlas recovery persistence requires a desktop vault filesystem path.');
    }
    return basePath;
  }

  async read(path: string): Promise<string | null> {
    if (hiddenVaultPath(path)) {
      // Authoritative recovery reads (journal, immutable evidence and the
      // ownership sidecar) go through the symlink-refusing regular-file
      // boundary, not the adapter's index-based reader.
      if (isRecoveryArtifactPath(path) || isOwnershipSidecarPath(path)) {
        const basePath = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
        if (typeof basePath === 'string' && basePath.trim()) {
          return await readExistingRegularVaultFile(basePath, path);
        }
      }
      const adapter = this.app.vault.adapter;
      return await adapter.exists(path) ? adapter.read(path) : null;
    }
    const file = this.file(path);
    return file ? this.app.vault.read(file) : null;
  }

  async createRecoveryEvidence(path: string, text: string): Promise<void> {
    if (!RECOVERY_EVIDENCE_RE.test(path)) {
      throw new Error(`Refusing invalid Atlas recovery evidence path: ${path}`);
    }
    const basePath = this.desktopBasePath();
    const target = await ensureSafeVaultPath(basePath, path, this.durabilityOptions);
    await createExclusiveFile(target, text, {
      existsMessage: `Atlas recovery evidence already exists: ${path}`,
      ...this.durabilityOptions,
    });
  }

  async replaceRecoveryJournal(
    path: string,
    expectedText: string | null,
    nextText: string,
    options?: { readonly beforeCommit?: () => Promise<boolean> },
  ): Promise<boolean> {
    if (!RECOVERY_JOURNAL_RE.test(path)) {
      throw new Error(`Refusing invalid Atlas recovery journal path: ${path}`);
    }
    const basePath = this.desktopBasePath();
    const target = await ensureSafeVaultPath(basePath, path, this.durabilityOptions);
    return compareAndReplaceFileAtomically(target, expectedText, nextText, {
      ...this.durabilityOptions,
      ...(options?.beforeCommit !== undefined ? { beforeCommit: options.beforeCommit } : {}),
    });
  }

  async replaceOwnershipSidecar(
    path: string,
    expectedText: string | null,
    nextText: string,
  ): Promise<boolean> {
    if (!isOwnershipSidecarPath(path)) {
      throw new Error(`Refusing invalid Atlas ownership sidecar path: ${path}`);
    }
    const basePath = this.desktopBasePath();
    if (expectedText !== null) {
      const existing = resolveExistingSafeVaultPath(basePath, path);
      if (existing === null) return false;
      const current = await readRegularFileNoFollow(existing);
      if (current !== expectedText) return false;
    }
    const target = await ensureSafeVaultPath(basePath, path, this.durabilityOptions);
    return compareAndReplaceFileAtomically(target, expectedText, nextText, this.durabilityOptions);
  }

  async ensureRecoveryArtifactsDurable(
    artifacts: readonly { path: string; expectedText: string }[],
  ): Promise<void> {
    const basePath = this.desktopBasePath();
    for (const artifact of artifacts) {
      const existing = resolveExistingSafeVaultPath(basePath, artifact.path);
      if (existing === null) {
        throw new Error(`Recovery artifact is missing: ${artifact.path}`);
      }
      const current = await readRegularFileNoFollow(existing);
      if (current !== artifact.expectedText) {
        throw new Error(`Recovery artifact bytes changed before durability verification: ${artifact.path}`);
      }
      // ensureExistingRegularFileDurable covers the regular file and its
      // immediate parent; synchronize the whole ancestor chain first.
      await ensureSafeVaultPath(basePath, artifact.path, this.durabilityOptions);
      const durable = await ensureExistingRegularFileDurable(
        existing, artifact.expectedText, this.durabilityOptions);
      if (!durable) {
        throw new Error(`Recovery artifact durability could not be established: ${artifact.path}`);
      }
    }
  }

  async create(path: string, text: string): Promise<void> {
    const folder = parentFolder(path);
    if (hiddenVaultPath(path)) {
      const adapter = this.app.vault.adapter;
      if (await adapter.exists(path)) throw new Error(`File already exists: ${path}`);
      if (folder) await adapter.mkdir(folder);
      await adapter.write(path, text);
      return;
    }
    if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
      await this.app.vault.createFolder(folder);
    }
    await this.app.vault.create(path, text);
  }

  async process(path: string, fn: (latest: string) => string | null): Promise<boolean> {
    const unchanged = new Error('No board edit to write');
    let accepted = false;
    const transform = (latest: string): string => {
      const next = fn(latest);
      accepted = next !== null;
      if (next === null || next === latest) throw unchanged;
      return next;
    };
    try {
      if (hiddenVaultPath(path)) {
        if (!(await this.app.vault.adapter.exists(path))) return false;
        await this.app.vault.adapter.process(path, transform);
      } else {
        const file = this.file(path);
        if (!file) return false;
        await this.app.vault.process(file, transform);
      }
    } catch (error) {
      if (error !== unchanged) throw error;
    }
    return accepted;
  }

  async openLeaf(path: string): Promise<void> {
    const file = this.file(path);
    if (!file) { new Notice(`Board not found: ${path}`); return; }
    const existing = this.leafFor(path);
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      return;
    }
    await this.app.workspace.getLeaf(true).openFile(file);
  }

  private leafFor(path: string): WorkspaceLeaf | undefined {
    let match: WorkspaceLeaf | undefined;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view as { file?: TFile } | undefined;
      if (view?.file?.path === path) match = leaf;
    });
    return match;
  }

  isManagedCanvasOpenSync(): boolean {
    let open = false;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view as { file?: TFile } | undefined;
      if (view?.file?.path.startsWith('boards/atlas/') && view.file.path.endsWith('.canvas')) open = true;
    });
    return open;
  }

  async managedCanvasOpen(): Promise<boolean> {
    return this.isManagedCanvasOpenSync();
  }
}
