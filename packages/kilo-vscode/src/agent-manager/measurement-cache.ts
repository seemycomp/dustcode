import { LRUCache } from "lru-cache"

export type Measurement = { stamp: string; count: number; binary: boolean }

export class MeasurementCache {
  private readonly entries = new LRUCache<string, Measurement>({ max: 10_000 })
  private misses = 0

  get(file: string, stamp: string) {
    const hit = this.entries.get(file)
    return hit?.stamp === stamp ? hit : undefined
  }

  set(file: string, value: Measurement) {
    // Sample new paths at capacity so a full scan doesn't evict every warm entry.
    if (!this.entries.has(file) && this.entries.size === this.entries.max) {
      this.misses = (this.misses + 1) % 16
      if (this.misses !== 0) return
    }
    this.entries.set(file, value)
  }

  delete(file: string) {
    this.entries.delete(file)
  }
}
