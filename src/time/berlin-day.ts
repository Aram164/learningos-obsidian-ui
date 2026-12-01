/** Shared Berlin-day boundary for temporary sitting state.
 *
 * Temporary sequences expire when the Berlin calendar day changes. Every
 * caller (production and tests) must use this exact Intl call so a
 * midnight-boundary skew between two inline copies can never false-expire a
 * valid sequence or false-accept a stale one.
 */
export function berlinStudyDay(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
