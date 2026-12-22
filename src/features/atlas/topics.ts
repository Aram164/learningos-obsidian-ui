import { compareStrings, foldCase } from '../../sorting';
import type { ManifestStore } from '../../manifest-store';
import { asString } from '../../projection/readers';
import {
  filterConcepts,
  isLiveAtlasConcept,
  type AtlasConcept,
  type AtlasFilters,
  type AtlasGraph,
} from './graph';

/**
 * Topic-first read model for the Study Desk Atlas (Phase B, D5 & D7).
 *
 * Pure over Core's projected `thematic_groups`, `topics`, and each concept's
 * optional authored-order `topics` array. Never invents a taxonomy in TypeScript
 * and never hides unassigned concepts: every live concept with no assigned topic
 * lands in `unassigned`, and a concept with multiple topics appears under every
 * one of them with the same canonical `id` (`topics[0]` is primary; `topics[1:]`
 * are secondary "Also in" memberships).
 */

export interface AtlasTopic {
  readonly id: string;
  readonly title: string;
  readonly domainId: string | null;
  readonly domainTitle: string;
  readonly concepts: readonly AtlasConcept[];
  readonly conceptCount: number;
}

export interface AtlasThematicGroup {
  readonly id: string;
  readonly title: string;
  readonly order: number;
  readonly description: string | null;
  readonly topics: readonly AtlasTopic[];
  /** Distinct live concepts belonging to at least one topic in this group. */
  readonly conceptCount: number;
}

export interface AtlasTopicsModel {
  readonly groups: readonly AtlasThematicGroup[];
  readonly topicById: ReadonlyMap<string, AtlasTopic>;
  /** Authored topic order per concept (`[0]` primary, `[1:]` secondary). */
  readonly topicsByConcept: ReadonlyMap<string, readonly AtlasTopic[]>;
  /** Live concepts with no assigned topic — rendered explicitly, never hidden. */
  readonly unassigned: readonly AtlasConcept[];
  readonly assignedConceptCount: number;
  readonly multiTopicCount: number;
  readonly populatedTopicCount: number;
}

export interface AtlasTopicSearchHit {
  readonly concept: AtlasConcept;
  readonly matchedAlias: string | null;
  readonly matchedTopic: string | null;
}

export type AtlasTopicsStore = Pick<ManifestStore, 'thematicGroups' | 'topics'>;

const OTHER_GROUP_ID = 'thematic-group-other';

function conceptTopicIds(concept: AtlasConcept): readonly string[] {
  const raw = concept.record?.topics;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    ids.push(trimmed);
  }
  return ids;
}

export function buildAtlasTopics(store: AtlasTopicsStore, graph: AtlasGraph): AtlasTopicsModel {
  const groupMeta = new Map<string, { id: string; title: string; order: number; description: string | null }>();
  for (const row of store.thematicGroups()) {
    const id = asString(row.id);
    if (!id) continue;
    groupMeta.set(id, {
      id,
      title: asString(row.title) ?? id,
      order: typeof row.order === 'number' ? row.order : 9999,
      description: asString(row.description),
    });
  }

  const topicMeta = new Map<string, { id: string; title: string; domainId: string | null }>();
  for (const row of store.topics()) {
    const id = asString(row.id);
    if (!id) continue;
    topicMeta.set(id, {
      id,
      title: asString(row.title) ?? id,
      domainId: asString(row.domain),
    });
  }

  const conceptsByTopic = new Map<string, AtlasConcept[]>();
  const rawIdsByConcept = new Map<string, readonly string[]>();
  const unassigned: AtlasConcept[] = [];
  let assignedConceptCount = 0;
  let multiTopicCount = 0;

  for (const concept of graph.concepts) {
    if (!isLiveAtlasConcept(concept)) continue;
    const tids = conceptTopicIds(concept);
    if (!tids.length) {
      unassigned.push(concept);
      continue;
    }
    assignedConceptCount += 1;
    if (tids.length > 1) multiTopicCount += 1;
    rawIdsByConcept.set(concept.id, tids);
    for (const tid of tids) {
      let list = conceptsByTopic.get(tid);
      if (!list) {
        list = [];
        conceptsByTopic.set(tid, list);
      }
      list.push(concept);
      // Ensure even an uncatalogued topic id remains visible rather than dropped.
      if (!topicMeta.has(tid)) {
        topicMeta.set(tid, { id: tid, title: tid, domainId: null });
      }
    }
  }

  const topicById = new Map<string, AtlasTopic>();
  const topicsByGroup = new Map<string, AtlasTopic[]>();

  for (const meta of topicMeta.values()) {
    const concepts = conceptsByTopic.get(meta.id) ?? [];
    const domain = meta.domainId ? groupMeta.get(meta.domainId) ?? null : null;
    const domainId = domain ? domain.id : null;
    const domainTitle = domain ? domain.title : 'Other topics';
    const topic: AtlasTopic = {
      id: meta.id,
      title: meta.title,
      domainId,
      domainTitle,
      concepts,
      conceptCount: concepts.length,
    };
    topicById.set(meta.id, topic);
    if (concepts.length > 0) {
      const bucketKey = domainId ?? OTHER_GROUP_ID;
      let bucket = topicsByGroup.get(bucketKey);
      if (!bucket) {
        bucket = [];
        topicsByGroup.set(bucketKey, bucket);
      }
      bucket.push(topic);
    }
  }

  const groups: AtlasThematicGroup[] = [];
  for (const [groupId, topics] of topicsByGroup.entries()) {
    topics.sort((left, right) =>
      compareStrings(foldCase(left.title), foldCase(right.title))
      || compareStrings(left.id, right.id));
    const distinctIds = new Set<string>();
    for (const topic of topics) {
      for (const concept of topic.concepts) distinctIds.add(concept.id);
    }
    const meta = groupMeta.get(groupId);
    groups.push({
      id: groupId,
      title: meta?.title ?? 'Other topics',
      order: meta?.order ?? 10000,
      description: meta?.description ?? null,
      topics,
      conceptCount: distinctIds.size,
    });
  }
  groups.sort((left, right) =>
    left.order - right.order
    || compareStrings(foldCase(left.title), foldCase(right.title))
    || compareStrings(left.id, right.id));

  const topicsByConcept = new Map<string, readonly AtlasTopic[]>();
  for (const [cid, tids] of rawIdsByConcept.entries()) {
    const resolved = tids
      .map((tid) => topicById.get(tid))
      .filter((topic): topic is AtlasTopic => Boolean(topic));
    if (resolved.length) topicsByConcept.set(cid, resolved);
  }

  const populatedTopicCount = groups.reduce((sum, group) => sum + group.topics.length, 0);

  return {
    groups,
    topicById,
    topicsByConcept,
    unassigned,
    assignedConceptCount,
    multiTopicCount,
    populatedTopicCount,
  };
}

