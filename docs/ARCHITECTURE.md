# DSH Warden Architecture

## Status

Approved baseline for **V01-T01 and V01-T01-R1**.

## Product Role

DSH Warden is a resource-governance control plane.

> Warden does not execute agents. Warden governs the right to execute.

## V01-T01 Boundary

Implement only a DSH-independent deterministic core.

```text
future runtime adapter
        |
        v
AdmissionRequest
        |
        v
Rate Limit
        |
        v
Root / Provider Queues
        |
        v
Fair Scheduler
        |
        v
Atomic Capacity Reservation
        |
        v
Lease
        |
        v
future execution
        |
        v
Release
        |
        v
Decision Ledger
```

## Module Map

| Module | File | Purpose |
|--------|------|---------|
| Types | `src/core/types.ts` | All core type definitions: Lease, Decision, Policy, AdmissionRequest, etc. |
| Errors | `src/core/errors.ts` | Typed error classes for capacity, queue, rate-limit, and lease errors |
| Token Bucket | `src/core/token-bucket.ts` | Deterministic token bucket with injectable clock; RateLimiter for global + root rate checks |
| Decision Ledger | `src/core/ledger.ts` | In-memory bounded ledger recording all governance decisions with snapshots |
| Lease Manager | `src/core/lease-manager.ts` | Lease lifecycle with explicit state machine; idempotent duplicate release |
| Root Queues | `src/core/root-queues.ts` | Per-root, per-provider FIFO subqueues; prevents provider head-of-line blocking |
| Scheduler | `src/core/scheduler.ts` | Fair round-robin scheduler; atomic capacity reservation; cancellation handling |
| Index | `src/core/index.ts` | Barrel export of all core modules |

## Resource Hierarchy

A request requires capacity from all applicable dimensions:

1. Global
2. Root Session
3. Provider

Reservations are atomic with respect to scheduler state.

## Fairness Tenant

`rootSessionId`

Parent agents are not independent fairness tenants.

## Scheduler Discipline

V01-T01 discipline:

- root-level fair round robin;
- provider-aware FIFO subqueues within each root;
- no priority;
- no preemption.

Goal:

> A continuously busy root cannot indefinitely starve another eligible root.

## Scheduler Queue-Selection Rule

When scheduling from queues, the scheduler iterates roots in round-robin order. For each root, it checks provider subqueues in insertion order, skipping providers whose capacity is exhausted. The first eligible request is admitted.

## Lease Lifecycle

```
REQUESTED ──> QUEUED ──> RESERVED ──> RELEASED
    │            │            │
    │            │            └──> FAILED
    │            │
    │            └──> CANCELLED
    │            └──> EXPIRED
    │
    └──> RESERVED (direct admit, bypassing queue)
    └──> CANCELLED
    └──> FAILED
```

## Duplicate Release Behavior

**Idempotent no-op.** Calling `release()` on an already-released lease returns the lease as-is without error and without mutating capacity counters. This is tested and documented in `tests/core/lease-manager.test.ts`.

## Cancellation Semantics

- Queued cancellation: removes request from queue, records CANCEL/REQUEST_ABORTED in ledger, lease transitions to CANCELLED.
- Admitted requests cannot be cancelled via `cancel()`.
- Cancellation is race-safe: cancel + release does not double-settle.

## Deterministic Clock / ID Injection

- `TokenBucket` accepts an injectable `Clock` interface (`now(): number`).
- Tests use a fake clock that advances manually.
- `LeaseManager` uses a monotonic counter for lease IDs; `resetLeaseCounter()` available for tests.
- `DecisionLedger` uses an injectable `IdGenerator` interface.

## Backpressure

No unbounded queue.

When capacity cannot be reserved:
- queue if queue capacity exists;
- deny if queue capacity is exhausted.

## Rate Limiting

Separate from active concurrency. Deterministic token buckets for:
- global request rate;
- root-session request rate.

## Decision Ledger

The ledger is observational. It must not change scheduler decisions.

Every governance action carries a typed reason and resource snapshot.

## Forbidden T01 Coupling

`src/core` must not import:
- DeepSeek Harness;
- Cordis;
- DSH provider/session/tool types;
- LLM SDKs.

## Known T01 Limitations

- No persistence (in-memory only).
- No distributed coordination.
- No priority classes.
- No preemption.
- No retry intelligence.
- No token/cost accounting.
- No DSH integration.

## R1 Architecture Additions

### All-or-Nothing Rate Admission

Rate limiter uses peek-then-consume: both global and root buckets are checked before either token is consumed. If root fails, global is untouched. This eliminates the T01 bug where global tokens were permanently consumed by root-rejected requests.

### Shared Injected Clock

`RateLimiter` stores the injected `Clock` and passes it to all dynamically-created root `TokenBucket` instances. All rate buckets in a scheduler share the same deterministic time source.

### AbortSignal Queued Semantics

`AdmissionRequest.signal` is now fully honored:
- Pre-aborted requests are rejected with `REQUEST_ABORTED` before any capacity check.
- Queued requests register an abort listener that triggers cancellation.
- On admission, release, cancellation, or timeout, the listener is **physically detached** via `signal.removeEventListener("abort", handler)`, preventing long-lived retention.
- Late abort after promotion does not mutate scheduler state.

### Queue Timeout / Deterministic Tick

`Policy.scheduler.queueTimeoutMs` defines the maximum queue wait time. `scheduler.tick()` sweeps queued leases, transitions expired ones to `EXPIRED`, and records `QUEUE_TIMEOUT` decisions. No background daemon; uses injected clock.

### Invalid Release Behavior

`FairScheduler.release()` validates lease state before any counter mutation:
- `RESERVED` -> release capacity exactly once.
- `RELEASED` -> idempotent no-op + audit event (`DUPLICATE_RELEASE`).
- Any other state -> throws `InvalidStateTransitionError` with zero counter mutation.

### Duplicate-Release Audit Semantics

Duplicate release is idempotent (no counter mutation) but records a `RELEASE` decision with reason `DUPLICATE_RELEASE` in the ledger, making it observable without side effects.

### Unknown Release Behavior

Releasing an unknown lease ID throws `LeaseNotFoundError` with zero counter or queue mutation. This makes lifecycle accounting failures visible.

### Zero-Cap Provider Semantics

A provider with `maxActive = 0` is a valid hard-cap: requests for that provider are never admitted. `getBlockedProviders()` evaluates all providers currently relevant to scheduling (union of active provider names and queued provider names), ensuring zero-cap providers that have never been active are correctly blocked from dequeue.

### Decision Reason Precedence

Admission records `CAPACITY_AVAILABLE`. Queue decisions report the actual blocking dimension with precedence:
```
GLOBAL_CAPACITY > ROOT_CAPACITY > PROVIDER_CAPACITY
```
This precedence is for explanation only and does not alter capacity semantics.

## Future Architecture

Not part of T01 implementation:

```text
warden-core
    |
    +-- future DSH ProviderProxyAdapter
    |
    +-- future NativeAdmissionAdapter
```

The core must remain adapter-agnostic.