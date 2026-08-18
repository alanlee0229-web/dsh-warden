// ============================================================
// DSH Warden — Provider Proxy Tests (D)
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { describe, it, expect, beforeEach, vi } from "vitest";
import { FairScheduler } from "../../src/core/scheduler";
import { DecisionLedger } from "../../src/core/ledger";
import { Policy } from "../../src/core/types";
import { LeaseGate } from "../../src/runtime/lease-gate";
import { FakeTimer } from "../../src/runtime/timer";
import { WardenOneShotProvider } from "../../src/dsh/provider-proxy";
import { RootSessionResolver } from "../../src/dsh/root-resolver";
import { SubagentProvider, SubagentRun, ResolvedSubagentStartRequest, AgentContext, AgentRuntimeAccess } from "../../src/dsh/types";
import { GateAbortedError } from "../../src/runtime/errors";
import { UpstreamDisposeError } from "../../src/dsh/errors";

function makePolicy(overrides?: Partial<Policy>): Policy {
  return {
    global: { maxActive: 2, maxQueued: 4 },
    rootDefaults: { maxActive: 2, maxQueued: 4 },
    providerDefaults: { maxActive: 2 },
    roots: {},
    providers: { spawn: { maxActive: 2 } },
    globalRate: { perMinute: 1000, burst: 100 },
    rootRate: { perMinute: 500, burst: 50 },
    scheduler: { queueTimeoutMs: 5000 },
    ...overrides,
  };
}

function makeFakeAgentRuntime(): AgentRuntimeAccess {
  const agents = new Map<string, AgentContext>();
  return {
    get(id: string) { return agents.get(id); },
    async resume() { throw new Error("not implemented"); },
  };
}

function makeParent(id: string = "parent-1"): AgentContext {
  return { id, session: { header: {} } };
}

function makeRequest(parent?: AgentContext): ResolvedSubagentStartRequest {
  return {
    prompt: "test prompt",
    parent: parent ?? makeParent(),
  };
}

function makeFakeUpstreamRun(): SubagentRun {
  return {
    id: "run-1",
    localAgent: {},
    result: Promise.resolve("done"),
    dispose: vi.fn().mockResolvedValue(undefined),
  };
}

function makeFakeUpstreamProvider(name: string = "spawn"): SubagentProvider {
  return {
    name,
    capabilities: { background: true },
    inheritsParentContext: true,
    start: vi.fn().mockResolvedValue(makeFakeUpstreamRun()),
    prepareContinuable: vi.fn(),
  };
}

// ============================================================
// D1: Transparent Metadata
// ============================================================
describe("D1: Transparent Metadata", () => {
  it("proxy name is the configured alias", () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    expect(proxy.name).toBe("warden/spawn");
  });

  it("proxy capabilities are semantically identical to upstream", () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    expect(proxy.capabilities).toEqual(upstream.capabilities);
  });

  it("proxy inheritsParentContext is identical to upstream", () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    expect(proxy.inheritsParentContext).toBe(upstream.inheritsParentContext);
  });

  it("prepareContinuable is undefined", () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    expect((proxy as any).prepareContinuable).toBeUndefined();
  });
});

// ============================================================
// D2: Request Transparency
// ============================================================
describe("D2: Request Transparency", () => {
  it("upstream receives the same resolved start semantics", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");
    const startSpy = vi.spyOn(upstream, "start");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const request = makeRequest();
    await proxy.start(request);

    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).toHaveBeenCalledWith(request);
  });
});

// ============================================================
// D3: Immediate Start
// ============================================================
describe("D3: Immediate Start", () => {
  it("acquires Lease and immediately calls upstream.start", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");
    const startSpy = vi.spyOn(upstream, "start");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy.start(makeRequest());

    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(run).toBeDefined();
    expect(run.id).toBe("run-1");
  });
});

// ============================================================
// D4: Queue Before Upstream
// ============================================================
describe("D4: Queue Before Upstream", () => {
  it("does not call upstream.start while waiting for capacity", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");
    const startSpy = vi.spyOn(upstream, "start");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    // Fill the only slot
    const run1 = await proxy.start(makeRequest());
    expect(startSpy).toHaveBeenCalledTimes(1);

    // Queue a second request
    const promise2 = proxy.start(makeRequest());
    // upstream.start should NOT have been called yet for the second request
    expect(startSpy).toHaveBeenCalledTimes(1);

    // Release the first run
    await run1.dispose();
    // Now the second request should go through
    const run2 = await promise2;
    expect(startSpy).toHaveBeenCalledTimes(2);
  });
});

