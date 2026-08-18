// ============================================================
// DSH Warden — Plugin Entry Point (Real Cordis + Schemastery)
// V01-T02-R1 — Real DSH Contract & Runtime Correctness
// ============================================================

import { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";

import { FairScheduler } from "./core/scheduler";
import { DecisionLedger } from "./core/ledger";
import { LeaseGate } from "./runtime/lease-gate";
import { realTimer } from "./runtime/timer";
import {
  RootSessionResolver,
  ProviderRegistry,
  LifecycleAudit,
  validateConfig,
  WardenConfig,
  DEFAULT_CONFIG,
} from "./dsh";

// ============================================================
// Schemastery Config Schema
// ============================================================

const ProxySpec = Schema.object({
  upstream: Schema.string().required(),
  alias: Schema.string(),
  maxActive: Schema.number().default(5),
});

const WardenConfigSchema = Schema.object({
  proxies: Schema.array(ProxySpec).default([]),
  limits: Schema.object({
    globalActive: Schema.number().default(10),
    globalQueued: Schema.number().default(20),
    rootActive: Schema.number().default(5),
    rootQueued: Schema.number().default(10),
    providerActive: Schema.number().default(5),
  }).default(DEFAULT_CONFIG.limits),
  rate: Schema.object({
    globalPerMinute: Schema.number().default(60),
    globalBurst: Schema.number().default(10),
    rootPerMinute: Schema.number().default(30),
    rootBurst: Schema.number().default(5),
  }).default(DEFAULT_CONFIG.rate),
  queue: Schema.object({
    timeoutMs: Schema.number().default(30000),
  }).default(DEFAULT_CONFIG.queue),
  audit: Schema.object({
    maxEntries: Schema.number().default(1000),
  }).default(DEFAULT_CONFIG.audit),
});

// ============================================================
// Plugin Definition
// ============================================================

export const name = "dsh-warden";

export const inject = ["subagents", "agents"];

export const Config = WardenConfigSchema;

export function apply(ctx: Context, config: Record<string, unknown>): void {
  // Validate config through Schemastery
  const validated = Config(config) as unknown as WardenConfig;
  const policy = validateConfig(validated);

  // Get DSH services via ctx root
  const subagents = (ctx as any).root?.subagents ?? (ctx as any).subagents;
  const agents = (ctx as any).root?.agents ?? (ctx as any).agents;

  if (!subagents) {
    throw new Error("dsh-warden requires 'subagents' service");
  }
  if (!agents) {
    throw new Error("dsh-warden requires 'agents' service");
  }

  // Create core scheduler
  const ledger = new DecisionLedger(undefined, validated.audit.maxEntries);
  const scheduler = new FairScheduler(policy, ledger);

  // Create runtime bridge
  const leaseGate = new LeaseGate(scheduler, policy.scheduler.queueTimeoutMs, realTimer);

  // Create root resolver
  const rootResolver = new RootSessionResolver(agents);

  // Create provider registry — uses ctx.on for real DSH lifecycle events
  const registry = new ProviderRegistry(subagents, ctx, leaseGate, rootResolver);

  // Create lifecycle audit — uses ctx.on for real subagent/start and subagent/end
  const managedAliases = validated.proxies.map((p: any) => p.alias);
  const audit = new LifecycleAudit(ctx, managedAliases, validated.audit.maxEntries);
  audit.start();

  // Apply proxy specs
  registry.apply(validated.proxies);

  // Cleanup on plugin disposal
  (ctx as any).on("dispose", () => {
    audit.stop();
    registry.shutdown();
    leaseGate.shutdown();
  });
}