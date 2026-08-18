// ============================================================
// DSH Warden — Lease Manager Tests
// V01-T01 — Core Kernel & Deterministic Scheduler
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import {
  LeaseManager,
  resetLeaseCounter,
  AdmissionRequest,
  Lease,
  LeaseState,
  LeaseNotFoundError,
  InvalidStateTransitionError,
} from "../../src/core";

function makeRequest(overrides: Partial<AdmissionRequest> = {}): AdmissionRequest {
  return {
    requestId: "req-1",
    rootSessionId: "root-A",
    parentSessionId: "parent-1",
    provider: "codex",
    kind: "one-shot",
    createdAt: 1000,
    ...overrides,
  };
}

describe("LeaseManager", () => {
  let lm: LeaseManager;

  beforeEach(() => {
    resetLeaseCounter(0);
    lm = new LeaseManager();
  });

  describe("lease creation", () => {
    it("creates a lease in REQUESTED state", () => {
      const req = makeRequest();
      const lease = lm.createLease(req);

      expect(lease.state).toBe("REQUESTED");
      expect(lease.requestId).toBe("req-1");
      expect(lease.rootSessionId).toBe("root-A");
      expect(lease.provider).toBe("codex");
      expect(lease.leaseId).toBe("lease_1");
    });

    it("assigns unique lease IDs", () => {
      const l1 = lm.createLease(makeRequest({ requestId: "r1" }));
      const l2 = lm.createLease(makeRequest({ requestId: "r2" }));
      expect(l1.leaseId).not.toBe(l2.leaseId);
    });
  });

  describe("state transitions", () => {
    it("REQUESTED -> QUEUED", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "QUEUED", { queuedAt: 2000 });
      expect(lm.getLease(lease.leaseId)!.state).toBe("QUEUED");
      expect(lm.getLease(lease.leaseId)!.queuedAt).toBe(2000);
    });

    it("QUEUED -> RESERVED", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "QUEUED");
      lm.transition(lease.leaseId, "RESERVED", { admittedAt: 3000 });
      expect(lm.getLease(lease.leaseId)!.state).toBe("RESERVED");
      expect(lm.getLease(lease.leaseId)!.admittedAt).toBe(3000);
    });

    it("RESERVED -> RELEASED", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "QUEUED");
      lm.transition(lease.leaseId, "RESERVED");
      lm.release(lease.leaseId, "NORMAL_RELEASE", 4000);
      expect(lm.getLease(lease.leaseId)!.state).toBe("RELEASED");
      expect(lm.getLease(lease.leaseId)!.releaseReason).toBe("NORMAL_RELEASE");
      expect(lm.getLease(lease.leaseId)!.releasedAt).toBe(4000);
    });

    it("REQUESTED -> CANCELLED", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "CANCELLED");
      expect(lm.getLease(lease.leaseId)!.state).toBe("CANCELLED");
    });

    it("QUEUED -> CANCELLED", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "QUEUED");
      lm.transition(lease.leaseId, "CANCELLED");
      expect(lm.getLease(lease.leaseId)!.state).toBe("CANCELLED");
    });

    it("throws on invalid transition", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "QUEUED");
      lm.transition(lease.leaseId, "RESERVED");
      lm.release(lease.leaseId);

      expect(() => lm.transition(lease.leaseId, "QUEUED")).toThrow(
        InvalidStateTransitionError,
      );
    });
  });

  describe("duplicate release", () => {
    it("idempotent: duplicate release returns same lease without error", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "QUEUED");
      lm.transition(lease.leaseId, "RESERVED");

      const r1 = lm.release(lease.leaseId, "NORMAL_RELEASE", 4000);
      expect(r1.state).toBe("RELEASED");

      // Second release — idempotent, no error
      const r2 = lm.release(lease.leaseId, "NORMAL_RELEASE", 5000);
      expect(r2.state).toBe("RELEASED");
      // Timestamp should not change on idempotent call
      expect(r2.releasedAt).toBe(4000);
    });
  });

  describe("error handling", () => {
    it("throws LeaseNotFoundError for unknown lease", () => {
      expect(lm.getLease("nonexistent")).toBeUndefined();
      expect(() => lm.transition("nonexistent", "QUEUED")).toThrow(
        LeaseNotFoundError,
      );
    });

    it("throws InvalidStateTransitionError for invalid transition from RELEASED", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "QUEUED");
      lm.transition(lease.leaseId, "RESERVED");
      lm.release(lease.leaseId);

      expect(() => lm.transition(lease.leaseId, "RESERVED")).toThrow(
        InvalidStateTransitionError,
      );
    });
  });

  describe("active leases", () => {
    it("getActiveLeases returns only RESERVED leases", () => {
      const l1 = lm.createLease(makeRequest({ requestId: "r1" }));
      const l2 = lm.createLease(makeRequest({ requestId: "r2" }));
      lm.transition(l1.leaseId, "QUEUED");
      lm.transition(l1.leaseId, "RESERVED");
      lm.transition(l2.leaseId, "QUEUED");

      const active = lm.getActiveLeases();
      expect(active).toHaveLength(1);
      expect(active[0].leaseId).toBe(l1.leaseId);
    });
  });

  describe("isTerminal", () => {
    it("returns true for terminal states", () => {
      const lease = lm.createLease(makeRequest());
      expect(lm.isTerminal(lease.leaseId)).toBe(false);

      lm.transition(lease.leaseId, "CANCELLED");
      expect(lm.isTerminal(lease.leaseId)).toBe(true);
    });

    it("CANCELLED is terminal", () => {
      const lease = lm.createLease(makeRequest());
      lm.transition(lease.leaseId, "CANCELLED");
      expect(lm.isTerminal(lease.leaseId)).toBe(true);
    });
  });
});