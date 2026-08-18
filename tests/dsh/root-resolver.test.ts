// ============================================================
// DSH Warden — RootSessionResolver Tests (C)
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { describe, it, expect, beforeEach } from "vitest";
import { RootSessionResolver } from "../../src/dsh/root-resolver";
import { AgentContext, AgentRuntimeAccess } from "../../src/dsh/types";
import { RootResolutionError } from "../../src/runtime/errors";

/**
 * Fake agent runtime for deterministic root resolution tests.
 */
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

function makeAgent(id: string, parentSession?: string): AgentContext {
  return {
    id,
    session: parentSession
      ? { header: { parentSession } }
      : { header: {} },
  };
}

// ============================================================
// C1: Top Level
// ============================================================
describe("C1: Top Level", () => {
  it("top-level agent without parentSession resolves to its own id", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);
    const agent = makeAgent("root-agent");

    // No parentSession in header
    agent.session = { header: {} };

    const result = resolver.resolve(agent);
    expect(result.rootId).toBe("root-agent");
    expect(result.source).toBe("top-level");
  });

  it("agent with undefined session resolves to its own id", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);
    const agent: AgentContext = { id: "root-agent" };

    const result = resolver.resolve(agent);
    expect(result.rootId).toBe("root-agent");
    expect(result.source).toBe("top-level");
  });
});

// ============================================================
// C2: Multi-Level Live Lineage
// ============================================================
describe("C2: Multi-Level Live Lineage", () => {
  it("walks up live lineage to find root", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);

    const root = makeAgent("A");
    const child = makeAgent("B", "A");
    const grandchild = makeAgent("C", "B");

    runtime.add(root);
    runtime.add(child);
    runtime.add(grandchild);

    const result = resolver.resolve(grandchild);
    expect(result.rootId).toBe("A");
    expect(result.source).toBe("top-level");
  });
});

// ============================================================
// C3: Cached Ancestor
// ============================================================
describe("C3: Cached Ancestor", () => {
  it("uses cached root when ancestor has cached root", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);

    const root = makeAgent("A");
    const child = makeAgent("B", "A");
    const grandchild = makeAgent("C", "B");

    runtime.add(root);
    runtime.add(child);
    runtime.add(grandchild);

    // First resolve to cache the lineage
    resolver.resolve(grandchild);

    // Now resolve child — should use cache
    const result = resolver.resolve(child);
    expect(result.rootId).toBe("A");
    expect(result.source).toBe("cache-hit");
  });
});

// ============================================================
// C4: Missing Ancestor Fallback
// ============================================================
describe("C4: Missing Ancestor Fallback", () => {
  it("falls back to durable parent id when ancestor is not live", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);

    const grandchild = makeAgent("C", "B");
    // B is NOT in the runtime (not live)

    const result = resolver.resolve(grandchild);
    expect(result.rootId).toBe("B");
    expect(result.source).toBe("durable-parent-fallback");
  });
});

// ============================================================
// C5: Sibling Stability
// ============================================================
describe("C5: Sibling Stability", () => {
  it("siblings with same missing parent resolve to same root", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);

    const child1 = makeAgent("C1", "B");
    const child2 = makeAgent("C2", "B");

    const r1 = resolver.resolve(child1);
    const r2 = resolver.resolve(child2);

    expect(r1.rootId).toBe("B");
    expect(r2.rootId).toBe("B");
    expect(r1.rootId).toBe(r2.rootId);
    expect(r1.source).toBe("durable-parent-fallback");
  });
});

// ============================================================
// C6: Cycle
// ============================================================
describe("C6: Cycle", () => {
  it("throws RootResolutionError on cycle", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);

    const a = makeAgent("A", "C");
    const b = makeAgent("B", "A");
    const c = makeAgent("C", "B");

    runtime.add(a);
    runtime.add(b);
    runtime.add(c);

    expect(() => resolver.resolve(a)).toThrow(RootResolutionError);
  });

  it("throws on self-referencing agent", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);

    const a = makeAgent("A", "A");
    runtime.add(a);

    expect(() => resolver.resolve(a)).toThrow(RootResolutionError);
  });
});

// ============================================================
// C7: Bind / Forget
// ============================================================
describe("C7: Bind / Forget", () => {
  it("bindChild caches the child->root mapping", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);

    resolver.bindChild("child-1", "root-A");

    const child = makeAgent("child-1");
    const result = resolver.resolve(child);
    expect(result.rootId).toBe("root-A");
    expect(result.source).toBe("cache-hit");
  });

  it("forgetChild removes the cache binding", () => {
    const runtime = new FakeAgentRuntime();
    const resolver = new RootSessionResolver(runtime);

    resolver.bindChild("child-1", "root-A");
    resolver.forgetChild("child-1");

    const child = makeAgent("child-1");
    const result = resolver.resolve(child);
    // After forget, falls back to top-level
    expect(result.rootId).toBe("child-1");
    expect(result.source).toBe("top-level");
  });
});