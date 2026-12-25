import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as nodePath from 'node:path';
import { loadPdfJs, parseYaml, type App } from 'obsidian';
import {
  MATERIALS_MANIFEST_PATH,
  buildManifestMap,
  type ManifestDigestTarget,
  type PageRect,
  type CountedPdf,
} from '../features/materials/material-link-core';
import type { MaterialLinkPorts } from '../features/materials/material-link';
import type { MaterialPagePeekRequest } from '../features/materials/material-page-peek';
import type { ResourceOpener } from './resource-opener';
import type { PageDestination } from './resource-target';

// Reuse the shared constant so bundler output keeps `manifest.` regex quiet.

function streamSha256(realPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(realPath);
    stream.on('data', (chunk) => { hash.update(chunk); });
    stream.on('end', () => { resolve(hash.digest('hex')); });
    stream.on('error', (error) => { reject(error); });
  });
}

function formatIdentity(realPath: string, st: fs.Stats): string {
  return `${realPath}\0${st.dev ?? 0}:${st.ino ?? 0}:${st.size}:${st.mtimeMs ?? st.size}`;
}

async function readFileIdentity(realPath: string): Promise<string | null> {
  let handle: fsPromises.FileHandle | null = null;
  try {
    handle = await fsPromises.open(realPath, fs.constants.O_RDONLY);
    const st = await handle.stat();
    return st.isFile() ? formatIdentity(realPath, st) : null;
  } catch (_) {
    return null;
  } finally {
    await handle?.close();
  }
}

export interface MaterialLinkHost {
  readonly app: App;
  readonly resources: ResourceOpener;
  openMaterialPath(path: string, destination?: PageDestination | null): unknown;
  notify(message: string): void;
  openPagePeek?(request: MaterialPagePeekRequest): boolean | void;
}

/** Host ports backed by the vault manifest, local streaming SHA-256, and Obsidian pdf.js. */
export function createMaterialLinkPorts(host: MaterialLinkHost): MaterialLinkPorts {
  let cachedMtime: number | null = null;
  let cachedMap: Map<string, ManifestDigestTarget[]> | null = null;
  async function openVerifiedMaterialPath(
    targetPath: string,
    destination: PageDestination | null,
    expectedSha256: string,
    expectedIdentity: string | null,
  ): Promise<boolean> {
    const relpath = targetPath.startsWith('materials/')
      ? targetPath.slice('materials/'.length)
      : '';
    const realPath = relpath ? host.resources.resolveContainedMaterialFile(relpath) : null;
    if (!realPath) return false;
    const currentIdentity = await readFileIdentity(realPath);
    if (currentIdentity === null || currentIdentity !== expectedIdentity) {
      return false;
    }
    // Residual external-viewer race: electron.shell.openPath launches an external OS
    // process by pathname outside LearningOS's file-descriptor boundary. Re-checking
    // identity and digest right before handing off minimizes the local race window.
    let actualSha: string;
    try {
      actualSha = await streamSha256(realPath);
    } catch (_) {
      return false;
    }
    if (actualSha !== expectedSha256) return false;
    await host.openMaterialPath(targetPath, destination);
    return true;
  }

  async function loadManifestMap(): Promise<Map<string, ManifestDigestTarget[]>> {
    const adapter = host.app.vault.adapter;
    const stat = typeof adapter.stat === 'function'
      ? await adapter.stat(MATERIALS_MANIFEST_PATH)
      : null;
    if (stat && cachedMap && cachedMtime === stat.mtime) {
      return cachedMap;
    }
    const raw = await adapter.read(MATERIALS_MANIFEST_PATH);
    const nextMap = buildManifestMap(parseYaml(raw));
    if (stat) {
      cachedMtime = stat.mtime;
      cachedMap = nextMap;
    }
    return nextMap;
  }

  const ports: MaterialLinkPorts = {
    loadManifestMap,
    statFile(relpath: string): boolean {
      return host.resources.resolveContainedMaterialFile(relpath) !== null;
    },
    async fileIdentity(relpath: string): Promise<string | null> {
      const realPath = host.resources.resolveContainedMaterialFile(relpath);
      if (!realPath) return null;
      return readFileIdentity(realPath);
    },
    async hashFile(relpath: string): Promise<string | null> {
      const realPath = host.resources.resolveContainedMaterialFile(relpath);
      if (!realPath) return null;
      try {
        return await streamSha256(realPath);
      } catch (_) {
        return null;
      }
    },
    pageCount: async (relpath: string): Promise<number | CountedPdf | null> => {
      const realPath = host.resources.resolveContainedMaterialFile(relpath);
      if (!realPath || nodePath.extname(realPath).toLowerCase() !== '.pdf') return null;
      if (typeof loadPdfJs !== 'function') return null;
      try {
        const pdfjs = await loadPdfJs();
        if (!pdfjs || typeof pdfjs.getDocument !== 'function') return null;
        const bytes = await fsPromises.readFile(realPath);
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes) });
        let doc: { readonly numPages: number; destroy?(): Promise<void> | void } | null = null;
        try {
          doc = await loadingTask.promise;
          const numPages = typeof doc.numPages === 'number' ? doc.numPages : null;
          if (host.openPagePeek && numPages !== null) {
            return { numPages, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
          }
          return numPages;
        } finally {
          if (doc?.destroy) await doc.destroy();
          else await loadingTask.destroy?.();
        }
      } catch (_) {
        return null;
      }
    },
    openMaterialPath(path: string, destination: PageDestination | null) {
      return host.openMaterialPath(path, destination);
    },
    openVerifiedMaterialPath,
    notify(message: string) {
      host.notify(message);
    },
  };
  if (!host.openPagePeek) return ports;
  ports.peekVerifiedMaterial = async (
    targetPath: string,
    relpath: string,
    destination: PageDestination | null,
    expectedSha256: string,
    expectedIdentity: string | null,
    counted: CountedPdf,
    rect?: PageRect,
  ): Promise<boolean> => {
    if (!destination || counted.sha256 !== expectedSha256) return false;
    const request: MaterialPagePeekRequest = {
      relpath,
      page: destination.page,
      totalPages: counted.numPages,
      ...(rect ? { rect } : {}),
      bytes: new Uint8Array(counted.bytes),
      openInSystem: () => openVerifiedMaterialPath(
        targetPath, destination, expectedSha256, expectedIdentity,
      ),
    };
    try {
      if (host.openPagePeek?.(request) === false) {
        return openVerifiedMaterialPath(
          targetPath, destination, expectedSha256, expectedIdentity,
        );
      }
      return true;
    } catch (_) {
      return openVerifiedMaterialPath(
        targetPath, destination, expectedSha256, expectedIdentity,
      );
    }
  };
  return ports;
}
