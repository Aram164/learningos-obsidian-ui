import * as crypto from 'node:crypto';
import {
  constants as fsConstants,
  lstatSync,
  realpathSync,
} from 'node:fs';
import * as nodePath from 'node:path';
import process from 'node:process';
import { link, mkdir, open, rename, unlink } from 'node:fs/promises';

export class ExclusiveFileExistsError extends Error {
  readonly code = 'EEXIST';

  constructor(message = 'Plugin state appeared during restore.') {
    super(message);
    this.name = 'ExclusiveFileExistsError';
  }
}

export class UncertainDurabilityError extends Error {
  readonly published = true;
  readonly causeError: unknown;

  constructor(causeError: unknown) {
    super('File was published, but directory durability synchronization failed.');
    this.name = 'UncertainDurabilityError';
    this.causeError = causeError;
  }
}

class AbortedBeforeCommitError extends Error {
  constructor() {
    super('Atomic publication aborted by pre-commit predicate before filesystem commit.');
    this.name = 'AbortedBeforeCommitError';
  }
}

export interface ExclusiveFileOptions {
  readonly tempPath?: string;
  readonly existsMessage?: string;
  readonly syncDirectory?: (dirPath: string) => Promise<void>;
  readonly verifyRead?: (targetPath: string) => Promise<string>;
  /**
   * Cooperative-writer pre-commit predicate evaluated immediately before `link(2)`,
   * after the temporary file has been written and `fsync`ed. Returning `false`
   * aborts publication before any target directory entry is committed.
   */
  readonly beforeCommit?: () => Promise<boolean>;
}

export interface AtomicReplaceOptions {
  readonly tempPath?: string;
  readonly syncDirectory?: (dirPath: string) => Promise<void>;
  readonly verifyRead?: (targetPath: string) => Promise<string>;
  /**
   * Cooperative-writer pre-commit predicate evaluated immediately before `rename(2)`
   * (or `link(2)` when `expectedText === null`), after the temporary file has been
   * written and `fsync`ed and target CAS equality has been re-verified. `rename(2)` /
   * `link(2)` is the supported cooperative-writer commit point; returning `false`
   * aborts cleanly without mutating `target`.
   */
  readonly beforeCommit?: () => Promise<boolean>;
}

export interface EnsureSafeVaultPathOptions {
  readonly syncDirectory?: (dirPath: string) => Promise<void>;
  readonly createDir?: (dirPath: string) => Promise<void>;
}

