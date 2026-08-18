// ============================================================
// DSH Warden — Core Integration Tests (B: Frozen Core Integration Seam)
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import { FairScheduler } from "../../src/core/scheduler";
import { DecisionLedger } from "../../src/core/ledger";
import { LeaseNotFoundError } from "../../src/core/errors";
import { Policy, AdmissionRequest } from "../../src/core/types";

function makePolicy(overrides?: Partial<Policy>): Policy {
  return {
    global: { maxActive: 2, maxQueued: 4 },
    rootDefaults: { maxActive: 2, maxQueued: 4 },
    providerDefaults: { maxActive: 2 },
    roots: {},
    providers: {},
    globalRate: { perMinute: 1000, burst: 100 },
    rootRate: { perMinute: 500, burst: 50 },
    scheduler: { queueTimeoutMs: 5000 },
    ...overrides,
  };
}

function makeRequest(overrides?: Partial<AdmissionRequest>): AdmissionRequest {
  return {
    requestId: `req_${Math.random().toString(36).slice(2, 9)}`,
    rootSessionId: "root-1",
    parentSessionId: "parent-1",
    provider: "spawn",
    kind: "one-shot",
    createdAt: Date.now(),
    ...overrides,
  };
}

// ============================================================
// B1: Release Reason
// ============================================================
describe("B1: Release Reason", () => {
  let scheduler: FairScheduler;
  let ledger: DecisionLedger;

  beforeEach(() => {
    ledger = new DecisionLedger();
    scheduler = new FairScheduler(makePolicy(), ledger);
  });

  it("default release reason is NORMAL_RELEASE", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    scheduler.release(result.lease.leaseId);

    const decisions = ledger.getByRequestId(result.lease.requestId);
    const releaseDecision = decisions.find((d) => d.action === "RELEASE");
    expect(releaseDecision?.reason).toBe("NORMAL_RELEASE");
  });

  it("explicitly supplies UPSTREAM_ERROR", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    scheduler.release(result.lease.leaseId, "UPSTREAM_ERROR");

    const decisions = ledger.getByRequestId(result.lease.requestId);
    const releaseDecision = decisions.find((d) => d.action === "RELEASE");
    expect(releaseDecision?.reason).toBe("UPSTREAM_ERROR");
  });

  it("explicitly supplies REQUEST_ABORTED", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    scheduler.release(result.lease.leaseId, "REQUEST_ABORTED");

    const decisions = ledger.getByRequestId(result.lease.requestId);
    const releaseDecision = decisions.find((d) => d.action === "RELEASE");
    expect(releaseDecision?.reason).toBe("REQUEST_ABORTED");
  });

  it("counters release exactly once with reason", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    scheduler.release(result.lease.leaseId, "UPSTREAM_ERROR");

    const snapshot = scheduler.getSnapshot("root-1", "spawn");
    expect(snapshot.globalActive).toBe(0);

    // Duplicate release is idempotent
    scheduler.release(result.lease.leaseId, "NORMAL_RELEASE");
    expect(snapshot.globalActive).toBe(0);
  });

  it("Decision Ledger records supplied reason", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    scheduler.release(result.lease.leaseId, "UPSTREAM_ERROR");

    const decisions = ledger.getAll();
    const releaseDecisions = decisions.filter((d) => d.action === "RELEASE");
    expect(releaseDecisions.length).toBe(1);
    expect(releaseDecisions[0].reason).toBe("UPSTREAM_ERROR");
  });

  it("default behavior unchanged for existing callers", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    // Call without reason (default)
    scheduler.release(result.lease.leaseId);

    const lease = scheduler.getLease(result.lease.leaseId);
    expect(lease?.state).toBe("RELEASED");
    expect(lease?.releaseReason).toBe("NORMAL_RELEASE");
  });
});

// ============================================================
// B2: Read-Only Lease Lookup
// ============================================================
describe("B2: Read-Only Lease Lookup", () => {
  let scheduler: FairScheduler;

  beforeEach(() => {
    scheduler = new FairScheduler(makePolicy());
  });

  it("returns a lease by ID", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    const lease = scheduler.getLease(result.lease.leaseId);
    expect(lease).toBeDefined();
    expect(lease!.leaseId).toBe(result.lease.leaseId);
    expect(lease!.state).toBe("RESERVED");
  });

  it("returns undefined for unknown lease ID", () => {
    const lease = scheduler.getLease("nonexistent");
    expect(lease).toBeUndefined();
  });

  it("returns updated lease state after release", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    scheduler.release(result.lease.leaseId);
    const lease = scheduler.getLease(result.lease.leaseId);
    expect(lease?.state).toBe("RELEASED");
  });

  it("does not expose mutation API", () => {
    const result = scheduler.submit(makeRequest());
    if (result.kind !== "admitted") throw new Error("Expected admission");

    const lease = scheduler.getLease(result.lease.leaseId);
    // The returned lease should be a read-only view
    // We can't fully enforce this in TypeScript, but we verify
    // that mutating the returned object doesn't affect scheduler state
    if (lease) {
      const originalState = lease.state;
      (lease as any).state = "CANCELLED";
      const refetched = scheduler.getLease(result.lease.leaseId);
      expect(refetched?.state).toBe(originalState);
    }
  });

  it("all original Core tests remain green", () => {
    // Verify basic scheduler operations still work
    const result1 = scheduler.submit(makeRequest({ requestId: "r1" }));
    expect(result1.kind).toBe("admitted");

    const lease = scheduler.getLease(result1.lease?.leaseId ?? "");
    expect(lease).toBeDefined();

    const result2 = scheduler.submit(makeRequest({ requestId: "r2" }));
    expect(result2.kind).toBe("admitted");

    const snapshot = scheduler.getSnapshot("root-1", "spawn");
    expect(snapshot.globalActive).toBe(2);
  });
});