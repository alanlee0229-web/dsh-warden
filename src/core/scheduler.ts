// ============================================================
// DSH Warden — Fair Scheduler
// V01-T01-R2 — Final Core Gate Corrections
// ============================================================

import {
  AdmissionRequest,
  Lease,
  LeaseState,
  Policy,
  CapacitySnapshot,
  PressureSnapshot,
  SchedulerResult,
  ReasonCode,
  ReleaseReason,
} from "./types";
import { LeaseManager } from "./lease-manager";
import { DecisionLedger } from "./ledger";
import { RootQueueRegistry, RootQueue } from "./root-queues";
import { RateLimiter, Clock, realClock } from "./token-bucket";
import { LeaseNotFoundError } from "./errors";

interface AbortRegistration {
  signal: AbortSignal;
  handler: () => void;
}

export class FairScheduler {
  // Capacity counters
  private globalActive = 0;
  private rootActive: Map<string, number> = new Map();
  private providerActive: Map<string, number> = new Map();

  // Queues
  private queueRegistry = new RootQueueRegistry();

  // Rate limiter
  private rateLimiter: RateLimiter;

  private leaseManager = new LeaseManager();
  private ledger: DecisionLedger;
  private clock: Clock;

  // Round-robin state
  private rootOrder: string[] = [];
  private roundRobinIndex = 0;

  // F-12: AbortSignal tracking: leaseId -> { signal, handler }
  private abortRegistrations: Map<string, AbortRegistration> = new Map();

  constructor(
    private policy: Policy,
    ledger?: DecisionLedger,
    clock?: Clock,
  ) {
    this.ledger = ledger ?? new DecisionLedger();
    this.clock = clock ?? realClock;
    this.rateLimiter = new RateLimiter(policy.globalRate, policy.rootRate, this.clock);
  }

  // ============================================================
  // Public API
  // ============================================================

  submit(request: AdmissionRequest): SchedulerResult {
    const now = this.clock.now();

    if (request.signal?.aborted) {
      this.ledger.record({
        requestId: request.requestId,
        action: "CANCEL",
        reason: "REQUEST_ABORTED",
        rootSessionId: request.rootSessionId,
        provider: request.provider,
        snapshot: this.snapshot(request.rootSessionId, request.provider),
        timestamp: now,
      });
      return { kind: "cancelled", reason: "REQUEST_ABORTED" };
    }

    const rateResult = this.rateLimiter.tryConsume(request.rootSessionId);
    if (!rateResult.allowed) {
      const reason = rateResult.reason!;
      this.ledger.record({
        requestId: request.requestId,
        action: "DENY",
        reason,
        rootSessionId: request.rootSessionId,
        provider: request.provider,
        snapshot: this.snapshot(request.rootSessionId, request.provider),
        timestamp: now,
      });
      return { kind: "rate_limited", reason };
    }

    if (this.canAdmit(request.rootSessionId, request.provider)) {
      const lease = this.leaseManager.createLease(request);
      return this.admit(lease, now);
    }

    const rootQueue = this.queueRegistry.getOrCreate(request.rootSessionId);
    const rootPolicy = this.getRootPolicy(request.rootSessionId);
    const globalQueued = this.queueRegistry.totalQueued;

    if (globalQueued >= this.policy.global.maxQueued) {
      this.ledger.record({
        requestId: request.requestId,
        action: "DENY",
        reason: "QUEUE_FULL",
        rootSessionId: request.rootSessionId,
        provider: request.provider,
        snapshot: this.snapshot(request.rootSessionId, request.provider),
        timestamp: now,
      });
      return { kind: "denied", reason: "QUEUE_FULL" };
    }

    if (rootQueue.totalSize >= rootPolicy.maxQueued) {
      this.ledger.record({
        requestId: request.requestId,
        action: "DENY",
        reason: "QUEUE_FULL",
        rootSessionId: request.rootSessionId,
        provider: request.provider,
        snapshot: this.snapshot(request.rootSessionId, request.provider),
        timestamp: now,
      });
      return { kind: "denied", reason: "QUEUE_FULL" };
    }

    const lease = this.leaseManager.createLease(request);
    return this.enqueue(lease, rootQueue, now, request);
  }

