/**
 * A plan in its own words. The one thing changed is how a record is named: the
 * author writes its id, a reader sees its title.
 */
import { projectedExcerpt } from '../../components';
import type { ManifestStore } from '../../manifest-store';
import { stageName } from '../../features/module/labels';
import { asLabel, asText } from '../../projection/readers';

const NAMED = /`([a-z]+(?:-[a-z0-9]+)+|curriculum\/modules\/[\w./-]+)`/g;

export function planWords(store: Pick<ManifestStore, 'get' | 'modules'>, value: unknown, limit = 900): string {
  const raw = asText(value);
  if (!raw) return '';
  return projectedExcerpt(raw.replace(NAMED, (whole, name: string) => {
    const record = name.includes('/') ? store.modules().find((module) => module.path === name) : store.get(name);
    return record ? `“${stageName(asLabel(record))}”` : whole;
  }), limit);
}
