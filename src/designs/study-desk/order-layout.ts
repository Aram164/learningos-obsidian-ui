/**
 * Where each concept stands on a map of the learning order. Pure: links in,
 * columns out, and the same links always give the same picture.
 *
 * Concepts that are joined form one small group with its own columns, so no line
 * ever runs from one group into another. A concept stands one column after the
 * last thing it needs. A line that crosses a column keeps a place there, so it
 * runs between the cards instead of behind one.
 */
import { compareStrings } from '../../sorting';

/** `from` comes first, `to` builds on it. */
export interface OrderLink {
  readonly from: string;
  readonly to: string;
}

/** A place in a column: a concept, or the spot where a longer line passes. */
export interface OrderSlot {
  readonly key: string;
  readonly concept: string | null;
}

/** One drawn line between neighbouring columns, and the links that run along it. */
export interface OrderLine {
  readonly from: string;
  readonly to: string;
  readonly links: readonly OrderLink[];
}

export interface OrderGroup {
  readonly columns: ReadonlyArray<readonly OrderSlot[]>;
  readonly lines: readonly OrderLine[];
  /** Concepts whose links go round in a circle, so they give no order. */
  readonly circle: readonly string[];
}

type Neighbours = ReadonlyMap<string, ReadonlySet<string>>;

const near = (map: Neighbours, id: string): readonly string[] => [...(map.get(id) ?? [])];

/** The column of every concept of one group, and the circles that had to be opened to find it. */
function columnsOf(ids: readonly string[], before: Neighbours, next: Neighbours): { readonly column: Map<string, number>; readonly circle: string[] } {
  const column = new Map<string, number>();
  const circle: string[] = [];
  const waiting = new Map(ids.map((id) => [id, near(before, id).length]));
  const rest = new Set(ids);
  const queue = ids.filter((id) => !waiting.get(id));
  while (rest.size) {
    let id = queue.shift();
    if (!id) {
      // Everything left needs something that is left too: walk back until it repeats.
      const walk: string[] = [];
      let step = [...rest][0] ?? '';
      while (step && !walk.includes(step)) {
        walk.push(step);
        step = near(before, step).find((other) => rest.has(other)) ?? '';
      }
      const round = walk.slice(Math.max(0, walk.indexOf(step)));
      circle.push(...round);
      id = ids.find((candidate) => round.includes(candidate)) ?? walk[0] ?? '';
    }
    if (!rest.delete(id)) continue;
    const at = column.get(id) ?? 0;
    column.set(id, at);
    for (const to of near(next, id)) {
      if (!rest.has(to)) continue;
      column.set(to, Math.max(column.get(to) ?? 0, at + 1));
      waiting.set(to, (waiting.get(to) ?? 1) - 1);
      if (!waiting.get(to)) queue.push(to);
    }
  }
  // What needs nothing stands right before the first thing that needs it.
  for (const id of ids) {
    if (near(before, id).length) continue;
    const first = Math.min(...near(next, id).map((to) => column.get(to) ?? 1));
    column.set(id, Math.max(0, first - 1));
  }
  return { column, circle };
}

/**
 * Order the cards inside their columns so that lines are short and rarely cross:
 * each card moves next to what it is joined to, then neighbours swap while that helps.
 */
