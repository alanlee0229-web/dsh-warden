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
import { ProviderGenerationError } from "../../src/runtime/errors";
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy({ global: { maxActive: 1, maxQueued: 4 } }));
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy({ global: { maxActive: 1, maxQueued: 4 } }));
    const gate = new LeaseGate(scheduler);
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
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy({ global: { maxActive: 1, maxQueued: 4 } }));
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy({ global: { maxActive: 1, maxQueued: 4 } }));
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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

    await expect(proxy.start(makeRequest())).rejects.toThrow(ProviderGenerationError);
  });

  it("active runs are not affected by deactivation", async () => {
    const scheduler = new FairScheduler(makePolicy());
    const gate = new LeaseGate(scheduler);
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