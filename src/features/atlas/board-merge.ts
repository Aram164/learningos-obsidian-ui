/**
 * Pure merge and sidecar reconciliation for editable Atlas boards (P3, ADR-024, ADR-025).
 * No host APIs here: the controller feeds bytes/digests in and writes the result out,
 * so every merge rule, z-order rule, and recovery refusal is testable without Obsidian.
 */

import { strictParseJson } from '../../projection/strict-json';

export type CanvasObject = Record<string, unknown> & { id?: unknown };
export interface CanvasData {
  nodes?: CanvasObject[];
  edges?: CanvasObject[];
  [key: string]: unknown;
}

export interface NodeGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PendingObjectEvidence {
  id: string;
  kind: 'node' | 'edge';
  beforeSha256: string | null;
  afterSha256: string | null;
}

export interface PendingBoardRefresh {
  before_working_sha256: string;
  after_working_sha256: string;
  target_template_sha256: string;
  after_managed_ids: string[];
  after_template_geometry?: Record<string, NodeGeometry>;
  after_geometry_uncertain_ids?: string[];
  object_evidence?: PendingObjectEvidence[];
}

export interface BoardSidecar {
  schema_version: 1;
  template_sha256: string;
  managed_ids: string[];
  template_geometry?: Record<string, NodeGeometry>;
  geometry_uncertain_ids?: string[];
  pending_refresh?: PendingBoardRefresh;
}

export interface NodeIdentityMigration {
  readonly fromId: string;
  readonly toId: string;
  readonly geometryOutcome: 'preserved' | 'reflowed';
}

export interface BoardLayoutConflict {
  readonly generatedId: string;
  readonly protectedId: string;
}

export interface AuthoredEdgeRepoint {
  readonly edgeId: string;
  readonly fromBefore: string;
  readonly fromAfter: string;
  readonly toBefore: string;
  readonly toAfter: string;
}

export interface MergeMigrations {
  readonly nodes: readonly NodeIdentityMigration[];
  readonly repointedEdges: readonly AuthoredEdgeRepoint[];
}

export type MergeResult =
  | {
      ok: true;
      canvas: CanvasData;
      managedIds: string[];
      uncertainGeometryIds: string[];
      migrations: MergeMigrations;
      layoutConflicts: readonly BoardLayoutConflict[];
    }
  | { ok: false; reason: string };

export type ReconciledSidecarResult =
  | {
      ok: true;
      state: 'clean' | 'rolled-back-before' | 'promoted-after';
      settledSidecar: BoardSidecar;
    }
  | {
      ok: false;
      reason: string;
      reasonCode: 'diverged-pending-refresh';
      reconcilable: true;
    };

const RESERVED_PREFIXES = [
  'los-concept-', 'los-rel-', 'los-evidence-', 'los-scope-', 'los-group-', 'los-external-',
];
const HEX64_RE = /^[a-f0-9]{64}$/;
/** Core's GROUP_PAD (atlas_boards.py): the margin a grown group keeps around a member. */
const MEMBER_PAD = 40;

export function isReservedBoardId(id: string): boolean {
  return RESERVED_PREFIXES.some((prefix) => id.startsWith(prefix));
}

function isReserved(id: string): boolean {
  return isReservedBoardId(id);
}

function isReservedNodeId(id: string): boolean {
  return isReserved(id) && !id.startsWith('los-rel-');
}

function isManagedGroupId(id: string): boolean {
  return id.startsWith('los-group-') && id !== 'los-group-empty';
}

function transitionCounterpartId(id: string): string | null {
  if (id.startsWith('los-external-overflow--')) return null;
  if (id.startsWith('los-external-')) {
    return `los-concept-${id.slice('los-external-'.length)}`;
  }
  if (id.startsWith('los-concept-') && !id.startsWith('los-concept-knowledge-')) {
    return `los-external-${id.slice('los-concept-'.length)}`;
  }
  return null;
}

function validGeometry(node: Record<string, unknown>): boolean {
  return ['x', 'y', 'width', 'height'].every((key) => {
    const value = node[key];
    return typeof value === 'number' && Number.isFinite(value);
  }) && (node.width as number) > 0 && (node.height as number) > 0;
}

