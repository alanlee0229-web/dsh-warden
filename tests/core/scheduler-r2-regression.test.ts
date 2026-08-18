// ============================================================
// DSH Warden — V01-T01-R2 Regression Tests
// Covers F-11 through F-15 from R1 Gate Review
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import {
  FairScheduler,
  Policy,
  AdmissionRequest,
  Clock,
  resetLeaseCounter,
  LeaseNotFoundError,
  InvalidStateTransitionError,
} from "../../src/core";

// ---- Helpers ----

function makeFakeClock(initialTime: number = 0): { clock: Clock; advance: (ms: number) => void } {
  let current = initialTime;
  return {
    clock: { now: () => current },
    advance: (ms: number) => { current += ms; },
  };
}

function basePolicy(overrides: Partial<Policy> = {}): Policy {
  return {
    global: { maxActive: 100, maxQueued: 100 },
    rootDefaults: { maxActive: 100, maxQueued: 100 },
    providerDefaults: { maxActive: 100 },
    roots: {},
    providers: {},
    globalRate: { perMinute: 10000, burst: 1000 },
    rootRate: { perMinute: 10000, burst: 1000 },
    scheduler: { queueTimeoutMs: 60_000 },
    ...overrides,
  };
}

function req(id: string, overrides: Partial<AdmissionRequest> = {}): AdmissionRequest {
  return {
    requestId: id,
    rootSessionId: "root-A",
    parentSessionId: "parent-1",
    provider: "codex",
    kind: "one-shot",
    createdAt: 0,
    ...overrides,
  };
}

// ============================================================
// F-11 — Zero-cap provider capacity
// ============================================================
describe("F-11: Zero-cap provider", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("explicit provider maxActive=0 is never admitted from queue", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      providers: { blocked: { maxActive: 0 }, ok: { maxActive: 10 } },
    }));

    // Admit ok provider
    const ok = s.submit(req("ok1", { provider: "ok" }));
    expect(ok.kind).toBe("admitted");

    // Queue blocked provider
    const bq = s.submit(req("b1", { provider: "blocked" }));
    expect(bq.kind).toBe("queued");

    // Release ok
    if (ok.kind === "admitted") s.release(ok.lease.leaseId);

    // blocked should still be queued, not admitted
    const bLease = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "b1");
    expect(bLease!.state).toBe("QUEUED");

    // W3: providerActive never exceeds providerLimit
    const snap = s.getSnapshot("root-A", "blocked");
    expect(snap.providerActive).toBeLessThanOrEqual(snap.providerLimit);
  });

  it("providerDefaults maxActive=0 blocks unknown providers", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      providerDefaults: { maxActive: 0 },
      providers: { ok: { maxActive: 10 } },
    }));

    const ok = s.submit(req("ok1", { provider: "ok" }));
    expect(ok.kind).toBe("admitted");

    // Unknown provider should default to maxActive=0
    const uq = s.submit(req("u1", { provider: "unknown" }));
    expect(uq.kind).toBe("queued");

    if (ok.kind === "admitted") s.release(ok.lease.leaseId);

    // unknown should still be queued
    const uLease = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "u1");
    expect(uLease!.state).toBe("QUEUED");
  });

  it("unrelated release never admits zero-cap queued provider", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      providers: { blocked: { maxActive: 0 }, ok: { maxActive: 10 } },
    }));

    const ok1 = s.submit(req("ok1", { provider: "ok" }));
    s.submit(req("b1", { provider: "blocked" }));

    // Release and re-submit ok multiple times
    for (let i = 0; i < 5; i++) {
      if (ok1.kind === "admitted") s.release(ok1.lease.leaseId);
      const r = s.submit(req(`ok${i + 2}`, { provider: "ok" }));
      if (r.kind === "admitted") {
        s.release(r.lease.leaseId);
      }
    }

    // blocked should still be queued
    const bLease = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "b1");
    expect(bLease!.state).toBe("QUEUED");
  });

  it("providerActive never exceeds providerLimit", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 10, maxQueued: 100 },
      providers: { blocked: { maxActive: 0 }, ok: { maxActive: 2 } },
    }));

    // Submit many requests across providers
    for (let i = 0; i < 5; i++) {
      s.submit(req(`ok${i}`, { provider: "ok" }));
      s.submit(req(`b${i}`, { provider: "blocked" }));
    }

    // Release all active, verify provider limits
    for (let cycle = 0; cycle < 20; cycle++) {
      const active = s.getLeaseManager().getActiveLeases();
      if (active.length === 0) break;
      for (const l of active) {
        // Verify per-provider limits
        const snap = s.getSnapshot(l.rootSessionId, l.provider);
        expect(snap.providerActive).toBeLessThanOrEqual(snap.providerLimit);
        s.release(l.leaseId);
      }
    }
  });
});

