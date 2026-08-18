// ============================================================
// DSH Warden — Deterministic Token Bucket
// V01-T01-R1 — Core Kernel Gate Corrections
// ============================================================

import { RateLimitPolicy } from "./types";

export interface Clock {
  now(): number;
}

export const realClock: Clock = {
  now: () => Date.now(),
};

export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly maxTokens: number;
  private readonly refillRate: number; // tokens per ms

  constructor(
    policy: RateLimitPolicy,
    private readonly clock: Clock = realClock,
  ) {
    this.maxTokens = policy.burst;
    this.tokens = policy.burst;
    this.lastRefill = clock.now();
    // tokens per minute -> tokens per ms
    this.refillRate = policy.perMinute / 60_000;
  }

  /** Check if at least one token is available without consuming. */
  peek(): boolean {
    this.refill();
    return this.tokens >= 1;
  }

  /** Attempt to consume a single token. Returns true if successful. */
  tryConsume(): boolean {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  /** Returns the number of tokens currently available (after refill). */
  availableTokens(): number {
    this.refill();
    return this.tokens;
  }

  private refill(): void {
    const now = this.clock.now();
    const elapsed = now - this.lastRefill;
    if (elapsed <= 0) return;

    const added = elapsed * this.refillRate;
    this.tokens = Math.min(this.maxTokens, this.tokens + added);
    this.lastRefill = now;
  }
}

/**
 * Rate limiter with all-or-nothing global + root token consumption.
 * A request must pass BOTH global and root check; if root fails, global
 * token is NOT consumed.
 */
export class RateLimiter {
  private globalBucket: TokenBucket;
  private rootBuckets: Map<string, TokenBucket> = new Map();
  private readonly rootPolicy: RateLimitPolicy;
  private readonly clock: Clock;

  constructor(
    globalPolicy: RateLimitPolicy,
    rootPolicy: RateLimitPolicy,
    clock: Clock = realClock,
  ) {
    this.clock = clock;
    this.globalBucket = new TokenBucket(globalPolicy, clock);
    this.rootPolicy = rootPolicy;
  }

  /**
   * All-or-nothing token consumption. Checks both global and root
   * buckets before consuming either. If root fails, global is untouched.
   */
  tryConsume(rootSessionId: string): { allowed: boolean; reason?: "GLOBAL_RATE" | "ROOT_RATE" } {
    // Peek both before consuming
    if (!this.globalBucket.peek()) {
      return { allowed: false, reason: "GLOBAL_RATE" };
    }

    const rootBucket = this.getOrCreateRootBucket(rootSessionId);
    if (!rootBucket.peek()) {
      return { allowed: false, reason: "ROOT_RATE" };
    }

    // Both have tokens — consume atomically
    this.globalBucket.tryConsume();
    rootBucket.tryConsume();
    return { allowed: true };
  }

  private getOrCreateRootBucket(rootSessionId: string): TokenBucket {
    let bucket = this.rootBuckets.get(rootSessionId);
    if (!bucket) {
      bucket = new TokenBucket(this.rootPolicy, this.clock);
      this.rootBuckets.set(rootSessionId, bucket);
    }
    return bucket;
  }
}