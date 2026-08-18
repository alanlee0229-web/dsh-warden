// ============================================================
// DSH Warden — Wrapped SubagentRun
// V01-T02-R1 — Real DSH Contract & Runtime Correctness
//
// Separates upstreamQuiescent from wardenReleased.
// Supports Warden release failure retry via dispose() re-attempt.
// ============================================================

import type { SubagentRun } from "@deepseek-ai/dsh-subagent";
import { LeaseGate } from "../runtime/lease-gate";
import { UpstreamDisposeError } from "./errors";
import { RootSessionResolver } from "./root-resolver";

/**
 * Wraps a DSH SubagentRun to enforce Lease release on successful dispose.
 *
 * Two-phase lifecycle:
 * 1. upstreamQuiescent: upstreamRun.dispose() succeeds → upstream is quiescent
 * 2. wardenReleased: LeaseGate.release() succeeds → Warden capacity freed
 *
 * If upstream dispose succeeds but Warden release fails, the Lease remains
 * RESERVED. A later dispose() call retries the Warden release without
 * re-invoking upstream dispose.
 */
export function wrapSubagentRun(
  upstreamRun: SubagentRun,
  leaseId: string,
  childId: string,
  leaseGate: LeaseGate,
  rootResolver: RootSessionResolver,
): SubagentRun {
  let upstreamQuiescent = false;
  let wardenReleased = false;
  let disposeInFlight = false;
  let disposePromise: Promise<void> | null = null;

  const wrappedDispose = async (): Promise<void> => {
    // Already fully released: idempotent
    if (wardenReleased) return;

    // Another dispose is in flight: wait for it
    if (disposeInFlight && disposePromise) {
      return disposePromise;
    }

    disposeInFlight = true;
    disposePromise = (async () => {
      try {
        // Phase 1: achieve upstream quiescence (only once)
        if (!upstreamQuiescent) {
          await upstreamRun.dispose();
          upstreamQuiescent = true;
        }

        // Phase 2: release Warden Lease (retryable)
        try {
          leaseGate.release(leaseId, "NORMAL_RELEASE");
          wardenReleased = true;
          if (childId) {
            rootResolver.forgetChild(childId);
          }
        } catch (wardenErr) {
          // Warden release failed: upstream is quiescent but Lease retained
          // Allow retry via next dispose() call
          disposeInFlight = false;
          disposePromise = null;
          throw new UpstreamDisposeError(
            wardenErr instanceof Error ? wardenErr : new Error(String(wardenErr)),
            upstreamRun.id,
          );
        }
      } catch (upstreamErr) {
        // Upstream dispose failed: neither quiescent nor released
        disposeInFlight = false;
        disposePromise = null;
        throw new UpstreamDisposeError(
          upstreamErr instanceof Error ? upstreamErr : new Error(String(upstreamErr)),
          upstreamRun.id,
        );
      }
    })();

    return disposePromise;
  };

  return {
    get id() { return upstreamRun.id; },
    get localAgent() { return upstreamRun.localAgent; },
    get result() { return upstreamRun.result; },
    dispose: wrappedDispose,
  } as SubagentRun;
}