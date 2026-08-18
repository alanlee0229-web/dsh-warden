# DSH Warden — Compatibility

## Audited Baseline

```
DSH 0.1.0-rc.7
commit 99f6f02fecdb7dff40c3fbc9470f5907c29f74ca
```

## Governance Coverage

```
One-shot alias:       IMPLEMENTED — GATE PENDING
Continuable:          AUDIT-ONLY
Cold resume:          AUDIT-ONLY
Raw provider object:  NOT OBSERVABLE
```

## Supported DSH Paths

| Path | Status |
|---|---|
| `ctx.subagents.start("warden/<provider>")` | IMPLEMENTED — GATE PENDING |
| `tool-subagent` one-shot foreground via Warden alias | IMPLEMENTED — GATE PENDING |
| `tool-subagent` one-shot background via Warden alias | IMPLEMENTED — GATE PENDING |
| `ctx.subagents.start("<original-provider>")` | AUDIT-ONLY — observable but not enforced |
| Fresh continuable via original provider | AUDIT-ONLY |
| Cold resume | AUDIT-ONLY |
| Continuable via Warden alias | UNSUPPORTED — fails loud |
| `ctx.subagents.getProvider("spawn")?.start()` | NOT OBSERVABLE — bypass |

## Known Bypasses

1. **Original provider name bypass:** Callers may use the original provider name directly. Warden observes these calls via lifecycle events but does not pre-admit them.
2. **Raw provider object bypass:** `ctx.subagents.getProvider("spawn")?.start()` bypasses the `SubagentRuntime.start()` dispatch and may not emit public lifecycle events.
3. **Cold resume bypass:** Continuation Manager explicitly documents that cold resume never dispatches through a subagent provider.

## Continuable Policy

Warden V01-T02 intentionally does NOT claim continuable enforcement.

The Warden proxy provider omits `prepareContinuable` even when the upstream provider supports it. This causes `tool-subagent` with `backgroundMode: continuable` and `provider: warden/spawn` to fail loud during mount, because method presence is the current continuable capability signal.

A future native Activation admission seam may change this architecture.

## Provider Lifecycle

- Upstream appears -> Warden alias mounts
- Upstream removed -> old proxy generation deactivated, alias unmounted, queued Warden requests cancelled
- Already-started runs survive provider removal
- Upstream re-added -> new proxy generation wraps new upstream object

## Dependencies

- `@deepseek-ai/dsh-subagent@0.1.0-rc.7` (peer / dev)
- `cordis` (peer / dev, version compatible with rc.7)
- `schemastery` (peer / dev, version compatible with rc.7)

Project uses npm. Do not convert to pnpm.