function toGeometry(node: CanvasObject): NodeGeometry {
  return {
    x: node.x as number,
    y: node.y as number,
    width: node.width as number,
    height: node.height as number,
  };
}

function sameGeometry(a: NodeGeometry, b: NodeGeometry): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function boxContains(outer: NodeGeometry, inner: NodeGeometry): boolean {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && (inner.x + inner.width) <= (outer.x + outer.width)
    && (inner.y + inner.height) <= (outer.y + outer.height);
}

function boxOverlaps(a: NodeGeometry, b: NodeGeometry): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width
    && a.y < b.y + b.height && b.y < a.y + a.height;
}

function findContainingGroup(
  card: NodeGeometry,
  groups: ReadonlyMap<string, NodeGeometry>,
): string | null {
  for (const [gid, gbox] of groups) {
    if (boxContains(gbox, card)) return gid;
  }
  return null;
}

/**
 * Newly introduced overlaps between generated/refreshed cards and preserved
 * content. Candidates are template cards that are new or whose merged
 * geometry differs from their working geometry; protected objects are
 * user-authored non-group nodes and independently customised cards. Managed
 * groups and intentional containment are not collisions, and an overlap that
 * already existed between the same pair in the working board is not new.
 * Nothing is moved: the caller discloses the conflicts for a user decision.
 */
export function detectLayoutConflicts(
  working: CanvasData,
  mergedCanvas: CanvasData,
  previousManagedIds: readonly string[],
  customizedIds: ReadonlySet<string> = new Set(),
  migratedFrom: ReadonlyMap<string, string> = new Map(),
): BoardLayoutConflict[] {
  const previous = new Set(previousManagedIds);
  const workingById = new Map((working.nodes ?? []).map((n) => [String(n.id), n]));
  const protectedIds = new Set<string>();
  for (const node of working.nodes ?? []) {
    const id = String(node.id);
    // Customized ids are recorded in merged (post-migration) identity space;
    // translate back to the working id that carries the protected geometry.
    const mergedId = migratedFrom.get(id) ?? id;
    if (node.type !== 'group' && (!previous.has(id) || customizedIds.has(id) || customizedIds.has(mergedId))) {
      protectedIds.add(id);
    }
  }
  const mergedById = new Map((mergedCanvas.nodes ?? []).map((n) => [String(n.id), n]));
  const protectedMergedIds = new Set([...protectedIds].map((id) => migratedFrom.get(id) ?? id));
  const conflicts: BoardLayoutConflict[] = [];
  for (const node of mergedCanvas.nodes ?? []) {
    const id = String(node.id);
    if (node.type === 'group' || protectedIds.has(id) || protectedMergedIds.has(id)) continue;
    const before = workingById.get(id);
    if (before && sameGeometry(toGeometry(node), toGeometry(before))) continue;
    for (const protectedId of protectedIds) {
      const mergedProtected = mergedById.get(migratedFrom.get(protectedId) ?? protectedId);
      if (!mergedProtected || !boxOverlaps(toGeometry(node), toGeometry(mergedProtected))) continue;
      const workingProtected = workingById.get(protectedId);
      if (before && workingProtected
          && boxOverlaps(toGeometry(before), toGeometry(workingProtected))) continue;
      conflicts.push({ generatedId: id, protectedId });
    }
  }
  conflicts.sort((a, b) => (a.generatedId < b.generatedId ? -1 : a.generatedId > b.generatedId ? 1
    : a.protectedId < b.protectedId ? -1 : a.protectedId > b.protectedId ? 1 : 0));
  return conflicts;
}

