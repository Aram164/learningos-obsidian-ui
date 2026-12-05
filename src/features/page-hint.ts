import { button } from '../components';
import type { ProjectionRecord } from '../contracts/manifest';
import {
  isDirectMaterialFileTarget,
  isFileShapedPath,
  pageDestination,
  type PageDestination,
} from '../infrastructure/resource-target';

/**
 * External PDFs and the page they should open at (UI audit MAT-01).
 *
 * A local material opens in the system's default app, which takes a path and
 * nothing else, and may reopen a PDF wherever it was last left. The page a
 * stage names therefore cannot travel with the open; it has to stay on the
 * screen. A toast that vanished was the whole instruction before.
 */
export function externalPdfPage(record: ProjectionRecord | null | undefined): PageDestination | null {
  return record && isDirectMaterialFileTarget(record) ? pageDestination(record) : null;
}

/**
 * The open action, named for where it goes (UI audit MAT-01, STG-02): the
 * default app for a local material, a note or a PDF in the vault, a link in
 * the browser. A record with none of those keeps the caller's fallback.
 */
export function openLabelFor(record: ProjectionRecord | null | undefined, fallback = 'Open'): string {
  if (!record) return fallback;
  if (isDirectMaterialFileTarget(record)) {
    const path = typeof record.material_path === 'string' ? record.material_path : '';
    return /\.pdf$/i.test(path.trim()) ? 'Open PDF in default app' : 'Open in default app';
  }
  // The same order the opener follows: a vault file, then a web link.
  const vaultPath = typeof record.vault_path === 'string' ? record.vault_path.trim() : '';
  if (vaultPath && !vaultPath.toLowerCase().startsWith('material://') && isFileShapedPath(vaultPath)) {
    if (/\.md$/i.test(vaultPath)) return 'Open note';
    if (/\.pdf$/i.test(vaultPath)) return 'Open PDF';
    return fallback;
  }
  if (typeof record.url === 'string' && record.url.trim()) return 'Open link';
  return fallback;
}

/** A persistent "go to page N" line with a copyable page, or nothing. */
export function renderPageHint(
  parent: HTMLElement,
  record: ProjectionRecord | null | undefined,
  copy: (text: string) => void,
): HTMLElement | null {
  const destination = externalPdfPage(record);
  if (!destination) return null;
  const hint = parent.createDiv({ cls: 'los-page-hint', attr: { role: 'note' } });
  hint.createSpan({ cls: 'los-page-hint-text', text: `In your PDF app, go to ${destination.label}.` });
  const control = button(hint, `Copy page ${destination.page}`, () => copy(String(destination.page)), 'tertiary');
  control.setAttr('aria-label', `Copy page number ${destination.page}`);
  return hint;
}
