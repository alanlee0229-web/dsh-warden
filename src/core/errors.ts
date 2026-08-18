// ============================================================
// DSH Warden Core Errors
// V01-T01 — Core Kernel & Deterministic Scheduler
// ============================================================

export class WardenError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "WardenError";
  }
}

export class CapacityExhaustedError extends WardenError {
  constructor(
    public readonly reason: "GLOBAL_CAPACITY" | "ROOT_CAPACITY" | "PROVIDER_CAPACITY",
    details: string,
  ) {
    super(details, "CAPACITY_EXHAUSTED");
    this.name = "CapacityExhaustedError";
  }
}

export class QueueFullError extends WardenError {
  constructor(details: string) {
    super(details, "QUEUE_FULL");
    this.name = "QueueFullError";
  }
}

export class RateLimitError extends WardenError {
  constructor(
    public readonly scope: "GLOBAL_RATE" | "ROOT_RATE",
    details: string,
  ) {
    super(details, "RATE_LIMITED");
    this.name = "RateLimitError";
  }
}

export class DuplicateLeaseReleaseError extends WardenError {
  constructor(leaseId: string, currentState: string) {
    super(
      `Lease ${leaseId} cannot be released: current state is ${currentState}`,
      "DUPLICATE_RELEASE",
    );
    this.name = "DuplicateLeaseReleaseError";
  }
}

export class LeaseNotFoundError extends WardenError {
  constructor(leaseId: string) {
    super(`Lease ${leaseId} not found`, "LEASE_NOT_FOUND");
    this.name = "LeaseNotFoundError";
  }
}

export class InvalidStateTransitionError extends WardenError {
  constructor(leaseId: string, from: string, to: string) {
    super(
      `Invalid state transition for lease ${leaseId}: ${from} -> ${to}`,
      "INVALID_STATE_TRANSITION",
    );
    this.name = "InvalidStateTransitionError";
  }
}