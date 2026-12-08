import { OmnyoHttpError } from "@omnyo/sdk/browser";
import { describe, expect, it } from "vitest";
import { formatErrorForDisplay, getHttpErrorCode } from "./http-error";

describe("http-error helpers", () => {
  it("extracts normalized error codes from API body, error.code, or HTTP status", () => {
    expect(
      getHttpErrorCode(
        new OmnyoHttpError({
          status: 503,
          code: "HTTP_503",
          message: "Database busy",
          body: { code: "DB-Busy", message: "Database busy" },
        }),
      ),
    ).toBe("DB-Busy");

    expect(
      getHttpErrorCode(
        new OmnyoHttpError({
          status: 409,
          code: "inbox_updated",
          message: "Conflict",
          body: null,
        }),
      ),
    ).toBe("inbox_updated");

    expect(
      getHttpErrorCode(
        new OmnyoHttpError({
          status: 502,
          code: null,
          message: "Bad Gateway",
          body: null,
        }),
      ),
    ).toBe("http_502");

    const codedError = Object.assign(new Error("Disk full"), {
      code: "ENOSPC",
    });

    expect(getHttpErrorCode(codedError)).toBe("ENOSPC");
    expect(getHttpErrorCode(new Error("plain"))).toBeNull();
  });

  it("formats errors with machine-readable codes without duplicating existing suffixes", () => {
    expect(
      formatErrorForDisplay(
        new OmnyoHttpError({
          status: 500,
          code: "internal_error",
          message: "Unexpected failure",
          body: { message: "Unexpected failure", code: "internal_error" },
        }),
      ),
    ).toBe("Unexpected failure [internal_error]");

    expect(
      formatErrorForDisplay(
        new Error("The inbox item changed [inbox_updated]"),
        "Fallback",
        "inbox_updated",
      ),
    ).toBe("The inbox item changed [inbox_updated]");

    expect(
      formatErrorForDisplay("plain failure", "Fallback", "request_failed"),
    ).toBe("plain failure [request_failed]");

    expect(
      formatErrorForDisplay(null, "Unexpected error", "unknown_error"),
    ).toBe("Unexpected error [unknown_error]");
  });
});
