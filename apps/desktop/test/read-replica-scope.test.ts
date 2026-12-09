import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeBootServerIdentity,
  writeAppRuntimeFile,
} from "@omnyo/config/app-runtime-file";
import { HOST_ID_FILE_NAME } from "@omnyo/host-daemon-contract";
import { describe, expect, it, vi } from "vitest";
import {
  createReadReplicaScopeOwner,
  verifyReadReplicaEnrollment,
  verifyLocalReadReplicaOwnership,
  verifyRegisteredLocalReadReplica,
  type ReadReplicaEnrollment,
} from "../src/read-replica-scope.js";

const origin = "https://remote.omnyo.test";

const scope = { serverOrigin: origin, serverIdentity: "coordinator-one" };

function fixture() {
  let current: ReadReplicaEnrollment | null = {
    generation: 1,
    credential: {},
    serverOrigin: origin,
  };

  const verify = vi.fn(async () => scope);
  const changed = vi.fn();

  const owner = createReadReplicaScopeOwner({
    current: () => current,
    verify,
    changed,
  });

  return {
    owner,
    verify,
    changed,
    set: (value: ReadReplicaEnrollment | null) => {
      current = value;
    },
  };
}

describe("native read replica scope", () => {
  it("refuses unenrolled/custom targets without consulting the network", async () => {
    const f = fixture();
    f.set(null);
    expect(await f.owner.get()).toBeNull();
    expect(f.verify).not.toHaveBeenCalled();
  });
  it("retains verified scope for separate documents in the same session", async () => {
    const f = fixture();
    expect(await f.owner.get()).toEqual(scope);
    f.verify.mockRejectedValue(new Error("offline"));
    expect(await f.owner.get()).toEqual(scope);
    expect(f.verify).toHaveBeenCalledTimes(1);
  });
  it("clears on revocation and does not restore from a failed verification", async () => {
    const f = fixture();
    await f.owner.get();
    f.owner.clear();
    f.verify.mockRejectedValue(new Error("revoked"));
    expect(await f.owner.get()).toBeNull();
    expect(f.changed).toHaveBeenCalledTimes(2);
  });
  it("rejects a verification completed after a target switch", async () => {
    const f = fixture();
    let resolve: (value: typeof scope) => void = () => {};

    f.verify.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = f.owner.get();
    f.set({ generation: 2, credential: {}, serverOrigin: origin });
    f.owner.clear();
    resolve(scope);
    expect(await pending).toBeNull();
  });
  it("rejects scope for another origin and extra secret-shaped fields", async () => {
    const f = fixture();
    f.verify.mockResolvedValue({
      ...scope,
      serverOrigin: "https://other.test",
    });
    expect(await f.owner.get()).toBeNull();
    f.verify.mockResolvedValue(
      Object.assign({}, scope, { credential: "not-exposed" }),
    );
    expect(await f.owner.get()).toBeNull();
  });
  it("invalidates cached trust when the credential changes without an origin change", async () => {
    const f = fixture();
    await f.owner.get();
    f.set({ generation: 1, credential: {}, serverOrigin: origin });
    f.verify.mockRejectedValue(new Error("different account"));
    expect(await f.owner.get()).toBeNull();
  });
  it("does not persist trust across a new native owner", async () => {
    await fixture().owner.get();
    const f = fixture();
    f.verify.mockRejectedValue(new Error("offline"));
    expect(await f.owner.get()).toBeNull();
  });
});

