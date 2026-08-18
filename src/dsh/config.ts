// ============================================================
// DSH Warden — Config Validation
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { Policy } from "../core/types";
import { ConfigValidationError } from "../runtime/errors";

/**
 * Warden proxy configuration for a single upstream provider.
 */
export interface ProxySpec {
  /** Upstream provider name (e.g., "spawn") */
  upstream: string;
  /** Warden alias (e.g., "warden/spawn"). Default: "warden/<upstream>" */
  alias: string;
  /** Maximum active leases for this provider. Default: limits.providerActive */
  maxActive: number;
}

/**
 * Public configuration shape for DSH Warden.
 */
export interface WardenConfig {
  /** Proxy specifications */
  proxies: ProxySpec[];

  /** Capacity limits */
  limits: {
    globalActive: number;
    globalQueued: number;
    rootActive: number;
    rootQueued: number;
    providerActive: number;
  };

  /** Rate limits */
  rate: {
    globalPerMinute: number;
    globalBurst: number;
    rootPerMinute: number;
    rootBurst: number;
  };

  /** Queue settings */
  queue: {
    timeoutMs: number;
  };

  /** Audit settings */
  audit: {
    maxEntries: number;
  };
}

/**
 * Default Warden configuration (provisional).
 */
export const DEFAULT_CONFIG: WardenConfig = {
  proxies: [],
  limits: {
    globalActive: 10,
    globalQueued: 20,
    rootActive: 5,
    rootQueued: 10,
    providerActive: 5,
  },
  rate: {
    globalPerMinute: 60,
    globalBurst: 10,
    rootPerMinute: 30,
    rootBurst: 5,
  },
  queue: {
    timeoutMs: 30000,
  },
  audit: {
    maxEntries: 1000,
  },
};

/**
 * Validate a WardenConfig and return a core Policy.
 * Throws ConfigValidationError on invalid configuration.
 */
export function validateConfig(config: WardenConfig): Policy {
  const errors: string[] = [];

  // Validate proxies
  const aliases = new Set<string>();
  const upstreams = new Set<string>();

  for (const proxy of config.proxies) {
    // Default alias: "warden/<upstream>"
    if (!proxy.alias || proxy.alias.trim() === "") {
      proxy.alias = `warden/${proxy.upstream}`;
    }

    // Default maxActive: use formal providerActive default
    if (proxy.maxActive === undefined || proxy.maxActive === null) {
      proxy.maxActive = config.limits.providerActive;
    }

    // Empty names
    if (!proxy.upstream || proxy.upstream.trim() === "") {
      errors.push("Proxy upstream name cannot be empty");
    }
    if (!proxy.alias || proxy.alias.trim() === "") {
      errors.push("Proxy alias cannot be empty");
    }

    // alias === upstream
    if (proxy.alias === proxy.upstream) {
      errors.push(
        `Proxy alias "${proxy.alias}" must not equal upstream "${proxy.upstream}"`,
      );
    }

    // Duplicate alias
    if (aliases.has(proxy.alias)) {
      errors.push(`Duplicate proxy alias: "${proxy.alias}"`);
    }
    aliases.add(proxy.alias);

    // Duplicate upstream
    if (upstreams.has(proxy.upstream)) {
      errors.push(`Duplicate proxy upstream: "${proxy.upstream}"`);
    }
    upstreams.add(proxy.upstream);

    // Invalid capacity values
    if (proxy.maxActive < 0 || !Number.isFinite(proxy.maxActive)) {
      errors.push(
        `Proxy "${proxy.alias}" maxActive must be a non-negative finite number`,
      );
    }
  }

  // Validate limits
  if (config.limits.globalActive < 0 || !Number.isFinite(config.limits.globalActive)) {
    errors.push("limits.globalActive must be a non-negative finite number");
  }
  if (config.limits.globalQueued < 0 || !Number.isFinite(config.limits.globalQueued)) {
    errors.push("limits.globalQueued must be a non-negative finite number");
  }
  if (config.limits.rootActive < 0 || !Number.isFinite(config.limits.rootActive)) {
    errors.push("limits.rootActive must be a non-negative finite number");
  }
  if (config.limits.rootQueued < 0 || !Number.isFinite(config.limits.rootQueued)) {
    errors.push("limits.rootQueued must be a non-negative finite number");
  }
  if (config.limits.providerActive < 0 || !Number.isFinite(config.limits.providerActive)) {
    errors.push("limits.providerActive must be a non-negative finite number");
  }

  // Validate rate
  if (config.rate.globalPerMinute < 0 || !Number.isFinite(config.rate.globalPerMinute)) {
    errors.push("rate.globalPerMinute must be a non-negative finite number");
  }
  if (config.rate.globalBurst < 0 || !Number.isFinite(config.rate.globalBurst)) {
    errors.push("rate.globalBurst must be a non-negative finite number");
  }
  if (config.rate.rootPerMinute < 0 || !Number.isFinite(config.rate.rootPerMinute)) {
    errors.push("rate.rootPerMinute must be a non-negative finite number");
  }
  if (config.rate.rootBurst < 0 || !Number.isFinite(config.rate.rootBurst)) {
    errors.push("rate.rootBurst must be a non-negative finite number");
  }

  // Validate queue
  if (config.queue.timeoutMs < 0 || !Number.isFinite(config.queue.timeoutMs)) {
    errors.push("queue.timeoutMs must be a non-negative finite number");
  }

  // Validate audit
  if (config.audit.maxEntries < 0 || !Number.isFinite(config.audit.maxEntries)) {
    errors.push("audit.maxEntries must be a non-negative finite number");
  }

  if (errors.length > 0) {
    throw new ConfigValidationError(errors.join("; "));
  }

  // Build core Policy
  const providers: Record<string, { maxActive: number }> = {};
  for (const proxy of config.proxies) {
    // Core provider key = upstream name, not alias
    providers[proxy.upstream] = { maxActive: proxy.maxActive };
  }

  const policy: Policy = {
    global: {
      maxActive: config.limits.globalActive,
      maxQueued: config.limits.globalQueued,
    },
    rootDefaults: {
      maxActive: config.limits.rootActive,
      maxQueued: config.limits.rootQueued,
    },
    providerDefaults: {
      maxActive: config.limits.providerActive,
    },
    roots: {},
    providers,
    globalRate: {
      perMinute: config.rate.globalPerMinute,
      burst: config.rate.globalBurst,
    },
    rootRate: {
      perMinute: config.rate.rootPerMinute,
      burst: config.rate.rootBurst,
    },
    scheduler: {
      queueTimeoutMs: config.queue.timeoutMs,
    },
  };

  return policy;
}