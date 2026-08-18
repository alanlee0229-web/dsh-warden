// ============================================================
// DSH Warden — Provider Registry Mirroring
// V01-T02-R1 — Real DSH Contract & Runtime Correctness
//
// Uses real DSH ctx.on events with authentic payload types:
// - subagent/provider-added(provider: SubagentProvider)
// - subagent/provider-removed(name: string)
// ============================================================

import type { SubagentProvider } from "@deepseek-ai/dsh-subagent";
import { WardenOneShotProvider } from "./provider-proxy";
import { LeaseGate } from "../runtime/lease-gate";
import { RootSessionResolver } from "./root-resolver";
import { ProxySpec } from "./config";
import { ProviderAliasCollisionError } from "../runtime/errors";

interface SubagentRuntimeAccess {
  start(provider: string, request: unknown): Promise<{ readonly id: string; dispose(): Promise<void> }>;
  registerProvider(provider: SubagentProvider): () => void;
  getProvider(name: string): SubagentProvider | undefined;
  list?(): SubagentProvider[];
}

/** Cordis Context event emitter (real ctx.on) */
interface EventEmitter {
  on(event: string, listener: (...args: unknown[]) => void): () => void;
}

/**
 * Tracks a single proxy generation and its current state.
 */
interface ProxyEntry {
  spec: ProxySpec;
  generation: WardenOneShotProvider | null;
  disposer: (() => void) | null;
}

/**
 * Manages the lifecycle of Warden provider proxies, mirroring
 * upstream provider availability through real DSH lifecycle events.
 */
export class ProviderRegistry {
  private entries: Map<string, ProxyEntry> = new Map();
  private lifecycleListeners: Array<() => void> = [];

  constructor(
    private readonly subagents: SubagentRuntimeAccess,
    private readonly events: EventEmitter,
    private readonly leaseGate: LeaseGate,
    private readonly rootResolver: RootSessionResolver,
  ) {}

  apply(specs: ProxySpec[]): void {
    this.registerLifecycleListeners();

    for (const spec of specs) {
      this.entries.set(spec.upstream, { spec, generation: null, disposer: null });
    }

    for (const spec of specs) {
      const existing = this.subagents.getProvider(spec.alias);
      if (existing && !this.isOwnProxy(existing, spec)) {
        throw new ProviderAliasCollisionError(spec.alias);
      }
      this.tryMount(spec.upstream);
    }
  }

  shutdown(): void {
    for (const unlisten of this.lifecycleListeners) {
      unlisten();
    }
    this.lifecycleListeners = [];

    for (const [upstream, entry] of this.entries) {
      this.unmountProxy(upstream, entry);
    }
  }

  // ============================================================
  // Internal
  // ============================================================

  private registerLifecycleListeners(): void {
    // Real DSH event: subagent/provider-added(provider: SubagentProvider)
    const unlistenAdded = this.events.on(
      "subagent/provider-added",
      (raw: unknown) => {
        const provider = raw as SubagentProvider;
        if (provider?.name) {
          this.onProviderAdded(provider.name);
        }
      },
    );
    this.lifecycleListeners.push(unlistenAdded);

    // Real DSH event: subagent/provider-removed(name: string)
    const unlistenRemoved = this.events.on(
      "subagent/provider-removed",
      (raw: unknown) => {
        const name = raw as string;
        if (name) {
          this.onProviderRemoved(name);
        }
      },
    );
    this.lifecycleListeners.push(unlistenRemoved);
  }

  private onProviderAdded(providerName: string): void {
    this.tryMount(providerName);
  }

  private onProviderRemoved(providerName: string): void {
    const entry = this.entries.get(providerName);
    if (!entry) return;

    // Deactivate old proxy generation — cancels queued admission
    if (entry.generation) {
      entry.generation.deactivate();
    }

    // Unmount alias
    this.unmountProxy(providerName, entry);
  }

  private tryMount(upstreamName: string): void {
    const entry = this.entries.get(upstreamName);
    if (!entry) return;
    if (entry.generation) return;

    const upstream = this.subagents.getProvider(upstreamName);
    if (!upstream) return;

    const existing = this.subagents.getProvider(entry.spec.alias);
    if (existing && !this.isOwnProxy(existing, entry.spec)) {
      throw new ProviderAliasCollisionError(entry.spec.alias);
    }

    const proxy = new WardenOneShotProvider(
      entry.spec.alias,
      upstream,
      upstreamName,
      this.leaseGate,
      this.rootResolver,
    );

    const disposer = this.subagents.registerProvider(proxy);
    entry.generation = proxy;
    entry.disposer = disposer;
  }

  private unmountProxy(upstreamName: string, entry: ProxyEntry): void {
    if (entry.disposer) {
      entry.disposer();
      entry.disposer = null;
    }
    if (entry.generation) {
      entry.generation.deactivate();
      entry.generation = null;
    }
  }

  private isOwnProxy(provider: SubagentProvider, spec: ProxySpec): boolean {
    return provider instanceof WardenOneShotProvider && provider.name === spec.alias;
  }
}