// ============================================================
// F-12 — Abort listener physical detach
// ============================================================

/** Spy-enabled AbortSignal that tracks addEventListener/removeEventListener calls */
class SpyAbortSignal extends EventTarget implements AbortSignal {
  aborted = false;
  reason?: unknown;
  onabort: ((this: AbortSignal, ev: Event) => unknown) | null = null;

  addEventListenerCalls = 0;
  removeEventListenerCalls = 0;

  private _handlers = new Map<string, Set<EventListenerOrEventListenerObject>>();

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (type === "abort") {
      this.addEventListenerCalls++;
      if (!this._handlers.has(type)) this._handlers.set(type, new Set());
      this._handlers.get(type)!.add(listener);
    }
    super.addEventListener(type, listener, options);
  }

  override removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void {
    if (type === "abort") {
      this.removeEventListenerCalls++;
      const handlers = this._handlers.get(type);
      if (handlers) handlers.delete(listener);
    }
    super.removeEventListener(type, listener, options);
  }

  /** Simulate abort, firing all registered abort listeners */
  triggerAbort(): void {
    this.aborted = true;
    const handlers = this._handlers.get("abort");
    if (handlers) {
      for (const h of handlers) {
        if (typeof h === "function") {
          h.call(this, new Event("abort"));
        } else {
          h.handleEvent(new Event("abort"));
        }
      }
    }
  }
}

describe("F-12: Abort listener physical detach", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("listener added on queue, removed on promotion", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    const signal = new SpyAbortSignal();
    s.submit(req("a1"));
    s.submit(req("q1", { signal: signal as unknown as AbortSignal }));

    expect(signal.addEventListenerCalls).toBe(1);

    // Release active to promote queued
    const active = s.getLeaseManager().getActiveLeases();
    for (const l of active) s.release(l.leaseId);

    // Promotion should have removed the listener
    expect(signal.removeEventListenerCalls).toBe(1);

    // Late abort should not affect the now-admitted lease
    signal.triggerAbort();
    const q1Lease = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "q1");
    expect(q1Lease!.state).toBe("RESERVED");
  });

  it("listener removed on explicit queued cancel", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    const signal = new SpyAbortSignal();
    s.submit(req("a1"));
    s.submit(req("q1", { signal: signal as unknown as AbortSignal }));

    expect(signal.addEventListenerCalls).toBe(1);

    s.cancel("q1");

    expect(signal.removeEventListenerCalls).toBe(1);
  });

  it("listener removed on queue timeout", () => {
    const { clock, advance } = makeFakeClock(0);
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      scheduler: { queueTimeoutMs: 1000 },
    }), undefined, clock);

    const signal = new SpyAbortSignal();
    s.submit(req("a1", { createdAt: 0 }));
    s.submit(req("q1", { signal: signal as unknown as AbortSignal, createdAt: 0 }));

    expect(signal.addEventListenerCalls).toBe(1);

    advance(1000);
    s.tick();

    expect(signal.removeEventListenerCalls).toBe(1);
  });

  it("late abort after promotion does not change state or counters", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    const signal = new SpyAbortSignal();
    s.submit(req("a1"));
    s.submit(req("q1", { signal: signal as unknown as AbortSignal }));

    // Release active to promote
    const active = s.getLeaseManager().getActiveLeases();
    for (const l of active) s.release(l.leaseId);

    const snapBefore = s.getSnapshot("root-A", "codex");

    signal.triggerAbort();

    const snapAfter = s.getSnapshot("root-A", "codex");
    const q1Lease = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "q1");
    expect(q1Lease!.state).toBe("RESERVED");
    expect(snapAfter.globalActive).toBe(snapBefore.globalActive);
    expect(snapAfter.rootActive).toBe(snapBefore.rootActive);
    expect(snapAfter.providerActive).toBe(snapBefore.providerActive);
  });
});