export function extractTemplateGeometry(template: CanvasData): Record<string, NodeGeometry> {
  const entries: Array<[string, NodeGeometry]> = [];
  for (const node of template.nodes ?? []) {
    if (typeof node.id === 'string' && isReservedNodeId(node.id) && validGeometry(node)) {
      entries.push([node.id, toGeometry(node)]);
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

function idsOf(items: CanvasObject[] | undefined): string[] | null {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of items ?? []) {
    if (typeof item.id !== 'string' || !item.id) return null;
    if (seen.has(item.id)) return null;
    seen.add(item.id);
    ids.push(item.id);
  }
  return ids;
}

export function validateCanvasObjectIdentities(
  board: CanvasData,
): { ok: true; nodeIds: string[]; edgeIds: string[] } | { ok: false; reason: string } {
  const nodeIds = idsOf(board.nodes ?? []);
  const edgeIds = idsOf(board.edges ?? []);
  if (!nodeIds || !edgeIds) {
    return { ok: false, reason: 'Board contains duplicate or missing object ids.' };
  }
  if (new Set([...nodeIds, ...edgeIds]).size !== nodeIds.length + edgeIds.length) {
    return { ok: false, reason: 'Board node and edge ids overlap.' };
  }
  return { ok: true, nodeIds, edgeIds };
}

/**
 * Merge `nextTemplate` into the working board.
 *
 * - When `previousTemplateGeometry` is supplied (from the board sidecar), user
 *   displacement is measured strictly against the previous template (`P_working - P_prev`):
 *   untouched managed groups reflow/resize to `nextTemplate`; user-moved managed
 *   groups keep their working anchor while expanding for newly added members;
 *   untouched or group-carried cards follow domain moves and group reflows cleanly;
 *   independently customized cards preserve their exact working geometry.
 * - When `previousTemplateGeometry` is absent (pre-existing legacy sidecars),
 *   a conservative non-guessing policy applies: surviving cards keep working
 *   geometry verbatim, and surviving managed groups keep `(x, y)` while growing
 *   `(width, height)` to `max(working, nextTemplate)`.
 * - Z-order: managed `los-group-*` containers stay beneath managed cards while
 *   preserving the relative z-order of user-authored groups and cards.
 */
export function mergeBoards(
  previousManagedIds: readonly string[],
  working: CanvasData,
  nextTemplate: CanvasData,
  previousTemplateGeometry?: Readonly<Record<string, NodeGeometry>>,
  uncertainGeometryIds: readonly string[] = [],
): MergeResult {
  const workingNodes = working.nodes ?? [];
  const workingEdges = working.edges ?? [];
  const templateNodes = nextTemplate.nodes ?? [];
  const templateEdges = nextTemplate.edges ?? [];
  const workingNodeIds = idsOf(workingNodes);
  const templateNodeIds = idsOf(templateNodes);
  const workingEdgeIds = idsOf(workingEdges);
  const templateEdgeIds = idsOf(templateEdges);
  if (!workingNodeIds || !templateNodeIds || !workingEdgeIds || !templateEdgeIds) {
    return { ok: false, reason: 'Board contains duplicate or missing object ids.' };
  }
  const previous = new Set(previousManagedIds);
  const templateSet = new Set(templateNodeIds);
  if (new Set([...templateNodeIds, ...templateEdgeIds]).size !== templateNodeIds.length + templateEdgeIds.length
      || new Set([...workingNodeIds, ...workingEdgeIds]).size !== workingNodeIds.length + workingEdgeIds.length) {
    return { ok: false, reason: 'Board node and edge ids overlap.' };
  }
  if (templateEdges.some((edge) => typeof edge.fromNode !== 'string'
      || typeof edge.toNode !== 'string' || !templateSet.has(edge.fromNode) || !templateSet.has(edge.toNode))) {
    return { ok: false, reason: 'Board template contains an edge with a missing endpoint.' };
  }
  for (const id of [...workingNodeIds, ...workingEdgeIds]) {
    if (isReserved(id) && !previous.has(id)) {
      return {
        ok: false,
        reason: `Board contains an unowned reserved object: ${id}. Unowned reserved objects remain untouched; remove or replace it with an ordinary non-reserved Canvas card before a managed refresh.`,
      };
    }
  }
  for (const node of [...workingNodes, ...templateNodes]) {
    if (!validGeometry(node)) {
      return { ok: false, reason: `Board object ${String(node.id)} has invalid geometry.` };
    }
  }

  const workingById = new Map(workingNodes.map((node) => [node.id as string, node]));
  const templateById = new Map(templateNodes.map((node) => [node.id as string, node]));
  const merged = new Map<string, CanvasObject>();
  const migratedFrom = new Map<string, string>();
  const nodeMigrations: NodeIdentityMigration[] = [];

  const nextGroups = new Map<string, NodeGeometry>();
  for (const id of templateNodeIds) {
    const tNode = templateById.get(id)!;
    if (tNode.type === 'group' && isManagedGroupId(id)) {
      nextGroups.set(id, toGeometry(tNode));
    }
  }

  const prevGroups = new Map<string, NodeGeometry>();
  if (previousTemplateGeometry) {
    for (const [gid, geom] of Object.entries(previousTemplateGeometry)) {
      if (isManagedGroupId(gid)) {
        prevGroups.set(gid, geom);
      }
    }
  }

  const uncertain = new Set(uncertainGeometryIds);
  const nextUncertainGeometryIds = new Set<string>();

  // First pass: resolve managed group boxes and anchors so member cards know their target group anchor.
  const groupAnchors = new Map<string, { x: number; y: number }>();
  for (const [gid, nextBox] of nextGroups) {
    const tGroup = templateById.get(gid)!;
    const wGroup = workingById.get(gid);
    const prevBox = uncertain.has(gid) ? undefined : previousTemplateGeometry?.[gid];
    const node: CanvasObject = { ...tGroup };
    if (!wGroup) {
      groupAnchors.set(gid, { x: nextBox.x, y: nextBox.y });
    } else if (!prevBox) {
      // Conservative policy when historical template geometry is unavailable or uncertain:
      // keep working anchor, propagate uncertain status, and never shrink user-enlarged or grown template bounds.
      nextUncertainGeometryIds.add(gid);
      const wBox = toGeometry(wGroup);
      node.x = wBox.x;
      node.y = wBox.y;
      node.width = Math.max(wBox.width, nextBox.width);
      node.height = Math.max(wBox.height, nextBox.height);
      groupAnchors.set(gid, { x: wBox.x, y: wBox.y });
    } else {
      const wBox = toGeometry(wGroup);
      const userMoved = wBox.x !== prevBox.x || wBox.y !== prevBox.y;
      const userResized = wBox.width !== prevBox.width || wBox.height !== prevBox.height;
      const anchorX = userMoved ? wBox.x : nextBox.x;
      const anchorY = userMoved ? wBox.y : nextBox.y;
      node.x = anchorX;
      node.y = anchorY;
      node.width = userResized ? Math.max(wBox.width, nextBox.width) : nextBox.width;
      node.height = userResized ? Math.max(wBox.height, nextBox.height) : nextBox.height;
      groupAnchors.set(gid, { x: anchorX, y: anchorY });
    }
    merged.set(gid, node);
  }

  // Second pass: resolve all non-group managed template nodes.
  const customizedMembers = new Map<string, string>();
  const customizedGeometryIds = new Set<string>();
  for (const id of templateNodeIds) {
    if (merged.has(id)) continue;
    const template = templateById.get(id)!;
    const nextBox = toGeometry(template);
    const nextGroupId = findContainingGroup(nextBox, nextGroups);

    let sourceId = id;
    let current = workingById.get(id);
    let migration: { fromId: string; toId: string; geometryOutcome: 'preserved' | 'reflowed' } | null = null;
    if (!current) {
      const altId = transitionCounterpartId(id);
      if (altId && previous.has(altId) && !templateById.has(altId) && workingById.has(altId)) {
        sourceId = altId;
        current = workingById.get(altId);
        migratedFrom.set(altId, id);
        migration = { fromId: altId, toId: id, geometryOutcome: 'reflowed' };
        nodeMigrations.push(migration);
      }
    }

    const node: CanvasObject = { ...template };
    const placeInNextGroup = (): void => {
      if (nextGroupId) {
        const nextG = nextGroups.get(nextGroupId)!;
        const anchor = groupAnchors.get(nextGroupId)!;
        node.x = anchor.x + (nextBox.x - nextG.x);
        node.y = anchor.y + (nextBox.y - nextG.y);
      } else {
        node.x = nextBox.x;
        node.y = nextBox.y;
      }
      node.width = nextBox.width;
      node.height = nextBox.height;
    };

    if (!current) {
      // A card that did not exist before has no historical geometry to
      // protect: place it relative to its group's reconciled anchor so a
      // user-moved legacy group carries its new members with it.
      placeInNextGroup();
    } else {
      const curBox = toGeometry(current);
      const isUncertain = uncertain.has(id) || uncertain.has(sourceId);
      const prevBox = isUncertain ? undefined : previousTemplateGeometry?.[sourceId];
      if (!prevBox) {
        // Conservative policy when historical template geometry is unavailable or uncertain:
        // preserve working geometry verbatim and keep geometry protection on subsequent refreshes.
        nextUncertainGeometryIds.add(id);
        node.x = curBox.x;
        node.y = curBox.y;
        node.width = curBox.width;
        node.height = curBox.height;
        customizedGeometryIds.add(id);
        if (nextGroupId) customizedMembers.set(id, nextGroupId);
      } else {
        const prevGroupId = findContainingGroup(prevBox, prevGroups);
        const cardUntouched = sameGeometry(curBox, prevBox);
        let movedOnlyWithPrevGroup = false;
        if (!cardUntouched && prevGroupId && prevGroups.has(prevGroupId) && workingById.has(prevGroupId)) {
          const prevG = prevGroups.get(prevGroupId)!;
          const workG = toGeometry(workingById.get(prevGroupId)!);
          movedOnlyWithPrevGroup = curBox.width === prevBox.width
            && curBox.height === prevBox.height
            && (curBox.x - prevBox.x) === (workG.x - prevG.x)
            && (curBox.y - prevBox.y) === (workG.y - prevG.y);
        }
        if (cardUntouched || movedOnlyWithPrevGroup) {
          placeInNextGroup();
        } else {
          // User customized this card independently -> preserve exact working geometry.
          node.x = curBox.x;
          node.y = curBox.y;
          node.width = curBox.width;
          node.height = curBox.height;
          customizedGeometryIds.add(id);
          if (nextGroupId) customizedMembers.set(id, nextGroupId);
        }
      }
      if (template.type === 'file' && typeof current.file === 'string') {
        const scopeMatch = /^los-scope-([a-z]+)--(.+)$/.exec(id);
        const editableTarget = scopeMatch
          ? `boards/atlas/${scopeMatch[1]}/${scopeMatch[2]}.canvas` : null;
        if (current.file === template.file || current.file === editableTarget) {
          node.file = current.file;
          if (typeof current.portal === 'boolean') node.portal = current.portal;
        }
      }
    }
    if (migration && current) {
      migration.geometryOutcome = sameGeometry(toGeometry(node), toGeometry(current))
        ? 'preserved' : 'reflowed';
    }
    merged.set(id, node);
  }

  // Third pass: a managed group grows to enclose an independently positioned
  // member card that still overlaps it, so Canvas does not clip a member at
  // the group's right or bottom edge. It grows right and down only: moving the
  // anchor would read as a user move on the next refresh and shift every
  // untouched member. A member dragged wholly outside its group stays outside.
  for (const [cardId, gid] of customizedMembers) {
    const group = merged.get(gid);
    const card = merged.get(cardId);
    if (!group || !card) continue;
    const g = toGeometry(group);
    const c = toGeometry(card);
    if (!boxOverlaps(g, c) || boxContains(g, c)) continue;
    const right = Math.max(g.x + g.width, c.x + c.width + MEMBER_PAD);
    const bottom = Math.max(g.y + g.height, c.y + c.height + MEMBER_PAD);
    merged.set(gid, { ...group, width: right - g.x, height: bottom - g.y });
  }

  // Authored edges decide whether a retired managed node must survive.
  const templateEdgeSet = new Set(templateEdgeIds);
  const authoredEdges = workingEdges.filter(
    (edge) => !previous.has(edge.id as string) && !templateEdgeSet.has(edge.id as string));
  const repointedEdgeRecords: AuthoredEdgeRepoint[] = [];
  const rePointedEdges = authoredEdges.map((edge) => {
    const fromBefore = String(edge.fromNode);
    const toBefore = String(edge.toNode);
    const fromAfter = migratedFrom.get(fromBefore) ?? fromBefore;
    const toAfter = migratedFrom.get(toBefore) ?? toBefore;
    if (fromAfter === fromBefore && toAfter === toBefore) {
      return edge;
    }
    repointedEdgeRecords.push({
      edgeId: String(edge.id),
      fromBefore,
      fromAfter,
      toBefore,
      toAfter,
    });
    return { ...edge, fromNode: fromAfter, toNode: toAfter };
  });
  const referenced = new Set<string>();
  for (const edge of rePointedEdges) {
    referenced.add(String(edge.fromNode));
    referenced.add(String(edge.toNode));
  }
  for (const node of workingNodes) {
    const id = node.id as string;
    if (merged.has(id) || migratedFrom.has(id)) continue;
    const authored = !previous.has(id);
    const retired = previous.has(id) && referenced.has(id);
    if (authored) {
      merged.set(id, { ...node });
    } else if (retired) {
      merged.set(id, { ...node, losRetired: true });
      if (uncertain.has(id) || !previousTemplateGeometry?.[id]) {
        nextUncertainGeometryIds.add(id);
      }
    }
  }

  const edges: CanvasObject[] = [];
  for (const edge of templateEdges) edges.push({ ...edge });
  for (const edge of rePointedEdges) {
    if (!merged.has(String(edge.fromNode)) || !merged.has(String(edge.toNode))) {
      return { ok: false, reason: `Authored edge ${String(edge.id)} references a missing board object.` };
    }
    edges.push({ ...edge });
  }

  // Z-order:
  // 1) Any leading user-authored backdrop groups placed before the first managed object in workingNodes.
  // 2) Managed group containers (surviving/retired in working order, then newly introduced template groups)
  //    so generated groups always sit beneath managed cards.
  // 3) Remaining working objects (authored groups above managed groups, surviving/migrated cards, authored cards)
  //    in exact working order.
  // 4) Newly introduced non-group template nodes in template order.
  const isManagedGroupObject = (id: string, obj: CanvasObject): boolean =>
    obj.type === 'group' && isManagedGroupId(id) && (templateSet.has(id) || obj.losRetired === true);

  const placed = new Set<string>();
  const nodes: CanvasObject[] = [];

  for (const wNode of workingNodes) {
    const rawId = wNode.id as string;
    const targetId = migratedFrom.get(rawId) ?? rawId;
    if (previous.has(rawId) || templateSet.has(targetId)) break;
    if (wNode.type === 'group' && merged.has(targetId) && !placed.has(targetId)) {
      nodes.push(merged.get(targetId)!);
      placed.add(targetId);
    } else {
      break;
    }
  }

  for (const wNode of workingNodes) {
    const rawId = wNode.id as string;
    const targetId = migratedFrom.get(rawId) ?? rawId;
    const obj = merged.get(targetId);
    if (obj && !placed.has(targetId) && isManagedGroupObject(targetId, obj)) {
      nodes.push(obj);
      placed.add(targetId);
    }
  }
  for (const id of templateNodeIds) {
    const obj = merged.get(id)!;
    if (!placed.has(id) && isManagedGroupObject(id, obj)) {
      nodes.push(obj);
      placed.add(id);
    }
  }

  for (const wNode of workingNodes) {
    const targetId = migratedFrom.get(wNode.id as string) ?? (wNode.id as string);
    if (merged.has(targetId) && !placed.has(targetId)) {
      nodes.push(merged.get(targetId)!);
      placed.add(targetId);
    }
  }
  for (const id of templateNodeIds) {
    if (!placed.has(id)) {
      nodes.push(merged.get(id)!);
      placed.add(id);
    }
  }

  const canvas: CanvasData = {
    ...working,
    ...Object.fromEntries(Object.entries(nextTemplate).filter(([key]) => key !== 'nodes' && key !== 'edges'
      && !(key in working))),
    nodes,
    edges,
  };
  const retiredIds = nodes
    .filter((node) => node.losRetired === true)
    .map((node) => node.id as string);
  return {
    ok: true,
    canvas,
    managedIds: [...templateNodeIds, ...templateEdgeIds, ...retiredIds],
    uncertainGeometryIds: [...nextUncertainGeometryIds].sort(),
    migrations: {
      nodes: nodeMigrations,
      repointedEdges: repointedEdgeRecords,
    },
    layoutConflicts: detectLayoutConflicts(
      working, canvas, previousManagedIds, customizedGeometryIds, migratedFrom),
  };
}

export function parseBoard(text: string): CanvasData | null {
  try {
    const value = strictParseJson(text, {
      forbiddenNormalizedKeys: null,
      validateEnvelopeJson: false,
    }) as CanvasData;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const objects = (items: unknown): boolean => Array.isArray(items)
      && items.every((item) => item && typeof item === 'object' && !Array.isArray(item));
    if (!objects(value.nodes) || !objects(value.edges)) return null;
    return value;
  } catch {
    return null;
  }
}

export function serializeBoard(canvas: CanvasData): string {
  return JSON.stringify(canvas) + '\n';
}

export function sidecarFor(
  templateSha256: string,
  managedIds: readonly string[],
  templateGeometry?: Readonly<Record<string, NodeGeometry>>,
  pendingRefresh?: PendingBoardRefresh,
  geometryUncertainIds?: readonly string[],
): BoardSidecar {
  const uncertain = geometryUncertainIds
    ? [...new Set(geometryUncertainIds)].sort()
    : undefined;
  const uncertainSet = new Set(uncertain ?? []);
  const filteredGeometry = templateGeometry
    ? Object.fromEntries(
        Object.entries(templateGeometry).filter(([id]) => !uncertainSet.has(id)),
      )
    : undefined;
  const record: BoardSidecar = {
    schema_version: 1,
    template_sha256: templateSha256,
    managed_ids: [...managedIds],
  };
  if (filteredGeometry !== undefined) {
    record.template_geometry = filteredGeometry;
  }
  if (uncertain && uncertain.length > 0) {
    record.geometry_uncertain_ids = uncertain;
  }
  if (pendingRefresh !== undefined) {
    record.pending_refresh = pendingRefresh;
  }
  return record;
}

const SIDECAR_KEYS = new Set([
  'schema_version',
  'template_sha256',
  'managed_ids',
  'template_geometry',
  'geometry_uncertain_ids',
  'pending_refresh',
]);

const PENDING_REFRESH_KEYS = new Set([
  'before_working_sha256',
  'after_working_sha256',
  'target_template_sha256',
  'after_managed_ids',
  'after_template_geometry',
  'after_geometry_uncertain_ids',
  'object_evidence',
]);

const OBJECT_EVIDENCE_KEYS = new Set([
  'id',
  'kind',
  'beforeSha256',
  'afterSha256',
]);

function validGeometryMap(
  raw: unknown,
  allowedIds: ReadonlySet<string>,
): raw is Record<string, NodeGeometry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  return Object.entries(raw as Record<string, unknown>).every(([id, geom]) =>
    typeof id === 'string'
    && isReservedNodeId(id)
    && allowedIds.has(id)
    && Boolean(geom)
    && typeof geom === 'object'
    && !Array.isArray(geom)
    && validGeometry(geom as Record<string, unknown>)
    && Object.keys(geom as Record<string, unknown>).every((k) =>
      k === 'x' || k === 'y' || k === 'width' || k === 'height'));
}

function validManagedIds(raw: unknown): raw is string[] {
  return Array.isArray(raw)
    && raw.every((id) => typeof id === 'string' && isReserved(id))
    && new Set(raw).size === raw.length;
}

function validNodeManagedIds(raw: unknown): raw is string[] {
  return validManagedIds(raw) && raw.every(isReservedNodeId);
}

function validPendingRefresh(raw: unknown): raw is PendingBoardRefresh {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  if (!Object.keys(p).every((k) => PENDING_REFRESH_KEYS.has(k))) return false;
  if (typeof p.before_working_sha256 !== 'string' || !HEX64_RE.test(p.before_working_sha256)) return false;
  if (typeof p.after_working_sha256 !== 'string' || !HEX64_RE.test(p.after_working_sha256)) return false;
  if (typeof p.target_template_sha256 !== 'string' || !HEX64_RE.test(p.target_template_sha256)) return false;
  if (!validManagedIds(p.after_managed_ids)) return false;
  const afterManagedSet = new Set(p.after_managed_ids);
  if (p.after_template_geometry !== undefined
        && !validGeometryMap(p.after_template_geometry, afterManagedSet)) return false;
  if (p.after_geometry_uncertain_ids !== undefined) {
    if (!validNodeManagedIds(p.after_geometry_uncertain_ids)) return false;
    const uncertainSet = new Set(p.after_geometry_uncertain_ids);
    if ([...uncertainSet].some((id) => !afterManagedSet.has(id))) return false;
    if (p.after_template_geometry !== undefined
        && Object.keys(p.after_template_geometry as Record<string, unknown>).some((id) => uncertainSet.has(id))) {
      return false;
    }
  }
  if (p.object_evidence !== undefined) {
    if (!Array.isArray(p.object_evidence)) return false;
    const seenEvidenceIds = new Set<string>();
    for (const row of p.object_evidence as Array<Record<string, unknown>>) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
      if (!Object.keys(row).every((k) => OBJECT_EVIDENCE_KEYS.has(k))) return false;
      if (typeof row.id !== 'string' || !isReserved(row.id) || !afterManagedSet.has(row.id)) return false;
      if (seenEvidenceIds.has(row.id)) return false;
      seenEvidenceIds.add(row.id);
      if (row.kind !== 'node' && row.kind !== 'edge') return false;
      // Reserved generated edges use the `los-rel-` prefix; every other reserved
      // object is a node. Evidence whose kind contradicts the identity namespace
      // cannot establish authorized ownership.
      if ((row.kind === 'edge') !== row.id.startsWith('los-rel-')) return false;
      if (row.beforeSha256 !== null && (typeof row.beforeSha256 !== 'string' || !HEX64_RE.test(row.beforeSha256))) return false;
      if (typeof row.afterSha256 !== 'string' || !HEX64_RE.test(row.afterSha256)) return false;
    }
  }
  return true;
}

