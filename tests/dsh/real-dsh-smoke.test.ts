// ============================================================
// DSH Warden — Real DSH Contract Smoke (G)
// V01-T02-R1 — Real DSH Contract & Runtime Correctness
//
// Uses real @deepseek-ai/dsh-subagent@0.1.0-rc.7 and cordis
// to verify the Warden components integrate with actual DSH runtime.
// ============================================================

import { describe, it, expect } from "vitest";

// Dynamic imports — real DSH packages may have side effects
let cordis: any;
let dsh: any;

async function ensureImports() {
  if (!cordis) {
    cordis = await import("cordis");
    dsh = await import("@deepseek-ai/dsh-subagent");
  }
}

/**
 * Create a real Cordis context with DSH subagent plugin loaded.
 */
async function createDSHContext(): Promise<{ ctx: any; subagents: any }> {
  await ensureImports();
  const ctx = new cordis.Context();
  ctx.plugin(dsh.default, {});
  await new Promise((resolve) => setTimeout(resolve, 50));
  const subagents = ctx.root.get("subagents");
  if (!subagents) throw new Error("subagents service not available");
  return { ctx, subagents };
}

function makeFakeUpstream(name: string): any {
  return {
    name,
    capabilities: { background: true },
    inheritsParentContext: true,
    start: async (_req: any) => {
      const runId = `run-${name}-${Date.now()}`;
      let disposed = false;
      return {
        get id() { return runId; },
        get localAgent() { return { id: runId }; },
        get result() { return Promise.resolve("fake-result"); },
        dispose: async () => { if (disposed) return; disposed = true; },
      };
    },
    prepareContinuable: async (_req: any) => ({ childId: `child-${Date.now()}` }),
  };
}

function makeMockAgent(id: string, parentSession?: string): any {
  return { id, session: { header: { parentSession } } };
}

// ============================================================
// G: Real DSH Contract Smoke (rc.7)
// ============================================================
describe("G: Real DSH Contract Smoke (rc.7)", () => {
  it("Real DSH SubagentRuntime is available", async () => {
    const { subagents } = await createDSHContext();
    expect(subagents).toBeDefined();
    expect(typeof subagents.start).toBe("function");
    expect(typeof subagents.registerProvider).toBe("function");
    expect(typeof subagents.getProvider).toBe("function");
  });

  it("Provider lifecycle: register -> getProvider -> start -> dispose", async () => {
    const { ctx, subagents } = await createDSHContext();

    const upstream = makeFakeUpstream("spawn");
    const disposer = subagents.registerProvider(upstream);

    const found = subagents.getProvider("spawn");
    expect(found).toBeDefined();
    expect(found.name).toBe("spawn");

    // Start a subagent through the real SubagentRuntime
    const mockParent = makeMockAgent("parent-1");
    const run = await subagents.start("spawn", { prompt: "test", parent: mockParent });
    expect(run).toBeDefined();
    expect(run.id).toMatch(/^run-spawn-/);

    const result = await run.result;
    expect(result).toBe("fake-result");

    await run.dispose();
    disposer();
    expect(subagents.getProvider("spawn")).toBeUndefined();
  });

  it("WardenOneShotProvider integrates with real DSH SubagentRuntime", async () => {
    const { ctx, subagents } = await createDSHContext();

    // Import the Warden components
    const { FairScheduler } = await import("../../src/core/scheduler");
    const { DecisionLedger } = await import("../../src/core/ledger");
    const { LeaseGate } = await import("../../src/runtime/lease-gate");
    const { RootSessionResolver } = await import("../../src/dsh/root-resolver");
    const { WardenOneShotProvider } = await import("../../src/dsh/provider-proxy");

    // Register upstream
    const upstream = makeFakeUpstream("spawn");
    subagents.registerProvider(upstream);

    // Create core scheduler
    const policy = {
      global: { maxActive: 10, maxQueued: 20 },
      rootDefaults: { maxActive: 5, maxQueued: 10 },
      providerDefaults: { maxActive: 5 },
      roots: {},
      providers: { spawn: { maxActive: 5 } },
      globalRate: { perMinute: 60, burst: 10 },
      rootRate: { perMinute: 30, burst: 5 },
      scheduler: { queueTimeoutMs: 30000 },
    };
    const scheduler = new FairScheduler(policy, new DecisionLedger());
    const gate = new LeaseGate(scheduler);

    // Create root resolver
    const mockAgents = {
      get: (_id: string) => makeMockAgent("root-1"),
      resume: async (_id: string) => makeMockAgent("root-1"),
    };
    const resolver = new RootSessionResolver(mockAgents);

    // Create Warden proxy
    const proxy = new WardenOneShotProvider(
      "warden/spawn",
      upstream,
      "spawn",
      gate,
      resolver,
    );

    // Register the proxy with real DSH
    const proxyDisposer = subagents.registerProvider(proxy);

    // Verify proxy is registered
    const wardenProvider = subagents.getProvider("warden/spawn");
    expect(wardenProvider).toBeDefined();
    expect(wardenProvider.name).toBe("warden/spawn");
    expect(wardenProvider.prepareContinuable).toBeUndefined();
    expect(wardenProvider.capabilities.background).toBe(true);

    // Start through Warden proxy
    const mockParent = makeMockAgent("parent-2");
    const run = await subagents.start("warden/spawn", {
      prompt: "test through warden",
      parent: mockParent,
    });

    expect(run).toBeDefined();
    expect(run.id).toBeDefined();

    // Result settles but Lease still held (D3)
    const beforeDispose = scheduler.getSnapshot("root-1", "spawn");
    expect(beforeDispose.globalActive).toBe(1);

    await run.result;

    // Lease still RESERVED after result settles (D3)
    const afterResult = scheduler.getSnapshot("root-1", "spawn");
    expect(afterResult.globalActive).toBe(1);

    // Dispose releases Lease (D2)
    await run.dispose();

    const afterDispose = scheduler.getSnapshot("root-1", "spawn");
    expect(afterDispose.globalActive).toBe(0);

    proxyDisposer();
  });
});