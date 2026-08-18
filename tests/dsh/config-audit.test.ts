// ============================================================
// DSH Warden — Config Validation & Lifecycle Audit Tests (E, F)
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { describe, it, expect } from "vitest";
import { validateConfig, WardenConfig, DEFAULT_CONFIG } from "../../src/dsh/config";
import { ConfigValidationError } from "../../src/runtime/errors";
import { LifecycleAudit, AuditEntry, Governance } from "../../src/dsh/lifecycle-audit";
import { SubagentRuntimeAccess, EventEmitter } from "../../src/dsh/types";

// ============================================================
// Config Validation
// ============================================================

describe("Config Validation", () => {
  it("accepts valid config", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "spawn", alias: "warden/spawn", maxActive: 5 },
      ],
    };

    expect(() => validateConfig(config)).not.toThrow();
  });

  it("accepts config with default alias", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "spawn", alias: "warden/spawn", maxActive: 5 },
      ],
    };

    const policy = validateConfig(config);
    expect(policy.providers["spawn"]).toBeDefined();
    expect(policy.providers["spawn"].maxActive).toBe(5);
  });

  it("rejects alias === upstream", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "spawn", alias: "spawn", maxActive: 5 },
      ],
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("rejects duplicate alias", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "spawn", alias: "warden/spawn", maxActive: 5 },
        { upstream: "code", alias: "warden/spawn", maxActive: 3 },
      ],
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("rejects duplicate upstream", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "spawn", alias: "warden/spawn", maxActive: 5 },
        { upstream: "spawn", alias: "warden/spawn2", maxActive: 3 },
      ],
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("rejects empty upstream name", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "", alias: "warden/empty", maxActive: 5 },
      ],
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("defaults empty alias to warden/<upstream>", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "spawn", alias: "", maxActive: 5 },
      ],
    };

    // Should not throw — empty alias defaults to "warden/spawn"
    const policy = validateConfig(config);
    // Policy should use the upstream name as provider key
    expect(policy.providers["spawn"]).toBeDefined();
  });

  it("rejects negative maxActive", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "spawn", alias: "warden/spawn", maxActive: -1 },
      ],
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("rejects non-finite maxActive", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      proxies: [
        { upstream: "spawn", alias: "warden/spawn", maxActive: NaN },
      ],
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("rejects invalid limits", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      limits: { ...DEFAULT_CONFIG.limits, globalActive: -1 },
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("rejects invalid rate values", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      rate: { ...DEFAULT_CONFIG.rate, globalPerMinute: -1 },
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("rejects invalid queue timeout", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      queue: { timeoutMs: -1 },
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });

  it("rejects invalid audit maxEntries", () => {
    const config: WardenConfig = {
      ...DEFAULT_CONFIG,
      audit: { maxEntries: NaN },
    };

    expect(() => validateConfig(config)).toThrow(ConfigValidationError);
  });
});

// ============================================================
// Lifecycle Audit
// ============================================================

class FakeSubagentRuntimeAccess implements SubagentRuntimeAccess, EventEmitter {
  private listeners: Map<string, Array<(...args: unknown[]) => void>> = new Map();

  async start(): Promise<any> {
    throw new Error("not implemented");
  }

  registerProvider(): () => void {
    return () => {};
  }

  getProvider(): undefined {
    return undefined;
  }

  on(event: string, listener: (...args: unknown[]) => void): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, []);
    }
    this.listeners.get(event)!.push(listener);
    return () => {
      const arr = this.listeners.get(event);
      if (arr) {
        const idx = arr.indexOf(listener);
        if (idx >= 0) arr.splice(idx, 1);
      }
    };
  }

  emit(event: string, data: unknown): void {
    const arr = this.listeners.get(event);
    if (arr) {
      for (const listener of arr) {
        listener(data);
      }
    }
  }
}

describe("F1: Managed Alias Start/End", () => {
  it("classifies managed alias events as enforced", () => {
    const runtime = new FakeSubagentRuntimeAccess();
    const audit = new LifecycleAudit(runtime, ["warden/spawn"], 100);
    audit.start();

    runtime.emit("subagent/start", {
      provider: "warden/spawn",
      runId: "run-1",
      id: "child-1",
      local: true,
    });

    const entries = audit.getAll();
    expect(entries.length).toBe(1);
    expect(entries[0].governance).toBe("enforced");
    expect(entries[0].provider).toBe("warden/spawn");

    audit.stop();
  });
});

describe("F2: Original Provider Runtime Start", () => {
  it("classifies original provider events as audit-only", () => {
    const runtime = new FakeSubagentRuntimeAccess();
    const audit = new LifecycleAudit(runtime, ["warden/spawn"], 100);
    audit.start();

    runtime.emit("subagent/start", {
      provider: "spawn",
      runId: "run-2",
      id: "child-2",
      local: true,
    });

    const entries = audit.getByGovernance("audit-only");
    expect(entries.length).toBe(1);
    expect(entries[0].provider).toBe("spawn");

    audit.stop();
  });
});

describe("F3: Bounded Storage", () => {
  it("evicts oldest entries when exceeding maxEntries", () => {
    const runtime = new FakeSubagentRuntimeAccess();
    const audit = new LifecycleAudit(runtime, [], 3);
    audit.start();

    for (let i = 0; i < 5; i++) {
      runtime.emit("subagent/start", {
        provider: `provider-${i}`,
        runId: `run-${i}`,
        id: `child-${i}`,
        local: true,
      });
    }

    expect(audit.count).toBe(3);
    const entries = audit.getAll();
    // The most recent entries should be present
    expect(entries.find((e) => e.provider === "provider-4")).toBeDefined();
    expect(entries.find((e) => e.provider === "provider-0")).toBeUndefined();

    audit.stop();
  });
});

describe("F4: Observer Failure Isolation", () => {
  it("audit listener errors do not propagate", () => {
    const runtime = new FakeSubagentRuntimeAccess();
    const audit = new LifecycleAudit(runtime, [], 100);
    audit.start();

    // Emit an event with unexpected shape that could cause errors
    expect(() => {
      runtime.emit("subagent/start", null);
      runtime.emit("subagent/start", undefined);
      runtime.emit("subagent/end", {});
    }).not.toThrow();

    audit.stop();
  });
});