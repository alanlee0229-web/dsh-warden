# DSH Warden V01-T01-R1 Gate Review

## Gate Decision

**REVISION REQUIRED — narrowly scoped R2**

The R1 implementation fixed the previously identified F-01 through F-10 issues and materially improved the kernel.

However, adversarial review found one remaining **P0 invariant violation** plus several small correctness/observability hygiene issues.

T02 remains unauthorized.

---

# Verified R1 Improvements

The following previously reported defects are confirmed corrected in source:

- global.maxQueued enforcement;
- no lease creation for queue-full denial;
- pre-aborted request handling;
- queued AbortSignal cancellation;
- invalid release checks before counter mutation;
- root TokenBucket uses injected clock;
- global + root rate admission is all-or-nothing;
- duplicate release is idempotent and auditable;
- deterministic queue timeout via tick();
- decision ledger records CAPACITY_AVAILABLE / real capacity blocker;
- W9 ledger invariance regression coverage exists.

Independent adversarial checks also confirmed:
- global queue bound;
- invalid release counter integrity;
- late abort does not mutate an already RESERVED lease;
- deterministic timeout;
- transactional rate limiting;
- no obvious root starvation in repeated-release tests.

---

# F-11 — P0: zero-cap Provider can be admitted from queue

Severity: **P0 / W3 violation**

Frozen invariant:

> W3: Active leases using a provider never exceed provider hard cap.

Current implementation:

```ts
private getBlockedProviders(): Set<string> {
  const blocked = new Set<string>();
  for (const [provider, active] of this.providerActive) {
    const limit = this.getProviderPolicy(provider).maxActive;
    if (active >= limit) {
      blocked.add(provider);
    }
  }
  return blocked;
}
```

Problem:

A provider with:

```text
maxActive = 0
```

has never been active, so it does not yet exist in `providerActive`.

Submission correctly queues it because:

```text
0 >= 0
```

blocks direct admission.

But later, when another lease is released, `tryScheduleFromQueues()` computes `blockedProviders` only from keys already present in `providerActive`.

The zero-cap provider is absent from the set and is therefore treated as eligible by `dequeueEligible()`.

Observed reproduction:

```text
provider ok      maxActive = 1
provider blocked maxActive = 0
global           maxActive = 1

submit ok      -> ADMITTED
submit blocked -> QUEUED

release ok

Observed:
blocked lease -> RESERVED
providerActive = 1
providerLimit  = 0
```

This is a direct W3 failure.

Required correction:

`getBlockedProviders()` must evaluate every provider currently relevant to scheduling, not only providers that have previously been active.

Authorized minimal strategy:

```text
candidate providers =
    keys(providerActive)
    UNION
    provider names currently represented in root queues
```

For every candidate provider:

```ts
active = providerActive.get(provider) ?? 0
limit  = getProviderPolicy(provider).maxActive

if active >= limit:
    blocked.add(provider)
```

This also correctly handles:

```text
providerDefaults.maxActive = 0
```

for provider names not explicitly listed in `policy.providers`.

Do not special-case only explicit zero-cap providers.

Mandatory regression tests:

1. explicit provider `maxActive=0`;
2. default provider policy `maxActive=0` for an unknown provider name;
3. zero-cap provider remains queued across releases of unrelated providers;
4. W3 remains true under a seeded mixed-provider stress sequence.

---

# F-12 — Abort listener is logically neutralized but not physically detached

Severity: **P1**

Current implementation stores only:

```text
leaseId -> handler
```

and `detachAbortListener()` deletes that Map entry but cannot call:

```ts
signal.removeEventListener(...)
```

because the signal reference was discarded.

The code comment explicitly acknowledges this.

Late abort currently does not mutate an admitted lease because `cancel()` rejects RESERVED state, so this is not a W6 failure.

However, the listener closure remains attached to a potentially long-lived AbortSignal until that signal eventually aborts.

For a recursive-agent runtime with many queued/admitted children this is undesirable retention and contradicts the documentation wording that the listener is "detached".

Required correction:

Store:

```ts
leaseId -> { signal, handler }
```

or equivalent.

On:
- queued cancellation;
- promotion QUEUED -> RESERVED;
- timeout;
- other terminal queue exit;

call:

```ts
signal.removeEventListener("abort", handler)
```

and remove the registry entry.

Mandatory test:
- use a controllable/mock signal or spy;
- prove one addEventListener and one matching removeEventListener on promotion/cancel/timeout;
- late abort after promotion still causes zero scheduler mutation.

Do not implement active-agent cancellation.

---

# F-13 — Queue waitMs uses request.createdAt instead of lease.queuedAt

Severity: **P2**

Current queued-promotion ledger entry uses:

```ts
waitMs: now - lease.createdAt
```

This does not represent queue wait.

`AdmissionRequest.createdAt` may precede actual queue insertion and is externally supplied.

Required correction:

For queued promotion use:

```ts
waitMs = now - lease.queuedAt
```

with a safe fallback only if queuedAt is unexpectedly absent.

Mandatory deterministic test:
- createdAt differs materially from queuedAt;
- advance fake clock;
- ledger waitMs equals actual queue residence duration.

---

# F-14 — Unknown scheduler release is silently ignored

Severity: **P2**

Current:

```ts
const lease = leaseManager.getLease(leaseId)
if (!lease) return
```

R1 contract required an explicit documented policy and recommended a typed `LeaseNotFoundError`.

Current architecture documentation does not define silent unknown-release semantics.

Required decision for R2:

Freeze:

```text
release(unknown lease)
-> throw LeaseNotFoundError
-> zero counter mutation
-> zero scheduling mutation
```

Use the existing typed error.

Mandatory test:
- unknown lease throws LeaseNotFoundError;
- snapshots remain unchanged.

This makes lifecycle accounting failures visible instead of hiding them.

---

# F-15 — Documentation / handoff precision

Severity: **P2**

Correct minor inconsistencies while updating R2:

- HANDOFF currently says `DUPLICATE_REASON`; actual reason is `DUPLICATE_RELEASE`.
- ARCHITECTURE says AbortSignal listener is detached; after F-12 this statement must become literally true.
- Document unknown-release typed-error behavior.
- Document zero-cap provider semantics as a supported hard-cap case.

No product-positioning changes.

---

# Additional Gate Evidence

A deterministic randomized state-machine audit was run against the submitted R1 kernel.

Before F-11 correction:
- multiple seeds violated W3 through zero-cap providers.

A temporary minimal correction that evaluated queued provider names as capacity candidates was applied outside the submitted repository.

After that isolated correction:
- 50 deterministic seeds;
- 200 operations per seed;
- mixed submit/release/cancel/tick operations;
- zero observed:
  - global cap violations;
  - root cap violations;
  - provider cap violations;
  - queue-count mismatches;
  - REQUESTED lease leaks;
  - active-counter/lease-count divergence.

This temporary patch is review evidence only.
Trae must implement the authorized R2 correction in the repository and add tests.

---

# Gate Decision

```text
V01-T01-R1 = REVISION REQUIRED
Next authorized task = V01-T01-R2
T02 = NOT AUTHORIZED
```

No architecture reset.
