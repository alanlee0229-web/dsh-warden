// ============================================================
// DSH Warden — V01-T01-R1 Regression Tests
// Covers F-01 through F-10 from Gate Review
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import {
  FairScheduler,
  Policy,
  AdmissionRequest,
  TokenBucket,
  Clock,
  DecisionLedger,
  resetLeaseCounter,
  LeaseState,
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
// F-01 — Global queue bound is enforced
// ============================================================
describe("F-01: Global queue bound", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("one root exceeds global queue limit", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 2 },
      rootDefaults: { maxActive: 10, maxQueued: 10 },
    }));

    s.submit(req("a1"));
    expect(s.submit(req("q1")).kind).toBe("queued");
    expect(s.submit(req("q2")).kind).toBe("queued");
    // 3rd queued request should be denied (global maxQueued=2)
    expect(s.submit(req("q3")).kind).toBe("denied");
  });

  it("multiple roots collectively reach global queue limit", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 3 },
      rootDefaults: { maxActive: 10, maxQueued: 10 },
    }));

    s.submit(req("a1", { rootSessionId: "root-A" }));
    s.submit(req("qA1", { rootSessionId: "root-A" }));
    s.submit(req("qB1", { rootSessionId: "root-B" }));
    s.submit(req("qB2", { rootSessionId: "root-B" }));
    // 4th queued should be denied globally
    expect(s.submit(req("qC1", { rootSessionId: "root-C" })).kind).toBe("denied");
  });

  it("root queue limit is tighter than global", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      rootDefaults: { maxActive: 10, maxQueued: 2 },
    }));

    s.submit(req("a1"));
    s.submit(req("q1"));
    s.submit(req("q2"));
    // 3rd should be denied by root limit
    const r = s.submit(req("q3"));
    expect(r.kind).toBe("denied");
  });

  it("denied request leaves no lease artifact", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 1 },
      rootDefaults: { maxActive: 10, maxQueued: 10 },
    }));

    s.submit(req("a1"));
    s.submit(req("q1"));
    const denied = s.submit(req("d1"));
    expect(denied.kind).toBe("denied");

    // No REQUESTED lease lingering
    const allLeases = s.getLeaseManager().getAllLeases();
    const requested = allLeases.filter((l) => l.state === "REQUESTED");
    expect(requested).toHaveLength(0);
  });
});

// ============================================================
// F-02 — AbortSignal semantics
// ============================================================
describe("F-02: AbortSignal", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("pre-aborted request is never admitted", () => {
    const s = new FairScheduler(basePolicy());
    const controller = new AbortController();
    controller.abort();

    const result = s.submit(req("r1", { signal: controller.signal }));
    expect(result.kind).toBe("cancelled");
    expect("reason" in result && result.reason).toBe("REQUEST_ABORTED");

    // No capacity consumed
    const snap = s.getSnapshot("root-A", "codex");
    expect(snap.globalActive).toBe(0);
    expect(snap.rootActive).toBe(0);
    expect(snap.providerActive).toBe(0);
  });

  it("abort while queued removes from queue", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    const controller = new AbortController();
    s.submit(req("a1"));
    s.submit(req("q1", { signal: controller.signal }));

    expect(s.getQueueRegistry().totalQueued).toBe(1);

    controller.abort();
    // Need to let the microtask process
    // The abort event listener is synchronous, so it should be immediate

    expect(s.getQueueRegistry().totalQueued).toBe(0);
    const lease = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "q1");
    expect(lease!.state).toBe("CANCELLED");
  });

  it("abort then release does not admit cancelled request", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    const controller = new AbortController();
    const a1 = s.submit(req("a1"));
    s.submit(req("q1", { signal: controller.signal }));

    controller.abort();

    // Release active lease
    if (a1.kind === "admitted") {
      s.release(a1.lease.leaseId);
    }

    // q1 should NOT be admitted
    const q1Lease = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "q1");
    expect(q1Lease!.state).toBe("CANCELLED");
  });

  it("release then abort does not corrupt state", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    const controller = new AbortController();
    const a1 = s.submit(req("a1"));
    s.submit(req("q1", { signal: controller.signal }));

    // Release first
    if (a1.kind === "admitted") {
      s.release(a1.lease.leaseId);
    }

    // q1 should be admitted now
    const q1Lease = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "q1");
    expect(q1Lease!.state).toBe("RESERVED");

    // Abort after admission should not affect active lease
    controller.abort();
    expect(q1Lease!.state).toBe("RESERVED");
  });
});

