// ============================================================
// DSH Warden — Scheduler Stress Test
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
    global: { maxActive: 4, maxQueued: 100 },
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

describe("Scheduler Stress Test", () => {
  let scheduler: FairScheduler;
  let policy: Policy;

  beforeEach(() => {
    resetLeaseCounter(0);
    policy = defaultPolicy();
    scheduler = new FairScheduler(policy);
  });

  it("56 requests, global maxActive=4: maxObservedActive <= 4", () => {
    const roots = ["root-A", "root-B", "root-C"];
    const providers = ["codex", "spawn"];

    let maxObservedActive = 0;
    const allRequestIds: string[] = [];

    // Submit 56 requests across multiple roots and providers
    for (let i = 0; i < 56; i++) {
      const rootId = roots[i % roots.length];
      const provider = providers[i % providers.length];
      const requestId = `req-${i}`;
      allRequestIds.push(requestId);

      scheduler.submit(
        makeRequest({
          requestId,
          rootSessionId: rootId,
          provider,
        }),
      );

      const active = scheduler.getLeaseManager().getActiveLeases().length;
      if (active > maxObservedActive) {
        maxObservedActive = active;
      }
    }

    // Assert max observed active never exceeded 4
    expect(maxObservedActive).toBeLessThanOrEqual(4);

    // Release all active leases in cycles
    for (let cycle = 0; cycle < 60; cycle++) {
      const active = scheduler.getLeaseManager().getActiveLeases();
      if (active.length === 0) break;

      for (const lease of active) {
        scheduler.release(lease.leaseId);
      }

      const currentActive = scheduler.getLeaseManager().getActiveLeases().length;
      if (currentActive > maxObservedActive) {
        maxObservedActive = currentActive;
      }
    }

    expect(maxObservedActive).toBeLessThanOrEqual(4);

    // All settled requests have a valid terminal outcome
    const allLeases = scheduler.getLeaseManager().getAllLeases();
    expect(allLeases.length).toBe(56);

    const terminalStates = new Set(["RELEASED", "CANCELLED", "EXPIRED", "FAILED"]);
    for (const lease of allLeases) {
      expect(terminalStates.has(lease.state)).toBe(true);
    }

    // No active lease remains after cleanup
    const activeAfter = scheduler.getLeaseManager().getActiveLeases();
    expect(activeAfter).toHaveLength(0);

    // Queue size returns to zero
    expect(scheduler.getQueueRegistry().totalQueued).toBe(0);
  });
});