export function parseSidecar(text: string): BoardSidecar | null {
  try {
    const value = strictParseJson(text, {
      forbiddenNormalizedKeys: null,
      validateEnvelopeJson: false,
    }) as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (!Object.keys(value).every((k) => SIDECAR_KEYS.has(k))) return null;
    if (value.schema_version !== 1) return null;
    if (typeof value.template_sha256 !== 'string' || !HEX64_RE.test(value.template_sha256)) return null;
    if (!validManagedIds(value.managed_ids)) return null;
    const managedSet = new Set(value.managed_ids);
    if (value.template_geometry !== undefined
        && !validGeometryMap(value.template_geometry, managedSet)) return null;
    if (value.geometry_uncertain_ids !== undefined) {
      if (!validNodeManagedIds(value.geometry_uncertain_ids)) return null;
      const uncertainSet = new Set(value.geometry_uncertain_ids);
      if ([...uncertainSet].some((id) => !managedSet.has(id))) return null;
      if (value.template_geometry !== undefined
          && Object.keys(value.template_geometry as Record<string, unknown>).some((id) => uncertainSet.has(id))) {
        return null;
      }
    }
    if (value.pending_refresh !== undefined && !validPendingRefresh(value.pending_refresh)) return null;
    return value as unknown as BoardSidecar;
  } catch {
    return null;
  }
}