function assertNonSymlinkDirectory(dirPath: string): void {
  const dirStat = lstatSync(dirPath);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Refusing file publication through non-directory or symlinked parent: ${dirPath}`);
  }
}

export async function readRegularFileNoFollow(target: string): Promise<string> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await open(target, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error(`Target is not a regular file: ${target}`);
    }
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

async function syncRegularFileNoFollow(target: string, expectedText: string): Promise<boolean> {
  const roFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await open(target, roFlags);
  let synced = false;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error(`Target is not a regular file: ${target}`);
    }
    const content = await handle.readFile('utf8');
    if (content !== expectedText) {
      return false;
    }
    try {
      await handle.sync();
      synced = true;
    } catch (error: unknown) {
      const code = (error as { code?: string }).code;
      if (code !== 'EINVAL' && code !== 'EBADF') {
        throw new UncertainDurabilityError(error);
      }
    }
  } finally {
    await handle.close();
  }
  if (!synced) {
    const oRdwr = (fsConstants as { readonly O_RDWR?: number }).O_RDWR;
    if (typeof oRdwr !== 'number') {
      throw new UncertainDurabilityError(new Error('O_RDWR unavailable for regular-file fsync fallback.'));
    }
    const rwFlags = oRdwr | (fsConstants.O_NOFOLLOW ?? 0);
    let rwHandle;
    try {
      rwHandle = await open(target, rwFlags);
      const stat = await rwHandle.stat();
      if (!stat.isFile()) {
        throw new Error(`Target is not a regular file: ${target}`);
      }
      await rwHandle.sync();
    } catch (error: unknown) {
      throw new UncertainDurabilityError(error);
    } finally {
      await rwHandle?.close();
    }
  }
  return true;
}

async function syncDirectoryHandle(
  dirPath: string,
  syncOverride?: (dirPath: string) => Promise<void>,
): Promise<void> {
  if (syncOverride) {
    await syncOverride(dirPath);
    return;
  }
  const dirHandle = await open(dirPath, fsConstants.O_RDONLY);
  try {
    const stat = await dirHandle.stat();
    if (!stat.isDirectory()) {
      throw new Error(`Parent path is not a directory: ${dirPath}`);
    }
    await dirHandle.sync();
  } finally {
    await dirHandle.close();
  }
}

async function cleanupOwnedTemporaryFile(tempPath: string, ownsTemporaryFile: boolean): Promise<void> {
  if (!ownsTemporaryFile) return;
  await unlink(tempPath).catch(() => undefined);
}

function validateVaultBaseAndSegments(
  basePath: string,
  relativeFilePath: string,
): { realBase: string; segments: string[] } {
  const baseStat = lstatSync(basePath);
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
    throw new Error('Vault base path is a symlink or not a directory.');
  }
  const realBase = realpathSync(basePath);
  const segments = relativeFilePath.split('/');
  if (
    segments.length === 0
    || segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\') || segment.includes('\0'))
  ) {
    throw new Error(`Unsafe vault-relative path: ${relativeFilePath}`);
  }
  return { realBase, segments };
}

/**
 * Read-only containment and regular-file resolution without creating directories (F01a).
 * Returns `null` when any directory segment or the target file does not exist;
 * throws if any traversed segment or target is a symlink or wrong file type.
 */
export function resolveExistingSafeVaultPath(basePath: string, relativeFilePath: string): string | null {
  const { realBase, segments } = validateVaultBaseAndSegments(basePath, relativeFilePath);
  let cursor = realBase;
  for (const dirSegment of segments.slice(0, -1)) {
    cursor = nodePath.join(cursor, dirSegment);
    const stat = lstatSync(cursor, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Refusing read through symlinked or non-directory segment: ${dirSegment}`);
    }
  }
  const resolvedParent = realpathSync(cursor);
  if (resolvedParent !== realBase && !resolvedParent.startsWith(`${realBase}${nodePath.sep}`)) {
    throw new Error('Resolved vault path escapes vault base directory.');
  }
  const target = nodePath.join(resolvedParent, segments[segments.length - 1]!);
  const targetStat = lstatSync(target, { throwIfNoEntry: false });
  if (!targetStat) return null;
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new Error(`Refusing read from symlinked or non-regular file: ${relativeFilePath}`);
  }
  return target;
}

/**
 * Safely resolve and create missing parent directories inside `basePath` without
 * traversing or replacing any symlinked directory or target, synchronizing each
 * ancestor parent directory top-down so newly created or previously uncertain
 * directory chains are durable before leaf file publication (`F01a`).
 *
 * POSIX/macOS boundary: guarantees crash-durable directory entry and regular-file
 * publication across cooperative writers; does not claim kernel-level immunity to
 * concurrent hostile path-component swaps by an independent external process.
 */
export async function ensureSafeVaultPath(
  basePath: string,
  relativeFilePath: string,
  options: EnsureSafeVaultPathOptions = {},
): Promise<string> {
  const { realBase, segments } = validateVaultBaseAndSegments(basePath, relativeFilePath);
  let cursor = realBase;
  for (const dirSegment of segments.slice(0, -1)) {
    const parentDir = cursor;
    cursor = nodePath.join(cursor, dirSegment);
    let existing = lstatSync(cursor, { throwIfNoEntry: false });
    if (!existing) {
      try {
        if (options.createDir) {
          await options.createDir(cursor);
        } else {
          await mkdir(cursor, { mode: 0o700 });
        }
      } catch (error: unknown) {
        if ((error as { code?: string }).code !== 'EEXIST') {
          throw error;
        }
      }
      existing = lstatSync(cursor, { throwIfNoEntry: false });
    }
    if (!existing || existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error(`Refusing persistence through symlinked or non-directory segment: ${dirSegment}`);
    }
    const resolvedCursor = realpathSync(cursor);
    if (resolvedCursor !== realBase && !resolvedCursor.startsWith(`${realBase}${nodePath.sep}`)) {
      throw new Error('Resolved vault path escapes vault base directory.');
    }
    await syncDirectoryHandle(parentDir, options.syncDirectory);
  }
  const resolvedParent = realpathSync(cursor);
  if (resolvedParent !== realBase && !resolvedParent.startsWith(`${realBase}${nodePath.sep}`)) {
    throw new Error('Resolved vault path escapes vault base directory.');
  }
  const target = nodePath.join(resolvedParent, segments[segments.length - 1]!);
  const targetStat = lstatSync(target, { throwIfNoEntry: false });
  if (targetStat?.isSymbolicLink()) {
    throw new Error(`Refusing persistence onto a symlinked target: ${relativeFilePath}`);
  }
  return target;
}

