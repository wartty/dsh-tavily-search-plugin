/**
 * Round-robin Tavily key pool.
 *
 * The credential seam gives one value per reference and forbids caching across
 * operations, so a pool here is deliberately thin: every call re-resolves the
 * configured references (a rotated value is picked up immediately), picks the
 * next slot round-robin, and — when a key is rejected for a reason another key
 * can plausibly fix — falls over to the remaining slots inside the same call.
 *
 * Why round-robin: each Tavily key carries its own monthly credit allowance, and
 * spreading calls evenly is the predictable way to spend several allowances
 * together. A failed key does not get a permanent demotion; the cursor simply
 * moves past it, so a transient 429 costs one rotation rather than a restart.
 *
 * State is process-local and intentionally not persisted: the pool describes
 * scheduling, not health, and a restart is allowed to begin from slot zero.
 * @module dsh-tavily-search-plugin/key-pool
 */

/** One resolved key plus the reference it came from (absent for a literal key). */
export interface PooledKey {
  /** The secret to send as the bearer token. */
  readonly key: string
  /** Credential reference that supplied it, when it came from the seam. */
  readonly ref?: string
  /** Position in the pool's base order, used to advance the cursor. */
  readonly slot: number
}

/**
 * Signal an attempt to continue with the next pool slot.
 *
 * Thrown by a caller's `attempt` when the failure is about *this key* (bad key,
 * exhausted plan, rate limit) rather than about the request or the service; any
 * other error escapes the rotation loop unchanged.
 */
export class RetryWithNextKey extends Error {
  /**
   * @param status - HTTP status that triggered the rotation.
   * @param detail - provider message, reused when every slot fails.
   */
  constructor(readonly status: number, readonly detail: string) {
    super(detail)
    this.name = 'RetryWithNextKey'
  }
}

/**
 * Whether another key is worth trying for this HTTP status.
 *
 * Tavily documents these as credential/plan states: 401 (missing or invalid key),
 * 429 (rate limited), 432 (key limit or plan limit exceeded), 433 (pay-as-you-go
 * limit exceeded). Rotating is exactly what the pool exists for, and a rejected
 * request does not consume credits.
 *
 * 403 is NOT in the set: Tavily uses it for an unsupported URL, a property of the
 * request that every key would reject identically. The same reasoning covers 400
 * (malformed body) and 5xx (service-side), where another key only adds latency.
 * @param status - response status.
 * @returns true when the pool should fall over to the next slot.
 */
export function isRetryableKeyStatus(status: number): boolean {
  return status === 401 || status === 429 || status === 432 || status === 433
}

/** Resolve the current pool; called once per operation, never cached. */
export type KeyPoolSource = () => Promise<readonly { key: string; ref?: string }[]>

/**
 * The pool itself: a cursor over the resolved keys.
 *
 * The source is a function because the credential seam requires per-operation
 * resolution; the pool keeps only the scheduling cursor.
 */
export class TavilyKeyPool {
  private cursor = 0

  /**
   * @param source - resolves the configured keys for the operation about to run.
   */
  constructor(private readonly source: KeyPoolSource) {}

  /**
   * Resolve the pool and order it round-robin: the current cursor's slot first,
   * then the remaining slots in base order. Duplicate values are collapsed, so
   * two references holding the same secret cannot spend one key twice per call.
   * @returns the ordered pool, empty when nothing resolves.
   */
  async ordered(): Promise<PooledKey[]> {
    const resolved = await this.source()
    const seen = new Set<string>()
    const unique: { key: string; ref?: string }[] = []
    for (const entry of resolved) {
      if (entry.key.length === 0 || seen.has(entry.key)) continue
      seen.add(entry.key)
      unique.push(entry)
    }
    if (unique.length === 0) return []
    const start = this.cursor % unique.length
    // Rotate the ORDER, not just the recorded slot: the first element is the one
    // the next attempt tries first, and the slot is what advancing the cursor
    // needs afterwards.
    return unique.map((_entry, index): PooledKey => {
      const slot = (start + index) % unique.length
      const entry = unique[slot] as { key: string; ref?: string }
      return {
        key: entry.key,
        ...entry.ref !== undefined ? { ref: entry.ref } : {},
        slot,
      }
    })
  }

  /**
   * Record that `entry` served the call, so the NEXT call starts after it.
   * @param entry - the key that succeeded.
   */
  advance(entry: PooledKey): void {
    this.cursor = entry.slot + 1
  }
}

/** One rotation: how to attempt, and how to phrase an empty or exhausted pool. */
export interface RotationPlan<T> {
  /** The pool to walk. */
  pool: TavilyKeyPool
  /** Run the operation with one key; throw {@link RetryWithNextKey} to rotate. */
  attempt: (key: string, entry: PooledKey) => Promise<T>
  /** The error to throw when no key resolves at all. */
  onEmpty: () => Error
  /** The error to throw when every slot was rejected for a key-specific reason. */
  onExhausted: (last: RetryWithNextKey | undefined, tried: number) => Error
}

/**
 * Run one operation over the pool, rotating on key-specific failures.
 *
 * A non-rotation error escapes on the first key: retrying a malformed request or
 * a service outage with another key changes nothing.
 * @param plan - the attempt and the error phrasing.
 * @returns the first successful attempt's value.
 * @throws the plan's `onEmpty` / `onExhausted` error, or the attempt's error.
 */
export async function withKeyRotation<T>(plan: RotationPlan<T>): Promise<T> {
  const keys = await plan.pool.ordered()
  if (keys.length === 0) throw plan.onEmpty()
  let last: RetryWithNextKey | undefined
  let tried = 0
  for (const entry of keys) {
    tried += 1
    try {
      const value = await plan.attempt(entry.key, entry)
      plan.pool.advance(entry)
      return value
    } catch (error) {
      if (error instanceof RetryWithNextKey) {
        last = error
        continue
      }
      throw error
    }
  }
  throw plan.onExhausted(last, tried)
}
