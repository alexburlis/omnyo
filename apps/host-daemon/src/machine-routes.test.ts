import { createDeferredPromise } from "@omnyo/test-helpers";
import { describe, expect, it, vi } from "vitest";
import { createServerClient, type FetchFn } from "./server-client.js";
import { ServerConnection } from "./server-connection.js";
import type { ReconnectingWebSocketLike } from "./server-connection-support.js";

const relay = "https://relay.example.test:8443";

const direct = "https://worker.example.test";

const request = {
  hostId: "h",
  instanceId: "i",
  hostName: "Host",
  dataDir: "/tmp/host",
  localApiPort: null,
  activeThreads: [],
  openThreadWork: [],
  undeliveredEventThreadIds: [],
  loadedEnvironments: [],
};

const offer = {
  "x-omnyo-direct-origin": direct,
  "x-omnyo-route-probe": "challenge",
  "x-omnyo-route-receipt": "receipt",
};

function fixture(headers: Record<string, string> = offer) {
  const logger = {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };

  const serverHeaders = {
    "x-omnyo-connect-machine": "connect-fixture",
    "x-provider": "private",
  };

  const calls: {
    url: string;
    headers: Headers;
    method?: string;
    redirect?: string;
  }[] = [];

  const probe = vi.fn(
    async () =>
      new Response(null, { headers: { "x-omnyo-route-receipt": "receipt" } }),
  );

  const respond = vi.fn(async () =>
    Response.json({ acceptedEvents: [], rejectedEvents: [] }),
  );

  const fetchFn: FetchFn = async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      headers: new Headers(init?.headers),
      method: init?.method,
      redirect: init?.redirect,
    });

    if (url === relay + "/internal/session/open") {
      return Response.json(
        {
          sessionId: "s",
          machineEnvironment: { revision: 0, entries: [] },
          diagnosticsPolicy: { revision: 0, crashReportsEnabled: false },
          heartbeatIntervalMs: 5000,
          leaseTimeoutMs: 30000,
        },
        { status: 201, headers },
      );
    }

    if (url.endsWith("/health")) return probe();

    return respond();
  };

  const options = {
    logger,
    serverUrl: relay,
    serverHeaders,
    hostKey: "fixture",
  };

  const client = createServerClient({
    ...options,
    fetchFn,
    getSessionId: () => "s",
  });

  const post = () => client.postEvents({ events: [], firstEventIndex: 1 });

  return { client, calls, post, probe, respond, options };
}

