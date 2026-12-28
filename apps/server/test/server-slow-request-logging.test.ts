import { describe, expect, it } from "vitest";
import {
  resolveSlowApiRequestRoutePath,
  shouldLogSlowApiRequest,
  shouldVerifyDaemonBearerForRequest,
} from "../src/server.js";

describe("server bearer auth and slow request logging guards", () => {
  it("skips daemon host key verification for plugin wire HTTP routes and non-daemon tokens", () => {
    expect(
      shouldVerifyDaemonBearerForRequest(
        "/api/v1/plugins/account-pool/http/status",
        "omnyodh_validPrefixToken",
      ),
    ).toBe(false);
    expect(
      shouldVerifyDaemonBearerForRequest(
        "/api/v1/threads",
        "user-session-or-plugin-token",
      ),
    ).toBe(false);
    expect(shouldVerifyDaemonBearerForRequest("/api/v1/threads", "")).toBe(
      false,
    );
    expect(
      shouldVerifyDaemonBearerForRequest(
        "/api/v1/threads",
        "omnyodh_validPrefixToken",
      ),
    ).toBe(true);
    expect(
      shouldVerifyDaemonBearerForRequest("/ws", "omnyodh_validPrefixToken"),
    ).toBe(true);
  });

  it("sends legacy host keys to the verifier on daemon routes only", () => {
    const legacy = "bbdh_legacyFixture";
    expect(
      shouldVerifyDaemonBearerForRequest(
        "/api/v1/plugins/environment-temporary-copy/cli",
        legacy,
      ),
    ).toBe(true);
    expect(shouldVerifyDaemonBearerForRequest("/ws", legacy)).toBe(true);
    expect(
      shouldVerifyDaemonBearerForRequest(
        "/api/v1/plugins/account-pool/http/status",
        legacy,
      ),
    ).toBe(false);
    expect(
      shouldVerifyDaemonBearerForRequest("/api/v1/threads", "bbde_enrollment"),
    ).toBe(false);
  });

  it("resolves plugin HTTP wildcard routes instead of logging unmatched", () => {
    expect(
      resolveSlowApiRequestRoutePath(
        [
          { method: "ALL", path: "/api/v1/*" },
          { method: "ALL", path: "/api/v1/plugins/:id/http/*" },
        ],
        "POST",
      ),
    ).toBe("/api/v1/plugins/:id/http/*");

    expect(
      resolveSlowApiRequestRoutePath(
        [
          { method: "ALL", path: "/api/v1/*" },
          { method: "GET", path: "/api/v1/projects/:id" },
        ],
        "GET",
      ),
    ).toBe("/api/v1/projects/:id");

    expect(
      resolveSlowApiRequestRoutePath(
        [{ method: "ALL", path: "/api/v1/*" }],
        "GET",
      ),
    ).toBe("unmatched");
  });

  it("excludes expected long-poll and streaming proxy endpoints from slow API logs", () => {
    expect(
      shouldLogSlowApiRequest({
        durationMs: 5_000,
        path: "/api/v1/threads/thr_1/events/wait",
        thresholdMs: 300,
      }),
    ).toBe(false);
    expect(
      shouldLogSlowApiRequest({
        durationMs: 5_000,
        path: "/api/v1/plugins/account-pool/http/proxy/v1/responses",
        thresholdMs: 300,
      }),
    ).toBe(false);
    expect(
      shouldLogSlowApiRequest({
        durationMs: 5_000,
        path: "/api/v1/plugins/omnyo-account/rpc/omnyo-account.v1.waitForStatusChange",
        thresholdMs: 300,
      }),
    ).toBe(false);
    expect(
      shouldLogSlowApiRequest({
        durationMs: 500,
        path: "/api/v1/inbox",
        thresholdMs: 300,
      }),
    ).toBe(true);
  });
});