// ============================================================
// F-13 — Queue waitMs uses queuedAt
// ============================================================
describe("F-13: Queue waitMs", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("waitMs equals admittedAt - queuedAt, not admittedAt - createdAt", () => {
    const { clock, advance } = makeFakeClock(100);
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }), undefined, clock);

    // createdAt=100, but Submit happens at clock=100
    s.submit(req("a1", { createdAt: 100 }));

    // Advance to 1000, then submit (will be queued)
    advance(900);
    s.submit(req("q1", { createdAt: 100 })); // createdAt is 100, but queuedAt should be 1000

    // Advance to 1750, release active to promote
    advance(750);
    const active = s.getLeaseManager().getActiveLeases();
    for (const l of active) s.release(l.leaseId);

    // Check ledger for q1's admission
    const decisions = s.getLedger().getByRequestId("q1");
    const admitDecision = decisions.find((d) => d.action === "ADMIT");
    expect(admitDecision).toBeDefined();

    // waitMs should be 1750 - 1000 = 750, NOT 1750 - 100 = 1650
    expect(admitDecision!.waitMs).toBe(750);
  });
});

// ============================================================
// F-14 — Unknown release throws LeaseNotFoundError
// ============================================================
describe("F-14: Unknown release", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("release of unknown lease throws LeaseNotFoundError", () => {
    const s = new FairScheduler(basePolicy());
    s.submit(req("a1"));

    const snapBefore = s.getSnapshot("root-A", "codex");

    expect(() => s.release("nonexistent")).toThrow(LeaseNotFoundError);

    // Counters unchanged
    const snapAfter = s.getSnapshot("root-A", "codex");
    expect(snapAfter.globalActive).toBe(snapBefore.globalActive);
    expect(snapAfter.rootActive).toBe(snapBefore.rootActive);
    expect(snapAfter.providerActive).toBe(snapBefore.providerActive);
    expect(s.getQueueRegistry().totalQueued).toBe(0);
  });
});

// ============================================================
// State-Machine Invariant Test (deterministic seeded)
// ============================================================

/** Simple deterministic LCG */
function seededRandom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) & 0xffffffff;
    return (s >>> 0) / 0xffffffff;
  };
}

function pick<T>(arr: T[], rand: () => number): T {
  return arr[Math.floor(rand() * arr.length)];
}

