// ============================================================
// DSH Warden — DSH Type Declarations
// V01-T02 — DSH Runtime Adapter
//
// Mirrors @deepseek-ai/dsh-subagent@0.1.0-rc.7 contracts
// as documented in DSH_SEAM_AUDIT_20260818.md.
// ============================================================

/**
 * Subagent capabilities as exposed by Provider.
 */
export interface SubagentCapabilities {
  /** Whether the subagent can operate in background mode */
  background?: boolean;
  /** Whether the subagent supports continuable sessions */
  continuable?: boolean;
  /** Any other capability flags */
  [key: string]: unknown;
}

/**
 * Resolved start request passed to Provider.start().
 */
export interface ResolvedSubagentStartRequest {
  /** The prompt / message to send to the subagent */
  prompt: string;
  /** Parent agent context */
  parent: AgentContext;
  /** AbortSignal for cancellation */
  signal?: AbortSignal;
  /** Durable subagent descriptor */
  descriptor?: SubagentDescriptor;
  /** Maximum depth of recursive subagent calls */
  maxDepth?: number;
  /** Expected output schema */
  outputSchema?: unknown;
  /** Agent options */
  agentOptions?: Record<string, unknown>;
  /** Tool filter */
  toolFilter?: string[];
  /** Persona configuration */
  persona?: string;
}

/**
 * Agent context (parent agent for subagent operations).
 */
export interface AgentContext {
  /** Unique session identifier */
  id: string;
  /** Durable session header with parent lineage */
  session?: {
    header?: {
      parentSession?: string;
    };
  };
  /** Any other agent properties */
  [key: string]: unknown;
}

/**
 * Subagent descriptor for durable subagent tracking.
 */
export interface SubagentDescriptor {
  /** Provider name */
  provider?: string;
  /** Child agent identifier */
  childId?: string;
  /** Any other descriptor fields */
  [key: string]: unknown;
}

/**
 * SubagentRun returned by Provider.start().
 */
export interface SubagentRun {
  /** Unique run identifier */
  readonly id: string;
  /** The local agent instance */
  readonly localAgent: unknown;
  /** Promise that resolves with the terminal result */
  readonly result: Promise<unknown>;
  /** Dispose the run, cancel remaining work, release resources */
  dispose(): Promise<void>;
}

/**
 * SubagentProvider as defined in DSH rc.7.
 */
export interface SubagentProvider {
  /** Provider name */
  readonly name: string;
  /** Provider capabilities */
  readonly capabilities: SubagentCapabilities;
  /** Whether this provider inherits parent context */
  readonly inheritsParentContext: boolean;

  /** Start a one-shot subagent */
  start(request: ResolvedSubagentStartRequest): Promise<SubagentRun>;

  /** Optional: prepare a continuable session */
  prepareContinuable?(
    request: ContinuableCreateRequest,
  ): Promise<ContinuableCreateSpec>;
}

/**
 * Continuable create request (for audit documentation).
 */
export interface ContinuableCreateRequest {
  /** Provider name */
  provider: string;
  /** Any other request fields */
  [key: string]: unknown;
}

/**
 * Continuable create spec (for audit documentation).
 */
export interface ContinuableCreateSpec {
  /** Child agent identity */
  childId: string;
  /** Any other spec fields */
  [key: string]: unknown;
}

/**
 * Subagent lifecycle event from DSH runtime.
 */
export interface SubagentLifecycleEvent {
  /** Event type: "subagent/start" or "subagent/end" */
  type: "subagent/start" | "subagent/end";
  /** Provider name used */
  provider: string;
  /** Run identifier */
  runId?: string;
  /** Child agent identifier */
  childId?: string;
  /** Stop reason (end events only) */
  stopReason?: string;
  /** Timestamp */
  timestamp?: number;
}

/**
 * Cordis Context (minimal interface for plugin integration).
 */
export interface CordisContext {
  /** Root context */
  root: CordisContext;
  /** Service injection */
  get(name: string): unknown;
  /** Event emission */
  emit(event: string, ...args: unknown[]): void;
  /** Event listening */
  on(event: string, listener: (...args: unknown[]) => void): () => void;
  /** Plugin lifecycle */
  plugin?: unknown;
  /** Subagent runtime access */
  subagents?: SubagentRuntimeAccess;
  /** Agent runtime access */
  agents?: AgentRuntimeAccess;
}

/**
 * Subagent runtime access interface.
 * Matches the real @deepseek-ai/dsh-subagent@0.1.0-rc.7 SubagentRuntime API.
 * Note: Event listening is done via the Cordis context (ctx.on), not directly on subagents.
 */
export interface SubagentRuntimeAccess {
  /** Start a one-shot subagent by provider name */
  start(provider: string, request: ResolvedSubagentStartRequest): Promise<SubagentRun>;
  /** Register a provider */
  registerProvider(provider: SubagentProvider): () => void;
  /** Get a registered provider by name */
  getProvider(name: string): SubagentProvider | undefined;
  /** List registered providers */
  list?(): SubagentProvider[];
}

/**
 * Minimal event emitter interface for lifecycle listeners.
 * Matches both Cordis Context.on and Node.js EventEmitter.on.
 */
export interface EventEmitter {
  on(event: string, listener: (...args: unknown[]) => void): () => void;
}

/**
 * Agent runtime access interface.
 */
export interface AgentRuntimeAccess {
  /** Resume a persisted agent */
  resume(sessionId: string): Promise<AgentContext>;
  /** Get a live agent by id */
  get(id: string): AgentContext | undefined;
}

/**
 * DSH Plugin apply function signature.
 */
export type PluginApply = (ctx: CordisContext, config: Record<string, unknown>) => void;