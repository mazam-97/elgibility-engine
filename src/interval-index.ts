export interface Range {
  min: number;
  max: number;
}

/**
 * Immutable index that answers: "which ranges contain `value`?" (inclusive).
 *
 * Ranges are sorted by `min` and treated as a balanced binary tree without
 * creating node objects: for any half-open slice `[start, end)`, the midpoint
 * is the root, `[start, mid)` is the left subtree, and `[mid + 1, end)` is the
 * right subtree. Each node also stores the largest `max` in its subtree so
 * searches can skip whole subtrees that end before `value`.
 *
 * Complexity: build O(n log n), query O(min(n, (k + 1) log n)), memory O(n).
 */
export class IntervalIndex<T extends Range> {
  private readonly sortedRanges: T[];
  private readonly subtreeMaxEnd: number[];

  constructor(ranges: readonly T[]) {
    this.sortedRanges = [...ranges].sort((a, b) => a.min - b.min);
    this.subtreeMaxEnd = new Array<number>(ranges.length);
    this.computeSubtreeMax(0, ranges.length);
  }

  /** Returns all ranges where `range.min <= value <= range.max`. */
  query(value: number): T[] {
    const matches: T[] = [];
    this.collectMatches(0, this.sortedRanges.length, value, matches);
    return matches;
  }

  /** Computes and stores the largest `max` inside the slice `[start, end)`. */
  private computeSubtreeMax(start: number, end: number): number {
    if (start >= end) return -Infinity;

    const mid = Math.floor((start + end) / 2);
    const leftMax = this.computeSubtreeMax(start, mid);
    const rightMax = this.computeSubtreeMax(mid + 1, end);
    const subtreeMax = Math.max(this.sortedRanges[mid].max, leftMax, rightMax);

    this.subtreeMaxEnd[mid] = subtreeMax;
    return subtreeMax;
  }

  /** In-order search over the slice `[start, end)`, skipping impossible subtrees. */
  private collectMatches(start: number, end: number, value: number, matches: T[]): void {
    if (start >= end) return;

    const mid = Math.floor((start + end) / 2);

    // Every range in this subtree ends before `value`, so nothing here can match.
    if (this.subtreeMaxEnd[mid] < value) return;

    // Check left subtree first: earlier ranges can still have a large `max` covering `value`.
    this.collectMatches(start, mid, value, matches);

    const current = this.sortedRanges[mid];
    // Because ranges are sorted by `min`, `current` and everything to its right start too late.
    if (current.min > value) return;

    if (value <= current.max) {
      matches.push(current);
    }

    this.collectMatches(mid + 1, end, value, matches);
  }
}
