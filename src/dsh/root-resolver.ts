// ============================================================
// DSH Warden — RootSessionResolver
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { RootResolutionError } from "../runtime/errors";

interface AgentLike {
  id: string;
  session?: { header?: { parentSession?: string } };
}

interface AgentRuntimeAccess {
  get(id: string): AgentLike | undefined;
  resume(sessionId: string): Promise<AgentLike>;
}

/**
 * Resolves the root session ID for a given agent by walking the
 * live durable parentSession lineage. No persistence I/O.
 *
 * Fairness tenant remains: rootSessionId.
 */
export class RootSessionResolver {
  /** Cache: childId -> rootSessionId */
  private cache: Map<string, string> = new Map();

  /** Cache: sessionId -> rootSessionId (for ancestor caching) */
  private ancestorCache: Map<string, string> = new Map();

  constructor(
    private readonly agents: AgentRuntimeAccess,
  ) {}

  /**
   * Resolve the root session ID for a parent agent.
   *
   * Resolution order:
   * 1. cache hit for parent session
   * 2. walk live agent lineage upward using session.header.parentSession
   * 3. if a live ancestor has cached root, use it
   * 4. if top-level live agent has no parentSession, its id is root
   * 5. if lineage breaks at missing ancestor id P:
   *    use cached(P) if available, otherwise use durable parent id P as stable fallback
   * 6. detect cycles and fail loud
   */
  resolve(parent: AgentLike): { rootId: string; source: string } {
    // 1. Check parent cache
    const cached = this.ancestorCache.get(parent.id);
    if (cached) {
      return { rootId: cached, source: "cache-hit" };
    }

    // Walk lineage
    const visited = new Set<string>();
    const lineage: AgentLike[] = [];
    let current: AgentLike | undefined = parent;

    while (current) {
      // Cycle detection
      if (visited.has(current.id)) {
        throw new RootResolutionError(
          `Cycle detected in session lineage at ${current.id}`,
        );
      }
      visited.add(current.id);
      lineage.push(current);

      // Check ancestor cache
      const ancestorCached = this.ancestorCache.get(current.id);
      if (ancestorCached) {
        // Cache the result for all visited agents in the lineage
        for (const agent of lineage) {
          this.ancestorCache.set(agent.id, ancestorCached);
        }
        return { rootId: ancestorCached, source: "cached-ancestor" };
      }

      // Get parent session ID
      const parentSessionId = current.session?.header?.parentSession;

      if (!parentSessionId) {
        // Top-level agent: its id is the root
        // Cache for all visited agents in the lineage
        for (const agent of lineage) {
          this.ancestorCache.set(agent.id, current.id);
        }
        return { rootId: current.id, source: "top-level" };
      }

      // Try to find the parent as a live agent
      const liveParent = this.agents.get(parentSessionId);

      if (!liveParent) {
        // 5. Missing ancestor: fallback to durable parent id
        const missingCached = this.ancestorCache.get(parentSessionId);
        if (missingCached) {
          for (const agent of lineage) {
            this.ancestorCache.set(agent.id, missingCached);
          }
          return { rootId: missingCached, source: "cached-missing-parent" };
        }

        // Use durable parent id as stable fallback
        for (const agent of lineage) {
          this.ancestorCache.set(agent.id, parentSessionId);
        }
        return { rootId: parentSessionId, source: "durable-parent-fallback" };
      }

      // Continue walking up
      current = liveParent;
    }

    // Should not reach here
    throw new RootResolutionError(
      `Unable to resolve root for agent ${parent.id}`,
    );
  }

  /**
   * Bind a child agent ID to a resolved root.
   */
  bindChild(childId: string, rootId: string): void {
    this.cache.set(childId, rootId);
    this.ancestorCache.set(childId, rootId);
  }

  /**
   * Forget a child binding (called on successful wrapped dispose).
   */
  forgetChild(childId: string): void {
    this.cache.delete(childId);
    this.ancestorCache.delete(childId);
  }

  /**
   * Clear all caches (for testing).
   */
  clear(): void {
    this.cache.clear();
    this.ancestorCache.clear();
  }
}