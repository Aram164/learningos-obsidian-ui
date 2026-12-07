import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { link, open, unlink } from 'node:fs/promises';

/**
 * Atomic create-if-absent file publication (R04): write and fsync a sibling
 * temp file, then publish with link(2) so an incomplete file never appears
 * at the target. link() fails with EEXIST instead of overwriting.
 */
export async function createExclusiveFile(target: string, text: string): Promise<void> {
  const temp = nodePath.join(
    nodePath.dirname(target),
    `.los-restore-${Date.now()}-${Math.floor(Math.random() * 1e9)}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  } catch (error: unknown) {
    throw error;
  }
  try {
    if (fs.lstatSync(temp).isSymbolicLink()) {
      throw new Error('Plugin state temp file is a symlink; refusing restore publication.');
    }
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await link(temp, target);
  } catch (error: unknown) {
    await unlink(temp).catch(() => undefined);
    if ((error as { code?: string }).code === 'EEXIST') {
      throw new Error('Plugin state appeared during restore.');
    }
    throw error;
  }
  await unlink(temp).catch(() => undefined);
  // fsync the directory so the new directory entry is durable.
  const dirHandle = await open(nodePath.dirname(target), fs.constants.O_RDONLY);
  try { await dirHandle.sync(); } finally { await dirHandle.close(); }
}
