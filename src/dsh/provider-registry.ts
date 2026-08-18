// ============================================================
// DSH Warden — Provider Registry Mirroring
// V01-T02 — DSH Runtime Adapter
// ============================================================

import {
  SubagentProvider,
  SubagentRuntimeAccess,
  EventEmitter,
  CordisContext,
} from "./types";
import { WardenOneShotProvider } from "./provider-proxy";
import { LeaseGate } from "../runtime/lease-gate";
import { RootSessionResolver } from "./root-resolver";
import { ProxySpec } from "./config";
import { ProviderAliasCollisionError } from "../runtime/errors";

/**
 * Tracks a single proxy generation and its current state.
 */
interface ProxyEntry {
  spec: ProxySpec;
  generation: WardenOneShotProvider | null;
  /** Disposer returned by registerProvider */
  disposer: (() => void) | null;
}

/**
 * Manages the lifecycle of Warden provider proxies, mirroring
 * upstream provider availability.
 *
 * Contract:
 * - upstream present -> alias mount
 * - upstream absent -> wait
 * - provider-added(upstream) -> alias mount
 * - provider-removed(upstream) -> old proxy deactivate, alias unmount
 * - upstream re-added -> NEW proxy object wrapping NEW upstream object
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

  /**
   * Apply proxy specs and set up lifecycle listeners.
   * Must be called in order: register listeners first, inspect current state second.
   */
  apply(specs: ProxySpec[]): void {
    // 1. Register lifecycle listeners first
    this.registerLifecycleListeners();

    // 2. Store entries
    for (const spec of specs) {
      this.entries.set(spec.upstream, {
        spec,
        generation: null,
        disposer: null,
      });
    }

    // 3. Inspect current upstream presence
    for (const spec of specs) {
      // Check for alias collision with existing providers
      const existing = this.subagents.getProvider(spec.alias);
      if (existing && !this.isOwnProxy(existing, spec)) {
        throw new ProviderAliasCollisionError(spec.alias);
      }

      // Try to mount if upstream is already present
      this.tryMount(spec.upstream);
    }
  }

  /**
   * Shut down all proxy generations. Does NOT cancel active runs.
   */
  shutdown(): void {
    // Remove lifecycle listeners
    for (const unlisten of this.lifecycleListeners) {
      unlisten();
    }
    this.lifecycleListeners = [];

    // Unmount all proxies
    for (const [upstream, entry] of this.entries) {
      this.unmountProxy(upstream, entry);
    }
  }

  // ============================================================
  // Internal
  // ============================================================

  private registerLifecycleListeners(): void {
    // Listen for provider-added
    const unlistenAdded = this.events.on(
      "subagent/provider-added",
      (event: unknown) => {
        const e = event as { provider: SubagentProvider };
        if (e?.provider?.name) {
          this.onProviderAdded(e.provider.name);
        }
      },
    );
    this.lifecycleListeners.push(unlistenAdded);

    // Listen for provider-removed
    const unlistenRemoved = this.events.on(
      "subagent/provider-removed",
      (event: unknown) => {
        const e = event as { provider: string };
        if (e?.provider) {
          this.onProviderRemoved(e.provider);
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

    // Deactivate old proxy generation
    if (entry.generation) {
      entry.generation.deactivate();
    }

    // Unmount alias
    this.unmountProxy(providerName, entry);
  }

  private tryMount(upstreamName: string): void {
    const entry = this.entries.get(upstreamName);
    if (!entry) return;

    // Already mounted
    if (entry.generation) return;

    // Get upstream provider
    const upstream = this.subagents.getProvider(upstreamName);
    if (!upstream) return;

    // Check alias collision
    const existing = this.subagents.getProvider(entry.spec.alias);
    if (existing && !this.isOwnProxy(existing, entry.spec)) {
      throw new ProviderAliasCollisionError(entry.spec.alias);
    }

    // Create NEW proxy generation wrapping NEW upstream object
    const proxy = new WardenOneShotProvider(
      entry.spec.alias,
      upstream,
      upstreamName,
      this.leaseGate,
      this.rootResolver,
    );

    // Register the proxy with DSH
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
    // Check if this provider is a Warden proxy for this spec
    return provider instanceof WardenOneShotProvider &&
      provider.name === spec.alias;
  }
}