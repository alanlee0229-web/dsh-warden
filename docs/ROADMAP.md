# DSH Warden Roadmap

## V0.1 — Fair Runtime

Core objective:
- fairness;
- bounded concurrency;
- bounded queues;
- rate limiting;
- lease-safe accounting;
- explainable decisions.

Current task:
- V01-T01 — DSH-independent core kernel. **IMPLEMENTED.**

Later V0.1 tasks may add:
- DSH adapter;
- Provider Proxy;
- audit/conformance tests;
- spawn-storm benchmark against DSH.

## Later

### Lifecycle Governance
- stall supervision;
- ownership/orphan semantics;
- safer continuation handling.

### Control Plane UI
- resource pressure;
- queue;
- decision timeline;
- why-inspector.

### Advisory Intelligence
- suspicious fan-out;
- duplicate-intent warning;
- advice only, not enforcement.

Future scope is intentionally not implemented during V01-T01.