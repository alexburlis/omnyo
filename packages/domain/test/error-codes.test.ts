import { describe, expect, it } from "vitest";
import {
  describeInterruptionFailure,
  describeProviderErrorCategory,
  FAILURE_ERROR_CODES,
  formatErrorWithCode,
  isGenericFailureReason,
  resolveProviderFailureCode,
} from "../src/error-codes.js";

describe("error-codes", () => {
  it("maps every interruption reason to a non-generic message and code", () => {
    expect(describeInterruptionFailure("host-daemon-restarted")).toEqual({
      code: "host_daemon_restarted",
      message: "Turn interrupted because the host daemon restarted.",
    });
    expect(describeInterruptionFailure("host-connection-lost")).toEqual({
      code: "host_connection_lost",
      message: "Turn interrupted because the connection to the host was lost.",
    });
    expect(describeInterruptionFailure("provider-turn-idle")).toEqual({
      code: "provider_turn_idle",
      message: "Turn stopped because the provider stopped sending progress.",
    });
    expect(describeInterruptionFailure(null)).toEqual({
      code: FAILURE_ERROR_CODES.turnInterruptedUnknown,
      message: "The turn was interrupted without a recorded reason.",
    });
  });

  it("derives canonical provider failure codes without duplicating HTTP statuses", () => {
    expect(resolveProviderFailureCode(null)).toBeNull();
    expect(
      resolveProviderFailureCode({
        category: "overloaded",
        providerCode: "UNAVAILABLE",
        httpStatusCode: 503,
      }),
    ).toBe("UNAVAILABLE_503");
    expect(
      resolveProviderFailureCode({
        category: "rate-limit",
        providerCode: null,
        httpStatusCode: 429,
      }),
    ).toBe("provider_rate_limit_429");
    expect(
      resolveProviderFailureCode({
        category: "unknown",
        providerCode: "unknown",
        httpStatusCode: 502,
      }),
    ).toBe("provider_unknown_502");
    expect(
      resolveProviderFailureCode({
        category: "bad-request",
        providerCode: "badRequest_422",
        httpStatusCode: 422,
      }),
    ).toBe("badRequest_422");
    expect(
      resolveProviderFailureCode({
        category: "connection-failed",
        providerCode: "ENOTFOUND",
        httpStatusCode: null,
      }),
    ).toBe("ENOTFOUND");
  });

  it("describes provider categories with HTTP status when valid", () => {
    expect(describeProviderErrorCategory("overloaded", 503)).toBe(
      "Provider overloaded (HTTP 503)",
    );
    expect(describeProviderErrorCategory("bad-request", null)).toBe(
      "Provider rejected request",
    );
  });

  it("identifies generic failure reasons and avoids duplicate code tags", () => {
    expect(isGenericFailureReason("The turn failed.")).toBe(true);
    expect(isGenericFailureReason("The turn was interrupted.")).toBe(true);
    expect(isGenericFailureReason("Provider error")).toBe(true);
    expect(isGenericFailureReason("Command turn.submit failed")).toBe(true);
    expect(isGenericFailureReason("   ")).toBe(true);
    expect(isGenericFailureReason("API Error 503: upstream overloaded")).toBe(
      false,
    );

    expect(formatErrorWithCode("Request timed out", "command_timeout")).toBe(
      "Request timed out [command_timeout]",
    );
    expect(
      formatErrorWithCode(
        "Request timed out [command_timeout]",
        "command_timeout",
      ),
    ).toBe("Request timed out [command_timeout]");
    expect(formatErrorWithCode("Request timed out", null)).toBe(
      "Request timed out",
    );
  });
});
