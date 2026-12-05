import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';

/**
 * Which vault this is, as the learner should see it (UI audit SET-01/SET-02).
 *
 * A disposable test vault and the live vault both present themselves as
 * "repository" in Obsidian's own chrome. A label the operator sets wins; with
 * none, a vault inside a temporary folder is a test vault by construction,
 * because nothing durable lives there. Any other vault shows no label, so the
 * live vault gains no clutter.
 */
export interface VaultIdentity {
  readonly label: string | null;
  readonly kind: 'labelled' | 'temporary' | 'ordinary';
  /** The vault folder and its parent, e.g. `los-e10/repository`. */
  readonly shortPath: string;
  readonly path: string;
}

function realOrSame(path: string): string {
  try { return fs.realpathSync(path); } catch (_) { return path; }
}

function temporaryRoots(): string[] {
  const roots = [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
  return [...new Set(roots.flatMap((root) => [root, realOrSame(root)]))];
}

function isInside(root: string, path: string): boolean {
  const relative = nodePath.relative(root, path);
  return relative !== '' && !relative.startsWith('..') && !nodePath.isAbsolute(relative);
}

export function vaultIdentity(basePath: string, setting: unknown): VaultIdentity {
  const path = realOrSame(String(basePath || ''));
  const parts = path.split(/[\\/]/).filter(Boolean);
  const shortPath = parts.slice(-2).join('/');
  const label = typeof setting === 'string' ? setting.trim() : '';
  if (label) return { label, kind: 'labelled', shortPath, path };
  if (path && temporaryRoots().some((root) => isInside(root, path))) {
    return { label: 'Test vault', kind: 'temporary', shortPath, path };
  }
  return { label: null, kind: 'ordinary', shortPath, path };
}
