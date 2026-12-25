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
const ALLOWED_PARAM_KEYS = new Set(['action', 'sha256', 'page', 'rect']);
const RECT_NUMBER_RE = /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/;

/** Normalized page rectangle: left, top, right, bottom in [0, 1]. */
export type PageRect = readonly [number, number, number, number];

export function parsePageRect(raw: unknown): PageRect | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',');
  if (parts.length !== 4 || parts.some((part) => !RECT_NUMBER_RE.test(part))) return null;
  const [x0, y0, x1, y1] = parts.map(Number) as [number, number, number, number];
  if (!(x0 < x1 && y0 < y1)) return null;
  return [x0, y0, x1, y1];
}

export interface ParsedMaterialParams {
  readonly sha256: string;
  readonly page: number;
  readonly rect?: PageRect;
}

export type ParseMaterialParamsResult =
  | ParsedMaterialParams
  | { readonly error: string };

// Scoped to one click, never cached across tabs or retained on refusal.
export interface CountedPdf {
  readonly numPages: number;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface MaterialLinkCheckPorts {
  statFile(relpath: string): Promise<boolean> | boolean;
  hashFile(relpath: string): Promise<string | null> | string | null;
  pageCount(relpath: string): Promise<number | CountedPdf | null> | number | null;
  openMaterialPath(path: string, destination: PageDestination | null): Promise<unknown> | unknown;
  fileIdentity?(relpath: string): Promise<string | null> | string | null;
  openVerifiedMaterialPath?(
    path: string,
    destination: PageDestination | null,
    expectedSha256: string,
    expectedIdentity: string | null,
  ): Promise<boolean> | boolean;
  peekVerifiedMaterial?(
    path: string,
    relpath: string,
    destination: PageDestination | null,
    expectedSha256: string,
    expectedIdentity: string | null,
    counted: CountedPdf,
    rect?: PageRect,
  ): Promise<boolean> | boolean;
}

export interface ManifestDigestTarget {
  readonly relpath: string;
  readonly sha256: string;
  readonly current: boolean;
  readonly date?: string | undefined;
  readonly pages?: Readonly<Record<string, number | null>> | undefined;
}

export type ManifestDigestEntry = string | ManifestDigestTarget;
export type ManifestDigestMap = ReadonlyMap<string, readonly ManifestDigestEntry[]>;

export interface MaterialRelocation {
  readonly status: 'found' | 'lost' | 'plain' | 'out-of-bounds' | 'clamped';
  readonly oldPage: number;
  readonly mappedPage?: number;
  readonly page: number;
  readonly verified: boolean;
  readonly date: string;
}

export type MaterialLinkDecision =
  | {
    readonly ok: true;
    readonly relpath: string;
    readonly page: number;
    readonly rect?: PageRect;
    readonly notice?: string;
    readonly relocation?: MaterialRelocation;
  }
  | { readonly ok: false; readonly message: string };

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

function readerDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${Number(match[3])} ${month} ${match[1]}` : iso;
}

function earlierPageMap(value: unknown): Record<string, number | null> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const pages: Record<string, number | null> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null) pages[key] = null;
    else if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) pages[key] = raw;
  }
  return pages;
}

function replacedNotice(kind: 'found' | 'lost' | 'plain', date: string, page: number): string {
  const when = readerDate(date);
  if (kind === 'found') {
    return `This file was replaced on ${when}; the same words now stand on pdf p. ${page}.`;
  }
  if (kind === 'lost') {
    return `This file was replaced on ${when}; the words this rested on were not found in it.`;
  }
  return `This file was replaced on ${when}; the page may have moved.`;
}

function outOfBoundsNotice(
  date: string, oldPage: number, mappedPage: number, total: number,
): string {
  const when = readerDate(date);
  return `This file was replaced on ${when}; the words from pdf p. ${oldPage} were recorded on pdf p. ${mappedPage}, beyond the current file (${total} pages), so this is only a possible location.`;
}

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
  const { action, sha256, page, rect } = params;
  if (action !== MATERIAL_PROTOCOL_ACTION
      || typeof sha256 !== 'string'
      || typeof page !== 'string'
      || !SHA256_RE.test(sha256)
      || !PAGE_RE.test(page)) {
    return { error: MATERIAL_INVALID_LINK };
  }
  const parsedRect = rect === undefined ? undefined : parsePageRect(rect);
  if (rect !== undefined && parsedRect === null) return { error: MATERIAL_INVALID_LINK };
  return {
    sha256,
    page: Number.parseInt(page, 10),
    ...(parsedRect ? { rect: parsedRect } : {}),
  };
}

/** Build a digest -> sorted targets index from parsed materials-manifest YAML.
 *
 * Current file digests and earlier fingerprints both point at the current
 * relpath; an earlier target carries the recorded replacement date and page
 * map so a link can open the new file at the mapped page.
 */
export function buildManifestMap(parsedYaml: unknown): Map<string, ManifestDigestTarget[]> {
  const map = new Map<string, ManifestDigestTarget[]>();
  if (!parsedYaml || typeof parsedYaml !== 'object') return map;
  const files = (parsedYaml as { files?: unknown }).files;
  if (!files || typeof files !== 'object') return map;
  const add = (digest: string, target: ManifestDigestTarget): void => {
    const list = map.get(digest);
    if (list) list.push(target);
    else map.set(digest, [target]);
  };
  for (const [relpath, entry] of Object.entries(files as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawDigest = (entry as { sha256?: unknown }).sha256;
    if (typeof rawDigest !== 'string') continue;
    const bare = rawDigest.replace(/^sha256:/, '');
    if (!SHA256_RE.test(bare)) continue;
    add(bare, { relpath, sha256: bare, current: true });
    const earlier = (entry as { earlier?: unknown }).earlier;
    if (!Array.isArray(earlier)) continue;
    for (const row of earlier) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const oldRaw = (row as { sha256?: unknown }).sha256;
      if (typeof oldRaw !== 'string') continue;
      const oldBare = oldRaw.replace(/^sha256:/, '');
      if (!SHA256_RE.test(oldBare)) continue;
      const date = (row as { date?: unknown }).date;
      add(oldBare, {
        relpath,
        sha256: bare,
        current: false,
        date: typeof date === 'string' ? date : '',
        pages: earlierPageMap((row as { pages?: unknown }).pages),
      });
    }
  }
  for (const entries of map.values()) {
    entries.sort((left, right) => codePointCompare(left.relpath, right.relpath));
  }
  return map;
}

/** Verify bytes against manifest digest and page bounds before opening a cited file. */
export async function decideMaterialLink(
  params: Readonly<Record<string, unknown>>,
  manifestMap: ManifestDigestMap,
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
  const targets: readonly ManifestDigestTarget[] = candidates.map((entry) =>
    typeof entry === 'string'
      ? { relpath: entry, sha256: parsed.sha256, current: true }
      : entry);

  let seenExisting = false;
  let changedExisting = false;
  // Current file fingerprints first.
  for (const target of targets.filter((entry) => entry.current)) {
    if (!(await ports.statFile(target.relpath))) continue;
    seenExisting = true;
    const beforeIdentity = ports.fileIdentity ? await ports.fileIdentity(target.relpath) : null;
    if (ports.fileIdentity && beforeIdentity === null) continue;
    const digest = await ports.hashFile(target.relpath);
    if (digest !== parsed.sha256) {
      changedExisting = true;
      continue;
    }
    if (ports.fileIdentity) {
      const afterHashIdentity = await ports.fileIdentity(target.relpath);
      if (afterHashIdentity === null || afterHashIdentity !== beforeIdentity) {
        continue;
      }
    }
    return await openChecked(
      parsed.sha256, target.relpath, parsed.page, seenExisting, beforeIdentity,
      ports, undefined, parsed.rect,
    );
  }

  // Earlier fingerprints second: the current bytes must match the manifest's
  // current digest, and the old page is looked up in the recorded page map.
  for (const target of targets.filter((entry) => !entry.current)) {
    if (!(await ports.statFile(target.relpath))) continue;
    seenExisting = true;
    const beforeIdentity = ports.fileIdentity ? await ports.fileIdentity(target.relpath) : null;
    if (ports.fileIdentity && beforeIdentity === null) continue;
    const digest = await ports.hashFile(target.relpath);
    if (digest !== target.sha256) {
      changedExisting = true;
      continue;
    }
    if (ports.fileIdentity) {
      const afterHashIdentity = await ports.fileIdentity(target.relpath);
      if (afterHashIdentity === null || afterHashIdentity !== beforeIdentity) {
        continue;
      }
    }
    const pages = target.pages ?? {};
    const hasEntry = Object.prototype.hasOwnProperty.call(pages, String(parsed.page));
    const mapped = hasEntry ? pages[String(parsed.page)] : undefined;
    const mappedPage = typeof mapped === 'number' && Number.isInteger(mapped) && mapped >= 1
      ? mapped : null;
    return await openChecked(
      target.sha256, target.relpath, mappedPage ?? parsed.page, seenExisting, beforeIdentity,
      ports,
      {
        date: target.date ?? '',
        oldPage: parsed.page,
        mappedPage,
        kind: mappedPage !== null ? 'found' : mapped === null ? 'lost' : 'plain',
      },
      // A replacement may move or reflow text even when the page is known.
    );
  }

  const firstRelpath = targets[0]?.relpath ?? '';
  if (!seenExisting) {
    return { ok: false, message: `LearningOS: the cited file is missing: ${firstRelpath}.` };
  }
  if (changedExisting || targets.length > 0) {
    return { ok: false, message: MATERIAL_CHANGED_BYTES };
  }
  return { ok: false, message: MATERIAL_UNKNOWN_DIGEST };
}

interface RelocationRequest {
  readonly date: string;
  readonly oldPage: number;
  readonly mappedPage: number | null;
  readonly kind: 'found' | 'lost' | 'plain';
}

function relocate(
  request: RelocationRequest, requestedPage: number, totalPages: number | null,
): { readonly info: MaterialRelocation; readonly notice: string } {
  const { date, oldPage, mappedPage, kind } = request;
  const beyond = totalPages !== null && requestedPage > totalPages;
  const page = beyond ? Math.max(1, totalPages) : requestedPage;
  const base = {
    oldPage, page, date,
    ...(mappedPage === null ? {} : { mappedPage }),
  };
  if (beyond && kind === 'found') {
    return {
      info: { ...base, status: 'out-of-bounds', verified: false },
      notice: outOfBoundsNotice(date, oldPage, requestedPage, totalPages),
    };
  }
  return {
    info: {
      ...base,
      status: beyond && kind === 'plain' ? 'clamped' : kind,
      verified: kind === 'found',
    },
    notice: replacedNotice(kind, date, page),
  };
}

async function openChecked(
  expectedSha256: string,
  relpath: string,
  requestedPage: number,
  seenExisting: boolean,
  verifiedIdentity: string | null,
  ports: MaterialLinkCheckPorts,
  relocation?: RelocationRequest,
  rect?: PageRect,
): Promise<MaterialLinkDecision> {
  if (!seenExisting) {
    return { ok: false, message: `LearningOS: the cited file is missing: ${relpath}.` };
  }
  const count = await ports.pageCount(relpath);
  const counted = count && typeof count === 'object' ? count : null;
  if (counted && counted.sha256 !== expectedSha256) return { ok: false, message: MATERIAL_CHANGED_BYTES };
  const totalPages = typeof count === 'number' ? count : counted?.numPages ?? null;
  const relocated = relocation ? relocate(relocation, requestedPage, totalPages) : null;
  const page = relocated ? relocated.info.page : requestedPage;
  if (totalPages !== null && page > totalPages) {
    return {
      ok: false,
      message: `LearningOS: page ${requestedPage} is outside this PDF (it has ${totalPages} pages).`,
    };
  }
  if (ports.fileIdentity) {
    const preOpenIdentity = await ports.fileIdentity(relpath);
    if (preOpenIdentity === null) {
      return { ok: false, message: `LearningOS: the cited file is missing: ${relpath}.` };
    }
    if (preOpenIdentity !== verifiedIdentity) {
      return { ok: false, message: MATERIAL_CHANGED_BYTES };
    }
  }
  const destination: PageDestination | null = totalPages === null
    ? null
    : { page, label: `physical page ${page}` };
  if (counted && ports.peekVerifiedMaterial) {
    const opened = await ports.peekVerifiedMaterial(
      `materials/${relpath}`, relpath, destination, expectedSha256, verifiedIdentity, counted, rect,
    );
    if (!opened) return { ok: false, message: MATERIAL_CHANGED_BYTES };
  } else if (ports.openVerifiedMaterialPath) {
    const opened = await ports.openVerifiedMaterialPath(
      `materials/${relpath}`,
      destination,
      expectedSha256,
      verifiedIdentity,
    );
    if (!opened) {
      return { ok: false, message: MATERIAL_CHANGED_BYTES };
    }
  } else {
    await ports.openMaterialPath(`materials/${relpath}`, destination);
  }
  const base = { ok: true as const, relpath, page, ...(rect ? { rect } : {}) };
  return relocated === null
    ? base
    : { ...base, notice: relocated.notice, relocation: relocated.info };
}