/**
 * Search concepts by title, alias, OR assigned topic/group title (A1).
 *
 * Applies deterministic relevance ranking while respecting active filters and
 * canonical concept identity:
 *   1. Exact concept title
 *   2. Exact alias
 *   3. Partial concept title (prefix first)
 *   4. Partial alias (prefix first)
 *   5. Assigned topic title / id
 *   6. Thematic group title
 *   7. Other direct match
 */
export function searchAtlasConceptsWithTopics(
  graph: AtlasGraph,
  model: AtlasTopicsModel,
  query: string,
  filters: AtlasFilters,
): readonly AtlasTopicSearchHit[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const needle = foldCase(trimmed);

  // Start from filter-honoring candidates (empty query applies only filters).
  const eligible = filterConcepts(graph, '', filters);
  const directMatches = new Set(filterConcepts(graph, trimmed, filters).map((c) => c.id));
  const scored: Array<{
    readonly hit: AtlasTopicSearchHit;
    readonly rank: number;
    readonly prefixPenalty: number;
    readonly index: number;
  }> = [];

  eligible.forEach((concept, index) => {
    const foldedLabel = foldCase(concept.label);
    const exactLabel = foldedLabel === needle;
    const labelHit = foldedLabel.includes(needle);
    const exactAlias = concept.aliases.find((alias) => foldCase(alias) === needle) ?? null;
    const aliasHit = exactAlias ?? concept.aliases.find((alias) => foldCase(alias).includes(needle)) ?? null;
    const topics = model.topicsByConcept.get(concept.id) ?? [];
    const topicTitleHit = topics.find((topic) =>
      foldCase(topic.title).includes(needle) || foldCase(topic.id).includes(needle),
    ) ?? null;
    const groupTitleHit = topics.find((topic) => foldCase(topic.domainTitle).includes(needle)) ?? null;
    const topicHit = topicTitleHit ?? groupTitleHit;

    if (!directMatches.has(concept.id) && !topicHit) return;

    let rank = 7;
    let prefixPenalty = 1;
    if (exactLabel) {
      rank = 1;
      prefixPenalty = 0;
    } else if (exactAlias) {
      rank = 2;
      prefixPenalty = 0;
    } else if (labelHit) {
      rank = 3;
      prefixPenalty = foldedLabel.startsWith(needle) ? 0 : 1;
    } else if (aliasHit) {
      rank = 4;
      prefixPenalty = foldCase(aliasHit).startsWith(needle) ? 0 : 1;
    } else if (topicTitleHit) {
      rank = 5;
      prefixPenalty = foldCase(topicTitleHit.title).startsWith(needle) ? 0 : 1;
    } else if (groupTitleHit) {
      rank = 6;
      prefixPenalty = foldCase(groupTitleHit.domainTitle).startsWith(needle) ? 0 : 1;
    }

    scored.push({
      hit: {
        concept,
        matchedAlias: !labelHit ? aliasHit : null,
        matchedTopic: !labelHit && !aliasHit && topicHit ? topicHit.title : null,
      },
      rank,
      prefixPenalty,
      index,
    });
  });

  scored.sort((left, right) =>
    left.rank - right.rank
    || left.prefixPenalty - right.prefixPenalty
    || left.index - right.index);

  return scored.map((entry) => entry.hit);
}
