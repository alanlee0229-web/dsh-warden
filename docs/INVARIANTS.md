# DSH Warden Invariants

These invariants are frozen for V01-T01.

## W1 — Global Capacity

Active leases never exceed the global hard cap.

## W2 — Root Capacity

Active leases belonging to one root session never exceed that root's hard cap.

## W3 — Provider Capacity

Active leases using one provider never exceed that provider's hard cap.

## W4 — Queue Does Not Consume Active Capacity

Queued requests consume no global, root, or provider active slot.

## W5 — Exactly-Once Release

Every admitted lease releases its reserved capacity exactly once.

Duplicate release must never decrement capacity twice.

## W6 — Pre-Admission Cancellation Safety

A queued request cancelled before admission never reaches execution.

## W7 — Fairness / No Indefinite Starvation

A ready root cannot be indefinitely starved by another continuously busy root when capacity is repeatedly released.

## W8 — DSH-Independent Core

`src/core` contains no dependency on DeepSeek Harness or its runtime-specific types.

## W9 — Observational Ledger

Decision Ledger recording cannot alter scheduler behavior.

## W10 — No LLM in Enforcement

No LLM call exists in the control path.

---

If implementation pressure conflicts with one of these invariants, stop and raise an architecture question. Do not weaken an invariant merely to make tests pass.