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

export interface ExclusiveFileOptions {
  readonly tempPath?: string;
  readonly existsMessage?: string;
  readonly syncDirectory?: (dirPath: string) => Promise<void>;
}

export interface AtomicReplaceOptions {
  readonly tempPath?: string;
  readonly syncDirectory?: (dirPath: string) => Promise<void>;
}

function assertNonSymlinkDirectory(dirPath: string): void {
  const dirStat = lstatSync(dirPath);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Refusing file publication through non-directory or symlinked parent: ${dirPath}`);
  }
}

async function readRegularFileNoFollow(target: string): Promise<string> {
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

/**
 * Safely resolve and create missing parent directories inside `basePath` without
 * traversing or replacing any symlinked directory or target.
 */
export async function ensureSafeVaultPath(basePath: string, relativeFilePath: string): Promise<string> {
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
  let cursor = realBase;
  for (const dirSegment of segments.slice(0, -1)) {
    cursor = nodePath.join(cursor, dirSegment);
    const existing = lstatSync(cursor, { throwIfNoEntry: false });
    if (!existing) {
      await mkdir(cursor, { mode: 0o700 });
    } else if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error(`Refusing persistence through symlinked or non-directory segment: ${dirSegment}`);
    }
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
    } catch (error: unknown) {
      throw new UncertainDurabilityError(error);
    }

    const persisted = await readRegularFileNoFollow(target);
    if (persisted !== text) {
      throw new Error('Exclusive publication verification failed: persisted bytes do not match.');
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
    } catch (error: unknown) {
      throw new UncertainDurabilityError(error);
    }

    const persisted = await readRegularFileNoFollow(target);
    if (persisted !== text) {
      throw new Error('Atomic replacement verification failed: persisted bytes do not match.');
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
      await createExclusiveFile(target, nextText, createOpts);
      return true;
    } catch (error: unknown) {
      if (error instanceof ExclusiveFileExistsError) {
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

    await rename(temp, target);
    ownsTemporaryFile = false;

    try {
      await syncDirectoryHandle(dir, options.syncDirectory);
    } catch (error: unknown) {
      throw new UncertainDurabilityError(error);
    }

    const persisted = await readRegularFileNoFollow(target);
    if (persisted !== nextText) {
      throw new Error('Atomic journal verification failed: persisted bytes do not match.');
    }
    return true;
  } finally {
    await cleanupOwnedTemporaryFile(temp, ownsTemporaryFile);
  }
}
