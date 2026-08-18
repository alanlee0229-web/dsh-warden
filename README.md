# DSH Warden

A fair resource scheduler and backpressure control plane for recursive-agent workloads in DeepSeek Harness.

> Warden does not execute agents. Warden governs the right to execute.

## V0.1 — Fair Runtime

Current task: V01-T01 — Core Kernel & Deterministic Scheduler.

## Quick Start

```bash
npm install
npm run typecheck
npm test
```

## Project Structure

```
src/core/          — DSH-independent core kernel
tests/core/        — Core tests
docs/              — Architecture, invariants, roadmap, tasks
```

## License

Private