/**
 * Reconcile an interrupted refresh sidecar against the working board's current digest.
 * Matches after -> promote post-refresh ownership; matches before -> keep pre-refresh
 * ownership; matches neither -> fail closed without repairing.
 */
export function resolveSidecarState(
  sidecar: BoardSidecar,
  workingSha256: string,
): ReconciledSidecarResult {
  const pending = sidecar.pending_refresh;
  if (!pending) {
    return { ok: true, state: 'clean', settledSidecar: sidecar };
  }
  if (workingSha256 === pending.after_working_sha256) {
    return {
      ok: true,
      state: 'promoted-after',
      settledSidecar: sidecarFor(
        pending.target_template_sha256,
        pending.after_managed_ids,
        pending.after_template_geometry,
        undefined,
        pending.after_geometry_uncertain_ids,
      ),
    };
  }
  if (workingSha256 === pending.before_working_sha256) {
    return {
      ok: true,
      state: 'rolled-back-before',
      settledSidecar: sidecarFor(
        sidecar.template_sha256,
        sidecar.managed_ids,
        sidecar.template_geometry,
        undefined,
        sidecar.geometry_uncertain_ids,
      ),
    };
  }
  return {
    ok: false,
    reason: 'Interrupted board refresh detected and the working board matches neither the pre-refresh nor post-refresh digest. Inspect the board and ownership record before refreshing.',
    reasonCode: 'diverged-pending-refresh',
    reconcilable: true,
  };
}
