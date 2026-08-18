# DSH Warden Project Handoff

> This file is the current-truth snapshot for project recovery.
> It is NOT a chronological development diary.

## Metadata

- Last Updated: 2026-08-18
- Project: DSH Warden
- Project Version: V0.1 — Fair Runtime
- Current Phase: DSH Runtime Integration
- Current Task: V01-T02-R1
- Task Status: IMPLEMENTED (Gate Review: PENDING — Final Corrections Applied)
- Repository: alanlee0229-web/dsh-warden
- Working Branch: v01-t02-r1

## 1. Product Definition

**DSH Warden** is a fair resource scheduler and backpressure control plane for recursive-agent workloads in DeepSeek Harness.

Core principle:

> Warden does not execute agents. Warden governs the right to execute.

Current V0.1 success objective:

> Prevent one runaway root session from monopolizing the recursive-agent runtime.

## 2. Current Architecture Baseline

Approved for V01-T01-R2:

- DSH-independent `warden-core`
- AdmissionRequest with first-class AbortSignal (physically detached listeners)
- Global / root-session / provider capacity (zero-cap providers correctly blocked)
- Global queue bound enforcement
- Root-level fair scheduling
- Provider-aware subqueues
- All-or-nothing token-bucket rate limiting (global + root)
- Shared injected clock for all rate buckets
- Bounded queues / backpressure
- Lease-based capacity accounting with state-safe release
- Decision Ledger with accurate blocking reasons + DUPLICATE_RELEASE
- Deterministic test seams for time and IDs
- Deterministic queue timeout via `scheduler.tick()`
- No denied-request lease leak
- Unknown release throws LeaseNotFoundError
- Queue waitMs uses queuedAt (actual queue residence time)

Added in V01-T02:

- Release reason forwarding (C1)
- Read-only lease lookup (C2)
- Runtime-generic LeaseGate (async bridge, no polling)
- Injectable Timer interface (real + fake)
- RootSessionResolver (live lineage walk, cycle detection, bind/forget)
- WardenOneShotProvider (one-shot proxy, no prepareContinuable)
- Provider Registry (lifecycle mirroring, generation management)
- LifecycleAudit (bounded, observer-isolated)
- Config validation (Schemastery-compatible)
- DSH plugin entry point (cordis convention)
- docs/DSH_INTEGRATION.md (D1-D10 invariants)
- docs/COMPATIBILITY.md (coverage matrix, known bypasses)

Not yet approved for implementation:

- Continuable enforcement
- Cold-resume admission
- DSH source patch
- UI
- lifecycle supervisor
- semantic/LLM intelligence

## 3. Frozen Invariants

- W1: Active leases never exceed global hard cap.
- W2: Active leases belonging to a root never exceed root hard cap.
- W3: Active leases using a provider never exceed provider hard cap.
- W4: Queued requests consume no active slot.
- W5: Every admitted lease releases capacity exactly once.
- W6: A queued request cancelled before admission never reaches execution.
- W7: A ready root cannot be indefinitely starved by another busy root.
- W8: Core contains no DSH-specific dependency.
- W9: Decision Ledger does not alter scheduler behavior.
- W10: No LLM call exists in the control path.

### DSH Integration Invariants (V01-T02)

- D1: Upstream provider is never invoked before Warden admission.
- D2: One-shot Lease remains RESERVED until upstream dispose succeeds.
- D3: Result settlement alone never releases the Lease.
- D4: Upstream start failure releases admitted capacity exactly once.
- D5: A removed provider generation never starts work that was still queued.
- D6: Provider removal alone never cancels an already-started run.
- D7: Proxy preserves upstream one-shot capabilities and context wording metadata.
- D8: Proxy does not advertise continuable capability.
- D9: Original-provider runtime calls are not falsely labeled ENFORCED.
- D10: No DSH dependency enters `src/core`.

## 4. Completed Tasks

### V01-T01 — Core Kernel & Deterministic Scheduler

Status: IMPLEMENTED (Gate Review: REVISION REQUIRED)

### V01-T01-R1 — Core Kernel Gate Corrections

Status: IMPLEMENTED (Gate Review: REVISION REQUIRED)

### V01-T01-R2 — Final Core Gate Corrections

Status: IMPLEMENTED (Gate Review: ACCEPTED)

### V01-T02 — DSH Runtime Adapter & One-Shot Provider Proxy

Status: IMPLEMENTED (Gate Review: REVISION REQUIRED)

### V01-T02-R1 — Real DSH Contract & Runtime Correctness

Status: IMPLEMENTED (Gate Review: PENDING)

## 5. Current Task State

### V01-T02-R1 — Real DSH Contract & Runtime Correctness

Status: IMPLEMENTED (Gate Review: PENDING — Final Corrections Applied)

T02-R1 Corrections:
- **R1-01**: LeaseGate.cleanupWaiter now physically removes Gate-owned abort signal listener (was: comment-only stub)
- **R1-02**: Waiter interface stores `signal` reference for proper listener cleanup
- **R1-03**: Coverage matrix updated across HANDOFF.md, COMPATIBILITY.md, DSH_INTEGRATION.md: one-shot alias → IMPLEMENTED — GATE PENDING
- **R1-04**: Added regression tests: Gate-owned abort listener removal on promotion + shutdown
- **R1-05**: Tag v0.1-t01-accepted deleted (contained T02 failed baseline)
- **R1-06**: real-dsh-smoke.test.ts — replaced manual WardenOneShotProvider test with production plugin loading test via `await import("../../src/plugin")` + `ctx.plugin(wardenPlugin, wardenConfig)`, verifying full D1-D3 lifecycle through real DSH SubagentRuntime
- **R1-07**: Fixed fake upstream result shape to DSH-compatible `{output, stopReason}` to prevent unhandled rejections in real DSH smoke tests
- **R1-08**: provider-proxy.test.ts — added "R1: Generation Removal Race" describe block with deactivate-cancels-queued-admission test (capacity=1, second request queues, deactivate cancels queued via GateAbortedError, started run unaffected)
- **R1-09**: provider-proxy.test.ts — added dispose retry idempotency test (first dispose succeeds and releases capacity, second dispose is idempotent)
- **R1-10**: GateAbortedError import added to provider-proxy.test.ts from `../../src/runtime/errors`

