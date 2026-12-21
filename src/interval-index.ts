export interface Range {
  min: number;
  max: number;
}

/**
 * Immutable index answering "which ranges contain v?".
 *
 * Ranges are sorted by `min` and read as an implicit balanced tree (the middle
 * element of a slice is its root). Each node stores the largest `max` in its
 * subtree, so whole subtrees that end before `v` are skipped.
 * Build O(n log n), query O(min(n, (k + 1) log n)), memory O(n).
 */
export class IntervalIndex<T extends Range> {
  readonly #items: T[];
  readonly #maxEnd: number[];

  constructor(items: readonly T[]) {
    this.#items = [...items].sort((a, b) => a.min - b.min);
    this.#maxEnd = new Array<number>(items.length);
    this.#build(0, items.length);
  }

  #build(lo: number, hi: number): number {
    if (lo >= hi) return -Infinity;
    const mid = (lo + hi) >> 1;
    const end = Math.max(this.#items[mid].max, this.#build(lo, mid), this.#build(mid + 1, hi));
    this.#maxEnd[mid] = end;
    return end;
  }

  query(value: number): T[] {
    const found: T[] = [];
    this.#visit(0, this.#items.length, value, found);
    return found;
  }

  #visit(lo: number, hi: number, value: number, found: T[]): void {
    if (lo >= hi) return;
    const mid = (lo + hi) >> 1;
    if (this.#maxEnd[mid] < value) return;
    this.#visit(lo, mid, value, found);
    const item = this.#items[mid];
    if (item.min > value) return; // everything to the right starts even later
    if (value <= item.max) found.push(item);
    this.#visit(mid + 1, hi, value, found);
  }
}