describe("coordinator enrollment binding", () => {
  const credential = {
    handle: "self",
    serverUrl: "https://self.omnyo.test",
    credential: "synthetic-test-token",
  };

  const boot = { version: 1, serverIdentity: "coordinator-one", parts: {} };

  it("accepts the exact enrolled remote origin", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          servers: [{ handle: "remote", name: "Remote", live: true }],
        }),
      )
      .mockResolvedValueOnce(Response.json(boot));

    expect(
      await verifyReadReplicaEnrollment({
        credential,
        serverOrigin: origin,
        target: { kind: "connect", handle: "remote" },
        fetchImpl,
      }),
    ).toEqual(scope);
  });
  it("rejects an origin that does not belong to the selected handle", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        servers: [{ handle: "remote", name: "Remote", live: true }],
      }),
    );

    expect(
      await verifyReadReplicaEnrollment({
        credential,
        serverOrigin: "https://different.test",
        target: { kind: "connect", handle: "remote" },
        fetchImpl,
      }),
    ).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("does not fetch boot for a remote outside the credential's enrolled server list", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ servers: [] }));

    expect(
      await verifyReadReplicaEnrollment({
        credential,
        serverOrigin: origin,
        target: { kind: "connect", handle: "remote" },
        fetchImpl,
      }),
    ).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("native-owned local coordinator", () => {
  it("does not depend on team/me when the catalog contains the authoritative principal", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;

      if (path === "/api/v1/team/me")
        throw new Error("team endpoint is blocked");

      return Response.json(
        path === "/api/v1/boot"
          ? { version: 1, serverIdentity: "coordinator-one", parts: {} }
          : {
              readPrincipal: {
                userId: "local-owner",
                role: "owner",
                hasExecutionHost: true,
              },
            },
      );
    });

    expect(
      await verifyLocalReadReplicaOwnership({
        serverOrigin: origin,
        fetchImpl,
      }),
    ).toEqual(scope);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("uses legacy team/me only when the catalog field is absent", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          version: 1,
          serverIdentity: "coordinator-one",
          parts: {},
        }),
      )
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ role: "owner" }));

    expect(
      await verifyLocalReadReplicaOwnership({
        serverOrigin: origin,
        fetchImpl,
      }),
    ).toEqual(scope);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("binds identity and owner from the same authenticated endpoint", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          version: 1,
          serverIdentity: "coordinator-one",
          parts: {},
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          readPrincipal: {
            userId: "local-owner",
            role: "owner",
            hasExecutionHost: true,
          },
        }),
      );

    expect(
      await verifyLocalReadReplicaOwnership({
        serverOrigin: origin,
        fetchImpl,
      }),
    ).toEqual(scope);
    expect(
      fetchImpl.mock.calls.every(
        ([url]) => new URL(String(url)).origin === origin,
      ),
    ).toBe(true);
  });
  it("rejects a nonowner and a failed local authentication", async () => {
    for (const principal of [
      Response.json({
        readPrincipal: {
          userId: "member",
          role: "member",
          hasExecutionHost: true,
        },
      }),
      new Response(null, { status: 401 }),
    ]) {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            version: 1,
            serverIdentity: "coordinator-one",
            parts: {},
          }),
        )
        .mockResolvedValueOnce(principal);

      expect(
        await verifyLocalReadReplicaOwnership({
          serverOrigin: origin,
          fetchImpl,
        }),
      ).toBeNull();
    }
  });
});

describe("independently running local coordinator", () => {
  it("binds the signed-in owner to the registered URL, process and local host identity", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "omnyo-replica-binding-"));
    const targetUrl = "http://127.0.0.1:38886";
    const hostId = "host-fixture";
    const identity = computeBootServerIdentity(dataDir, hostId);
    let responseIdentity = identity;
    let role = "owner";

    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      expect([...new Headers(init?.headers)]).toEqual([]);

      return new URL(String(url)).pathname === "/api/v1/boot"
        ? Response.json({
            version: 1,
            serverIdentity: responseIdentity,
            parts: {},
          })
        : Response.json({
            readPrincipal: { userId: "user", role, hasExecutionHost: true },
          });
    });

    try {
      await writeAppRuntimeFile({
        dataDir,
        pid: process.pid,
        entryPath: "fixture",
        surface: "web",
        serverUrl: targetUrl,
        startedAt: new Date().toISOString(),
        version: "fixture",
      });
      await writeFile(join(dataDir, HOST_ID_FILE_NAME), hostId);
      const verify = (url: string) =>
        verifyRegisteredLocalReadReplica({
          dataDir,
          targetUrl: url,
          fetchImpl,
        });
      expect(await verify("https://remote.omnyo.test")).toBeNull();
      expect(await verify("http://127.0.0.1:38887")).toBeNull();
      expect(await verify(targetUrl + "/proxy")).toBeNull();
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(await verify(targetUrl)).toEqual({
        serverOrigin: targetUrl,
        serverIdentity: identity,
      });
      responseIdentity = "different-coordinator";
      expect(await verify(targetUrl)).toBeNull();
      responseIdentity = identity;
      role = "member";
      expect(await verify(targetUrl)).toBeNull();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