T02-R1 Final Corrections (2026-08-18):
- **F-01**: Provider generation 禁止 cancelAllQueued() — each WardenOneShotProvider uses independent generation AbortController; deactivate() aborts only its own generation's queued admission
- **F-02**: Deleted LeaseGate.cancelAllQueued() and Core scheduler.cancelQueued(); shutdown uses scheduler.cancel(waiter.requestId); handleAbort uses scheduler.cancel(lease.requestId) via getLease
- **F-03**: Production plugin removed all ctx as any casts; uses ctx.root.get("subagents") / ctx.root.get("agents") and ctx.on("dispose", ...) for Cordis-compliant cleanup
- **F-04**: real-dsh-smoke.test.ts — fake upstream satisfies SubagentProvider; capabilities use 4 official fields (background, oneShot, streaming, vision); prompt uses ContentBlock[]; real AbortSignal; stopReason uses "completed"
- **F-05**: Added cross-provider generation test: deactivate spawn does NOT cancel queued codex; added Warden release failure retry test: first leaseGate.release() throws, second dispose retry succeeds, upstream.dispose called only once
- **F-06**: Alias default: { upstream: "spawn" } → alias = "warden/spawn"; maxActive default uses formal limits.providerActive
- **F-07**: denied/rate_limited now throw typed GateDeniedError / GateRateLimitedError instead of generic Error

T02 Baseline Status: REVISION REQUIRED

T02 Implements:
- **C1**: Release reason forwarding in `scheduler.release(leaseId, reason)`
- **C2**: Read-only lease lookup via `scheduler.getLease(leaseId)`
- **Runtime Layer**: `LeaseGate` (async bridge, no polling), `Timer` interface (real + fake)
- **DSH Layer**: `RootSessionResolver`, `WardenOneShotProvider`, `ProviderRegistry`, `LifecycleAudit`, config validation
- **Plugin**: `src/plugin.ts` — cordis-compatible DSH plugin entry point
- **Documentation**: `docs/DSH_INTEGRATION.md`, `docs/COMPATIBILITY.md`
- **Tests**: 5 new test files covering LeaseGate, Core Seam, Root Resolver, Provider Proxy, Config/Audit, and Integration Smoke

Upstream Baseline:
- DSH: `dsh@0.1.0-rc.7`
- Commit: `99f6f02fecdb7dff40c3fbc9470f5907c29f74ca`

Coverage Matrix:
```
one-shot alias:       IMPLEMENTED — GATE PENDING
one-shot foreground:  IMPLEMENTED — GATE PENDING
one-shot background:  IMPLEMENTED — GATE PENDING
original provider:    AUDIT-ONLY
continuable:          AUDIT-ONLY
cold resume:          AUDIT-ONLY
raw provider object:  NOT OBSERVABLE / BYPASS
```

## 6. Current Test Baseline

- Total: 168 tests across 15 files
- Unit: 5 new test files (runtime, core seam, DSH)
- Original T01 tests preserved: 84 tests across 8 files
- Full T02 test suite: tests/runtime/lease-gate.test.ts (16), tests/core/scheduler-t02-seam.test.ts (11), tests/dsh/root-resolver.test.ts (10), tests/dsh/provider-proxy.test.ts (21), tests/dsh/config-audit.test.ts (17), tests/dsh/integration-smoke.test.ts (6), tests/dsh/real-dsh-smoke.test.ts (3)
- New R1 regression tests: cross-provider isolation, Warden release failure retry
- Typecheck: PASSED
- All tests: PASSED (168/168)

## 7. Known Issues

### P0
None.

### P1
None.

### P2
None.

## 8. Open Architecture Questions

None.

## 9. Explicitly Rejected Directions

For V01-T01-R1:

- No DSH source fork.
- No DSH integration.
- No LLM in control path.
- No infinite queue.
- No priority classes.
- No preemption.
- No Token or cost accounting.
- No semantic duplicate detection.
- No full dashboard.
- No distributed scheduling.
- No active-agent cancellation semantics (belongs to later lifecycle work).
- No scheduler rewrite.

## 10. Next Exact Action

**WAIT_FOR_T02_R1_GATE_REVIEW**

Do not begin V01-T03 until V01-T02-R1 is accepted.

## 11. Recovery Instructions

For any new Trae session or ChatGPT project window:

1. Read `HANDOFF.md`.
2. Read `docs/ARCHITECTURE.md`.
3. Read `docs/INVARIANTS.md`.
4. Read the current task under `docs/tasks/`.
5. Inspect actual code and tests.
6. Treat actual code/tests as higher authority than narrative state.
7. Do not change frozen architecture without an explicit architecture decision.

Source-of-truth priority:

```text
Actual code + test evidence
        >
HANDOFF current state
        >
chat memory
```