/**
 * Re-establish file and parent-directory durability for an already-published
 * regular file after an earlier uncertain attempt (`A01b`).
 * Returns `true` iff target matches `expectedText` before and after file+dir fsync;
 * returns `false` without mutation when target is absent or holds differing bytes;
 * throws `UncertainDurabilityError` if synchronization or post-sync readback fails.
 */
export async function ensureExistingRegularFileDurable(
  target: string,
  expectedText: string,
  options: AtomicReplaceOptions = {},
): Promise<boolean> {
  const dir = nodePath.dirname(target);
  assertNonSymlinkDirectory(dir);
  const existingTarget = lstatSync(target, { throwIfNoEntry: false });
  if (!existingTarget) return false;
  if (existingTarget.isSymbolicLink() || !existingTarget.isFile()) {
    throw new Error('Refusing durability verification on a symlinked or non-regular target.');
  }
  const matched = await syncRegularFileNoFollow(target, expectedText);
  if (!matched) return false;
  try {
    await syncDirectoryHandle(dir, options.syncDirectory);
    const reader = options.verifyRead ?? readRegularFileNoFollow;
    const persisted = await reader(target);
    if (persisted !== expectedText) {
      throw new Error('Existing file durability verification failed: persisted bytes changed.');
    }
  } catch (error: unknown) {
    if (error instanceof UncertainDurabilityError) throw error;
    throw new UncertainDurabilityError(error);
  }
  return true;
}

/**
 * Atomic create-if-absent file publication (R04 / F01 / A01):
 * write and fsync an exclusively owned sibling temp file, publish with link(2),
 * sync the parent directory, and verify the persisted target bytes.
 * Never unlinks an unowned temp path on O_EXCL EEXIST collision.
 */
