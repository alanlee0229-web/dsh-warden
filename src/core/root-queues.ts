// ============================================================
// DSH Warden — Root / Provider Queues
// V01-T01 — Core Kernel & Deterministic Scheduler
// ============================================================

import { Lease } from "./types";

/**
 * Per-provider FIFO queue within a root session.
 * Prevents provider head-of-line blocking.
 */
class ProviderQueue {
  private queue: Lease[] = [];

  enqueue(lease: Lease): void {
    this.queue.push(lease);
  }

  dequeue(): Lease | undefined {
    return this.queue.shift();
  }

  remove(leaseId: string): Lease | undefined {
    const idx = this.queue.findIndex((l) => l.leaseId === leaseId);
    if (idx === -1) return undefined;
    const [removed] = this.queue.splice(idx, 1);
    return removed;
  }

  peek(): Lease | undefined {
    return this.queue[0];
  }

  get size(): number {
    return this.queue.length;
  }

  get isEmpty(): boolean {
    return this.queue.length === 0;
  }
}

/**
 * Root queue: contains per-provider subqueues.
 * The root participates in fair round-robin scheduling.
 */
export class RootQueue {
  readonly rootSessionId: string;
  private providerQueues: Map<string, ProviderQueue> = new Map();
  private _totalSize = 0;

  constructor(rootSessionId: string) {
    this.rootSessionId = rootSessionId;
  }

  enqueue(lease: Lease): void {
    const q = this.getOrCreateQueue(lease.provider);
    q.enqueue(lease);
    this._totalSize++;
  }

  /**
   * Peek at the next schedulable lease across all provider queues.
   * Provider-aware: skips providers whose head request's provider is at capacity.
   * Returns undefined if no request is eligible.
   */
  peekEligible(providerBlocked: Set<string>): Lease | undefined {
    for (const [provider, q] of this.providerQueues) {
      if (providerBlocked.has(provider)) continue;
      if (!q.isEmpty) {
        return q.peek();
      }
    }
    return undefined;
  }

  /**
   * Dequeue the next eligible lease. Must match peekEligible.
   */
  dequeueEligible(providerBlocked: Set<string>): Lease | undefined {
    for (const [provider, q] of this.providerQueues) {
      if (providerBlocked.has(provider)) continue;
      if (!q.isEmpty) {
        const lease = q.dequeue();
        if (lease) this._totalSize--;
        return lease;
      }
    }
    return undefined;
  }

  remove(leaseId: string, provider: string): Lease | undefined {
    const q = this.providerQueues.get(provider);
    if (!q) return undefined;
    const removed = q.remove(leaseId);
    if (removed) this._totalSize--;
    return removed;
  }

  get totalSize(): number {
    return this._totalSize;
  }

  get isEmpty(): boolean {
    return this._totalSize === 0;
  }

  get providers(): string[] {
    return Array.from(this.providerQueues.keys());
  }

  private getOrCreateQueue(provider: string): ProviderQueue {
    let q = this.providerQueues.get(provider);
    if (!q) {
      q = new ProviderQueue();
      this.providerQueues.set(provider, q);
    }
    return q;
  }
}

/**
 * Collection of all root queues.
 */
export class RootQueueRegistry {
  private queues: Map<string, RootQueue> = new Map();

  getOrCreate(rootSessionId: string): RootQueue {
    let q = this.queues.get(rootSessionId);
    if (!q) {
      q = new RootQueue(rootSessionId);
      this.queues.set(rootSessionId, q);
    }
    return q;
  }

  get(rootSessionId: string): RootQueue | undefined {
    return this.queues.get(rootSessionId);
  }

  /** Iterate root queues in insertion order for fair round-robin. */
  entries(): IterableIterator<[string, RootQueue]> {
    return this.queues.entries();
  }

  get totalQueued(): number {
    let total = 0;
    for (const q of this.queues.values()) {
      total += q.totalSize;
    }
    return total;
  }

  clear(): void {
    this.queues.clear();
  }
}