  /**
   * Release a lease. F-14: unknown lease throws LeaseNotFoundError.
   * F-03: validates state before counter mutation.
   * F-07: duplicate release is idempotent + auditable.
   * C1: Release reason forwarding — reason is passed to LeaseManager and recorded in ledger.
   */
  release(leaseId: string, reason: ReleaseReason = "NORMAL_RELEASE"): void {
    const lease = this.leaseManager.getLease(leaseId);

    // F-14: Unknown lease throws typed error
    if (!lease) {
      throw new LeaseNotFoundError(leaseId);
    }

    const now = this.clock.now();

    if (lease.state === "RELEASED") {
      this.ledger.record({
        requestId: lease.requestId,
        action: "RELEASE",
        reason: "DUPLICATE_RELEASE",
        rootSessionId: lease.rootSessionId,
        provider: lease.provider,
        snapshot: this.snapshot(lease.rootSessionId, lease.provider),
        timestamp: now,
        leaseId: lease.leaseId,
      });
      return;
    }

    if (lease.state !== "RESERVED") {
      this.leaseManager.release(leaseId, reason, now);
      return; // unreachable due to throw
    }

    this.globalActive--;
    this.decrementRoot(lease.rootSessionId);
    this.decrementProvider(lease.provider);

    this.leaseManager.release(leaseId, reason, now);

    // F-12: Physically detach abort listener
    this.detachAbortListener(leaseId);

    this.ledger.record({
      requestId: lease.requestId,
      action: "RELEASE",
      reason: reason,
      rootSessionId: lease.rootSessionId,
      provider: lease.provider,
      snapshot: this.snapshot(lease.rootSessionId, lease.provider),
      timestamp: now,
      leaseId: lease.leaseId,
    });

    this.tryScheduleFromQueues(now);
  }

  cancel(requestId: string): boolean {
    const allLeases = this.leaseManager.getAllLeases();
    const lease = allLeases.find((l) => l.requestId === requestId);

    if (!lease) return false;

    if (lease.state === "RESERVED") {
      return false;
    }

    if (lease.state === "QUEUED") {
      const rootQueue = this.queueRegistry.get(lease.rootSessionId);
      if (rootQueue) {
        rootQueue.remove(lease.leaseId, lease.provider);
      }

      // F-12: Physically detach abort listener
      this.detachAbortListener(lease.leaseId);

      this.leaseManager.transition(lease.leaseId, "CANCELLED");

      const now = this.clock.now();
      this.ledger.record({
        requestId: lease.requestId,
        action: "CANCEL",
        reason: "REQUEST_ABORTED",
        rootSessionId: lease.rootSessionId,
        provider: lease.provider,
        snapshot: this.snapshot(lease.rootSessionId, lease.provider),
        timestamp: now,
        leaseId: lease.leaseId,
      });

      if (rootQueue && rootQueue.isEmpty) {
        this.rootOrder = this.rootOrder.filter((r) => r !== lease.rootSessionId);
      }

      return true;
    }

    return false;
  }

  tick(): void {
    const now = this.clock.now();
    const timeoutMs = this.policy.scheduler.queueTimeoutMs;

    const allLeases = this.leaseManager.getAllLeases();
    const expiredLeaseIds: string[] = [];

    for (const lease of allLeases) {
      if (lease.state !== "QUEUED") continue;
      if (lease.queuedAt === undefined) continue;

      if (now - lease.queuedAt >= timeoutMs) {
        expiredLeaseIds.push(lease.leaseId);
      }
    }

    for (const leaseId of expiredLeaseIds) {
      const lease = this.leaseManager.getLease(leaseId);
      if (!lease || lease.state !== "QUEUED") continue;

      const rootQueue = this.queueRegistry.get(lease.rootSessionId);
      if (rootQueue) {
        rootQueue.remove(lease.leaseId, lease.provider);
      }

      // F-12: Physically detach abort listener
      this.detachAbortListener(lease.leaseId);

      this.leaseManager.transition(lease.leaseId, "EXPIRED");

      this.ledger.record({
        requestId: lease.requestId,
        action: "CANCEL",
        reason: "QUEUE_TIMEOUT",
        rootSessionId: lease.rootSessionId,
        provider: lease.provider,
        snapshot: this.snapshot(lease.rootSessionId, lease.provider),
        timestamp: now,
        leaseId: lease.leaseId,
        waitMs: now - lease.queuedAt!,
      });

      if (rootQueue && rootQueue.isEmpty) {
        this.rootOrder = this.rootOrder.filter((r) => r !== lease.rootSessionId);
      }
    }
  }

  getPressure(): PressureSnapshot {
    const providerPressures: Record<string, number> = {};

    for (const [provider] of this.providerActive) {
      const active = this.providerActive.get(provider) ?? 0;
      const limit = this.getProviderPolicy(provider).maxActive;
      providerPressures[provider] = limit > 0 ? active / limit : 0;
    }

    const globalActiveRatio =
      this.policy.global.maxActive > 0
        ? this.globalActive / this.policy.global.maxActive
        : 0;
    const globalQueuedRatio =
      this.policy.global.maxQueued > 0
        ? this.queueRegistry.totalQueued / this.policy.global.maxQueued
        : 0;

    const maxProviderPressure = Object.values(providerPressures).length > 0
      ? Math.max(...Object.values(providerPressures))
      : 0;

    const pressure = Math.max(globalActiveRatio, globalQueuedRatio, maxProviderPressure);

    return {
      pressure,
      globalActive: this.globalActive,
      globalLimit: this.policy.global.maxActive,
      globalQueued: this.queueRegistry.totalQueued,
      globalQueueLimit: this.policy.global.maxQueued,
      providerPressures,
    };
  }