export async function createExclusiveFile(
  target: string,
  text: string,
  options: ExclusiveFileOptions = {},
): Promise<void> {
  const dir = nodePath.dirname(target);
  assertNonSymlinkDirectory(dir);
  const existingTarget = lstatSync(target, { throwIfNoEntry: false });
  if (existingTarget) {
    if (existingTarget.isSymbolicLink()) {
      throw new Error('Refusing exclusive publication onto a symlinked target.');
    }
    throw new ExclusiveFileExistsError(options.existsMessage);
  }

  const temp = options.tempPath ?? nodePath.join(
    dir,
    `.los-restore-${process.pid}-${crypto.randomUUID()}.tmp`,
  );
  let ownsTemporaryFile = false;
  try {
    const handle = await open(temp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
    ownsTemporaryFile = true;
    try {
      const tempStat = lstatSync(temp);
      if (tempStat.isSymbolicLink() || !tempStat.isFile()) {
        throw new Error('Temp file is not an exclusive regular file; refusing publication.');
      }
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }

    if (options.beforeCommit && !(await options.beforeCommit())) {
      throw new AbortedBeforeCommitError();
    }

    try {
      await link(temp, target);
    } catch (error: unknown) {
      if ((error as { code?: string }).code === 'EEXIST') {
        throw new ExclusiveFileExistsError(options.existsMessage);
      }
      throw error;
    }

    try {
      await syncDirectoryHandle(dir, options.syncDirectory);
      const reader = options.verifyRead ?? readRegularFileNoFollow;
      const persisted = await reader(target);
      if (persisted !== text) {
        throw new Error('Exclusive publication verification failed: persisted bytes do not match.');
      }
    } catch (error: unknown) {
      if (error instanceof UncertainDurabilityError) throw error;
      throw new UncertainDurabilityError(error);
    }
  } finally {
    await cleanupOwnedTemporaryFile(temp, ownsTemporaryFile);
  }
}

/**
 * Unconditionally replace `target` atomically via O_EXCL sibling temp + fsync +
 * rename(2) + directory fsync + persisted-byte verification (G02).
 */
export async function replaceFileAtomically(
  target: string,
  text: string,
  options: AtomicReplaceOptions = {},
): Promise<void> {
  const dir = nodePath.dirname(target);
  assertNonSymlinkDirectory(dir);
  const existingTarget = lstatSync(target, { throwIfNoEntry: false });
  if (existingTarget && (existingTarget.isSymbolicLink() || !existingTarget.isFile())) {
    throw new Error('Refusing atomic replacement on a symlinked or non-regular target.');
  }

  const temp = options.tempPath ?? nodePath.join(
    dir,
    `.los-atomic-${process.pid}-${crypto.randomUUID()}.tmp`,
  );
  let ownsTemporaryFile = false;
  try {
    const handle = await open(temp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
    ownsTemporaryFile = true;
    try {
      const tempStat = lstatSync(temp);
      if (tempStat.isSymbolicLink() || !tempStat.isFile()) {
        throw new Error('Temp file is not an exclusive regular file; refusing replacement.');
      }
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }

    await rename(temp, target);
    ownsTemporaryFile = false;

    try {
      await syncDirectoryHandle(dir, options.syncDirectory);
      const reader = options.verifyRead ?? readRegularFileNoFollow;
      const persisted = await reader(target);
      if (persisted !== text) {
        throw new Error('Atomic replacement verification failed: persisted bytes do not match.');
      }
    } catch (error: unknown) {
      if (error instanceof UncertainDurabilityError) throw error;
      throw new UncertainDurabilityError(error);
    }
  } finally {
    await cleanupOwnedTemporaryFile(temp, ownsTemporaryFile);
  }
}

/**
 * Conditional atomic journal replacement (Amendment 01):
 * - If `expectedText === null`: exclusive create-if-absent; returns false if target already exists.
 * - If `typeof expectedText === 'string'`: checks current regular-file bytes equal `expectedText`
 *   before atomic rename(2) + directory fsync + persisted-byte verification.
 */
export async function compareAndReplaceFileAtomically(
  target: string,
  expectedText: string | null,
  nextText: string,
  options: AtomicReplaceOptions = {},
): Promise<boolean> {
  const dir = nodePath.dirname(target);
  assertNonSymlinkDirectory(dir);
  if (expectedText === null) {
    try {
      const createOpts: ExclusiveFileOptions = { existsMessage: 'Target already exists.' };
      if (options.tempPath !== undefined) {
        (createOpts as { tempPath?: string }).tempPath = options.tempPath;
      }
      if (options.syncDirectory !== undefined) {
        (createOpts as { syncDirectory?: (dirPath: string) => Promise<void> }).syncDirectory = options.syncDirectory;
      }
      if (options.verifyRead !== undefined) {
        (createOpts as { verifyRead?: (targetPath: string) => Promise<string> }).verifyRead = options.verifyRead;
      }
      if (options.beforeCommit !== undefined) {
        (createOpts as { beforeCommit?: () => Promise<boolean> }).beforeCommit = options.beforeCommit;
      }
      await createExclusiveFile(target, nextText, createOpts);
      return true;
    } catch (error: unknown) {
      if (error instanceof ExclusiveFileExistsError || error instanceof AbortedBeforeCommitError) {
        return false;
      }
      throw error;
    }
  }

  const existingTarget = lstatSync(target, { throwIfNoEntry: false });
  if (!existingTarget) return false;
  if (existingTarget.isSymbolicLink() || !existingTarget.isFile()) {
    throw new Error('Refusing atomic replacement on a symlinked or non-regular target.');
  }
  const current = await readRegularFileNoFollow(target);
  if (current !== expectedText) return false;

  const temp = options.tempPath ?? nodePath.join(
    dir,
    `.los-atomic-${process.pid}-${crypto.randomUUID()}.tmp`,
  );
  let ownsTemporaryFile = false;
  try {
    const handle = await open(temp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
    ownsTemporaryFile = true;
    try {
      const tempStat = lstatSync(temp);
      if (tempStat.isSymbolicLink() || !tempStat.isFile()) {
        throw new Error('Temp file is not an exclusive regular file; refusing replacement.');
      }
      await handle.writeFile(nextText, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }

    const latest = await readRegularFileNoFollow(target);
    if (latest !== expectedText) {
      return false;
    }
    if (options.beforeCommit && !(await options.beforeCommit())) {
      return false;
    }

    await rename(temp, target);
    ownsTemporaryFile = false;

    try {
      await syncDirectoryHandle(dir, options.syncDirectory);
      const reader = options.verifyRead ?? readRegularFileNoFollow;
      const persisted = await reader(target);
      if (persisted !== nextText) {
        throw new Error('Atomic journal verification failed: persisted bytes do not match.');
      }
    } catch (error: unknown) {
      if (error instanceof UncertainDurabilityError) throw error;
      throw new UncertainDurabilityError(error);
    }
    return true;
  } finally {
    await cleanupOwnedTemporaryFile(temp, ownsTemporaryFile);
  }
}
