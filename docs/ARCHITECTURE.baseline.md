# DSH Warden Architecture Baseline

## Status

Approved baseline for **V01-T01 only**.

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

## Resource Hierarchy

A request requires capacity from all applicable dimensions:

1. Global
2. Root Session
3. Provider

Reservations must be atomic with respect to scheduler state.

## Fairness Tenant

`rootSessionId`

Parent agents are not independent fairness tenants.

## Scheduler

V01-T01 discipline:

- root-level fair round robin;
- provider-aware FIFO subqueues within each root;
- no priority;
- no preemption.

Goal:

> A continuously busy root cannot indefinitely starve another eligible root.

## Lease

Lease is the accounting unit for active execution capacity.

An admitted lease consumes:
- one global slot;
- one root slot;
- one provider slot.

Queued requests consume no active slots.

Every admitted lease must release exactly once.

The implementation must explicitly choose and document duplicate-release behavior.

## Backpressure

No unbounded queue.

When capacity cannot be reserved:
- queue if queue capacity exists;
- deny if queue capacity is exhausted.

## Rate Limiting

Use deterministic token buckets for:
- global request rate;
- root-session request rate.

Rate limiting is separate from active concurrency.

## Cancellation

Queued AbortSignal cancellation must:
- remove request from queue;
- record cancellation;
- never invoke later execution;
- never leak capacity.

## Decision Ledger

The ledger is observational.

It must not change scheduler decisions.

Every governance action must carry a typed reason and resource snapshot.

## Determinism

Tests must not depend on wall-clock sleeping.

Inject or abstract:
- time;
- identifiers.

## Forbidden T01 Coupling

`src/core` must not import:
- DeepSeek Harness;
- Cordis;
- DSH provider/session/tool types;
- LLM SDKs.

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
