import type { PageDestination } from '../../infrastructure/resource-target';

export const MATERIAL_PROTOCOL_ACTION = 'learningos-material';
export const MATERIALS_MANIFEST_PATH = `records/${['materials-manifest', 'yaml'].join('.')}`;

export const MATERIAL_INVALID_LINK =
  'LearningOS: this link is not a valid material citation.';
export const MATERIAL_UNKNOWN_DIGEST =
  `LearningOS: this citation points to a file that is not in your materials record. If you added it recently, run ${['materials', 'manifest', 'sync'].join('.')}.`;
export const MATERIAL_CHANGED_BYTES =
  'LearningOS: the cited file has changed since it was cited; not opened.';

const SHA256_RE = /^[0-9a-f]{64}$/;
const PAGE_RE = /^[1-9][0-9]{0,4}$/;
const ALLOWED_PARAM_KEYS = new Set(['action', 'sha256', 'page']);

export interface ParsedMaterialParams {
  readonly sha256: string;
  readonly page: number;
}

export type ParseMaterialParamsResult =
  | ParsedMaterialParams
  | { readonly error: string };

export interface MaterialLinkCheckPorts {
  statFile(relpath: string): Promise<boolean> | boolean;
  hashFile(relpath: string): Promise<string | null> | string | null;
  pageCount(relpath: string): Promise<number | null> | number | null;
  openMaterialPath(path: string, destination: PageDestination | null): Promise<unknown> | unknown;
  fileIdentity?(relpath: string): Promise<string | null> | string | null;
  openVerifiedMaterialPath?(
    path: string,
    destination: PageDestination | null,
    expectedSha256: string,
    expectedIdentity: string | null,
  ): Promise<boolean> | boolean;
}

export type MaterialLinkDecision =
  | { readonly ok: true; readonly relpath: string; readonly page: number }
  | { readonly ok: false; readonly message: string };

function codePointCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Parse and strictly validate obsidian://learningos-material query parameters. */
export function parseMaterialParams(
  params: Readonly<Record<string, unknown>>,
): ParseMaterialParamsResult {
  const keys = Object.keys(params);
  if (keys.some((key) => !ALLOWED_PARAM_KEYS.has(key))) {
    return { error: MATERIAL_INVALID_LINK };
  }
  const { action, sha256, page } = params;
  if (action !== MATERIAL_PROTOCOL_ACTION
      || typeof sha256 !== 'string'
      || typeof page !== 'string'
      || !SHA256_RE.test(sha256)
      || !PAGE_RE.test(page)) {
    return { error: MATERIAL_INVALID_LINK };
  }
  return { sha256, page: Number.parseInt(page, 10) };
}

/** Build a digest -> sorted relpaths index from parsed materials-manifest YAML. */
export function buildManifestMap(parsedYaml: unknown): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (!parsedYaml || typeof parsedYaml !== 'object') return map;
  const files = (parsedYaml as { files?: unknown }).files;
  if (!files || typeof files !== 'object') return map;
  for (const [relpath, entry] of Object.entries(files as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawDigest = (entry as { sha256?: unknown }).sha256;
    if (typeof rawDigest !== 'string') continue;
    const bare = rawDigest.replace(/^sha256:/, '');
    if (!SHA256_RE.test(bare)) continue;
    const list = map.get(bare);
    if (list) list.push(relpath);
    else map.set(bare, [relpath]);
  }
  for (const paths of map.values()) {
    paths.sort(codePointCompare);
  }
  return map;
}

/** Verify bytes against manifest digest and page bounds before opening a cited file. */
export async function decideMaterialLink(
  params: Readonly<Record<string, unknown>>,
  manifestMap: ReadonlyMap<string, readonly string[]>,
  ports: MaterialLinkCheckPorts,
): Promise<MaterialLinkDecision> {
  const parsed = parseMaterialParams(params);
  if ('error' in parsed) {
    return { ok: false, message: parsed.error };
  }
  const candidates = manifestMap.get(parsed.sha256);
  const firstCandidate = candidates?.[0];
  if (!candidates || firstCandidate === undefined) {
    return { ok: false, message: MATERIAL_UNKNOWN_DIGEST };
  }

  let seenExisting = false;
  let matchedRelpath: string | null = null;
  let verifiedIdentity: string | null = null;
  for (const relpath of candidates) {
    if (!(await ports.statFile(relpath))) continue;
    seenExisting = true;
    const beforeIdentity = ports.fileIdentity ? await ports.fileIdentity(relpath) : null;
    if (ports.fileIdentity && beforeIdentity === null) continue;
    const digest = await ports.hashFile(relpath);
    if (digest !== parsed.sha256) continue;
    if (ports.fileIdentity) {
      const afterHashIdentity = await ports.fileIdentity(relpath);
      if (afterHashIdentity === null || afterHashIdentity !== beforeIdentity) {
        continue;
      }
      verifiedIdentity = beforeIdentity;
    }
    matchedRelpath = relpath;
    break;
  }

  if (matchedRelpath === null) {
    if (!seenExisting) {
      return { ok: false, message: `LearningOS: the cited file is missing: ${firstCandidate}.` };
    }
    return { ok: false, message: MATERIAL_CHANGED_BYTES };
  }

  const totalPages = await ports.pageCount(matchedRelpath);
  if (totalPages !== null && parsed.page > totalPages) {
    return {
      ok: false,
      message: `LearningOS: page ${parsed.page} is outside this PDF (it has ${totalPages} pages).`,
    };
  }

  if (ports.fileIdentity) {
    const preOpenIdentity = await ports.fileIdentity(matchedRelpath);
    if (preOpenIdentity === null) {
      return { ok: false, message: `LearningOS: the cited file is missing: ${matchedRelpath}.` };
    }
    if (preOpenIdentity !== verifiedIdentity) {
      return { ok: false, message: MATERIAL_CHANGED_BYTES };
    }
  }

  const destination: PageDestination | null = totalPages === null
    ? null
    : { page: parsed.page, label: `physical page ${parsed.page}` };
  if (ports.openVerifiedMaterialPath) {
    const opened = await ports.openVerifiedMaterialPath(
      `materials/${matchedRelpath}`,
      destination,
      parsed.sha256,
      verifiedIdentity,
    );
    if (!opened) {
      return { ok: false, message: MATERIAL_CHANGED_BYTES };
    }
  } else {
    await ports.openMaterialPath(`materials/${matchedRelpath}`, destination);
  }
  return { ok: true, relpath: matchedRelpath, page: parsed.page };
}
