# DSH Warden — DSH Integration

## Status

V01-T02 — DSH Runtime Adapter & One-Shot Provider Proxy

## Upstream Baseline

- **DSH version:** `dsh@0.1.0-rc.7`
- **Audited commit:** `99f6f02fecdb7dff40c3fbc9470f5907c29f74ca`
- **Primary package:** `@deepseek-ai/dsh-subagent@0.1.0-rc.7`

## Architecture

```
DeepSeek Harness Runtime
        |
        v
ctx.subagents.start("warden/<provider>")
        |
        v
WardenOneShotProvider (alias)
        |
        v
RootSessionResolver -> rootSessionId
        |
        v
AdmissionRequest(kind = one-shot, provider = upstreamName)
        |
        v
LeaseGate.acquire() -> async wait
        |
        v
FairScheduler -> admit / queue / deny
        |
        v
Lease RESERVED
        |
        v
upstream.start() -> SubagentRun
        |
        v
Wrapped SubagentRun
        |
        v
run.result settles (Lease STILL RESERVED)
        |
        v
wrapped run.dispose() -> upstream dispose SUCCESS -> Lease RELEASE
```

## DSH Integration Invariants

### D1
Upstream provider is never invoked before Warden admission.

### D2
One-shot Lease remains RESERVED until upstream dispose succeeds.

### D3
Result settlement alone never releases the Lease.

### D4
Upstream start failure releases admitted capacity exactly once.

### D5
A removed provider generation never starts work that was still queued.

### D6
Provider removal alone never cancels an already-started run.

### D7
Proxy preserves upstream one-shot capabilities and context wording metadata.

### D8
Proxy does not advertise continuable capability.

### D9
Original-provider runtime calls are not falsely labeled ENFORCED.

### D10
No DSH dependency enters `src/core`.

## Coverage Matrix

| Path | V01-T02 governance |
|---|---|
| `ctx.subagents.start("warden/<provider>")` | IMPLEMENTED — GATE PENDING |
| `tool-subagent`, one-shot foreground, Warden alias | IMPLEMENTED — GATE PENDING |
| `tool-subagent`, one-shot background, Warden alias | IMPLEMENTED — GATE PENDING |
| `ctx.subagents.start("<original-provider>")` | AUDIT-ONLY |
| fresh continuable through original provider | AUDIT-ONLY |
| cold resume | AUDIT-ONLY |
| continuable through Warden alias | INTENTIONALLY UNSUPPORTED / FAIL LOUD |
| direct raw `getProvider(original).start()` | NOT OBSERVABLE / BYPASS |

## Known Limitations

1. Callers may deliberately use the original provider name — runtime lifecycle is observable; execution is not pre-admitted by Warden.
2. A plugin may obtain the raw provider object and call `ctx.subagents.getProvider("spawn")?.start(...)` — this bypasses `SubagentRuntime.start()` and may produce no public subagent lifecycle event.
3. Continuable cold resume bypasses providers by design.
4. V01-T02 is a cooperative control plane, not a security boundary.