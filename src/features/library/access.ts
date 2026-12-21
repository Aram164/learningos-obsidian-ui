import { isFileShapedPath } from '../../infrastructure/resource-target';
import type { LibraryRecordView } from './model';

/**
 * Pure Library access classification derived strictly from Core-projected fields
 * (`material_path`, `material_exists`, `url`, `source_type`) plus optional host
 * directory check. Never guesses links from title text (Phase C, D8, L1–L3).
 */

export type LocalAccessKind = 'pdf' | 'folder' | 'file';
export type LocalAvailability = 'available' | 'missing' | 'unknown';
export type YouTubeAccessKind = 'video' | 'playlist' | 'channel' | 'page';
export type OnlineAccessKind = 'youtube' | 'web-pdf' | 'website';

export interface LocalDestination {
  readonly kind: LocalAccessKind;
  readonly path: string;
  readonly availability: LocalAvailability;
}

export type LibraryAccessFilter =
  | 'all'
  | 'youtube'
  | 'local-pdf'
  | 'website'
  | 'local-folder'
  | 'online'
  | 'local-unavailable'
  | 'record-only';

export const LIBRARY_ACCESS_FILTERS: ReadonlyArray<readonly [LibraryAccessFilter, string]> = [
  ['all', 'All'],
  ['youtube', 'YouTube'],
  ['local-pdf', 'Local PDFs'],
  ['website', 'Websites'],
  ['local-folder', 'Local folders'],
  ['online', 'Online'],
  ['local-unavailable', 'Local unavailable'],
  ['record-only', 'Record only'],
];

export interface SourceDestinationAction {
  readonly kind: 'local' | 'online';
  readonly label: string;
  readonly ariaLabel: string;
  readonly target: string;
}

export interface SourceAccess {
  /** Recorded local destination and its availability state, separated from online access (L1). */
  readonly local: LocalDestination | null;
  /** Kind of an *available* local copy, else null. */
  readonly localKind: LocalAccessKind | null;
  readonly localLabel: string | null;
  readonly localMissing: boolean;
  readonly localUnknown: boolean;
  readonly onlineKind: OnlineAccessKind | null;
  readonly youtubeKind: YouTubeAccessKind | null;
  readonly onlineLabel: string | null;
  readonly hasLocal: boolean;
  readonly hasOnline: boolean;
  readonly isMixed: boolean;
  /** True strictly when neither a local path nor a valid http(s) URL is recorded (L1). */
  readonly isRecordOnly: boolean;
  /** Human-readable access badges (always retains local missing/unknown warning even when online exists). */
  readonly badges: readonly string[];
  /** Direct open actions backed strictly by available local copies or valid http(s) URLs. */
  readonly actions: readonly SourceDestinationAction[];
  /** Normalized terms searchable via Library text search (e.g. `youtube`, `playlist`, `pdf`). */
  readonly searchTerms: readonly string[];
}

export interface AccessClassifyOptions {
  readonly isDirectory?: (materialPath: string) => boolean;
}

