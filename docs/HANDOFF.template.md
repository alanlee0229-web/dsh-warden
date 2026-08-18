# DSH Warden Project Handoff

> This file is the current-truth snapshot for project recovery.
> It is NOT a chronological development diary.

## Metadata

- Last Updated: NOT_STARTED
- Project: DSH Warden
- Project Version: V0.1 — Fair Runtime
- Current Phase: Core Kernel
- Current Task: V01-T01
- Task Status: READY_FOR_IMPLEMENTATION
- Repository Commit: N/A
- Working Branch: N/A

## 1. Product Definition

**DSH Warden** is a fair resource scheduler and backpressure control plane for recursive-agent workloads in DeepSeek Harness.

Core principle:

> Warden does not execute agents. Warden governs the right to execute.

Current V0.1 success objective:

> Prevent one runaway root session from monopolizing the recursive-agent runtime.

## 2. Current Architecture Baseline

Approved for V01-T01:

- DSH-independent `warden-core`
- AdmissionRequest
- Global / root-session / provider capacity
- Root-level fair scheduling
- Provider-aware subqueues
- Token-bucket rate limiting
- Bounded queues / backpressure
- Lease-based capacity accounting
- Decision Ledger
- Deterministic test seams for time and IDs

Not yet approved for implementation:

- DSH Provider Proxy
- DSH native admission integration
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

## 4. Completed Tasks

None.

## 5. Current Task State

### V01-T01 — Core Kernel & Deterministic Scheduler

Status: READY_FOR_IMPLEMENTATION

Implemented:
- None yet.

Not Implemented:
- Entire T01 scope.

Tests:
- Not run yet.

Failures:
- None known yet.

## 6. Current Test Baseline

- Unit: NOT_RUN
- Typecheck: NOT_RUN
- Stress: NOT_RUN
- Integration with DSH: OUT_OF_SCOPE_FOR_T01

## 7. Known Issues

### P0
None known.

### P1
None known.

### P2
None known.

## 8. Open Architecture Questions

None at task start.

## 9. Explicitly Rejected Directions

For V01-T01:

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
- Do not duplicate existing DSH ecosystem features.

## 10. Next Exact Action

Implement V01-T01 exactly as specified in:

`docs/tasks/V01-T01.md`

After implementation, update this file and set:

`Next Exact Action = WAIT_FOR_T01_GATE_REVIEW`

Do not begin T02.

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
