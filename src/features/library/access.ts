import { isFileShapedPath } from '../../infrastructure/resource-target';
import type { LibraryRecordView } from './model';

/**
 * Pure Library access classification derived strictly from Core-projected fields
 * (`material_path`, `material_exists`, `url`, `source_type`) plus optional host
 * directory check. Never guesses links from title text (Phase C, D8).
 */

export type LocalAccessKind = 'pdf' | 'folder' | 'file';
export type YouTubeAccessKind = 'video' | 'playlist' | 'channel';
export type OnlineAccessKind = 'youtube' | 'web-pdf' | 'website';

export type LibraryAccessFilter =
  | 'all'
  | 'youtube'
  | 'local-pdf'
  | 'website'
  | 'local-folder'
  | 'online'
  | 'record-only';

export const LIBRARY_ACCESS_FILTERS: ReadonlyArray<readonly [LibraryAccessFilter, string]> = [
  ['all', 'All'],
  ['youtube', 'YouTube'],
  ['local-pdf', 'Local PDFs'],
  ['website', 'Websites'],
  ['local-folder', 'Local folders'],
  ['online', 'Online'],
  ['record-only', 'Record only'],
];

export interface SourceDestinationAction {
  readonly kind: 'local' | 'online';
  readonly label: string;
  readonly ariaLabel: string;
  readonly target: string;
}

export interface SourceAccess {
  readonly localKind: LocalAccessKind | null;
  readonly localLabel: string | null;
  readonly localMissing: boolean;
  readonly onlineKind: OnlineAccessKind | null;
  readonly youtubeKind: YouTubeAccessKind | null;
  readonly onlineLabel: string | null;
  readonly hasLocal: boolean;
  readonly hasOnline: boolean;
  readonly isMixed: boolean;
  readonly isRecordOnly: boolean;
  /** Human-readable access badges (e.g. `['Local PDF', 'Website']`, `['YouTube playlist']`, `['Record only']`). */
  readonly badges: readonly string[];
  /** Direct open actions backed strictly by real local files/folders or http(s) URLs. */
  readonly actions: readonly SourceDestinationAction[];
  /** Normalized terms searchable via Library text search (e.g. `youtube`, `playlist`, `pdf`). */
  readonly searchTerms: readonly string[];
}

export interface AccessClassifyOptions {
  readonly isDirectory?: (materialPath: string) => boolean;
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

function classifyYouTubeUrl(parsed: URL): YouTubeAccessKind {
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  if (host === 'youtu.be') {
    const seg = path.replace(/^\/+/, '');
    if (!seg) return 'channel';
    return 'video';
  }
  if (/^\/playlist(\/|$)/i.test(path)) return 'playlist';
  if (parsed.searchParams.has('list') && !parsed.searchParams.has('v')) return 'playlist';
  if (/^\/(@|channel\/|c\/|user\/)/i.test(path) || path === '' || path === '/') return 'channel';
  return 'video';
}

export function classifySourceAccess(
  source: Pick<LibraryRecordView, 'title' | 'materialPath' | 'materialExists' | 'url' | 'sourceType'>,
  options: AccessClassifyOptions = {},
): SourceAccess {
  let localKind: LocalAccessKind | null = null;
  let localLabel: string | null = null;
  let localActionLabel: string | null = null;
  const hasRecordedLocal = Boolean(source.materialPath && source.materialPath.trim());
  const localMissing = hasRecordedLocal && !source.materialExists;

  if (source.materialPath && source.materialExists) {
    const path = source.materialPath.trim();
    const isDir = options.isDirectory
      ? options.isDirectory(path)
      : !isFileShapedPath(path);
    if (isDir) {
      localKind = 'folder';
      localLabel = 'Local folder';
      localActionLabel = 'Browse files';
    } else if (/\.pdf$/i.test(path)) {
      localKind = 'pdf';
      localLabel = 'Local PDF';
      localActionLabel = 'Open PDF';
    } else {
      localKind = 'file';
      localLabel = 'Local file';
      localActionLabel = 'Open file';
    }
  }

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
      } else {
        onlineLabel = 'YouTube video';
        onlineActionLabel = 'Watch';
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
  const isRecordOnly = !hasLocal && !hasOnline;

  const badges: string[] = [];
  if (localLabel) badges.push(localLabel);
  if (onlineLabel) badges.push(onlineLabel);
  if (isRecordOnly) badges.push(localMissing ? 'Local copy unavailable' : 'Record only');

  const actions: SourceDestinationAction[] = [];
  if (hasLocal && source.materialPath && localActionLabel) {
    actions.push({
      kind: 'local',
      label: localActionLabel,
      ariaLabel: `${localActionLabel}: ${source.title}`,
      target: source.materialPath,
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
  if (localKind === 'pdf') searchTerms.push('local', 'pdf', 'local pdf');
  else if (localKind === 'folder') searchTerms.push('local', 'folder', 'local folder', 'collection');
  else if (localKind === 'file') searchTerms.push('local', 'file', 'local file');
  if (onlineKind === 'youtube') {
    searchTerms.push('online', 'youtube', 'video');
    if (youtubeKind) searchTerms.push(youtubeKind);
  } else if (onlineKind === 'web-pdf') {
    searchTerms.push('online', 'website', 'web pdf', 'pdf');
  } else if (onlineKind === 'website') {
    searchTerms.push('online', 'website', 'web');
  }
  if (isRecordOnly) searchTerms.push('record only');

  return {
    localKind,
    localLabel,
    localMissing,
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
    case 'record-only':
      return access.isRecordOnly;
  }
}

export function tallyAccessFilters(
  sources: readonly LibraryRecordView[],
  options: AccessClassifyOptions = {},
): ReadonlyMap<LibraryAccessFilter, number> {
  const counts = new Map<LibraryAccessFilter, number>();
  for (const [id] of LIBRARY_ACCESS_FILTERS) counts.set(id, 0);

  for (const source of sources) {
    const access = classifySourceAccess(source, options);
    for (const [id] of LIBRARY_ACCESS_FILTERS) {
      if (matchesAccessFilter(access, id)) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
  }
  return counts;
}
