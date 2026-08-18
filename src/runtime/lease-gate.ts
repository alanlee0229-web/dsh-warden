// ============================================================
// DSH Warden — LeaseGate (Runtime-Generic Async Bridge)
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { FairScheduler } from "../core/scheduler";
import {
  AdmissionRequest,
  Lease,
  ReleaseReason,
} from "../core/types";
import { Timer, TimerHandle, realTimer } from "./timer";
import {
  GateShutdownError,
  GateTimeoutError,
  GateAbortedError,
} from "./errors";

/**
 * Pending waiter for a queued lease.
 */
interface Waiter {
  leaseId: string;
  requestId: string;
  resolve: (lease: Lease) => void;
  reject: (error: Error) => void;
  timerHandle: TimerHandle;
  abortHandler: (() => void) | null;
  signal: AbortSignal | null;
}

/**
 * Runtime-generic asynchronous bridge between the synchronous Core
 * Scheduler and DSH's async Provider.start().
 *
 * `src/runtime` MUST NOT import DSH.
 */
export class LeaseGate {
  private waiters: Map<string, Waiter> = new Map();
  private shutdownFlag = false;

  constructor(
    private readonly scheduler: FairScheduler,
    private readonly queueTimeoutMs: number,
    private readonly timer: Timer = realTimer,
  ) {}

  /**
   * Submit an admission request and wait for a RESERVED Lease.
   *
   * - Immediate admission: resolves with the RESERVED Lease.
   * - Queued: creates a waiter that resolves when the lease is promoted.
   * - Denied / rate-limited / pre-aborted: rejects immediately.
   */
  async acquire(request: AdmissionRequest): Promise<Lease> {
    if (this.shutdownFlag) {
      throw new GateShutdownError();
    }

    const result = this.scheduler.submit(request);

    if (result.kind === "admitted") {
      return result.lease;
    }

    if (result.kind === "queued") {
      return this.waitForPromotion(result.lease, request);
    }

    // denied, rate_limited, cancelled
    if (result.kind === "denied") {
      throw new Error(`Admission denied: ${result.reason}`);
    }
    if (result.kind === "rate_limited") {
      throw new Error(`Rate limited: ${result.reason}`);
    }
    // cancelled
    throw new GateAbortedError("");
  }

  /**
   * Release a lease and reconcile pending waiters.
   * No polling — purely event-driven from release.
   */
  release(leaseId: string, reason: ReleaseReason = "NORMAL_RELEASE"): void {
    this.scheduler.release(leaseId, reason);
    this.reconcile();
  }

  /**
   * Shut down the gate. Rejects all pending waiters but does NOT
   * force-release active RESERVED leases.
   *
   * After shutdown, release() still works for active leases.
   */
  shutdown(): void {
    this.shutdownFlag = true;

    // Cancel queued leases in scheduler, then reject all waiters
    for (const [, waiter] of this.waiters) {
      this.scheduler.cancelQueued(waiter.leaseId);
      this.cleanupWaiter(waiter);
      waiter.reject(new GateShutdownError());
    }
    this.waiters.clear();
  }

  /**
   * Whether the gate is shut down.
   */
  get isShutdown(): boolean {
    return this.shutdownFlag;
  }

  /**
   * Number of pending waiters.
   */
  get pendingCount(): number {
    return this.waiters.size;
  }

  /**
   * Cancel all currently queued waiters. Used by provider generation
   * deactivation to immediately reject queued admission without
   * affecting already-started runs.
   */
  cancelAllQueued(): void {
    for (const [, waiter] of this.waiters) {
      this.scheduler.cancelQueued(waiter.leaseId);
      this.cleanupWaiter(waiter);
      waiter.reject(new GateAbortedError(waiter.leaseId));
    }
    this.waiters.clear();
  }

  // ============================================================
  // Internal
  // ============================================================

  private async waitForPromotion(
    lease: Lease,
    request: AdmissionRequest,
  ): Promise<Lease> {
    return new Promise<Lease>((resolve, reject) => {
      // Set up queue timeout timer
      const timeoutMs = this.queueTimeoutMs;
      const timerHandle = this.timer.setTimeout(() => {
        this.handleTimeout(lease.leaseId);
      }, timeoutMs);

      // Set up abort listener
      let abortHandler: (() => void) | null = null;
      if (request.signal) {
        abortHandler = () => {
          this.handleAbort(lease.leaseId);
        };
        request.signal.addEventListener("abort", abortHandler, { once: true });
      }

      this.waiters.set(lease.leaseId, {
        leaseId: lease.leaseId,
        requestId: request.requestId,
        resolve,
        reject,
        timerHandle,
        abortHandler,
        signal: request.signal ?? null,
      });
    });
  }

  /**
   * Reconcile all pending waiters after any mutation that may have
   * changed queued lease state (release, cancel, tick, shutdown).
   *
   * No polling — driven by events from Gate-controlled operations.
   */
  private reconcile(): void {
    const toProcess = Array.from(this.waiters.entries());

    for (const [leaseId, waiter] of toProcess) {
      const currentLease = this.scheduler.getLease(leaseId);

      if (!currentLease) {
        this.cleanupWaiter(waiter);
        waiter.reject(new GateShutdownError());
        continue;
      }

      if (currentLease.state === "RESERVED") {
        // Promoted!
        this.cleanupWaiter(waiter);
        waiter.resolve(currentLease);
      } else if (currentLease.state === "CANCELLED") {
        this.cleanupWaiter(waiter);
        waiter.reject(new GateAbortedError(leaseId));
      } else if (currentLease.state === "EXPIRED") {
        this.cleanupWaiter(waiter);
        waiter.reject(new GateTimeoutError(leaseId, this.queueTimeoutMs));
      } else if (
        currentLease.state === "RELEASED" ||
        currentLease.state === "FAILED"
      ) {
        // Terminal states — should not normally happen for queued waiters
        this.cleanupWaiter(waiter);
        waiter.reject(new GateShutdownError());
      }
      // If still QUEUED, keep waiting
    }
  }

  private handleTimeout(leaseId: string): void {
    // Tick the scheduler to expire the lease
    this.scheduler.tick();
    this.reconcile();
  }

  private handleAbort(leaseId: string): void {
    // Cancel the request in the scheduler
    this.scheduler.cancelQueued(leaseId);
    this.reconcile();
  }

  private cleanupWaiter(waiter: Waiter): void {
    // Clear timer
    this.timer.clearTimeout(waiter.timerHandle);

    // Remove Gate-owned abort listener — physically detach to prevent
    // stale abort callbacks from firing after the waiter is gone.
    if (waiter.abortHandler && waiter.signal) {
      waiter.signal.removeEventListener("abort", waiter.abortHandler);
    }

    this.waiters.delete(waiter.leaseId);
  }
}