// ============================================================
// F-03 — Release state safety
// ============================================================
describe("F-03: Release state safety", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("invalid release of QUEUED lease does not mutate counters", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    s.submit(req("a1"));
    const q = s.submit(req("q1"));
    expect(q.kind).toBe("queued");

    const snapBefore = s.getSnapshot("root-A", "codex");

    if (q.kind === "queued") {
      expect(() => s.release(q.lease.leaseId)).toThrow(InvalidStateTransitionError);
    }

    const snapAfter = s.getSnapshot("root-A", "codex");
    expect(snapAfter.globalActive).toBe(snapBefore.globalActive);
    expect(snapAfter.rootActive).toBe(snapBefore.rootActive);
    expect(snapAfter.providerActive).toBe(snapBefore.providerActive);
  });

  it("invalid release of CANCELLED lease does not mutate counters", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    s.submit(req("a1"));
    const q = s.submit(req("q1"));
    if (q.kind === "queued") {
      s.cancel("q1");
    }

    const snapBefore = s.getSnapshot("root-A", "codex");

    if (q.kind === "queued") {
      expect(() => s.release(q.lease.leaseId)).toThrow(InvalidStateTransitionError);
    }

    const snapAfter = s.getSnapshot("root-A", "codex");
    expect(snapAfter.globalActive).toBe(snapBefore.globalActive);
    expect(snapAfter.rootActive).toBe(snapBefore.rootActive);
    expect(snapAfter.providerActive).toBe(snapBefore.providerActive);
  });
});

// ============================================================
// F-04 — No denied REQUESTED lease leak
// ============================================================
describe("F-04: No denied lease leak", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("denied request creates no lease", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 1 },
      rootDefaults: { maxActive: 10, maxQueued: 1 },
    }));

    s.submit(req("a1"));
    s.submit(req("q1"));
    s.submit(req("d1"));

    const allLeases = s.getLeaseManager().getAllLeases();
    // Only 2 leases: admitted + queued
    expect(allLeases).toHaveLength(2);
    const nonTerminal = allLeases.filter((l) => !["RELEASED", "CANCELLED", "EXPIRED", "FAILED"].includes(l.state));
    // All non-terminal leases should be RESERVED or QUEUED
    expect(nonTerminal.every((l) => l.state === "RESERVED" || l.state === "QUEUED")).toBe(true);
  });
});

// ============================================================
// F-05 — Root token bucket uses injected clock
// ============================================================
describe("F-05: Root token bucket clock", () => {
  it("root bucket refills with fake clock", () => {
    const { clock, advance } = makeFakeClock(0);
    const policy = basePolicy({
      globalRate: { perMinute: 1000, burst: 100 },
      rootRate: { perMinute: 60, burst: 1 },
    });

    const s = new FairScheduler(policy, undefined, clock);

    // First request consumes burst
    const r1 = s.submit(req("a1"));
    expect(r1.kind).toBe("admitted");

    // Second should be rate limited
    const r2 = s.submit(req("a2"));
    expect(r2.kind).toBe("rate_limited");
    expect("reason" in r2 && r2.reason).toBe("ROOT_RATE");

    // Advance 1 second (1 token at 60/min)
    advance(1000);

    // Third should now be allowed
    const r3 = s.submit(req("a3"));
    expect(r3.kind).toBe("admitted");
  });
});

