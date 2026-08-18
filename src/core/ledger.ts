// ============================================================
// DSH Warden — Decision Ledger
// V01-T01 — Core Kernel & Deterministic Scheduler
// ============================================================

import { Decision, DecisionAction, ReasonCode, CapacitySnapshot } from "./types";

export interface IdGenerator {
  generate(): string;
}

let counter = 0;

export const sequentialIdGenerator: IdGenerator = {
  generate: () => `dec_${++counter}`,
};

export class DecisionLedger {
  private decisions: Decision[] = [];
  private readonly maxEntries: number;

  constructor(
    private readonly idGen: IdGenerator = sequentialIdGenerator,
    maxEntries: number = 10_000,
  ) {
    this.maxEntries = maxEntries;
  }

  record(params: {
    requestId: string;
    action: DecisionAction;
    reason: ReasonCode;
    rootSessionId: string;
    provider: string;
    snapshot: CapacitySnapshot;
    timestamp: number;
    waitMs?: number;
    leaseId?: string;
  }): Decision {
    const decision: Decision = {
      decisionId: this.idGen.generate(),
      requestId: params.requestId,
      timestamp: params.timestamp,
      action: params.action,
      reason: params.reason,
      rootSessionId: params.rootSessionId,
      provider: params.provider,
      snapshot: { ...params.snapshot },
      waitMs: params.waitMs,
      leaseId: params.leaseId,
    };

    this.decisions.push(decision);

    // Bounded: drop oldest entries when over capacity
    while (this.decisions.length > this.maxEntries) {
      this.decisions.shift();
    }

    return decision;
  }

  getAll(): readonly Decision[] {
    return this.decisions;
  }

  getByRequestId(requestId: string): Decision[] {
    return this.decisions.filter((d) => d.requestId === requestId);
  }

  clear(): void {
    this.decisions = [];
  }
}