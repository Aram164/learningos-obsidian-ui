import * as fs from 'node:fs';
import { open } from 'node:fs/promises';

/** Atomic create-if-absent file publication (R04): O_EXCL + fsync, symlink-refusing. */
export async function createExclusiveFile(target: string, text: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(
      target,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      0o600,
    );
  } catch (error: unknown) {
    if ((error as { code?: string }).code === 'EEXIST') {
      throw new Error('Plugin state appeared during restore.');
    }
    throw error;
  }
  try {
    if (fs.lstatSync(target).isSymbolicLink()) {
      throw new Error('Plugin state is a symlink; refusing restore publication.');
    }
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
