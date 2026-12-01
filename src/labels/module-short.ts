/** One short-module rule for every surface.
 *
 * Abilities map labels and module surfaces previously applied different
 * bracket-case, bracket-length, and initials rules, so one module could show
 * different short names in the two places. This is the single rule both use:
 * an UPPERCASE trailing bracket first, then an authored code, then any
 * trailing bracket, then initials of uppercase-led words. Callers apply their
 * own fallback when it returns null.
 */
export function unifiedShortModuleLabel(title: string, code: string | null): string | null {
  const upper = /\(([A-Za-z][A-Za-z0-9&]{1,7})\)\s*$/.exec(title)?.[1];
  if (upper && upper === upper.toUpperCase()) return upper;
  if (code) return code;
  const anyBracket = /\(([^)]{2,10})\)\s*$/.exec(title)?.[1];
  if (anyBracket) return anyBracket;
  const initials = title.split(/\s+/).filter((word) => /^[A-ZÄÖÜ]/.test(word)).map((word) => word[0]).join('').slice(0, 4);
  if (initials) return initials;
  return null;
}
