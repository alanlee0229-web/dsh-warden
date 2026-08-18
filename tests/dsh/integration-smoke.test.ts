// ============================================================
// DSH Warden — Integration Smoke Tests (G)
// V01-T02 — DSH Runtime Adapter
//
// Tests the structural contracts against DSH rc.7 types.
// Since @deepseek-ai/dsh-subagent@0.1.0-rc.7 is not installed
// in this environment, these tests verify structural compatibility
// using the local type declarations.
// ============================================================

import { describe, it, expect, beforeEach, vi } from "vitest";
import { FairScheduler } from "../../src/core/scheduler";
import { DecisionLedger } from "../../src/core/ledger";
import { Policy } from "../../src/core/types";
import { LeaseGate } from "../../src/runtime/lease-gate";
import { WardenOneShotProvider } from "../../src/dsh/provider-proxy";
import { RootSessionResolver } from "../../src/dsh/root-resolver";
import { ProviderRegistry } from "../../src/dsh/provider-registry";
import { LifecycleAudit } from "../../src/dsh/lifecycle-audit";
import {
  SubagentProvider,
  SubagentRun,
  ResolvedSubagentStartRequest,
  AgentContext,
  AgentRuntimeAccess,
  SubagentRuntimeAccess,
  EventEmitter,
} from "../../src/dsh/types";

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

/**
 * Fake SubagentRuntime that simulates DSH rc.7 registry behavior.
 */
class FakeSubagentRuntime implements SubagentRuntimeAccess, EventEmitter {
  private providers: Map<string, SubagentProvider> = new Map();
  private eventListeners: Map<string, Array<(...args: unknown[]) => void>> = new Map();

  async start(provider: string, request: ResolvedSubagentStartRequest): Promise<SubagentRun> {
    const p = this.providers.get(provider);
    if (!p) throw new Error(`Provider ${provider} not found`);
    return p.start(request);
  }

  registerProvider(provider: SubagentProvider): () => void {
    this.providers.set(provider.name, provider);
    // Real DSH payload: provider object directly
    this.emit("subagent/provider-added", provider);
    return () => {
      this.providers.delete(provider.name);
      // Real DSH payload: name string directly
      this.emit("subagent/provider-removed", provider.name);
    };
  }

  getProvider(name: string): SubagentProvider | undefined {
    return this.providers.get(name);
  }

  on(event: string, listener: (...args: unknown[]) => void): () => void {
    if (!this.eventListeners.has(event)) {
      this.eventListeners.set(event, []);
    }
    this.eventListeners.get(event)!.push(listener);
    return () => {
      const arr = this.eventListeners.get(event);
      if (arr) {
        const idx = arr.indexOf(listener);
        if (idx >= 0) arr.splice(idx, 1);
      }
    };
  }

  private emit(event: string, data: unknown): void {
    const arr = this.eventListeners.get(event);
    if (arr) {
      for (const listener of arr) {
        listener(data);
      }
    }
  }
}

class FakeAgentRuntime implements AgentRuntimeAccess {
  private agents: Map<string, AgentContext> = new Map();

  add(agent: AgentContext): void {
    this.agents.set(agent.id, agent);
  }

  get(id: string): AgentContext | undefined {
    return this.agents.get(id);
  }

  async resume(): Promise<AgentContext> {
    throw new Error("not implemented");
  }
}

function makeUpstreamProvider(
  name: string,
  startImpl?: (req: ResolvedSubagentStartRequest) => Promise<SubagentRun>,
): SubagentProvider {
  return {
    name,
    capabilities: { background: true },
    inheritsParentContext: true,
    start: startImpl ?? vi.fn().mockResolvedValue({
      id: `run-${name}-${Date.now()}`,
      localAgent: {},
      result: Promise.resolve("done"),
      dispose: vi.fn().mockResolvedValue(undefined),
    }),
    prepareContinuable: vi.fn(),
  };
}

