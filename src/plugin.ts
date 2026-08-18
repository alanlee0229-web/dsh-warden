// ============================================================
// DSH Warden — Plugin Entry Point
// V01-T02 — DSH Runtime Adapter
// ============================================================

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
  SubagentRuntimeAccess,
  AgentRuntimeAccess,
  CordisContext,
} from "./dsh";

/**
 * Plugin name (DSH convention).
 */
export const name = "dsh-warden";

/**
 * Dependencies to inject (Cordis convention).
 */
export const inject = ["subagents", "agents"];

/**
 * Plugin configuration schema.
 * Uses inline validation since Schemastery may not be available.
 */
export const Config = {
  /**
   * Validate and normalize user config.
   */
  validate(config: unknown): WardenConfig {
    const raw = config as Partial<WardenConfig> | undefined;
    return {
      proxies: raw?.proxies ?? DEFAULT_CONFIG.proxies,
      limits: {
        globalActive:
          raw?.limits?.globalActive ?? DEFAULT_CONFIG.limits.globalActive,
        globalQueued:
          raw?.limits?.globalQueued ?? DEFAULT_CONFIG.limits.globalQueued,
        rootActive:
          raw?.limits?.rootActive ?? DEFAULT_CONFIG.limits.rootActive,
        rootQueued:
          raw?.limits?.rootQueued ?? DEFAULT_CONFIG.limits.rootQueued,
        providerActive:
          raw?.limits?.providerActive ?? DEFAULT_CONFIG.limits.providerActive,
      },
      rate: {
        globalPerMinute:
          raw?.rate?.globalPerMinute ?? DEFAULT_CONFIG.rate.globalPerMinute,
        globalBurst:
          raw?.rate?.globalBurst ?? DEFAULT_CONFIG.rate.globalBurst,
        rootPerMinute:
          raw?.rate?.rootPerMinute ?? DEFAULT_CONFIG.rate.rootPerMinute,
        rootBurst:
          raw?.rate?.rootBurst ?? DEFAULT_CONFIG.rate.rootBurst,
      },
      queue: {
        timeoutMs: raw?.queue?.timeoutMs ?? DEFAULT_CONFIG.queue.timeoutMs,
      },
      audit: {
        maxEntries: raw?.audit?.maxEntries ?? DEFAULT_CONFIG.audit.maxEntries,
      },
    };
  },
};

/**
 * Plugin apply function.
 */
export function apply(
  ctx: CordisContext,
  rawConfig: Record<string, unknown>,
): void {
  // Validate config
  const config = Config.validate(rawConfig);
  const policy = validateConfig(config);

  // Get DSH services
  const subagents = ctx.get("subagents") as SubagentRuntimeAccess | undefined;
  const agents = ctx.get("agents") as AgentRuntimeAccess | undefined;

  if (!subagents) {
    throw new Error("dsh-warden requires 'subagents' service");
  }
  if (!agents) {
    throw new Error("dsh-warden requires 'agents' service");
  }

  // Create core scheduler
  const ledger = new DecisionLedger(undefined, config.audit.maxEntries);
  const scheduler = new FairScheduler(policy, ledger);

  // Create runtime bridge
  const leaseGate = new LeaseGate(scheduler, realTimer);

  // Create root resolver
  const rootResolver = new RootSessionResolver(agents);

  // Create provider registry
  const registry = new ProviderRegistry(subagents, leaseGate, rootResolver);

  // Create lifecycle audit
  const managedAliases = config.proxies.map((p) => p.alias);
  const audit = new LifecycleAudit(subagents, managedAliases, config.audit.maxEntries);
  audit.start();

  // Apply proxy specs
  registry.apply(config.proxies);

  // Cleanup on plugin disposal
  ctx.on("dispose", () => {
    audit.stop();
    registry.shutdown();
    leaseGate.shutdown();
  });
}