export interface ClassifiedSource {
  readonly source: LibraryRecordView;
  readonly access: SourceAccess;
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

function parseHttpUrl(raw: string | null | undefined): URL | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Narrow YouTube URL classification (L2): classify as `video` only for
 * recognized playable video URL patterns. Unrecognized paths (search results,
 * feeds, `/watch` without `v`) fall back to neutral `page` (`Open on YouTube`).
 */
function classifyYouTubeUrl(parsed: URL): YouTubeAccessKind {
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  if (host === 'youtu.be') {
    const seg = path.replace(/^\/+/, '').split('/')[0] ?? '';
    if (!seg) return 'channel';
    return 'video';
  }
  const hasVideoId = Boolean(parsed.searchParams.get('v')?.trim());
  const hasListId = Boolean(parsed.searchParams.get('list')?.trim());
  if (/^\/playlist(\/|$)/i.test(path)) return 'playlist';
  if (/^\/watch\/?$/i.test(path)) {
    if (hasVideoId) return 'video';
    if (hasListId) return 'playlist';
    return 'page';
  }
  if (/^\/(shorts|live|embed)\/[^/?#]+/i.test(path)) return 'video';
  if (hasListId && !hasVideoId) return 'playlist';
  if (/^\/(@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)/i.test(path) || path === '' || path === '/') {
    return 'channel';
  }
  return 'page';
}

function resolveLocalAvailability(
  source: Pick<LibraryRecordView, 'materialExists'> & { readonly record?: { readonly material_exists?: unknown } },
): LocalAvailability {
  if (source.record && 'material_exists' in source.record) {
    const raw = source.record.material_exists;
    if (raw === true) return 'available';
    if (raw === false) return 'missing';
    return 'unknown';
  }
  return source.materialExists ? 'available' : 'missing';
}

export function classifySourceAccess(
  source: Pick<LibraryRecordView, 'title' | 'materialPath' | 'materialExists' | 'url' | 'sourceType'>
    & { readonly record?: { readonly material_exists?: unknown } },
  options: AccessClassifyOptions = {},
): SourceAccess {
  const trimmedPath = source.materialPath?.trim() ?? '';
  let local: LocalDestination | null = null;
  let localKind: LocalAccessKind | null = null;
  let localLabel: string | null = null;
  let localActionLabel: string | null = null;

  if (trimmedPath) {
    const availability = resolveLocalAvailability(source);
    const isDir = availability === 'available'
      ? (options.isDirectory ? options.isDirectory(trimmedPath) : !isFileShapedPath(trimmedPath))
      : !isFileShapedPath(trimmedPath);
    const destKind: LocalAccessKind = isDir ? 'folder' : (/\.pdf$/i.test(trimmedPath) ? 'pdf' : 'file');
    local = { kind: destKind, path: trimmedPath, availability };

    if (availability === 'available') {
      localKind = destKind;
      if (destKind === 'folder') {
        localLabel = 'Local folder';
        localActionLabel = 'Browse files';
      } else if (destKind === 'pdf') {
        localLabel = 'Local PDF';
        localActionLabel = 'Open PDF';
      } else {
        localLabel = 'Local file';
        localActionLabel = 'Open file';
      }
    } else if (availability === 'missing') {
      localLabel = 'Local copy missing';
    } else {
      localLabel = 'Local availability unknown';
    }
  }

  const localMissing = local?.availability === 'missing';
  const localUnknown = local?.availability === 'unknown';

  let onlineKind: OnlineAccessKind | null = null;
  let youtubeKind: YouTubeAccessKind | null = null;
  let onlineLabel: string | null = null;
  let onlineActionLabel: string | null = null;
  const parsedUrl = parseHttpUrl(source.url);

  if (parsedUrl) {
    const host = parsedUrl.hostname.toLowerCase();
    if (YOUTUBE_HOSTS.has(host)) {
      onlineKind = 'youtube';
      youtubeKind = classifyYouTubeUrl(parsedUrl);
      if (youtubeKind === 'playlist') {
        onlineLabel = 'YouTube playlist';
        onlineActionLabel = 'Watch playlist';
      } else if (youtubeKind === 'channel') {
        onlineLabel = 'YouTube channel';
        onlineActionLabel = 'Open channel';
      } else if (youtubeKind === 'video') {
        onlineLabel = 'YouTube video';
        onlineActionLabel = 'Watch';
      } else {
        onlineLabel = 'YouTube';
        onlineActionLabel = 'Open on YouTube';
      }
    } else if (/\.pdf$/i.test(parsedUrl.pathname)) {
      onlineKind = 'web-pdf';
      onlineLabel = 'Web PDF';
      onlineActionLabel = 'Open web PDF';
    } else {
      onlineKind = 'website';
      onlineLabel = 'Website';
      onlineActionLabel = 'Visit site';
    }
  }

  const hasLocal = localKind !== null;
  const hasOnline = onlineKind !== null;
  const isMixed = hasLocal && hasOnline;
  // L1: Record only means NO recorded local path AND NO valid URL.
  const isRecordOnly = local === null && !hasOnline;

  const badges: string[] = [];
  if (localLabel) badges.push(localLabel);
  if (onlineLabel) badges.push(onlineLabel);
  if (isRecordOnly) badges.push('Record only');

  const actions: SourceDestinationAction[] = [];
  if (hasLocal && local && localActionLabel) {
    actions.push({
      kind: 'local',
      label: localActionLabel,
      ariaLabel: `${localActionLabel}: ${source.title}`,
      target: local.path,
    });
  }
  if (hasOnline && source.url && onlineActionLabel) {
    actions.push({
      kind: 'online',
      label: onlineActionLabel,
      ariaLabel: `${onlineActionLabel}: ${source.title}`,
      target: source.url,
    });
  }

  const searchTerms: string[] = [];
  if (local?.availability === 'available') {
    if (localKind === 'pdf') searchTerms.push('local', 'pdf', 'local pdf');
    else if (localKind === 'folder') searchTerms.push('local', 'folder', 'local folder', 'collection');
    else if (localKind === 'file') searchTerms.push('local', 'file', 'local file');
  } else if (localMissing) {
    searchTerms.push('local missing', 'local unavailable');
  } else if (localUnknown) {
    searchTerms.push('local unknown', 'local unavailable');
  }
  if (onlineKind === 'youtube') {
    searchTerms.push('online', 'youtube');
    if (youtubeKind === 'video') searchTerms.push('video');
    else if (youtubeKind && youtubeKind !== 'page') searchTerms.push(youtubeKind);
  } else if (onlineKind === 'web-pdf') {
    searchTerms.push('online', 'website', 'web pdf', 'pdf');
  } else if (onlineKind === 'website') {
    searchTerms.push('online', 'website', 'web');
  }
  if (isRecordOnly) searchTerms.push('record only');

  return {
    local,
    localKind,
    localLabel,
    localMissing,
    localUnknown,
    onlineKind,
    youtubeKind,
    onlineLabel,
    hasLocal,
    hasOnline,
    isMixed,
    isRecordOnly,
    badges,
    actions,
    searchTerms,
  };
}

/** Classify each source once per render so filesystem checks are never repeated (L3). */
export function classifySourcesOnce(
  sources: readonly LibraryRecordView[],
  options: AccessClassifyOptions = {},
): readonly ClassifiedSource[] {
  return sources.map((source) => ({ source, access: classifySourceAccess(source, options) }));
}

export function matchesAccessFilter(
  access: SourceAccess,
  filter: LibraryAccessFilter,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'youtube':
      return access.onlineKind === 'youtube';
    case 'local-pdf':
      return access.localKind === 'pdf';
    case 'website':
      return access.onlineKind === 'website' || access.onlineKind === 'web-pdf';
    case 'local-folder':
      return access.localKind === 'folder';
    case 'online':
      return access.hasOnline;
    case 'local-unavailable':
      return access.local !== null && access.local.availability !== 'available';
    case 'record-only':
      return access.isRecordOnly;
  }
}

export function tallyClassifiedAccessFilters(
  classified: readonly ClassifiedSource[],
): ReadonlyMap<LibraryAccessFilter, number> {
  const counts = new Map<LibraryAccessFilter, number>();
  for (const [id] of LIBRARY_ACCESS_FILTERS) counts.set(id, 0);

  for (const { access } of classified) {
    for (const [id] of LIBRARY_ACCESS_FILTERS) {
      if (matchesAccessFilter(access, id)) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
  }
  return counts;
}

export function tallyAccessFilters(
  sources: readonly LibraryRecordView[],
  options: AccessClassifyOptions = {},
): ReadonlyMap<LibraryAccessFilter, number> {
  return tallyClassifiedAccessFilters(classifySourcesOnce(sources, options));
}