// ============================================================
// G: Real DSH Contract Smoke
// ============================================================
describe("G: Real DSH Contract Smoke", () => {
  it("Provider registry lifecycle: present-first", () => {
    const runtime = new FakeSubagentRuntime();
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const agents = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(agents);

    const registry = new ProviderRegistry(runtime, runtime, gate, resolver);

    // Register upstream first
    const upstream = makeUpstreamProvider("spawn");
    runtime.registerProvider(upstream);

    // Apply Warden proxies
    registry.apply([
      { upstream: "spawn", alias: "warden/spawn", maxActive: 5 },
    ]);

    // Alias should be available
    const wardenProvider = runtime.getProvider("warden/spawn");
    expect(wardenProvider).toBeDefined();
    expect(wardenProvider!.name).toBe("warden/spawn");
    expect((wardenProvider as any).prepareContinuable).toBeUndefined();
  });

  it("Provider registry lifecycle: late-add", () => {
    const runtime = new FakeSubagentRuntime();
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const agents = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(agents);

    const registry = new ProviderRegistry(runtime, runtime, gate, resolver);

    // Apply Warden first (upstream not yet present)
    registry.apply([
      { upstream: "spawn", alias: "warden/spawn", maxActive: 5 },
    ]);

    // Alias should NOT be available yet
    expect(runtime.getProvider("warden/spawn")).toBeUndefined();

    // Now register upstream
    const upstream = makeUpstreamProvider("spawn");
    runtime.registerProvider(upstream);

    // Alias should now be available
    const wardenProvider = runtime.getProvider("warden/spawn");
    expect(wardenProvider).toBeDefined();
    expect(wardenProvider!.name).toBe("warden/spawn");
  });

  it("Provider registry lifecycle: remove and re-add", () => {
    const runtime = new FakeSubagentRuntime();
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const agents = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(agents);

    const registry = new ProviderRegistry(runtime, runtime, gate, resolver);

    // Register upstream
    const upstream1 = makeUpstreamProvider("spawn");
    const disposer1 = runtime.registerProvider(upstream1);

    registry.apply([
      { upstream: "spawn", alias: "warden/spawn", maxActive: 5 },
    ]);

    expect(runtime.getProvider("warden/spawn")).toBeDefined();

    // Remove upstream
    disposer1();

    // Alias should be removed
    expect(runtime.getProvider("warden/spawn")).toBeUndefined();

    // Re-add upstream
    const upstream2 = makeUpstreamProvider("spawn");
    runtime.registerProvider(upstream2);

    // Alias should be re-mounted with NEW proxy
    const wardenProvider = runtime.getProvider("warden/spawn");
    expect(wardenProvider).toBeDefined();
    expect(wardenProvider!.name).toBe("warden/spawn");
  });

  it("Lifecycle audit: managed vs unmanaged classification", () => {
    const runtime = new FakeSubagentRuntime();
    const audit = new LifecycleAudit(runtime, ["warden/spawn"], 100);
    audit.start();

    // Simulate managed event
    runtime.on("subagent/start", () => {})();
    // Use the emit directly
    (runtime as any).emit("subagent/start", {
      provider: "warden/spawn",
      runId: "run-1",
      childId: "child-1",
    });

    (runtime as any).emit("subagent/start", {
      provider: "spawn",
      runId: "run-2",
    });

    const enforced = audit.getByGovernance("enforced");
    const auditOnly = audit.getByGovernance("audit-only");

    expect(enforced.length).toBe(1);
    expect(enforced[0].provider).toBe("warden/spawn");

    expect(auditOnly.length).toBe(1);
    expect(auditOnly[0].provider).toBe("spawn");

    audit.stop();
  });

  it("Full round-trip: start through Warden proxy -> dispose releases capacity", async () => {
    const runtime = new FakeSubagentRuntime();
    const policy = makePolicy({ global: { maxActive: 1, maxQueued: 4 } });
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const agents = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(agents);

    const registry = new ProviderRegistry(runtime, runtime, gate, resolver);

    // Register upstream
    const upstream = makeUpstreamProvider("spawn");
    runtime.registerProvider(upstream);

    registry.apply([
      { upstream: "spawn", alias: "warden/spawn", maxActive: 2 },
    ]);

    // Get the Warden proxy and call start
    const wardenProvider = runtime.getProvider("warden/spawn")!;
    const parent = { id: "parent-1", session: { header: {} } };

    const run = await wardenProvider.start({
      prompt: "test",
      parent,
    });

    expect(run).toBeDefined();
    expect(run.id).toBeDefined();

    // Capacity should be consumed
    expect(scheduler.getSnapshot("parent-1", "spawn").globalActive).toBe(1);

    await run.result;
    // Result settled but capacity still consumed
    expect(scheduler.getSnapshot("parent-1", "spawn").globalActive).toBe(1);

    await run.dispose();
    // Capacity released
    expect(scheduler.getSnapshot("parent-1", "spawn").globalActive).toBe(0);
  });

  it("Warden proxy does NOT advertise continuable capability", () => {
    const runtime = new FakeSubagentRuntime();
    const policy = makePolicy();
    const scheduler = new FairScheduler(policy);
    const gate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs);
    const agents = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(agents);

    const registry = new ProviderRegistry(runtime, runtime, gate, resolver);

    const upstream = makeUpstreamProvider("spawn");
    runtime.registerProvider(upstream);
    registry.apply([
      { upstream: "spawn", alias: "warden/spawn", maxActive: 5 },
    ]);

    const wardenProvider = runtime.getProvider("warden/spawn")!;
    expect((wardenProvider as any).prepareContinuable).toBeUndefined();

    // Upstream still has prepareContinuable
    const originalProvider = runtime.getProvider("spawn")!;
    expect(originalProvider.prepareContinuable).toBeDefined();
  });
});