// ============================================================
// DSH Warden — Lease Manager
// V01-T01 — Core Kernel & Deterministic Scheduler
// ============================================================

import {
  Lease,
  LeaseState,
  AdmissionRequest,
  ReleaseReason,
} from "./types";
import { LeaseNotFoundError, InvalidStateTransitionError } from "./errors";

let leaseCounter = 0;

export function generateLeaseId(): string {
  return `lease_${++leaseCounter}`;
}

/** Reset lease counter (for deterministic tests). */
export function resetLeaseCounter(value: number = 0): void {
  leaseCounter = value;
}

const VALID_TRANSITIONS: Record<LeaseState, LeaseState[]> = {
  REQUESTED: ["QUEUED", "RESERVED", "CANCELLED", "FAILED"],
  QUEUED: ["RESERVED", "CANCELLED", "EXPIRED"],
  RESERVED: ["RELEASED", "FAILED"],
  RELEASED: [],
  CANCELLED: [],
  EXPIRED: [],
  FAILED: [],
};

const TERMINAL_STATES: Set<LeaseState> = new Set(["RELEASED", "CANCELLED", "EXPIRED", "FAILED"]);

export class LeaseManager {
  private leases: Map<string, Lease> = new Map();

  createLease(request: AdmissionRequest): Lease {
    const lease: Lease = {
      leaseId: generateLeaseId(),
      requestId: request.requestId,
      rootSessionId: request.rootSessionId,
      parentSessionId: request.parentSessionId,
      provider: request.provider,
      kind: request.kind,
      state: "REQUESTED",
      createdAt: request.createdAt,
    };
    this.leases.set(lease.leaseId, lease);
    return lease;
  }

  getLease(leaseId: string): Lease | undefined {
    return this.leases.get(leaseId);
  }

  transition(
    leaseId: string,
    to: LeaseState,
    extra?: { releasedAt?: number; releaseReason?: ReleaseReason; queuedAt?: number; admittedAt?: number },
  ): Lease {
    const lease = this.leases.get(leaseId);
    if (!lease) {
      throw new LeaseNotFoundError(leaseId);
    }

    const allowed = VALID_TRANSITIONS[lease.state];
    if (!allowed || !allowed.includes(to)) {
      throw new InvalidStateTransitionError(leaseId, lease.state, to);
    }

    lease.state = to;
    if (extra?.queuedAt !== undefined) lease.queuedAt = extra.queuedAt;
    if (extra?.admittedAt !== undefined) lease.admittedAt = extra.admittedAt;
    if (extra?.releasedAt !== undefined) lease.releasedAt = extra.releasedAt;
    if (extra?.releaseReason !== undefined) lease.releaseReason = extra.releaseReason;

    return lease;
  }

  /**
   * Release a lease. Idempotent: if already released, returns the lease without error.
   * An already-released lease does not trigger a duplicate transition.
   */
  release(
    leaseId: string,
    reason: ReleaseReason = "NORMAL_RELEASE",
    timestamp?: number,
  ): Lease {
    const lease = this.leases.get(leaseId);
    if (!lease) {
      throw new LeaseNotFoundError(leaseId);
    }

    if (lease.state === "RELEASED") {
      // Idempotent: no-op, return as-is
      return lease;
    }

    if (lease.state !== "RESERVED") {
      throw new InvalidStateTransitionError(leaseId, lease.state, "RELEASED");
    }

    lease.state = "RELEASED";
    lease.releasedAt = timestamp ?? Date.now();
    lease.releaseReason = reason;
    return lease;
  }

  isTerminal(leaseId: string): boolean {
    const lease = this.leases.get(leaseId);
    if (!lease) return true;
    return TERMINAL_STATES.has(lease.state);
  }

  getAllLeases(): Lease[] {
    return Array.from(this.leases.values());
  }

  getActiveLeases(): Lease[] {
    return Array.from(this.leases.values()).filter((l) => l.state === "RESERVED");
  }

  clear(): void {
    this.leases.clear();
  }
}