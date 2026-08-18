// ============================================================
// DSH Warden — Scheduler Capacity Tests
// V01-T01 — Core Kernel & Deterministic Scheduler
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import {
  FairScheduler,
  Policy,
  AdmissionRequest,
  resetLeaseCounter,
} from "../../src/core";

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

/** Policy with high limits for non-tested dimensions */
function lenientPolicy(overrides: Partial<Policy> = {}): Policy {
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

describe("Scheduler Capacity", () => {
  beforeEach(() => {
    resetLeaseCounter(0);
  });

  describe("global hard cap", () => {
    it("admits up to global maxActive", () => {
      const scheduler = new FairScheduler(
        lenientPolicy({ global: { maxActive: 4, maxQueued: 100 } }),
      );

      for (let i = 0; i < 4; i++) {
        const result = scheduler.submit(makeRequest({ requestId: `r${i}` }));
        expect(result.kind).toBe("admitted");
      }
      // 5th should be queued
      const result = scheduler.submit(makeRequest({ requestId: "r5" }));
      expect(result.kind).toBe("queued");
    });

    it("never exceeds global maxActive", () => {
      const scheduler = new FairScheduler(
        lenientPolicy({ global: { maxActive: 4, maxQueued: 100 } }),
      );

      for (let i = 0; i < 8; i++) {
        scheduler.submit(makeRequest({ requestId: `r${i}` }));
      }
      const snap = scheduler.getSnapshot("root-A", "codex");
      expect(snap.globalActive).toBeLessThanOrEqual(4);
    });
  });

  describe("root hard cap", () => {
    it("enforces per-root maxActive", () => {
      const scheduler = new FairScheduler(
        lenientPolicy({
          global: { maxActive: 10, maxQueued: 100 },
          roots: { "root-A": { maxActive: 2, maxQueued: 100 } },
        }),
      );

      for (let i = 0; i < 2; i++) {
        const r = scheduler.submit(makeRequest({ requestId: `ra${i}` }));
        expect(r.kind).toBe("admitted");
      }
      // 3rd for root-A should queue
      const r3 = scheduler.submit(makeRequest({ requestId: "ra3" }));
      expect(r3.kind).toBe("queued");

      // root-B should still be admitted
      const rB = scheduler.submit(
        makeRequest({ requestId: "rb1", rootSessionId: "root-B" }),
      );
      expect(rB.kind).toBe("admitted");
    });
  });

  describe("provider hard cap", () => {
    it("enforces per-provider maxActive", () => {
      const scheduler = new FairScheduler(
        lenientPolicy({
          providers: { codex: { maxActive: 2 }, spawn: { maxActive: 100 } },
        }),
      );

      for (let i = 0; i < 2; i++) {
        const r = scheduler.submit(makeRequest({ requestId: `c${i}` }));
        expect(r.kind).toBe("admitted");
      }
      // 3rd codex request should queue
      const r3 = scheduler.submit(makeRequest({ requestId: "c3" }));
      expect(r3.kind).toBe("queued");

      // spawn provider should still be admitted
      const rS = scheduler.submit(
        makeRequest({ requestId: "s1", provider: "spawn" }),
      );
      expect(rS.kind).toBe("admitted");
    });
  });

  describe("release returns capacity", () => {
    it("frees capacity on release, allowing queued requests to be admitted", () => {
      const scheduler = new FairScheduler(
        lenientPolicy({ global: { maxActive: 4, maxQueued: 100 } }),
      );

      for (let i = 0; i < 4; i++) {
        const r = scheduler.submit(makeRequest({ requestId: `r${i}` }));
        expect(r.kind).toBe("admitted");
      }

      const q = scheduler.submit(makeRequest({ requestId: "queued" }));
      expect(q.kind).toBe("queued");

      const snapBefore = scheduler.getSnapshot("root-A", "codex");
      expect(snapBefore.globalActive).toBe(4);

      const activeLeases = scheduler.getLeaseManager().getActiveLeases();
      scheduler.release(activeLeases[0].leaseId);

      const allLeases = scheduler.getLeaseManager().getAllLeases();
      const admittedCount = allLeases.filter((l) => l.state === "RESERVED").length;
      expect(admittedCount).toBe(4);
    });
  });

  describe("queue bounds", () => {
    it("denies when queue is full", () => {
      const scheduler = new FairScheduler(
        lenientPolicy({
          global: { maxActive: 4, maxQueued: 100 },
          rootDefaults: { maxActive: 100, maxQueued: 5 },
        }),
      );

      for (let i = 0; i < 4; i++) {
        scheduler.submit(makeRequest({ requestId: `a${i}` }));
      }
      for (let i = 0; i < 5; i++) {
        const r = scheduler.submit(makeRequest({ requestId: `q${i}` }));
        expect(r.kind).toBe("queued");
      }
      // Next should be denied
      const denied = scheduler.submit(makeRequest({ requestId: "d1" }));
      expect(denied.kind).toBe("denied");
      expect("reason" in denied).toBe(true);
    });
  });
});