// ============================================================
// D5: Upstream Start Error
// ============================================================
describe("D5: Upstream Start Error", () => {
  it("releases Lease on upstream start failure", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");
    upstream.start = vi.fn().mockRejectedValue(new Error("upstream error"));

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    await expect(proxy.start(makeRequest())).rejects.toThrow("upstream error");

    // Capacity should be released
    const snapshot = scheduler.getSnapshot("parent-1", "spawn");
    expect(snapshot.globalActive).toBe(0);
  });

  it("next queued request can run after upstream start failure", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());

    // First upstream will fail
    const badUpstream = makeFakeUpstreamProvider("spawn");
    badUpstream.start = vi.fn().mockRejectedValue(new Error("fail"));

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      badUpstream,
      "spawn",
      gate,
      resolver,
    );

    await expect(proxy.start(makeRequest())).rejects.toThrow("fail");

    // Now create a new proxy with good upstream
    const goodUpstream = makeFakeUpstreamProvider("spawn");
    const proxy2 = new WardenOneShotProvider(
      "warden/spawn",
      goodUpstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy2.start(makeRequest());
    expect(run).toBeDefined();
  });
});

// ============================================================
// D6: Result Settlement Does NOT Release
// ============================================================
describe("D6: Result Settlement Does NOT Release", () => {
  it("Lease remains RESERVED after result settles", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    // Make result settle immediately
    upstream.start = vi.fn().mockResolvedValue({
      id: "run-1",
      localAgent: {},
      result: Promise.resolve("settled"),
      dispose: vi.fn().mockResolvedValue(undefined),
    });

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy.start(makeRequest());
    await run.result; // result settles

    // Capacity should still be consumed
    const snapshot = scheduler.getSnapshot("parent-1", "spawn");
    expect(snapshot.globalActive).toBe(1);
  });
});

// ============================================================
// D7: Successful Dispose Releases
// ============================================================
describe("D7: Successful Dispose Releases", () => {
  it("wrapped dispose releases the Lease", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy.start(makeRequest());
    await run.result;
    await run.dispose();

    const snapshot = scheduler.getSnapshot("parent-1", "spawn");
    expect(snapshot.globalActive).toBe(0);
  });

  it("queued work may start after dispose releases", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run1 = await proxy.start(makeRequest());
    const p2 = proxy.start(makeRequest());

    await run1.dispose();
    const run2 = await p2;
    expect(run2).toBeDefined();
  });
});

// ============================================================
// D8: Dispose Failure Is Fail-Closed
// ============================================================
describe("D8: Dispose Failure Is Fail-Closed", () => {
  it("keeps Lease RESERVED when upstream dispose fails", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");
    upstream.start = vi.fn().mockResolvedValue({
      id: "run-1",
      localAgent: {},
      result: Promise.resolve("done"),
      dispose: vi.fn().mockRejectedValue(new Error("dispose failed")),
    });

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy.start(makeRequest());
    await run.result;

    await expect(run.dispose()).rejects.toThrow(UpstreamDisposeError);

    // Lease should still be RESERVED
    const snapshot = scheduler.getSnapshot("parent-1", "spawn");
    expect(snapshot.globalActive).toBe(1);
  });

  it("retry dispose may succeed and release the Lease", async () => {
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());

    let failCount = 0;
    const upstream = makeFakeUpstreamProvider("spawn");
    upstream.start = vi.fn().mockResolvedValue({
      id: "run-1",
      localAgent: {},
      result: Promise.resolve("done"),
      dispose: vi.fn().mockImplementation(async () => {
        if (failCount < 1) {
          failCount++;
          throw new Error("dispose failed");
        }
      }),
    });

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy.start(makeRequest());
    await run.result;

    // First dispose fails
    await expect(run.dispose()).rejects.toThrow(UpstreamDisposeError);
    expect(scheduler.getSnapshot("parent-1", "spawn").globalActive).toBe(1);

    // Second dispose succeeds
    await run.dispose();
    expect(scheduler.getSnapshot("parent-1", "spawn").globalActive).toBe(0);
  });
});

// ============================================================
// D9: Concurrent / Duplicate Dispose
// ============================================================
describe("D9: Concurrent / Duplicate Dispose", () => {
  it("never double-releases the Lease", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy.start(makeRequest());
    await run.result;

    // Concurrent dispose
    await Promise.all([run.dispose(), run.dispose()]);

    const snapshot = scheduler.getSnapshot("parent-1", "spawn");
    expect(snapshot.globalActive).toBe(0);
  });

  it("idempotent after first successful dispose", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy.start(makeRequest());
    await run.result;
    await run.dispose();

    // Second dispose should be idempotent
    await expect(run.dispose()).resolves.toBeUndefined();
    expect(scheduler.getSnapshot("parent-1", "spawn").globalActive).toBe(0);
  });
});

// ============================================================
// D: Provider generation deactivation blocks new starts
// ============================================================
describe("Provider Generation", () => {
  it("deactivated proxy rejects new starts", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    proxy.deactivate();

    // Deactivation aborts the generation controller, which causes
    // the admission signal to be aborted → GateAbortedError
    await expect(proxy.start(makeRequest())).rejects.toThrow(GateAbortedError);
  });

  it("active runs are not affected by deactivation", async () => {
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());
    const upstream = makeFakeUpstreamProvider("spawn");

    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    const run = await proxy.start(makeRequest());
    proxy.deactivate();

    // Already-started run should still work
    await run.result;
    await run.dispose();
  });
});