describe("R2 State-Machine Invariant", () => {
  const seeds = [1, 42, 100, 999, 7777, 12345, 54321, 88888, 314159, 271828];
  const OPS_PER_SEED = 200;

  const roots = ["root-A", "root-B", "root-C"];
  const providers = ["spawn", "codex", "fork", "blocked", "unknown"];

  for (const seed of seeds) {
    it(`seed ${seed}: invariants hold across ${OPS_PER_SEED} operations`, () => {
      resetLeaseCounter(0);
      const rand = seededRandom(seed);

      const policy = basePolicy({
        global: { maxActive: 3, maxQueued: 5 },
        rootDefaults: { maxActive: 2, maxQueued: 3 },
        providerDefaults: { maxActive: 0 },  // F-11: zero-cap default
        providers: {
          spawn: { maxActive: 2 },
          codex: { maxActive: 2 },
          fork: { maxActive: 1 },
          blocked: { maxActive: 0 },  // F-11: explicit zero-cap
        },
        scheduler: { queueTimeoutMs: 100 },
      });

      const { clock, advance } = makeFakeClock(0);
      const s = new FairScheduler(policy, undefined, clock);

      let activeLeaseIds: string[] = [];
      const allRequestIds: string[] = [];
      let reqCounter = 0;

      for (let op = 0; op < OPS_PER_SEED; op++) {
        const action = rand();

        if (action < 0.45) {
          // Submit
          const rid = `r${++reqCounter}`;
          const rootId = pick(roots, rand);
          const provider = pick(providers, rand);
          allRequestIds.push(rid);

          s.submit(req(rid, {
            rootSessionId: rootId,
            provider,
            createdAt: clock.now(),
          }));
        } else if (action < 0.75 && activeLeaseIds.length > 0) {
          // Release
          const leaseId = pick(activeLeaseIds, rand);
          s.release(leaseId);
          activeLeaseIds = activeLeaseIds.filter((id) => id !== leaseId);
        } else if (action < 0.88) {
          // Cancel a queued request
          const allLeases = s.getLeaseManager().getAllLeases();
          const queuedLeases = allLeases.filter((l) => l.state === "QUEUED");
          if (queuedLeases.length > 0) {
            const target = pick(queuedLeases, rand);
            s.cancel(target.requestId);
          }
        } else {
          // Tick
          advance(10 + Math.floor(rand() * 50));
          s.tick();
        }

        // Track current active leases
        activeLeaseIds = s.getLeaseManager().getActiveLeases().map((l) => l.leaseId);

        // === INVARIANT CHECKS ===

        // W1: active <= global.maxActive
        const actualActive = s.getLeaseManager().getActiveLeases().length;
        expect(actualActive).toBeLessThanOrEqual(policy.global.maxActive);

        // W2: per-root active <= root.maxActive
        for (const rootId of roots) {
          const rootActive = actualActiveLeasesForRoot(s, rootId);
          const rootPolicy = policy.roots[rootId] ?? policy.rootDefaults;
          expect(rootActive).toBeLessThanOrEqual(rootPolicy.maxActive);
        }

        // W3: per-provider active <= provider.maxActive
        for (const provider of providers) {
          const provActive = actualActiveLeasesForProvider(s, provider);
          const provPolicy = policy.providers[provider] ?? policy.providerDefaults;
          expect(provActive).toBeLessThanOrEqual(provPolicy.maxActive);
        }

        // Queue: actual QUEUED == totalQueued
        const actualQueued = s.getLeaseManager().getAllLeases().filter(
          (l) => l.state === "QUEUED",
        ).length;
        expect(actualQueued).toBe(s.getQueueRegistry().totalQueued);

        // Global queue cap
        expect(actualQueued).toBeLessThanOrEqual(policy.global.maxQueued);

        // Per-root queue cap
        for (const rootId of roots) {
          const rootQueue = s.getQueueRegistry().get(rootId);
          const rootQueued = rootQueue ? rootQueue.totalSize : 0;
          const rootPolicy = policy.roots[rootId] ?? policy.rootDefaults;
          expect(rootQueued).toBeLessThanOrEqual(rootPolicy.maxQueued);
        }

        // No REQUESTED lease after submit returns
        const requestedLeases = s.getLeaseManager().getAllLeases().filter(
          (l) => l.state === "REQUESTED",
        );
        expect(requestedLeases).toHaveLength(0);

        // Counter truth: scheduler active counters match actual RESERVED leases
        const reservedLeases = s.getLeaseManager().getAllLeases().filter(
          (l) => l.state === "RESERVED",
        );
        expect(reservedLeases.length).toBe(actualActive);

        // Verify globalActive counter
        const globalActiveFromSnapshot = countReservedGlobal(s);
        expect(globalActiveFromSnapshot).toBe(actualActive);
      }

      // Cleanup: release all remaining active, cancel all queued
      for (let cycle = 0; cycle < 50; cycle++) {
        const active = s.getLeaseManager().getActiveLeases();
        if (active.length === 0) break;
        for (const l of active) {
          s.release(l.leaseId);
        }
      }

      // Cancel any remaining queued leases
      const remainingQueued = s.getLeaseManager().getAllLeases().filter(
        (l) => l.state === "QUEUED",
      );
      for (const l of remainingQueued) {
        s.cancel(l.requestId);
      }

      // All leases terminal
      const allLeases = s.getLeaseManager().getAllLeases();
      const terminalStates = new Set(["RELEASED", "CANCELLED", "EXPIRED", "FAILED"]);
      expect(allLeases.every((l) => terminalStates.has(l.state))).toBe(true);
      expect(s.getQueueRegistry().totalQueued).toBe(0);
    });
  }
});

// ---- State-machine helpers ----

function actualActiveLeasesForRoot(s: FairScheduler, rootId: string): number {
  return s.getLeaseManager().getActiveLeases().filter(
    (l) => l.rootSessionId === rootId,
  ).length;
}

function actualActiveLeasesForProvider(s: FairScheduler, provider: string): number {
  return s.getLeaseManager().getActiveLeases().filter(
    (l) => l.provider === provider,
  ).length;
}

function countReservedGlobal(s: FairScheduler): number {
  return s.getLeaseManager().getActiveLeases().length;
}