function untangle(columns: OrderSlot[][], lines: readonly OrderLine[]): void {
  const left = new Map<string, string[]>();
  const right = new Map<string, string[]>();
  for (const { from, to } of lines) {
    left.set(to, [...(left.get(to) ?? []), from]);
    right.set(from, [...(right.get(from) ?? []), to]);
  }
  const heights = () => new Map(columns.flatMap((slots) => slots.map((slot, row) => [slot.key, row - (slots.length - 1) / 2] as const)));
  const columnOf = new Map(columns.flatMap((slots, at) => slots.map((slot) => [slot.key, at] as const)));
  const cost = (): number => {
    const at = heights();
    let sum = 0;
    lines.forEach((line, index) => {
      const a = at.get(line.from) ?? 0;
      const b = at.get(line.to) ?? 0;
      sum += Math.abs(a - b);
      for (const other of lines.slice(index + 1)) {
        if (columnOf.get(other.from) !== columnOf.get(line.from)) continue;
        if ((a - (at.get(other.from) ?? 0)) * (b - (at.get(other.to) ?? 0)) < 0) sum += 100;
      }
    });
    return sum;
  };
  const settle = (index: number, ends: ReadonlyMap<string, readonly string[]>) => {
    const at = heights();
    const wish = new Map((columns[index] ?? []).map(({ key }) => {
      const joined = ends.get(key) ?? [];
      return [key, joined.length ? joined.reduce((sum, end) => sum + (at.get(end) ?? 0), 0) / joined.length : at.get(key) ?? 0] as const;
    }));
    columns[index]?.sort((a, b) => (wish.get(a.key) ?? 0) - (wish.get(b.key) ?? 0));
  };
  let least = cost();
  let best = columns.map((slots) => [...slots]);
  const keep = () => {
    const now = cost();
    if (now >= least) return false;
    least = now;
    best = columns.map((slots) => [...slots]);
    return true;
  };
  for (let round = 0; round < 8; round += 1) {
    for (let index = 1; index < columns.length; index += 1) settle(index, left);
    keep();
    for (let index = columns.length - 2; index >= 0; index -= 1) settle(index, right);
    keep();
  }
  best.forEach((slots, index) => { columns[index] = slots; });
  for (let round = 0, better = true; better && round < 12; round += 1) {
    better = false;
    for (const slots of columns) {
      for (let row = 1; row < slots.length; row += 1) {
        const [upper, lower] = [slots[row - 1], slots[row]];
        if (!upper || !lower) continue;
        slots[row - 1] = lower;
        slots[row] = upper;
        if (keep()) better = true;
        else {
          slots[row - 1] = upper;
          slots[row] = lower;
        }
      }
    }
  }
}

function arrangeGroup(ids: readonly string[], before: Neighbours, next: Neighbours): OrderGroup {
  const { column, circle } = columnsOf(ids, before, next);
  const columns: OrderSlot[][] = Array.from({ length: Math.max(...column.values()) + 1 }, () => []);
  for (const id of ids) columns[column.get(id) ?? 0]?.push({ key: id, concept: id });
  const lines = new Map<string, { from: string; to: string; links: OrderLink[] }>();
  for (const from of ids) {
    for (const to of near(next, from)) {
      const end = column.get(to) ?? 0;
      // One that goes back closes a circle. The page says so in words.
      let last = from;
      for (let at = (column.get(from) ?? 0) + 1; at <= end; at += 1) {
        const key = at === end ? to : `${from} at ${at}`;
        if (at < end && !columns[at]?.some((slot) => slot.key === key)) columns[at]?.push({ key, concept: null });
        const name = JSON.stringify([last, key]);
        const line = lines.get(name) ?? { from: last, to: key, links: [] };
        line.links.push({ from, to });
        lines.set(name, line);
        last = key;
      }
    }
  }
  const drawn = [...lines.values()];
  untangle(columns, drawn);
  return { columns, lines: drawn, circle };
}

/** All groups, the largest first. `nameOf` settles every tie, so nothing depends on the order of the data. */
export function arrangeOrder(links: readonly OrderLink[], nameOf: (id: string) => string): readonly OrderGroup[] {
  const before = new Map<string, Set<string>>();
  const next = new Map<string, Set<string>>();
  // The data may come in any sequence. The same links always give the same drawing.
  const inOrder = [...links].sort((a, b) => compareStrings(nameOf(a.from), nameOf(b.from)) || compareStrings(nameOf(a.to), nameOf(b.to))
    || compareStrings(a.from, b.from) || compareStrings(a.to, b.to));
  for (const { from, to } of inOrder) {
    if (from === to) continue;
    for (const [map, id, other] of [[next, from, to], [before, to, from]] as const) map.set(id, (map.get(id) ?? new Set()).add(other));
  }
  const all = [...new Set([...next.keys(), ...before.keys()])]
    .sort((a, b) => compareStrings(nameOf(a), nameOf(b)) || compareStrings(a, b));
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const start of all) {
    if (seen.has(start)) continue;
    const group = new Set([start]);
    for (const id of group) for (const other of [...near(before, id), ...near(next, id)]) group.add(other);
    for (const id of group) seen.add(id);
    groups.push(all.filter((id) => group.has(id)));
  }
  return groups.sort((a, b) => b.length - a.length).map((ids) => arrangeGroup(ids, before, next));
}
