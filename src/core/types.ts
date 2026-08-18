// ============================================================
// DSH Warden Core Types
// V01-T01-R1 — Core Kernel Gate Corrections
// ============================================================

// --- Lease State Machine ---

export type LeaseState =
  | "REQUESTED"
  | "QUEUED"
  | "RESERVED"
  | "RELEASED"
  | "CANCELLED"
  | "EXPIRED"
  | "FAILED";

export type ReleaseReason =
  | "NORMAL_RELEASE"
  | "REQUEST_ABORTED"
  | "UPSTREAM_ERROR"
  | "QUEUE_TIMEOUT";

// --- Decision Types ---

export type DecisionAction = "ADMIT" | "QUEUE" | "DENY" | "CANCEL" | "RELEASE";

export type ReasonCode =
  | "GLOBAL_CAPACITY"
  | "ROOT_CAPACITY"
  | "PROVIDER_CAPACITY"
  | "CAPACITY_AVAILABLE"
  | "GLOBAL_RATE"
  | "ROOT_RATE"
  | "QUEUE_FULL"
  | "QUEUE_TIMEOUT"
  | "REQUEST_ABORTED"
  | "UPSTREAM_ERROR"
  | "NORMAL_RELEASE"
  | "DUPLICATE_RELEASE";

// --- Admission Request ---

export interface AdmissionRequest {
  requestId: string;
  rootSessionId: string;
  parentSessionId: string;
  provider: string;
  kind: "one-shot" | "continuable";
  createdAt: number;
  signal?: AbortSignal;
}

// --- Lease ---

export interface Lease {
  leaseId: string;
  requestId: string;
  rootSessionId: string;
  parentSessionId: string;
  provider: string;
  kind: "one-shot" | "continuable";

  state: LeaseState;

  createdAt: number;
  queuedAt?: number;
  admittedAt?: number;
  releasedAt?: number;

  releaseReason?: ReleaseReason;
}

// --- Decision ---

export interface CapacitySnapshot {
  globalActive: number;
  globalLimit: number;

  rootActive: number;
  rootLimit: number;

  providerActive: number;
  providerLimit: number;

  queued: number;
}

export interface Decision {
  decisionId: string;
  requestId: string;
  timestamp: number;

  action: DecisionAction;
  reason: ReasonCode;

  rootSessionId: string;
  provider: string;

  snapshot: CapacitySnapshot;

  waitMs?: number;
  leaseId?: string;
}

// --- Policy Configuration ---

export interface GlobalPolicy {
  maxActive: number;
  maxQueued: number;
}

export interface RootPolicy {
  maxActive: number;
  maxQueued: number;
}

export interface ProviderPolicy {
  maxActive: number;
}

export interface RateLimitPolicy {
  perMinute: number;
  burst: number;
}

export interface SchedulerPolicy {
  queueTimeoutMs: number;
}

export interface Policy {
  global: GlobalPolicy;
  rootDefaults: RootPolicy;
  providerDefaults: ProviderPolicy;
  roots: Record<string, RootPolicy>;
  providers: Record<string, ProviderPolicy>;
  globalRate: RateLimitPolicy;
  rootRate: RateLimitPolicy;
  scheduler: SchedulerPolicy;
}

// --- Capacity Counters ---

export interface CapacityState {
  globalActive: number;
  globalLimit: number;
  globalQueued: number;
  globalQueueLimit: number;

  rootActive: Record<string, number>;
  rootLimit: Record<string, number>;

  providerActive: Record<string, number>;
  providerLimit: Record<string, number>;
}

// --- Pressure Metric ---

export interface PressureSnapshot {
  pressure: number;
  globalActive: number;
  globalLimit: number;
  globalQueued: number;
  globalQueueLimit: number;
  providerPressures: Record<string, number>;
}

// --- Scheduler Result ---

export type SchedulerResult =
  | { kind: "admitted"; lease: Lease }
  | { kind: "queued"; lease: Lease }
  | { kind: "denied"; reason: ReasonCode }
  | { kind: "rate_limited"; reason: ReasonCode }
  | { kind: "cancelled"; reason: "REQUEST_ABORTED" };