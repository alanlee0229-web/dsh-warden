// ============================================================
// DSH Warden — Scheduler Rate Limit Tests
// V01-T01 — Core Kernel & Deterministic Scheduler
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import {
  FairScheduler,
  Policy,
  AdmissionRequest,
  TokenBucket,
  Clock,
  resetLeaseCounter,
} from "../../src/core";

function makeFakeClock(initialTime: number = 0): { clock: Clock; advance: (ms: number) => void } {
  let current = initialTime;
  return {
    clock: { now: () => current },
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function defaultPolicy(): Policy {
  return {
    global: { maxActive: 10, maxQueued: 100 },
    rootDefaults: { maxActive: 10, maxQueued: 100 },
    providerDefaults: { maxActive: 10 },
    roots: {},
    providers: {},
    globalRate: { perMinute: 10, burst: 5 },
    rootRate: { perMinute: 20, burst: 10 },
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
    createdAt: 0,
    ...overrides,
  };
}

describe("Token Bucket", () => {
  describe("burst behavior", () => {
    it("allows up to burst tokens immediately", () => {
      const { clock } = makeFakeClock(0);
      const bucket = new TokenBucket({ perMinute: 10, burst: 5 }, clock);

      for (let i = 0; i < 5; i++) {
        expect(bucket.tryConsume()).toBe(true);
      }
      // 6th should fail
      expect(bucket.tryConsume()).toBe(false);
    });
  });

  describe("sustained limit", () => {
    it("throttles after burst is exhausted", () => {
      const { clock, advance } = makeFakeClock(0);
      // perMinute=10, burst=5
      const bucket = new TokenBucket({ perMinute: 10, burst: 5 }, clock);

      // Consume burst
      for (let i = 0; i < 5; i++) {
        expect(bucket.tryConsume()).toBe(true);
      }
      // 6th fails
      expect(bucket.tryConsume()).toBe(false);

      // Advance 6 seconds (1 token per 6 seconds at 10/min)
      advance(6000);
      expect(bucket.tryConsume()).toBe(true);
      // Next should fail
      expect(bucket.tryConsume()).toBe(false);
    });
  });

  describe("refill", () => {
    it("refills tokens over time", () => {
      const { clock, advance } = makeFakeClock(0);
      const bucket = new TokenBucket({ perMinute: 60, burst: 10 }, clock);

      // Consume all burst
      for (let i = 0; i < 10; i++) {
        bucket.tryConsume();
      }

      // Advance 1 second
      advance(1000);
      // 60/min = 1 token/sec
      expect(bucket.tryConsume()).toBe(true);
      expect(bucket.tryConsume()).toBe(false);
    });

    it("caps refill at burst", () => {
      const { clock, advance } = makeFakeClock(0);
      const bucket = new TokenBucket({ perMinute: 60, burst: 5 }, clock);

      // Advance a lot
      advance(60_000);
      // Should have refilled to burst cap, not more
      let consumed = 0;
      while (bucket.tryConsume()) {
        consumed++;
      }
      expect(consumed).toBe(5);
    });
  });
});

describe("Scheduler Rate Limiting", () => {
  it("rate limits requests when token bucket is exhausted", () => {
    const { clock, advance } = makeFakeClock(0);
    const policy = defaultPolicy();
    // Tight rate: global perMinute=2, burst=1
    policy.globalRate = { perMinute: 2, burst: 1 };
    policy.rootRate = { perMinute: 10, burst: 10 };

    const scheduler = new FairScheduler(policy, undefined, clock);

    const r1 = scheduler.submit(makeRequest({ requestId: "r1", createdAt: clock.now() }));
    expect(r1.kind).toBe("admitted");

    // Second should be rate limited
    const r2 = scheduler.submit(makeRequest({ requestId: "r2", createdAt: clock.now() }));
    expect(r2.kind).toBe("rate_limited");

    // Advance 30 seconds (1 token at 2/min)
    advance(30_000);
    const r3 = scheduler.submit(makeRequest({ requestId: "r3", createdAt: clock.now() }));
    expect(r3.kind).toBe("admitted");
  });

  it("records rate limit decisions in ledger", () => {
    const { clock } = makeFakeClock(0);
    const policy = defaultPolicy();
    policy.globalRate = { perMinute: 1, burst: 1 };

    const scheduler = new FairScheduler(policy, undefined, clock);

    scheduler.submit(makeRequest({ requestId: "r1", createdAt: clock.now() }));
    const r2 = scheduler.submit(makeRequest({ requestId: "r2", createdAt: clock.now() }));
    expect(r2.kind).toBe("rate_limited");

    const decisions = scheduler.getLedger().getByRequestId("r2");
    expect(decisions).toHaveLength(1);
    expect(decisions[0].action).toBe("DENY");
    expect(decisions[0].reason).toBe("GLOBAL_RATE");
  });
});