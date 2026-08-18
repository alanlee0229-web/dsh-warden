// ============================================================
// DSH Warden — Lifecycle Audit
// V01-T02-R1 — Real DSH Contract & Runtime Correctness
//
// Uses real DSH subagent/start and subagent/end events with
// authentic SubagentRunInfo / SubagentRunEndInfo payloads.
// The child agent id is accessed via info.id (not childId).
// ============================================================

import type { SubagentRunInfo, SubagentRunEndInfo } from "@deepseek-ai/dsh-subagent";

interface EventEmitter {
  on(event: string, listener: (...args: unknown[]) => void): () => void;
}

export type Governance = "enforced" | "audit-only";
export type AuditPhase = "start" | "end";

export interface AuditEntry {
  timestamp: number;
  phase: AuditPhase;
  provider: string;
  runId?: string;
  childId?: string;
  governance: Governance;
  stopReason?: string;
}

/**
 * Bounded in-memory lifecycle audit log using real DSH event payloads.
 */
export class LifecycleAudit {
  private entries: AuditEntry[] = [];
  private readonly managedAliases: Set<string>;
  private readonly maxEntries: number;
  private lifecycleListeners: Array<() => void> = [];

  constructor(
    private readonly events: EventEmitter,
    managedAliases: string[],
    maxEntries: number = 1000,
  ) {
    this.managedAliases = new Set(managedAliases);
    this.maxEntries = maxEntries;
  }

  start(): void {
    // Real DSH event: subagent/start(info: SubagentRunInfo)
    const unlistenStart = this.events.on(
      "subagent/start",
      (raw: unknown) => {
        const info = raw as SubagentRunInfo;
        this.safeRecord(() => {
          this.record({
            phase: "start",
            provider: info.provider,
            runId: String(info.runId),
            childId: String(info.id),
          });
        });
      },
    );
    this.lifecycleListeners.push(unlistenStart);

    // Real DSH event: subagent/end(info: SubagentRunEndInfo)
    const unlistenEnd = this.events.on(
      "subagent/end",
      (raw: unknown) => {
        const info = raw as SubagentRunEndInfo;
        this.safeRecord(() => {
          this.record({
            phase: "end",
            provider: info.provider,
            runId: String(info.runId),
            childId: String(info.id),
            stopReason: String(info.stopReason),
          });
        });
      },
    );
    this.lifecycleListeners.push(unlistenEnd);
  }

  stop(): void {
    for (const unlisten of this.lifecycleListeners) {
      unlisten();
    }
    this.lifecycleListeners = [];
  }

  getAll(): readonly AuditEntry[] {
    return [...this.entries].reverse();
  }

  getByGovernance(governance: Governance): AuditEntry[] {
    return this.entries.filter((e) => e.governance === governance);
  }

  clear(): void {
    this.entries = [];
  }

  get count(): number {
    return this.entries.length;
  }

  private record(params: {
    phase: AuditPhase;
    provider: string;
    runId?: string;
    childId?: string;
    stopReason?: string;
  }): void {
    const governance: Governance = this.managedAliases.has(params.provider)
      ? "enforced"
      : "audit-only";

    this.entries.push({
      timestamp: Date.now(),
      phase: params.phase,
      provider: params.provider,
      governance,
      runId: params.runId,
      childId: params.childId,
      stopReason: params.stopReason,
    });

    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
  }

  private safeRecord(fn: () => void): void {
    try {
      fn();
    } catch {
      // Silently ignore audit errors — observer isolation
    }
  }
}