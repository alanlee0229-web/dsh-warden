// ============================================================
// DSH Warden — DSH Errors
// V01-T02 — DSH Runtime Adapter
// ============================================================

import { WardenError } from "../core/errors";

export class DshIntegrationError extends WardenError {
  constructor(message: string, code: string = "DSH_INTEGRATION") {
    super(message, code);
    this.name = "DshIntegrationError";
  }
}

export class ProviderNotFoundError extends DshIntegrationError {
  constructor(providerName: string) {
    super(`Provider "${providerName}" not found in DSH runtime`, "PROVIDER_NOT_FOUND");
    this.name = "ProviderNotFoundError";
  }
}

export class ProviderNotActiveError extends DshIntegrationError {
  constructor(providerName: string) {
    super(
      `Provider "${providerName}" is registered but its proxy generation is not active`,
      "PROVIDER_NOT_ACTIVE",
    );
    this.name = "ProviderNotActiveError";
  }
}

export class UpstreamDisposeError extends DshIntegrationError {
  constructor(
    public readonly originalError: Error,
    runId: string,
  ) {
    super(
      `Upstream dispose failed for run ${runId}: ${originalError.message}. Lease retained.`,
      "UPSTREAM_DISPOSE_FAILED",
    );
    this.name = "UpstreamDisposeError";
  }
}

export class ContinuableUnsupportedError extends DshIntegrationError {
  constructor(alias: string) {
    super(
      `Warden proxy "${alias}" does not support continuable subagents. Use the original provider for continuable sessions.`,
      "CONTINUABLE_UNSUPPORTED",
    );
    this.name = "ContinuableUnsupportedError";
  }
}