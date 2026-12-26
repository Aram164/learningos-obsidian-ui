/**
 * Which module the place on screen belongs to, so the sidebar can mark the
 * module as well as the destination. A display fact read from the route and the
 * projection; it changes neither.
 */
import type { ProjectionRecord } from '../contracts/manifest';
import type { ApplicationRouteV1 } from '../contracts/route-v1';
import { asString } from '../projection/readers';

export function moduleOfRoute(
  store: { get(id: string): ProjectionRecord | null },
  route: ApplicationRouteV1 | null | undefined,
): string | null {
  if (route?.name === 'module-detail') return route.moduleId;
  if (route?.name === 'unit') return asString(store.get(route.unitId)?.module_id) ?? null;
  return null;
}
