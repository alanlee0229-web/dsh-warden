// ============================================================
// DSH Warden — Scheduler Fairness Tests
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
    global: { maxActive: 2, maxQueued: 100 },
    rootDefaults: { maxActive: 10, maxQueued: 100 },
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

describe("Scheduler Fairness", () => {
  let scheduler: FairScheduler;
  let policy: Policy;

  beforeEach(() => {
    resetLeaseCounter(0);
    policy = defaultPolicy();
    scheduler = new FairScheduler(policy);
  });

  describe("root-level fair round robin", () => {
    it("does not starve light roots behind heavy roots", () => {
      // Submit many requests for root A, and one each for B and C
      // global maxActive = 2

      // Submit 30 requests for root A
      for (let i = 0; i < 30; i++) {
        scheduler.submit(makeRequest({ requestId: `a${i}`, rootSessionId: "root-A" }));
      }
      // Submit 1 request for root B
      scheduler.submit(makeRequest({ requestId: "b1", rootSessionId: "root-B" }));
      // Submit 1 request for root C
      scheduler.submit(makeRequest({ requestId: "c1", rootSessionId: "root-C" }));

      // Track admission order
      const admissionOrder: string[] = [];

      // Release and re-schedule repeatedly
      for (let cycle = 0; cycle < 20; cycle++) {
        const active = scheduler.getLeaseManager().getActiveLeases();
        for (const lease of active) {
          admissionOrder.push(lease.rootSessionId);
          scheduler.release(lease.leaseId);
        }
      }

      // B and C should appear early in the sequence
      const firstBIndex = admissionOrder.indexOf("root-B");
      const firstCIndex = admissionOrder.indexOf("root-C");

      expect(firstBIndex).toBeGreaterThan(-1);
      expect(firstCIndex).toBeGreaterThan(-1);
      // Neither B nor C should be after all A entries
      expect(firstBIndex).toBeLessThan(admissionOrder.length - 1);
      expect(firstCIndex).toBeLessThan(admissionOrder.length - 1);
    });

    it("alternates between roots when capacity is repeatedly released", () => {
      // Submit 5 requests per root, global maxActive = 2
      for (let i = 0; i < 5; i++) {
        scheduler.submit(makeRequest({ requestId: `a${i}`, rootSessionId: "root-A" }));
        scheduler.submit(makeRequest({ requestId: `b${i}`, rootSessionId: "root-B" }));
      }

      const admissionOrder: string[] = [];

      // Release and observe admission order
      for (let cycle = 0; cycle < 10; cycle++) {
        const active = scheduler.getLeaseManager().getActiveLeases();
        if (active.length === 0) break;
        for (const lease of active) {
          admissionOrder.push(lease.rootSessionId);
          scheduler.release(lease.leaseId);
        }
      }

      // Verify both roots appear
      expect(admissionOrder).toContain("root-A");
      expect(admissionOrder).toContain("root-B");
    });

    it("bounded starvation: repeated release eventually admits all roots", () => {
      // Heavy root A, light root B
      for (let i = 0; i < 20; i++) {
        scheduler.submit(makeRequest({ requestId: `a${i}`, rootSessionId: "root-A" }));
      }
      scheduler.submit(makeRequest({ requestId: "b1", rootSessionId: "root-B" }));

      // global maxActive = 2, so we admit 2 initially
      const initialActive = scheduler.getLeaseManager().getActiveLeases();
      expect(initialActive).toHaveLength(2);

      // Release one and check if B gets admitted within a few cycles
      let bAdmitted = false;
      for (let cycle = 0; cycle < 5; cycle++) {
        const active = scheduler.getLeaseManager().getActiveLeases();
        for (const lease of active) {
          if (lease.rootSessionId === "root-B") {
            bAdmitted = true;
          }
          scheduler.release(lease.leaseId);
        }
        if (bAdmitted) break;
      }

      expect(bAdmitted).toBe(true);
    });
  });

  describe("provider isolation", () => {
    it("codex request remains schedulable when spawn capacity is exhausted", () => {
      // Create a policy where spawn maxActive = 1
      const restrictedPolicy: Policy = {
        ...defaultPolicy(),
        providers: {
          spawn: { maxActive: 1 },
          codex: { maxActive: 10 },
        },
      };
      const sched = new FairScheduler(restrictedPolicy);

      // Fill spawn capacity
      const s1 = sched.submit(
        makeRequest({ requestId: "s1", provider: "spawn" }),
      );
      expect(s1.kind).toBe("admitted");

      // Second spawn should queue
      const s2 = sched.submit(
        makeRequest({ requestId: "s2", provider: "spawn" }),
      );
      expect(s2.kind).toBe("queued");

      // Codex request should still be admitted
      const c1 = sched.submit(
        makeRequest({ requestId: "c1", provider: "codex" }),
      );
      expect(c1.kind).toBe("admitted");
    });
  });
});