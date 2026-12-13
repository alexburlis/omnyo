import { describe, expect, it } from "vitest";
import { probeServer, type ProbeFetch } from "./probe";

function fakeFetch(
  routes: Record<string, { status?: number; body?: unknown; throws?: Error }>,
): ProbeFetch & { calls: string[] } {
  const calls: string[] = [];

  const impl: ProbeFetch = async (url) => {
    calls.push(url);
    const path = new URL(url).pathname;
    const route = routes[path];

    if (!route) return { ok: false, status: 404, json: async () => ({}) };

    if (route.throws) throw route.throws;
    const status = route.status ?? 200;

    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (route.body === undefined) throw new SyntaxError("not json");

        return route.body;
      },
    };
  };

  return Object.assign(impl, { calls });
}

const config = { serverUrl: "http://127.0.0.1:20304", primaryHostId: "host-1" };

describe("probeServer", () => {
  it("probes /health then /system/config and keeps the entered URL", async () => {
    const fetchImpl = fakeFetch({
      "/health": { body: { ok: true } },
      "/api/v1/system/config": { body: config },
    });

    const result = await probeServer("http://192.168.1.20:20304/", fetchImpl);
    expect(result).toEqual({
      ok: true,
      serverUrl: "http://192.168.1.20:20304",
      advertisedServerUrl: null,
    });
    expect(fetchImpl.calls).toEqual([
      "http://192.168.1.20:20304/health",
      "http://192.168.1.20:20304/api/v1/system/config",
    ]);
  });

  it("surfaces a differing non-loopback advertised URL without adopting it", async () => {
    const fetchImpl = fakeFetch({
      "/health": { body: { ok: true } },
      "/api/v1/system/config": {
        body: {
          serverUrl: "https://device-348a629f.example-tailnet.ts.net/",
          primaryHostId: null,
        },
      },
    });

    const result = await probeServer("http://192.168.1.20:20304", fetchImpl);
    expect(result).toEqual({
      ok: true,
      serverUrl: "http://192.168.1.20:20304",
      advertisedServerUrl: "https://device-348a629f.example-tailnet.ts.net",
    });
  });

  it("reports the health stage when the host is unreachable", async () => {
    const fetchImpl = fakeFetch({
      "/health": { throws: new TypeError("Network request failed") },
    });

    expect(await probeServer("http://10.0.0.5:1", fetchImpl)).toEqual({
      ok: false,
      serverUrl: "http://10.0.0.5:1",
      stage: "health",
      error: "Network request failed",
    });
  });

  it("rejects a non-Omnyo server that answers /health with something else", async () => {
    const fetchImpl = fakeFetch({ "/health": { body: "<html>" } });
    expect(await probeServer("https://example.com", fetchImpl)).toMatchObject({
      ok: false,
      stage: "health",
    });
    expect(fetchImpl.calls).toHaveLength(1);
  });

  it("opens local sign-in only after a healthy direct server asks for its own login", async () => {
    const server = "http://192.168.1.20:20304";
    const required = { status: 401, body: { code: "local_auth_required" } };

    const locked = fakeFetch({
      "/health": { body: { ok: true } },
      "/api/v1/system/config": required,
    });

    await expect(probeServer(server, locked)).resolves.toEqual({
      ok: true,
      serverUrl: server,
      advertisedServerUrl: null,
    });
    await expect(
      probeServer(server, locked, { localAuthToken: "wrong" }),
    ).resolves.toMatchObject({ ok: false, stage: "config" });
    await expect(
      probeServer(server, fakeFetch({ "/health": required })),
    ).resolves.toMatchObject({ ok: false, stage: "health" });
    await expect(
      probeServer(
        server,
        fakeFetch({
          "/health": { body: { ok: true } },
          "/api/v1/system/config": {
            status: 401,
            body: { code: "unauthorized" },
          },
        }),
      ),
    ).resolves.toMatchObject({ ok: false, stage: "config" });
  });

  it("reports the config stage for an auth-gated or broken server", async () => {
    const fetchImpl = fakeFetch({
      "/health": { body: { ok: true } },
      "/api/v1/system/config": { status: 401 },
    });

    expect(await probeServer("https://me.example.test", fetchImpl)).toEqual({
      ok: false,
      serverUrl: "https://me.example.test",
      stage: "config",
      error: "HTTP 401",
    });
  });

  it("strips native Expo/Swift source frame suffixes from probe errors", async () => {
    const fetchImpl = fakeFetch({
      "/health": {
        throws: new TypeError(
          "The request timed out. (at ExpoModulesCore/Promise.swift:56)",
        ),
      },
    });

    expect(await probeServer("http://10.0.0.5:20304", fetchImpl)).toEqual({
      ok: false,
      serverUrl: "http://10.0.0.5:20304",
      stage: "health",
      error: "The request timed out.",
    });
  });
});
