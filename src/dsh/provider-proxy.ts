// ============================================================
// DSH Warden — WardenOneShotProvider (Provider Proxy)
// V01-T02 — DSH Runtime Adapter
// ============================================================

import type {
  SubagentProvider,
  SubagentRun,
  ResolvedSubagentStartRequest,
} from "@deepseek-ai/dsh-subagent";
import { LeaseGate } from "../runtime/lease-gate";
import { RootSessionResolver } from "./root-resolver";
import { wrapSubagentRun } from "./run-wrapper";
import { ProviderGenerationError } from "../runtime/errors";
import { AdmissionRequest } from "../core/types";

interface AgentLike {
  id: string;
  session?: { header?: { parentSession?: string } };
}

/**
 * ONE-SHOT-only provider proxy that wraps a single upstream SubagentProvider.
 *
 * Intentionally does NOT expose prepareContinuable.
 * Method absence is the DSH continuable capability signal.
 */
export class WardenOneShotProvider implements SubagentProvider {
  /** Whether this proxy generation is still accepting new starts */
  private _active = true;

  /** Generation-scoped abort controller — only cancels queued admission for this generation */
  private generationController = new AbortController();

  constructor(
    public readonly name: string,
    private readonly upstream: SubagentProvider,
    private readonly upstreamName: string,
    private readonly leaseGate: LeaseGate,
    private readonly rootResolver: RootSessionResolver,
  ) {
    // Verify the proxy is constructed correctly
    if (!upstream) {
      throw new Error("WardenOneShotProvider requires a valid upstream provider");
    }
  }

  // ---- SubagentProvider interface ----

  get capabilities() {
    return { ...this.upstream.capabilities };
  }

  get inheritsParentContext(): boolean {
    return this.upstream.inheritsParentContext;
  }

  // Intentionally NO prepareContinuable — method absence is the continuable signal

  /**
   * Start a one-shot subagent through Warden governance.
   *
   * Sequence:
   * 1. resolve root session
   * 2. construct AdmissionRequest
   * 3. LeaseGate.acquire() — wait for capacity
   * 4. verify this proxy generation is still active
   * 5. upstream.start() — invoke original provider
   * 6. bind child -> root
   * 7. return wrapped SubagentRun
   */
  async start(request: ResolvedSubagentStartRequest): Promise<SubagentRun> {
    // 1. Resolve root
    const parent = request.parent as AgentLike;
    const { rootId } = this.rootResolver.resolve(parent);

    // 2. Construct AdmissionRequest with generation-scoped signal
    const genSignal = this.generationController.signal;
    let admissionSignal: AbortSignal;
    if (request.signal) {
      const ctrl = new AbortController();
      const abort = () => { try { ctrl.abort(); } catch { /* already aborted */ } };
      request.signal.addEventListener("abort", abort, { once: true });
      genSignal.addEventListener("abort", abort, { once: true });
      admissionSignal = ctrl.signal;
    } else {
      admissionSignal = genSignal;
    }

    const admissionRequest: AdmissionRequest = {
      requestId: `warden_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      rootSessionId: rootId,
      parentSessionId: parent.id,
      provider: this.upstreamName, // Core provider key = upstream name
      kind: "one-shot",
      createdAt: Date.now(),
      signal: admissionSignal,
    };

    // 3. Acquire Lease — this may wait if capacity is full
    const lease = await this.leaseGate.acquire(admissionRequest);

    // 4. Verify this proxy generation is still active
    if (!this._active) {
      // Release immediately with error
      this.leaseGate.release(lease.leaseId, "UPSTREAM_ERROR");
      throw new ProviderGenerationError(this.upstreamName);
    }

    try {
      // 5. Call upstream.start() directly — NOT ctx.subagents.start()
      const upstreamRun = await this.upstream.start(request);

      // 6. Bind child -> root
      const childId = upstreamRun.id;
      this.rootResolver.bindChild(childId, rootId);

      // 7. Return wrapped SubagentRun
      return wrapSubagentRun(
        upstreamRun,
        lease.leaseId,
        childId,
        this.leaseGate,
        this.rootResolver,
      );
    } catch (err) {
      // 5b. Upstream start failed
      const reason = request.signal?.aborted ? "REQUEST_ABORTED" : "UPSTREAM_ERROR";
      this.leaseGate.release(lease.leaseId, reason);
      throw err;
    }
  }

  // ---- Lifecycle ----

  /**
   * Whether this proxy generation is still accepting new starts.
   */
  get active(): boolean {
    return this._active;
  }

  /**
   * Deactivate this proxy generation. Aborts the generation-scoped
   * AbortController, which cancels only this generation's queued
   * admission requests without affecting already-started runs or
   * other provider generations.
   */
  deactivate(): void {
    this._active = false;
    this.generationController.abort();
  }

  /**
   * Get the upstream provider name (for quota key).
   */
  get upstreamProviderName(): string {
    return this.upstreamName;
  }
}