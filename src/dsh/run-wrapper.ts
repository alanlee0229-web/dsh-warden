// ============================================================
// DSH Warden — Wrapped SubagentRun
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { SubagentRun } from "./types";
import { LeaseGate } from "../runtime/lease-gate";
import { UpstreamDisposeError } from "./errors";
import { RootSessionResolver } from "./root-resolver";

/**
 * Wraps a DSH SubagentRun to enforce Lease release on successful dispose.
 *
 * Contract:
 * - result settlement does NOT release the Lease
 * - Only successful upstream dispose() releases the Lease
 * - If upstream dispose fails: Lease remains RESERVED, fail closed, allow retry
 * - Concurrent dispose: coordinate one in-flight attempt, never double-release
 * - After first successful dispose: later dispose is idempotent
 */
export function wrapSubagentRun(
  upstreamRun: SubagentRun,
  leaseId: string,
  childId: string,
  leaseGate: LeaseGate,
  rootResolver: RootSessionResolver,
): SubagentRun {
  let disposed = false;
  let disposeInFlight = false;
  let disposePromise: Promise<void> | null = null;

  const wrappedDispose = async (): Promise<void> => {
    // Already successfully disposed: idempotent
    if (disposed) {
      return;
    }

    // Another dispose is in flight: wait for it
    if (disposeInFlight && disposePromise) {
      return disposePromise;
    }

    disposeInFlight = true;
    disposePromise = (async () => {
      try {
        // Call upstream dispose
        await upstreamRun.dispose();

        // Success: release Lease exactly once
        disposed = true;
        leaseGate.release(leaseId, "NORMAL_RELEASE");

        // Forget child -> root cache binding
        if (childId) {
          rootResolver.forgetChild(childId);
        }
      } catch (err) {
        // Upstream dispose failed: keep Lease, fail closed
        disposeInFlight = false;
        disposePromise = null;
        throw new UpstreamDisposeError(
          err instanceof Error ? err : new Error(String(err)),
          upstreamRun.id,
        );
      }
    })();

    return disposePromise;
  };

  return {
    get id(): string {
      return upstreamRun.id;
    },
    get localAgent(): unknown {
      return upstreamRun.localAgent;
    },
    get result(): Promise<unknown> {
      return upstreamRun.result;
    },
    dispose: wrappedDispose,
  };
}