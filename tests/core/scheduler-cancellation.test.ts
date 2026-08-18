// ============================================================
// DSH Warden — Scheduler Cancellation Tests
// V01-T01 — Core Kernel & Deterministic Scheduler
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import {
  FairScheduler,
  Policy,
  AdmissionRequest,
  resetLeaseCounter,
} from "../../src/core";

function defaultPolicy(): Policy {
  return {
    global: { maxActive: 2, maxQueued: 10 },
    rootDefaults: { maxActive: 10, maxQueued: 10 },
    providerDefaults: { maxActive: 10 },
    roots: {},
    providers: {},
    globalRate: { perMinute: 10000, burst: 1000 },
    rootRate: { perMinute: 10000, burst: 1000 },
    scheduler: { queueTimeoutMs: 60_000 },
  };
}

function makeRequest(
  overrides: Partial<AdmissionRequest> & { requestId: string },
): AdmissionRequest {
  return {
    rootSessionId: "root-A",
    parentSessionId: "parent-1",
    provider: "codex",
    kind: "one-shot",
    createdAt: 1000,
    ...overrides,
  };
}

describe("Scheduler Cancellation", () => {
  let scheduler: FairScheduler;
  let policy: Policy;

  beforeEach(() => {
    resetLeaseCounter(0);
    policy = defaultPolicy();
    scheduler = new FairScheduler(policy);
  });

  describe("queued cancellation", () => {
    it("removes request from queue", () => {
      // Fill active capacity
      scheduler.submit(makeRequest({ requestId: "a1" }));
      scheduler.submit(makeRequest({ requestId: "a2" }));

      // Queue a request
      const q = scheduler.submit(makeRequest({ requestId: "q1" }));
      expect(q.kind).toBe("queued");

      const totalBefore = scheduler.getQueueRegistry().totalQueued;
      expect(totalBefore).toBe(1);

      // Cancel it
      const cancelled = scheduler.cancel("q1");
      expect(cancelled).toBe(true);

      const totalAfter = scheduler.getQueueRegistry().totalQueued;
      expect(totalAfter).toBe(0);
    });

    it("records CANCELLED decision in ledger", () => {
      scheduler.submit(makeRequest({ requestId: "a1" }));
      scheduler.submit(makeRequest({ requestId: "a2" }));
      scheduler.submit(makeRequest({ requestId: "q1" }));

      scheduler.cancel("q1");

      const decisions = scheduler.getLedger().getByRequestId("q1");
      const cancelDecision = decisions.find((d) => d.action === "CANCEL");
      expect(cancelDecision).toBeDefined();
      expect(cancelDecision!.reason).toBe("REQUEST_ABORTED");
    });

    it("cancelled request is never admitted", () => {
      scheduler.submit(makeRequest({ requestId: "a1" }));
      scheduler.submit(makeRequest({ requestId: "a2" }));
      scheduler.submit(makeRequest({ requestId: "q1" }));

      scheduler.cancel("q1");

      // Release active leases
      const active = scheduler.getLeaseManager().getActiveLeases();
      for (const lease of active) {
        scheduler.release(lease.leaseId);
      }

      // Check that q1 was never admitted
      const allLeases = scheduler.getLeaseManager().getAllLeases();
      const q1Lease = allLeases.find((l) => l.requestId === "q1");
      expect(q1Lease).toBeDefined();
      expect(q1Lease!.state).toBe("CANCELLED");
    });

    it("no zombie queue entry after cancellation", () => {
      scheduler.submit(makeRequest({ requestId: "a1" }));
      scheduler.submit(makeRequest({ requestId: "a2" }));
      scheduler.submit(makeRequest({ requestId: "q1" }));
      scheduler.submit(makeRequest({ requestId: "q2" }));

      scheduler.cancel("q1");

      // Only q2 should remain in queue
      expect(scheduler.getQueueRegistry().totalQueued).toBe(1);
    });
  });

  describe("cancellation racing with release", () => {
    it("cancel after release does not affect admitted lease", () => {
      const r1 = scheduler.submit(makeRequest({ requestId: "a1" }));
      expect(r1.kind).toBe("admitted");

      // Cannot cancel an admitted request
      const result = scheduler.cancel("a1");
      expect(result).toBe(false);

      // Lease should still be active
      expect(
        scheduler.getLeaseManager().getLease("lease_1")!.state,
      ).toBe("RESERVED");
    });

    it("cancel + release does not double-settle", () => {
      scheduler.submit(makeRequest({ requestId: "a1" }));
      scheduler.submit(makeRequest({ requestId: "a2" }));
      const q = scheduler.submit(makeRequest({ requestId: "q1" }));
      expect(q.kind).toBe("queued");

      // Cancel the queued request
      scheduler.cancel("q1");

      // Release an active lease
      const active = scheduler.getLeaseManager().getActiveLeases();
      scheduler.release(active[0].leaseId);

      // q1 should NOT be admitted (it was cancelled)
      const q1Lease = scheduler.getLeaseManager().getAllLeases().find(
        (l) => l.requestId === "q1",
      );
      expect(q1Lease!.state).toBe("CANCELLED");
    });
  });

  describe("no capacity leak on cancellation", () => {
    it("cancellation does not affect active counters", () => {
      scheduler.submit(makeRequest({ requestId: "a1" }));
      scheduler.submit(makeRequest({ requestId: "a2" }));

      const snapBefore = scheduler.getSnapshot("root-A", "codex");

      scheduler.submit(makeRequest({ requestId: "q1" }));
      scheduler.cancel("q1");

      const snapAfter = scheduler.getSnapshot("root-A", "codex");
      expect(snapAfter.globalActive).toBe(snapBefore.globalActive);
      expect(snapAfter.rootActive).toBe(snapBefore.rootActive);
      expect(snapAfter.providerActive).toBe(snapBefore.providerActive);
    });
  });
});