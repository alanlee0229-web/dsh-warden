// ============================================================
// DSH Warden — LeaseGate Tests (A: Runtime-Generic LeaseGate)
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import { FairScheduler } from "../../src/core/scheduler";
import { DecisionLedger } from "../../src/core/ledger";
import { LeaseGate, FakeTimer, GateShutdownError, GateTimeoutError, GateAbortedError } from "../../src/runtime";
import { AdmissionRequest, Policy } from "../../src/core/types";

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
// A1: Immediate Admission
// ============================================================
describe("A1: Immediate Admission", () => {
  it("resolves immediately when capacity is available", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const lease = await gate.acquire(makeRequest());

    expect(lease.state).toBe("RESERVED");
    expect(lease.provider).toBe("spawn");
  });

  it("resolves multiple requests while capacity lasts", async () => {
    const policy = makePolicy({ global: { maxActive: 3, maxQueued: 4 }, rootDefaults: { maxActive: 3, maxQueued: 4 }, providerDefaults: { maxActive: 3 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const l1 = await gate.acquire(makeRequest({ requestId: "req-1" }));
    const l2 = await gate.acquire(makeRequest({ requestId: "req-2" }));
    const l3 = await gate.acquire(makeRequest({ requestId: "req-3" }));

    expect(l1.state).toBe("RESERVED");
    expect(l2.state).toBe("RESERVED");
    expect(l3.state).toBe("RESERVED");
  });
});

// ============================================================
// A2: Queued Admission Wakes Without Polling
// ============================================================
describe("A2: Queued Admission Wakes Without Polling", () => {
  it("queued request resolves when capacity is released", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    // Fill the only slot
    const lease1 = await gate.acquire(makeRequest({ requestId: "req-1" }));

    // Next request should be queued
    const promise2 = gate.acquire(makeRequest({ requestId: "req-2" }));

    // Verify it's pending
    expect(gate.pendingCount).toBe(1);

    // Release the first lease
    gate.release(lease1.leaseId);

    // Second request should resolve
    const lease2 = await promise2;
    expect(lease2.state).toBe("RESERVED");
    expect(lease2.requestId).toBe("req-2");
  });
});

// ============================================================
// A3: Multiple Promotions
// ============================================================
describe("A3: Multiple Promotions", () => {
  it("releases capacity for multiple queued requests", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const lease1 = await gate.acquire(makeRequest({ requestId: "req-1" }));

    const p2 = gate.acquire(makeRequest({ requestId: "req-2" }));
    const p3 = gate.acquire(makeRequest({ requestId: "req-3" }));

    expect(gate.pendingCount).toBe(2);

    // Release and then immediately release the promoted one
    gate.release(lease1.leaseId);
    const lease2 = await p2;
    expect(lease2.state).toBe("RESERVED");

    gate.release(lease2.leaseId);
    const lease3 = await p3;
    expect(lease3.state).toBe("RESERVED");
  });
});

// ============================================================
// A4: Abort While Queued
// ============================================================
describe("A4: Abort While Queued", () => {
  it("queued request rejects when signal is aborted", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const controller = new AbortController();

    // Fill the slot
    await gate.acquire(makeRequest({ requestId: "req-1" }));

    // Queue a request with abort signal
    const promise = gate.acquire(
      makeRequest({ requestId: "req-2", signal: controller.signal }),
    );

    expect(gate.pendingCount).toBe(1);

    // Abort
    controller.abort();

    await expect(promise).rejects.toThrow(GateAbortedError);
    expect(gate.pendingCount).toBe(0);
  });
});

// ============================================================
// A5: Queue Timeout
// ============================================================
describe("A5: Queue Timeout", () => {
  it("queued request rejects on timeout using fake timer", async () => {
    const policy = makePolicy({
      global: { maxActive: 1, maxQueued: 4 },
      scheduler: { queueTimeoutMs: 100 },
    });
    const fakeTimer = new FakeTimer();
    const scheduler = new FairScheduler(policy, new DecisionLedger(), fakeTimer);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs, fakeTimer);

    // Fill the slot
    await gate.acquire(makeRequest({ requestId: "req-1" }));

    // Queue a request
    const promise = gate.acquire(makeRequest({ requestId: "req-2" }));

    expect(gate.pendingCount).toBe(1);

    // Advance past timeout
    fakeTimer.advance(150);

    await expect(promise).rejects.toThrow(GateTimeoutError);
    expect(gate.pendingCount).toBe(0);
  });
});

