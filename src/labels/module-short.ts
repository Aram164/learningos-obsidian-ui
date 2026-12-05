/** One short-module rule for every surface.
 *
 * Abilities map labels and module surfaces previously applied different
 * bracket-case, bracket-length, and initials rules, so one module could show
 * different short names in the two places. This is the single rule both use:
 * an UPPERCASE trailing bracket first, then an authored code, then any
 * trailing bracket, then initials of uppercase-led words. Callers apply their
 * own fallback when it returns null.
 *
 * Every candidate must also read as a short label: letters or digits first,
 * at most ten characters, and no bracket. A title with a stray or nested
 * bracket used to surface a clipped "AML(" in the Atlas (UI audit ATL-07);
 * such a candidate is now skipped for the next rule instead of shown.
 */
const SHORT_LABEL = /^[\p{L}\p{N}][\p{L}\p{N}&.+\- ]{0,9}$/u;

function readable(candidate: string | null | undefined): string | null {
  const value = candidate?.trim();
  return value && SHORT_LABEL.test(value) ? value : null;
}

export function unifiedShortModuleLabel(title: string, code: string | null): string | null {
  // Unbalanced brackets mean the trailing group is not a code anyone wrote.
  const balanced = (title.match(/\(/g)?.length ?? 0) === (title.match(/\)/g)?.length ?? 0);
  const bracket = (pattern: RegExp): string | null => (balanced ? readable(pattern.exec(title)?.[1]) : null);
  const upper = bracket(/\(([A-Za-z][A-Za-z0-9&]{1,7})\)\s*$/);
  if (upper && upper === upper.toUpperCase()) return upper;
  const authored = readable(code);
  if (authored) return authored;
  const anyBracket = bracket(/\(([^()]{2,10})\)\s*$/);
  if (anyBracket) return anyBracket;
  const initials = readable(title.split(/\s+/)
    .filter((word) => /^[A-ZÄÖÜ]/.test(word)).map((word) => word[0]).join('').slice(0, 4));
  if (initials) return initials;
  return null;
}