// ============================================================
// F-06 — All-or-nothing rate consumption
// ============================================================
describe("F-06: All-or-nothing rate consumption", () => {
  it("root failure does not drain global budget", () => {
    const { clock } = makeFakeClock(0);
    const policy = basePolicy({
      globalRate: { perMinute: 0, burst: 3 },
      rootRate: { perMinute: 0, burst: 1 },
    });

    const s = new FairScheduler(policy, undefined, clock);

    // A1: allowed (consumes global + root)
    const a1 = s.submit(req("a1", { rootSessionId: "root-A" }));
    expect(a1.kind).toBe("admitted");

    // A2: ROOT_RATE (root-A burst exhausted)
    const a2 = s.submit(req("a2", { rootSessionId: "root-A" }));
    expect(a2.kind).toBe("rate_limited");
    expect("reason" in a2 && a2.reason).toBe("ROOT_RATE");

    // A3: ROOT_RATE again
    const a3 = s.submit(req("a3", { rootSessionId: "root-A" }));
    expect(a3.kind).toBe("rate_limited");

    // B1: should still have global capacity (root-B has its own burst)
    const b1 = s.submit(req("b1", { rootSessionId: "root-B" }));
    expect(b1.kind).toBe("admitted");
  });
});

// ============================================================
// F-07 — Auditable duplicate release
// ============================================================
describe("F-07: Auditable duplicate release", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("duplicate release records DUPLICATE_RELEASE in ledger", () => {
    const s = new FairScheduler(basePolicy());

    const r = s.submit(req("a1"));
    expect(r.kind).toBe("admitted");

    if (r.kind === "admitted") {
      s.release(r.lease.leaseId);
      // Second release
      s.release(r.lease.leaseId);
    }

    const decisions = s.getLedger().getByRequestId("a1");
    const duplicateDecisions = decisions.filter((d) => d.reason === "DUPLICATE_RELEASE");
    expect(duplicateDecisions).toHaveLength(1);
  });

  it("duplicate release does not mutate counters", () => {
    const s = new FairScheduler(basePolicy());

    const r = s.submit(req("a1"));
    expect(r.kind).toBe("admitted");

    if (r.kind === "admitted") {
      s.release(r.lease.leaseId);
      const snapAfterFirst = s.getSnapshot("root-A", "codex");
      expect(snapAfterFirst.globalActive).toBe(0);

      // Second release
      s.release(r.lease.leaseId);
      const snapAfterSecond = s.getSnapshot("root-A", "codex");
      expect(snapAfterSecond.globalActive).toBe(0);
      expect(snapAfterSecond.rootActive).toBe(0);
      expect(snapAfterSecond.providerActive).toBe(0);
    }
  });
});

// ============================================================
// F-08 — Queue timeout / tick()
// ============================================================
describe("F-08: Queue timeout", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("just-before timeout remains queued", () => {
    const { clock, advance } = makeFakeClock(0);
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      scheduler: { queueTimeoutMs: 5000 },
    }), undefined, clock);

    s.submit(req("a1", { createdAt: 0 }));
    s.submit(req("q1", { createdAt: 0 }));

    // Advance 4 seconds (just before timeout)
    advance(4000);
    s.tick();

    const q1 = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "q1");
    expect(q1!.state).toBe("QUEUED");
  });

  it("at timeout expires queued lease", () => {
    const { clock, advance } = makeFakeClock(0);
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      scheduler: { queueTimeoutMs: 5000 },
    }), undefined, clock);

    s.submit(req("a1", { createdAt: 0 }));
    s.submit(req("q1", { createdAt: 0 }));

    // Advance 5 seconds (at timeout)
    advance(5000);
    s.tick();

    const q1 = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "q1");
    expect(q1!.state).toBe("EXPIRED");
  });

  it("expired request never later admits", () => {
    const { clock, advance } = makeFakeClock(0);
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      scheduler: { queueTimeoutMs: 5000 },
    }), undefined, clock);

    s.submit(req("a1", { createdAt: 0 }));
    s.submit(req("q1", { createdAt: 0 }));

    advance(5000);
    s.tick();

    // Release active, check q1 is not admitted
    const active = s.getLeaseManager().getActiveLeases();
    for (const lease of active) {
      s.release(lease.leaseId);
    }

    const q1 = s.getLeaseManager().getAllLeases().find((l) => l.requestId === "q1");
    expect(q1!.state).toBe("EXPIRED");
  });

  it("tick records QUEUE_TIMEOUT in ledger", () => {
    const { clock, advance } = makeFakeClock(0);
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
      scheduler: { queueTimeoutMs: 5000 },
    }), undefined, clock);

    s.submit(req("a1", { createdAt: 0 }));
    s.submit(req("q1", { createdAt: 0 }));

    advance(5000);
    s.tick();

    const decisions = s.getLedger().getByRequestId("q1");
    const timeoutDecision = decisions.find((d) => d.reason === "QUEUE_TIMEOUT");
    expect(timeoutDecision).toBeDefined();
    expect(timeoutDecision!.action).toBe("CANCEL");
  });
});