// ============================================================
// A6: Gate Shutdown
// ============================================================
describe("A6: Gate Shutdown", () => {
  it("rejects new acquisitions after shutdown", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    gate.shutdown();

    await expect(gate.acquire(makeRequest())).rejects.toThrow(GateShutdownError);
  });

  it("rejects queued waiters on shutdown", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    await gate.acquire(makeRequest({ requestId: "req-1" }));
    const promise = gate.acquire(makeRequest({ requestId: "req-2" }));

    expect(gate.pendingCount).toBe(1);

    gate.shutdown();

    await expect(promise).rejects.toThrow(GateShutdownError);
    expect(gate.pendingCount).toBe(0);
  });

  it("does not force-release active RESERVED leases", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const lease = await gate.acquire(makeRequest());
    expect(lease.state).toBe("RESERVED");

    gate.shutdown();

    // Lease should still be RESERVED
    const currentLease = scheduler.getLease(lease.leaseId);
    expect(currentLease?.state).toBe("RESERVED");
  });

  it("release(activeLease) remains valid after shutdown", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const lease = await gate.acquire(makeRequest());
    gate.shutdown();

    // Release should still work
    gate.release(lease.leaseId);

    const currentLease = scheduler.getLease(lease.leaseId);
    expect(currentLease?.state).toBe("RELEASED");
  });
});

// ============================================================
// A7: Timer / Listener Cleanup
// ============================================================
describe("A7: Timer / Listener Cleanup", () => {
  it("cleans up timer on promotion", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const fakeTimer = new FakeTimer();
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs, fakeTimer);

    const lease1 = await gate.acquire(makeRequest({ requestId: "req-1" }));
    const p2 = gate.acquire(makeRequest({ requestId: "req-2" }));

    // Release and promote
    gate.release(lease1.leaseId);
    await p2;

    // Timer should be cleaned up — advancing should not cause issues
    expect(() => fakeTimer.advance(10000)).not.toThrow();
  });

  it("cleans up on cancel", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const controller = new AbortController();
    await gate.acquire(makeRequest({ requestId: "req-1" }));
    const promise = gate.acquire(
      makeRequest({ requestId: "req-2", signal: controller.signal }),
    );

    controller.abort();
    await expect(promise).rejects.toThrow(GateAbortedError);
    expect(gate.pendingCount).toBe(0);
  });

  it("cleans up on shutdown", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    await gate.acquire(makeRequest({ requestId: "req-1" }));
    const promise = gate.acquire(makeRequest({ requestId: "req-2" }));

    gate.shutdown();
    await expect(promise).rejects.toThrow(GateShutdownError);
    expect(gate.pendingCount).toBe(0);
  });

  it("Gate-owned abort listener is removed on promotion (R1 regression)", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const controller = new AbortController();
    const lease1 = await gate.acquire(makeRequest({ requestId: "req-1" }));
    const p2 = gate.acquire(
      makeRequest({ requestId: "req-2", signal: controller.signal }),
    );

    expect(gate.pendingCount).toBe(1);

    // Release to promote req-2
    gate.release(lease1.leaseId);
    const lease2 = await p2;
    expect(lease2.state).toBe("RESERVED");
    expect(gate.pendingCount).toBe(0);

    // Late abort after promotion should not affect the promoted lease
    controller.abort();
    const currentLease = scheduler.getLease(lease2.leaseId);
    expect(currentLease?.state).toBe("RESERVED");
  });

  it("Gate-owned abort listener is removed on shutdown (R1 regression)", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    const controller = new AbortController();
    await gate.acquire(makeRequest({ requestId: "req-1" }));
    const promise = gate.acquire(
      makeRequest({ requestId: "req-2", signal: controller.signal }),
    );

    gate.shutdown();
    await expect(promise).rejects.toThrow(GateShutdownError);

    // Late abort after shutdown should not throw or affect state
    expect(() => controller.abort()).not.toThrow();
    expect(gate.pendingCount).toBe(0);
  });

  it("shutdown cancels all queued requests in scheduler (orphan regression)", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);

    await gate.acquire(makeRequest({ requestId: "req-1" }));
    const p2 = gate.acquire(makeRequest({ requestId: "req-2" }));
    const p3 = gate.acquire(makeRequest({ requestId: "req-3" }));

    expect(gate.pendingCount).toBe(2);

    // Shutdown should cancel orphan queued requests
    gate.shutdown();

    // Both waiters rejected
    await expect(p2).rejects.toThrow(GateShutdownError);
    await expect(p3).rejects.toThrow(GateShutdownError);
    expect(gate.pendingCount).toBe(0);

    // Verify queued leases are CANCELLED in scheduler
    const allLeases = scheduler.getLeaseManager().getAllLeases();
    const queuedLeases = allLeases.filter(l => l.state === "QUEUED");
    expect(queuedLeases.length).toBe(0);
  });
});