describe("Connect machine routing", () => {
  it("negotiates LAN separately from the control connection and never sends file bodies through Connect", async () => {
    const { client, calls, post, respond } = fixture({ "x-omnyo-lan": "1" });
    await client.openSession(request);
    expect(calls[0]?.headers.get("x-omnyo-lan")).toBe("1");
    expect(client.routes?.direct).toBeUndefined();
    respond.mockResolvedValueOnce(Response.json(null));
    await expect(
      client.routes?.lanFetch("/internal/managed-files/one", {
        method: "PUT",
        body: "private",
      }),
    ).rejects.toThrow("Waiting for LAN");
    expect(calls.at(-1)?.url).toBe(relay + "/internal/session/lan");
    expect(calls.at(-1)?.headers.get("x-omnyo-lan-session")).toBe("s");
    await post();
    expect(calls.at(-1)?.url).toBe(relay + "/internal/session/events");
    expect(calls).toHaveLength(3);
  });

  it("invalidates session offers on disconnect and does not probe old servers", async () => {
    for (const headers of [{}, { "x-omnyo-lan": "1" }] as Record<
      string,
      string
    >[]) {
      const { client, calls } = fixture(headers);
      await client.openSession(request);

      if ("x-omnyo-lan" in headers) client.routes?.disconnect();
      expect(await client.routes?.providerRoute()).toBeUndefined();
      expect(calls).toHaveLength(1);
    }
  });

  it("verifies the coordinator without credentials before using direct daemon HTTP", async () => {
    const { client, calls, post } = fixture();
    await client.openSession(request);
    await post();
    expect(calls.map((call) => call.url)).toEqual([
      relay + "/internal/session/open",
      direct + "/health",
      direct + "/internal/session/events",
    ]);
    expect(calls[0]?.headers.get("x-omnyo-connect-machine")).toBe(
      "connect-fixture",
    );
    expect(calls[1]).toMatchObject({ method: "HEAD", redirect: "error" });
    expect(Object.fromEntries(calls[1]!.headers)).toEqual({
      "x-omnyo-route-probe": "challenge",
    });
    expect(Object.fromEntries(calls[2]!.headers)).toEqual({
      authorization: "Bearer fixture",
      "content-type": "application/json",
    });
    expect(calls[2]?.redirect).toBe("error");
  });

  it.each([
    null,
    "http://insecure.test",
    "https://user:pass@untrusted.test",
    "https://host.test/base",
    relay,
  ])(
    "keeps the original path for absent or invalid offers (%s)",
    async (origin) => {
      const { client, calls, post } = fixture(
        origin === null ? {} : { ...offer, "x-omnyo-direct-origin": origin },
      );

      await client.openSession(request);
      await post();
      expect(calls.map((call) => call.url)).toEqual([
        relay + "/internal/session/open",
        relay + "/internal/session/events",
      ]);
    },
  );

  it.each(["wrong coordinator", "unavailable"])(
    "keeps Connect on %s",
    async (failure) => {
      const { client, calls, post, probe } = fixture();

      if (failure === "unavailable")
        probe.mockRejectedValueOnce(new Error("offline"));
      else
        probe.mockResolvedValueOnce(
          new Response(null, { headers: { "x-omnyo-route-receipt": "other" } }),
        );
      await client.openSession(request);
      await post();
      expect(calls.at(-1)?.url).toBe(relay + "/internal/session/events");
      expect(calls.at(-1)?.headers.get("x-omnyo-connect-machine")).toBe(
        "connect-fixture",
      );
    },
  );

  it("does not replay a failed POST, and uses the relay for subsequent work", async () => {
    const { client, calls, post, respond } = fixture();
    await client.openSession(request);
    respond.mockRejectedValueOnce(new Error("disconnected"));
    await expect(post()).rejects.toThrow("disconnected");
    await post();
    expect(calls.slice(2).map((call) => call.url)).toEqual([
      direct + "/internal/session/events",
      relay + "/internal/session/events",
    ]);
  });

  it("retries a failed attachment GET via Connect", async () => {
    const { client, calls, respond } = fixture();
    await client.openSession(request);
    respond
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValueOnce(new Response("abc"));

    const result = await client.fetchProjectAttachment({
      threadId: "t",
      projectId: "p",
      path: "attachment.txt",
      maxBytes: 32,
    });

    expect(Buffer.from(result.bytes).toString()).toBe("abc");
    expect(calls.slice(2).map((call) => new URL(call.url).origin)).toEqual([
      direct,
      relay,
    ]);
  });

  it("discards a late proof when the session disconnects", async () => {
    const { client, calls, post, probe } = fixture();
    const response = createDeferredPromise<Response>();
    probe.mockImplementationOnce(() => response.promise);
    const opening = client.openSession(request);
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
    client.routes?.disconnect();
    response.resolve(
      new Response(null, { headers: { "x-omnyo-route-receipt": "receipt" } }),
    );
    await opening;
    await post();
    expect(calls.at(-1)?.url).toBe(relay + "/internal/session/events");
  });

  it("falls back on the next dial if direct WebSocket upgrade fails", async () => {
    const { client, options, calls } = fixture();
    const urls: string[] = [];
    const received: (Record<string, string> | undefined)[] = [];

    const connection = new ServerConnection({
      ...request,
      ...options,
      serverClient: client,
      createWebSocket: (dial, config) => {
        const open = async () => {
          const url = await dial();
          urls.push(url);
          received.push(config.headersForAddress?.(url, config.headers));
        };

        const socket: ReconnectingWebSocketLike = {
          readyState: 1,
          send: vi.fn(),
          close: vi.fn(),
          reconnect: vi.fn(),
          onopen: null,
          onerror: null,
          onclose: null,
          onmessage: null,
        };

        void (async () => {
          await open();
          socket.onclose?.({ code: 1006, reason: "upgrade failed" });
          await open();
          socket.onopen?.({});
        })();

        return socket;
      },
    });

    try {
      await connection.start();
      expect(urls).toEqual([
        "wss://worker.example.test/internal/ws?sessionId=s",
        "wss://relay.example.test:8443/internal/ws?sessionId=s",
      ]);
      expect(received).toEqual([
        { authorization: "Bearer fixture" },
        { authorization: "Bearer fixture", ...options.serverHeaders },
      ]);
      expect(calls.filter((call) => call.url.endsWith("/health"))).toHaveLength(
        1,
      );
    } finally {
      await connection.shutdown();
    }
  });
});
