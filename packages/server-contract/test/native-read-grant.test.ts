import { describe, expect, it, vi } from "vitest";
import { fetchNativeReadGrant } from "../src/native-read-grant.js";
import {
  NATIVE_READ_GRANT_LIFETIME_MS,
  usableNativeReadGrant,
} from "@omnyo/domain/native-read-grant";

const principal = { userId: "user", role: "member", hasExecutionHost: true };

const thread = {
  id: "visible",
  archivedAt: null,
  deletedAt: null,
  visibility: "visible",
};

const catalog = {
  projects: [],
  personalProject: {
    id: "p",
    threads: [
      thread,
      { ...thread, id: "removed", deletedAt: 1 },
      { ...thread, id: "archived", archivedAt: 1 },
      { ...thread, id: "hidden", visibility: "hidden" },
    ],
  },
  readPrincipal: principal,
};

function issuer(body: unknown = catalog, status = 200) {
  const request = vi.fn<typeof fetch>(async (input) => {
    const path = new URL(String(input)).pathname;

    if (path.endsWith("runtime"))
      return Response.json({ runtimeId: "runtime" });

    if (path.endsWith("/me")) return Response.json(principal);

    return Response.json(body, { status });
  });

  return {
    request,
    args: {
      serverOrigin: "https://trusted.example",
      serverIdentity: "installation",
      fetchImpl: request,
      now: () => 1000,
    },
  };
}

describe("native read grant authority", () => {
  it("uses the current authoritative visible catalog and absolute 24 hour limit", async () => {
    const { args, request } = issuer();
    const result = await fetchNativeReadGrant(args);
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.kind).toBe("authorized");

    if (result.kind !== "authorized") throw new Error("Missing grant");
    expect(result.grant.threadIds).toEqual(["visible"]);
    expect(result.grant.projectIds).toEqual(["p"]);
    expect(usableNativeReadGrant(result.grant, 999)).toBeNull();
    expect(
      usableNativeReadGrant(
        result.grant,
        1000 + NATIVE_READ_GRANT_LIFETIME_MS - 1,
      ),
    ).toEqual(result.grant);
    expect(
      usableNativeReadGrant(result.grant, 1000 + NATIVE_READ_GRANT_LIFETIME_MS),
    ).toBeNull();
    expect(
      usableNativeReadGrant(
        { ...result.grant, expiresAt: result.grant.expiresAt + 1 },
        1001,
      ),
    ).toBeNull();
  });
  it("reads legacy team principal and rejects confirmed role/host removal", async () => {
    const legacy = issuer({ ...catalog, readPrincipal: undefined });
    expect((await fetchNativeReadGrant(legacy.args)).kind).toBe("authorized");
    expect(legacy.request).toHaveBeenCalledTimes(3);
    expect(
      await fetchNativeReadGrant({ ...legacy.args, requireOwner: true }),
    ).toEqual({ kind: "revoked" });
    expect(
      await fetchNativeReadGrant(
        issuer({
          ...catalog,
          readPrincipal: { ...principal, hasExecutionHost: false },
        }).args,
      ),
    ).toEqual({ kind: "revoked" });
  });
  it("keeps timeout distinct from an explicit denial even with a concurrent outage", async () => {
    expect(await fetchNativeReadGrant(issuer(null, 503).args)).toEqual({
      kind: "unavailable",
    });

    for (const status of [401, 403]) {
      const { args } = issuer();

      const fetchImpl: typeof fetch = async (input) => {
        if (String(input).endsWith("runtime")) throw new Error("offline");

        return new Response(null, { status });
      };

      expect(await fetchNativeReadGrant({ ...args, fetchImpl })).toEqual({
        kind: "revoked",
      });
    }
  });
});