// ============================================================
// R1: Generation Removal Race
// ============================================================
describe("R1: Generation Removal Race", () => {
  it("deactivate cancels queued admission but not started runs", async () => {
    // Create a scheduler with capacity=1 so second request queues
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());

    const upstream = makeFakeUpstreamProvider("spawn");
    const proxy = new WardenOneShotProvider("warden/spawn", upstream, "spawn", gate, resolver);

    // Start first request to fill capacity
    const parent = makeParent("parent");
    const req1 = makeRequest(parent);
    const run1Promise = proxy.start(req1);
    const run1 = await run1Promise;
    expect(run1).toBeDefined();

    // Queue second request
    const req2 = makeRequest(parent);
    const run2Promise = proxy.start(req2);
    expect(gate.pendingCount).toBe(1);

    // Deactivate — should cancel queued admission
    proxy.deactivate();

    // Queued request should be rejected
    await expect(run2Promise).rejects.toThrow(GateAbortedError);
    expect(gate.pendingCount).toBe(0);

    // Started run should still be active
    expect(run1.id).toBeDefined();

    // Cleanup
    await run1.dispose();
  });

  it("deactivate spawn does NOT cancel queued codex (cross-provider isolation)", async () => {
    // Two providers share the same scheduler but have independent generations
    const policy = makePolicy({
      global: { maxActive: 1, maxQueued: 4 },
      providers: { spawn: { maxActive: 1 }, codex: { maxActive: 1 } },
    });
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());

    const spawnUpstream = makeFakeUpstreamProvider("spawn");
    const codexUpstream = makeFakeUpstreamProvider("codex");

    const spawnProxy = new WardenOneShotProvider("warden/spawn", spawnUpstream, "spawn", gate, resolver);
    const codexProxy = new WardenOneShotProvider("warden/codex", codexUpstream, "codex", gate, resolver);

    const parent = makeParent("parent");

    // Fill global capacity with spawn
    const spawnRun = await spawnProxy.start(makeRequest(parent));
    expect(spawnRun).toBeDefined();

    // Queue a codex request
    const codexPromise = codexProxy.start(makeRequest(parent));
    expect(gate.pendingCount).toBe(1);

    // Deactivate spawn — should NOT cancel the queued codex request
    spawnProxy.deactivate();

    // Codex queued request should still be pending
    expect(gate.pendingCount).toBe(1);

    // Release spawn run to make room for codex
    await spawnRun.dispose();

    // Codex should now be admitted
    const codexRun = await codexPromise;
    expect(codexRun).toBeDefined();
    expect(codexRun.id).toBeDefined();

    await codexRun.dispose();
  });

  it("dispose retry: Warden release failure allows retry and upstream.dispose called once", async () => {
    // Test that when leaseGate.release() throws, retry works and upstream.dispose is only called once
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const resolver = new RootSessionResolver(makeFakeAgentRuntime());

    const upstreamDisposeSpy = vi.fn().mockResolvedValue(undefined);
    const upstream = makeFakeUpstreamProvider("spawn");
    upstream.start = vi.fn().mockResolvedValue({
      id: "run-1",
      localAgent: {},
      result: Promise.resolve("done"),
      dispose: upstreamDisposeSpy,
    });

    const proxy = new WardenOneShotProvider("warden/spawn", upstream, "spawn", gate, resolver);

    const parent = makeParent("parent");
    const run = await proxy.start(makeRequest(parent));
    expect(run).toBeDefined();

    // Mock leaseGate.release to throw on first call
    const originalRelease = gate.release.bind(gate);
    let releaseCallCount = 0;
    gate.release = vi.fn().mockImplementation((leaseId: string, reason: string) => {
      releaseCallCount++;
      if (releaseCallCount === 1) {
        throw new Error("Warden release failed");
      }
      // Second call succeeds
      originalRelease(leaseId, reason);
    });

    // First dispose: Warden release fails
    await expect(run.dispose()).rejects.toThrow(UpstreamDisposeError);
    // upstream.dispose should have been called once
    expect(upstreamDisposeSpy).toHaveBeenCalledTimes(1);
    // Capacity should still be held
    expect(scheduler.getSnapshot("parent", "spawn").globalActive).toBe(1);

    // Second dispose: Warden release succeeds (retry)
    await run.dispose();
    // upstream.dispose should NOT be called again
    expect(upstreamDisposeSpy).toHaveBeenCalledTimes(1);
    // Capacity should be released
    expect(scheduler.getSnapshot("parent", "spawn").globalActive).toBe(0);
  });
});