// ============================================================
// F-09 — Correct Decision Ledger reasons
// ============================================================
describe("F-09: Decision Ledger reasons", () => {
  beforeEach(() => resetLeaseCounter(0));

  it("admitted request records CAPACITY_AVAILABLE", () => {
    const s = new FairScheduler(basePolicy());
    s.submit(req("a1"));

    const decisions = s.getLedger().getByRequestId("a1");
    const admitDecision = decisions.find((d) => d.action === "ADMIT");
    expect(admitDecision).toBeDefined();
    expect(admitDecision!.reason).toBe("CAPACITY_AVAILABLE");
  });

  it("queued request records actual blocking reason (GLOBAL_CAPACITY)", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 1, maxQueued: 10 },
    }));

    s.submit(req("a1"));
    s.submit(req("q1"));

    const decisions = s.getLedger().getByRequestId("q1");
    const queueDecision = decisions.find((d) => d.action === "QUEUE");
    expect(queueDecision).toBeDefined();
    expect(queueDecision!.reason).toBe("GLOBAL_CAPACITY");
  });

  it("queued request records ROOT_CAPACITY when root is the blocker", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 10, maxQueued: 10 },
      roots: { "root-A": { maxActive: 1, maxQueued: 10 } },
    }));

    s.submit(req("a1"));
    s.submit(req("q1"));

    const decisions = s.getLedger().getByRequestId("q1");
    const queueDecision = decisions.find((d) => d.action === "QUEUE");
    expect(queueDecision).toBeDefined();
    expect(queueDecision!.reason).toBe("ROOT_CAPACITY");
  });

  it("queued request records PROVIDER_CAPACITY when provider is the blocker", () => {
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 10, maxQueued: 10 },
      providers: { codex: { maxActive: 1 } },
    }));

    s.submit(req("a1"));
    s.submit(req("q1"));

    const decisions = s.getLedger().getByRequestId("q1");
    const queueDecision = decisions.find((d) => d.action === "QUEUE");
    expect(queueDecision).toBeDefined();
    expect(queueDecision!.reason).toBe("PROVIDER_CAPACITY");
  });
});