  getSnapshot(rootSessionId: string, provider: string): CapacitySnapshot {
    return this.snapshot(rootSessionId, provider);
  }

  getLeaseManager(): LeaseManager {
    return this.leaseManager;
  }

  /**
   * C2: Read-only lease lookup. Returns the Lease or undefined.
   * Does not expose any mutation API.
   */
  getLease(leaseId: string): Lease | undefined {
    const lease = this.leaseManager.getLease(leaseId);
    return lease ? { ...lease } : undefined;
  }

  /**
   * Cancel a lease by its lease ID. Looks up the requestId internally.
   */
  cancelByLeaseId(leaseId: string): boolean {
    const lease = this.leaseManager.getLease(leaseId);
    if (!lease) return false;
    return this.cancel(lease.requestId);
  }

  /**
   * Expose the policy for read-only access (e.g., queue timeout).
   */
  getPolicy(): Policy {
    return this.policy;
  }

  getLedger(): DecisionLedger {
    return this.ledger;
  }

  getQueueRegistry(): RootQueueRegistry {
    return this.queueRegistry;
  }

  // ============================================================
  // Internal
  // ============================================================

  private admit(lease: Lease, now: number): SchedulerResult {
    this.globalActive++;
    this.incrementRoot(lease.rootSessionId);
    this.incrementProvider(lease.provider);

    this.leaseManager.transition(lease.leaseId, "RESERVED", {
      admittedAt: now,
    });

    this.ledger.record({
      requestId: lease.requestId,
      action: "ADMIT",
      reason: "CAPACITY_AVAILABLE",
      rootSessionId: lease.rootSessionId,
      provider: lease.provider,
      snapshot: this.snapshot(lease.rootSessionId, lease.provider),
      timestamp: now,
      leaseId: lease.leaseId,
    });

    return { kind: "admitted", lease };
  }

  private enqueue(lease: Lease, rootQueue: RootQueue, now: number, request: AdmissionRequest): SchedulerResult {
    rootQueue.enqueue(lease);

    if (!this.rootOrder.includes(lease.rootSessionId)) {
      this.rootOrder.push(lease.rootSessionId);
    }

    this.leaseManager.transition(lease.leaseId, "QUEUED", {
      queuedAt: now,
    });

    if (request.signal) {
      this.attachAbortListener(lease, request.signal);
    }

    const blockReason = this.getBlockingReason(lease.rootSessionId, lease.provider);

    this.ledger.record({
      requestId: lease.requestId,
      action: "QUEUE",
      reason: blockReason,
      rootSessionId: lease.rootSessionId,
      provider: lease.provider,
      snapshot: this.snapshot(lease.rootSessionId, lease.provider),
      timestamp: now,
      leaseId: lease.leaseId,
    });

    return { kind: "queued", lease };
  }

  private getBlockingReason(rootSessionId: string, provider: string): ReasonCode {
    if (this.globalActive >= this.policy.global.maxActive) return "GLOBAL_CAPACITY";

    const rootPolicy = this.getRootPolicy(rootSessionId);
    const rootActive = this.rootActive.get(rootSessionId) ?? 0;
    if (rootActive >= rootPolicy.maxActive) return "ROOT_CAPACITY";

    const providerPolicy = this.getProviderPolicy(provider);
    const providerActive = this.providerActive.get(provider) ?? 0;
    if (providerActive >= providerPolicy.maxActive) return "PROVIDER_CAPACITY";

    return "GLOBAL_CAPACITY";
  }

  private canAdmit(rootSessionId: string, provider: string): boolean {
    if (this.globalActive >= this.policy.global.maxActive) return false;

    const rootPolicy = this.getRootPolicy(rootSessionId);
    const rootActive = this.rootActive.get(rootSessionId) ?? 0;
    if (rootActive >= rootPolicy.maxActive) return false;

    const providerPolicy = this.getProviderPolicy(provider);
    const providerActive = this.providerActive.get(provider) ?? 0;
    if (providerActive >= providerPolicy.maxActive) return false;

    return true;
  }

  // ---- AbortSignal handling (F-12: physical detach) ----

  private attachAbortListener(lease: Lease, signal: AbortSignal): void {
    const handler = () => {
      this.cancel(lease.requestId);
    };
    this.abortRegistrations.set(lease.leaseId, { signal, handler });
    signal.addEventListener("abort", handler, { once: true });
  }

  private detachAbortListener(leaseId: string): void {
    const reg = this.abortRegistrations.get(leaseId);
    if (reg) {
      reg.signal.removeEventListener("abort", reg.handler);
      this.abortRegistrations.delete(leaseId);
    }
  }

