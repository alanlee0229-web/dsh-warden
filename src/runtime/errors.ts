// ============================================================
// DSH Warden — Runtime Errors
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { WardenError } from "../core/errors";

export class GateShutdownError extends WardenError {
  constructor() {
    super("LeaseGate is shut down and cannot accept new acquisitions", "GATE_SHUTDOWN");
    this.name = "GateShutdownError";
  }
}

export class GateTimeoutError extends WardenError {
  constructor(leaseId: string, timeoutMs: number) {
    super(
      `Lease ${leaseId} timed out after ${timeoutMs}ms in queue`,
      "GATE_TIMEOUT",
    );
    this.name = "GateTimeoutError";
  }
}

export class GateAbortedError extends WardenError {
  constructor(leaseId: string) {
    super(`Lease ${leaseId} was aborted while queued`, "GATE_ABORTED");
    this.name = "GateAbortedError";
  }
}

export class GateDeniedError extends WardenError {
  constructor(reason: string) {
    super(`Admission denied: ${reason}`, "GATE_DENIED");
    this.name = "GateDeniedError";
  }
}

export class GateRateLimitedError extends WardenError {
  constructor(reason: string) {
    super(`Rate limited: ${reason}`, "GATE_RATE_LIMITED");
    this.name = "GateRateLimitedError";
  }
}

export class ProviderGenerationError extends WardenError {
  constructor(upstream: string) {
    super(
      `Provider generation for "${upstream}" is no longer active`,
      "PROVIDER_GENERATION_INACTIVE",
    );
    this.name = "ProviderGenerationError";
  }
}

export class ProviderAliasCollisionError extends WardenError {
  constructor(alias: string) {
    super(
      `Alias "${alias}" is already occupied by another provider`,
      "ALIAS_COLLISION",
    );
    this.name = "ProviderAliasCollisionError";
  }
}

export class ConfigValidationError extends WardenError {
  constructor(details: string) {
    super(details, "CONFIG_VALIDATION");
    this.name = "ConfigValidationError";
  }
}

export class RootResolutionError extends WardenError {
  constructor(details: string) {
    super(details, "ROOT_RESOLUTION");
    this.name = "RootResolutionError";
  }
}