// ============================================================
// F-10 / W9 — Ledger observational invariance
// ============================================================
describe("W9: Ledger observational invariance", () => {
  it("identical workload produces identical scheduler outcomes regardless of ledger capacity", () => {
    // Run identical workload with different ledger implementations
    const workload = () => {
      resetLeaseCounter(0);
      const ledger1 = new DecisionLedger(undefined, 1); // tiny ledger
      const ledger2 = new DecisionLedger(undefined, 10000); // large ledger

      const s1 = new FairScheduler(basePolicy({
        global: { maxActive: 2, maxQueued: 10 },
      }), ledger1);
      const s2 = new FairScheduler(basePolicy({
        global: { maxActive: 2, maxQueued: 10 },
      }), ledger2);

      // Submit identical workload
      const ids = ["a", "b", "c", "d", "e", "f"];
      for (const id of ids) {
        s1.submit(req(id));
        s2.submit(req(id));
      }

      // Release all and collect outcomes
      const outcomes1: string[] = [];
      const outcomes2: string[] = [];

      for (let cycle = 0; cycle < 10; cycle++) {
        const active1 = s1.getLeaseManager().getActiveLeases();
        const active2 = s2.getLeaseManager().getActiveLeases();
        if (active1.length === 0 && active2.length === 0) break;

        for (const l of active1) {
          outcomes1.push(`${l.requestId}:${l.state}`);
          s1.release(l.leaseId);
        }
        for (const l of active2) {
          outcomes2.push(`${l.requestId}:${l.state}`);
          s2.release(l.leaseId);
        }
      }

      // Final state check
      const all1 = s1.getLeaseManager().getAllLeases();
      const all2 = s2.getLeaseManager().getAllLeases();
      for (const l of all1) {
        outcomes1.push(`${l.requestId}:${l.state}`);
      }
      for (const l of all2) {
        outcomes2.push(`${l.requestId}:${l.state}`);
      }

      return { outcomes1: outcomes1.sort(), outcomes2: outcomes2.sort() };
    };

    const result = workload();
    expect(result.outcomes1).toEqual(result.outcomes2);
  });

  it("ledger recording does not alter scheduler decisions", () => {
    resetLeaseCounter(0);
    // Ledger with capacity 0 (drops all entries immediately)
    const tinyLedger = new DecisionLedger(undefined, 0);
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 2, maxQueued: 10 },
    }), tinyLedger);

    const results = [];
    for (let i = 0; i < 6; i++) {
      results.push(s.submit(req(`r${i}`)).kind);
    }

    // Should have admitted 2, queued 4
    expect(results.filter((r) => r === "admitted")).toHaveLength(2);
    expect(results.filter((r) => r === "queued")).toHaveLength(4);

    // Release and verify all settle
    for (let cycle = 0; cycle < 10; cycle++) {
      const active = s.getLeaseManager().getActiveLeases();
      if (active.length === 0) break;
      for (const l of active) s.release(l.leaseId);
    }

    const allLeases = s.getLeaseManager().getAllLeases();
    const terminalStates = new Set(["RELEASED", "CANCELLED", "EXPIRED", "FAILED"]);
    expect(allLeases.every((l) => terminalStates.has(l.state))).toBe(true);
  });
});

// ============================================================
// Additional stress: global queue stress
// ============================================================
describe("R1 Stress: Global queue cap", () => {
  it("queue never exceeds global maxQueued with overflow denied cleanly", () => {
    resetLeaseCounter(0);
    const s = new FairScheduler(basePolicy({
      global: { maxActive: 2, maxQueued: 3 },
      rootDefaults: { maxActive: 10, maxQueued: 10 },
    }));

    for (let i = 0; i < 20; i++) {
      s.submit(req(`r${i}`, { rootSessionId: `root-${i % 3}` }));
    }

    // Queue should never exceed global maxQueued
    expect(s.getQueueRegistry().totalQueued).toBeLessThanOrEqual(3);

    // Release all and verify all settle cleanly
    for (let cycle = 0; cycle < 30; cycle++) {
      const active = s.getLeaseManager().getActiveLeases();
      if (active.length === 0) break;
      for (const l of active) s.release(l.leaseId);
    }

    const allLeases = s.getLeaseManager().getAllLeases();
    const terminalStates = new Set(["RELEASED", "CANCELLED", "EXPIRED", "FAILED"]);
    // All created leases (admitted + queued) should be terminal
    expect(allLeases.every((l) => terminalStates.has(l.state))).toBe(true);

    // No REQUESTED lease remains
    const requested = allLeases.filter((l) => l.state === "REQUESTED");
    expect(requested).toHaveLength(0);

    // Queue returns to zero
    expect(s.getQueueRegistry().totalQueued).toBe(0);
  });
});