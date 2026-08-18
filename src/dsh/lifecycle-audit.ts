// ============================================================
// DSH Warden — Lifecycle Audit
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { SubagentRuntimeAccess } from "./types";

/**
 * Governance classification for audit entries.
 */
export type Governance = "enforced" | "audit-only";

/**
 * Lifecycle phase for audit entries.
 */
export type AuditPhase = "start" | "end";

/**
 * A single audit record.
 */
export interface AuditEntry {
  /** Unix timestamp */
  timestamp: number;
  /** Lifecycle phase */
  phase: AuditPhase;
  /** Provider name */
  provider: string;
  /** Run identifier */
  runId?: string;
  /** Child agent identifier */
  childId?: string;
  /** Whether this is a managed alias or original provider */
  governance: Governance;
  /** Stop reason (end events only) */
  stopReason?: string;
}

/**
 * Bounded in-memory lifecycle audit log.
 *
 * Uses public subagent/start and subagent/end events.
 * Classification:
 * - configured Warden alias -> enforced
 * - everything else -> audit-only
 *
 * Observer isolation: errors in audit listener must not affect
 * Scheduler or DSH run lifecycle.
 */
export class LifecycleAudit {
  private entries: AuditEntry[] = [];
  private readonly managedAliases: Set<string>;
  private readonly maxEntries: number;
  private lifecycleListeners: Array<() => void> = [];

  constructor(
    private readonly subagents: SubagentRuntimeAccess,
    managedAliases: string[],
    maxEntries: number = 1000,
  ) {
    this.managedAliases = new Set(managedAliases);
    this.maxEntries = maxEntries;
  }

  /**
   * Start listening to lifecycle events.
   */
  start(): void {
    // Listen for subagent/start
    const unlistenStart = this.subagents.on(
      "subagent/start",
      (event: unknown) => {
        this.safeRecord(() => {
          const e = event as {
            provider?: string;
            runId?: string;
            childId?: string;
          };
          this.record({
            phase: "start",
            provider: e?.provider ?? "unknown",
            runId: e?.runId,
            childId: e?.childId,
          });
        });
      },
    );
    this.lifecycleListeners.push(unlistenStart);

    // Listen for subagent/end
    const unlistenEnd = this.subagents.on(
      "subagent/end",
      (event: unknown) => {
        this.safeRecord(() => {
          const e = event as {
            provider?: string;
            runId?: string;
            childId?: string;
            stopReason?: string;
          };
          this.record({
            phase: "end",
            provider: e?.provider ?? "unknown",
            runId: e?.runId,
            childId: e?.childId,
            stopReason: e?.stopReason,
          });
        });
      },
    );
    this.lifecycleListeners.push(unlistenEnd);
  }

  /**
   * Stop listening to lifecycle events.
   */
  stop(): void {
    for (const unlisten of this.lifecycleListeners) {
      unlisten();
    }
    this.lifecycleListeners = [];
  }

  /**
   * Get all audit entries (newest first).
   */
  getAll(): readonly AuditEntry[] {
    return [...this.entries].reverse();
  }

  /**
   * Get entries filtered by governance.
   */
  getByGovernance(governance: Governance): AuditEntry[] {
    return this.entries.filter((e) => e.governance === governance);
  }

  /**
   * Clear all entries.
   */
  clear(): void {
    this.entries = [];
  }

  /**
   * Number of entries.
   */
  get count(): number {
    return this.entries.length;
  }

  // ============================================================
  // Internal
  // ============================================================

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

    const entry: AuditEntry = {
      timestamp: Date.now(),
      phase: params.phase,
      provider: params.provider,
      governance,
      runId: params.runId,
      childId: params.childId,
      stopReason: params.stopReason,
    };

    this.entries.push(entry);

    // Bounded: evict oldest
    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
  }

  /**
   * Execute a record operation safely. Errors in audit listener
   * must never propagate to the caller.
   */
  private safeRecord(fn: () => void): void {
    try {
      fn();
    } catch {
      // Silently ignore audit errors — observer isolation
    }
  }
}