  // ---- Queue scheduling ----

  private tryScheduleFromQueues(now: number): void {
    if (this.rootOrder.length === 0) return;

    const blockedProviders = this.getBlockedProviders();

    const startIndex = this.roundRobinIndex % this.rootOrder.length;
    let scheduled = false;

    for (let i = 0; i < this.rootOrder.length; i++) {
      const idx = (startIndex + i) % this.rootOrder.length;
      const rootId = this.rootOrder[idx];
      const rootQueue = this.queueRegistry.get(rootId);
      if (!rootQueue || rootQueue.isEmpty) continue;

      const rootPolicy = this.getRootPolicy(rootId);
      const rootActive = this.rootActive.get(rootId) ?? 0;
      if (rootActive >= rootPolicy.maxActive) continue;

      if (this.globalActive >= this.policy.global.maxActive) break;

      const lease = rootQueue.dequeueEligible(blockedProviders);
      if (!lease) continue;

      this.globalActive++;
      this.incrementRoot(lease.rootSessionId);
      this.incrementProvider(lease.provider);

      // F-12: Physically detach abort listener on promotion
      this.detachAbortListener(lease.leaseId);

      this.leaseManager.transition(lease.leaseId, "RESERVED", {
        admittedAt: now,
      });

      // F-13: waitMs uses queuedAt, not createdAt
      const waitMs = lease.queuedAt !== undefined ? now - lease.queuedAt : undefined;

      this.ledger.record({
        requestId: lease.requestId,
        action: "ADMIT",
        reason: "CAPACITY_AVAILABLE",
        rootSessionId: lease.rootSessionId,
        provider: lease.provider,
        snapshot: this.snapshot(lease.rootSessionId, lease.provider),
        timestamp: now,
        leaseId: lease.leaseId,
        waitMs,
      });

      this.roundRobinIndex = (idx + 1) % this.rootOrder.length;
      scheduled = true;

      if (rootQueue.isEmpty) {
        this.rootOrder = this.rootOrder.filter((r) => r !== rootId);
      }

      break;
    }

    if (scheduled && this.globalActive < this.policy.global.maxActive) {
      this.tryScheduleFromQueues(now);
    }
  }

  /**
   * F-11: Determine blocked providers by evaluating all providers
   * currently relevant to scheduling — both active providers AND
   * providers represented in queue state. This ensures zero-cap
   * providers that have never been active are correctly blocked.
   */
  private getBlockedProviders(): Set<string> {
    const blocked = new Set<string>();

    // Collect all relevant provider names
    const candidateProviders = new Set<string>();

    // Providers currently active
    for (const provider of this.providerActive.keys()) {
      candidateProviders.add(provider);
    }

    // Providers currently queued across all roots
    for (const [, rootQueue] of this.queueRegistry.entries()) {
      for (const provider of rootQueue.providers) {
        candidateProviders.add(provider);
      }
    }

    // Evaluate each candidate
    for (const provider of candidateProviders) {
      const active = this.providerActive.get(provider) ?? 0;
      const limit = this.getProviderPolicy(provider).maxActive;
      if (active >= limit) {
        blocked.add(provider);
      }
    }

    return blocked;
  }

  private snapshot(rootSessionId: string, provider: string): CapacitySnapshot {
    return {
      globalActive: this.globalActive,
      globalLimit: this.policy.global.maxActive,
      rootActive: this.rootActive.get(rootSessionId) ?? 0,
      rootLimit: this.getRootPolicy(rootSessionId).maxActive,
      providerActive: this.providerActive.get(provider) ?? 0,
      providerLimit: this.getProviderPolicy(provider).maxActive,
      queued: this.queueRegistry.totalQueued,
    };
  }

  private getRootPolicy(rootSessionId: string) {
    return this.policy.roots[rootSessionId] ?? this.policy.rootDefaults;
  }

  private getProviderPolicy(provider: string) {
    return this.policy.providers[provider] ?? this.policy.providerDefaults;
  }

  private incrementRoot(rootSessionId: string): void {
    this.rootActive.set(rootSessionId, (this.rootActive.get(rootSessionId) ?? 0) + 1);
  }

  private decrementRoot(rootSessionId: string): void {
    const current = this.rootActive.get(rootSessionId) ?? 0;
    if (current > 0) {
      this.rootActive.set(rootSessionId, current - 1);
    }
  }

  private incrementProvider(provider: string): void {
    this.providerActive.set(provider, (this.providerActive.get(provider) ?? 0) + 1);
  }

  private decrementProvider(provider: string): void {
    const current = this.providerActive.get(provider) ?? 0;
    if (current > 0) {
      this.providerActive.set(provider, current - 1);
    }
  }
}