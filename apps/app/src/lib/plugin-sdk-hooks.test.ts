import { describe, expect, it, vi } from "vitest";
import type { PluginRpcClient } from "@omnyo/plugin-sdk/app";
import { setPluginErrorReporter } from "./plugin-request-error";
import {
  callPluginRpc,
  fetchPluginSdkSettings,
  isAutomationEditRoutePath,
} from "./plugin-sdk-hooks";

describe("isAutomationEditRoutePath", () => {
  it("recognizes only canonical automation edit routes", () => {
    expect(
      isAutomationEditRoutePath(
        "/plugins/automations/automations/proj_standard/auto_standard/edit",
      ),
    ).toBe(true);
    expect(
      isAutomationEditRoutePath(
        "/plugins/automations/automations/proj_standard/auto_standard",
      ),
    ).toBe(false);
    expect(
      isAutomationEditRoutePath(
        "/tools/automations/proj_standard/auto_standard/edit",
      ),
    ).toBe(false);
  });
});

type FetchLike = Parameters<typeof callPluginRpc>[0];

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
  };
}

function stalledRead(init?: RequestInit) {
  const signal = init?.signal;

  if (!signal) throw new Error("Missing page read deadline");

  return new Promise<never>((_resolve, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    }),
  );
}

describe("callPluginRpc", () => {
  it("posts JSON to the plugin's rpc route and returns the result", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({ ok: true, result: { count: 3 } }),
    );

    const result = await callPluginRpc(fetchImpl, "my plugin", "listIssues", {
      q: "open",
    });

    expect(result).toEqual({ count: 3 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/v1/plugins/my%20plugin/rpc/listIssues",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ q: "open" }),
      }),
    );
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-omnyo-app-surface")).toBe("web");
  });

  it.each([
    { method: "attention.list", starting: false, recovered: true, attempts: 2 },
    { method: "bootstrap", starting: false, recovered: false, attempts: 2 },
    { method: "attention.list", starting: true, recovered: true, attempts: 3 },
    { method: "bootstrap", starting: true, recovered: false, attempts: 4 },
  ])(
    "bounds $method HTTP 503 retries to $attempts attempts (starting: $starting, recovered: $recovered)",
    async ({ method, starting, recovered, attempts }) => {
      const report = vi.fn();
      setPluginErrorReporter(report);

      try {
        const unavailable = jsonResponse(
          {
            ok: false,
            error: starting
              ? { code: "plugin_starting", message: "Starting" }
              : "Team Chat is starting",
          },
          false,
          503,
        );

        const fetchImpl = vi.fn<FetchLike>().mockResolvedValue(unavailable);

        if (recovered) {
          for (let i = 1; i < attempts; i++) {
            fetchImpl.mockResolvedValueOnce(unavailable);
          }

          fetchImpl.mockResolvedValueOnce(
            jsonResponse({ ok: true, result: { items: ["mention"] } }),
          );
        }

        const options = {
          pageLoad: true,
          timeoutMs: 10_000,
          retryOnServiceUnavailable: true,
        } as const;

        const read = callPluginRpc(fetchImpl, "team-chat", method, {}, options);

        if (recovered) {
          await expect(read).resolves.toEqual({ items: ["mention"] });
          expect(report).not.toHaveBeenCalled();
        } else {
          await expect(read).rejects.toMatchObject({
            stage: "http",
            status: 503,
          });
          expect(report).toHaveBeenCalledOnce();
        }

        expect(fetchImpl).toHaveBeenCalledTimes(attempts);
        expect(fetchImpl.mock.calls[1]?.[1]?.signal).not.toBe(
          fetchImpl.mock.calls[0]?.[1]?.signal,
        );
      } finally {
        setPluginErrorReporter(undefined);
      }
    },
  );

  it("does not replay a mutation on HTTP 503", async () => {
    const fetchImpl = vi
      .fn<FetchLike>()
      .mockResolvedValue(jsonResponse({ ok: false }, false, 503));

    await expect(
      callPluginRpc(fetchImpl, "team-chat", "attention.dismiss", {
        messageId: "mention",
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  const [loadCanvasRpc] = Object.values(
    import.meta.glob<{
      readCachedCanvasViewer(
        rpc: PluginRpcClient,
        sdk: object,
      ): Promise<unknown>;
      readProjectActions(
        rpc: PluginRpcClient,
        threadIds: string[],
      ): Promise<unknown>;
      readProjectUnseen(
        rpc: PluginRpcClient,
        projectId: string,
      ): Promise<unknown>;
      readProjectCanvas(
        rpc: PluginRpcClient,
        projectId: string,
      ): Promise<unknown>;
    }>("../../../../standalone-plugins/canvas/components/shared-rpc.ts"),
  );

  it.each(["recovered", "disconnected"])(
    "retries an opted-in Canvas read once before reporting a connection failure (%s)",
    async (outcome) => {
      const report = vi.fn();
      setPluginErrorReporter(report);

      try {
        const fetchImpl = vi
          .fn<FetchLike>()
          .mockRejectedValueOnce(new TypeError("Failed to fetch"));

        if (outcome === "recovered") {
          fetchImpl.mockResolvedValueOnce(
            jsonResponse({ ok: true, result: "loaded" }),
          );
        } else {
          fetchImpl.mockRejectedValueOnce(new TypeError("Failed to fetch"));
        }

        const read = callPluginRpc(
          fetchImpl,
          "canvas",
          "project.get",
          { projectId: "p_local" },
          { pageLoad: true, timeoutMs: 10_000, retryOnConnectionError: true },
        );

        if (outcome === "recovered") {
          await expect(read).resolves.toBe("loaded");
          expect(report).not.toHaveBeenCalled();
        } else {
          await expect(read).rejects.toMatchObject({
            stage: "transport",
            status: null,
          });
          expect(report).toHaveBeenCalledOnce();
        }

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(fetchImpl.mock.calls[1]?.[1]?.body).toBe(
          fetchImpl.mock.calls[0]?.[1]?.body,
        );
      } finally {
        setPluginErrorReporter(undefined);
      }
    },
  );

  it.each(["ready", "unavailable"])(
    "retries Canvas actions once after a startup 503 (%s)",
    async (outcome) => {
      const { readProjectActions } = await loadCanvasRpc();
      const report = vi.fn();
      setPluginErrorReporter(report);

      try {
        const unavailable = jsonResponse(
          { ok: false, error: "Canvas is starting" },
          false,
          503,
        );

        const fetchImpl = vi.fn<FetchLike>().mockResolvedValueOnce(unavailable);
        fetchImpl.mockResolvedValue(
          outcome === "ready"
            ? jsonResponse({ ok: true, result: [] })
            : unavailable,
        );

        const read = readProjectActions(
          { call: callPluginRpc.bind(null, fetchImpl, "canvas") },
          ["thr_test"],
        );

        if (outcome === "ready") {
          await expect(read).resolves.toEqual([]);
          expect(report).not.toHaveBeenCalled();
        } else {
          await expect(read).rejects.toMatchObject({ status: 503 });
          expect(report).toHaveBeenCalledOnce();
        }

        expect(fetchImpl).toHaveBeenCalledTimes(2);

        for (const [url, init] of fetchImpl.mock.calls) {
          expect(url).toBe("/api/v1/plugins/canvas/rpc/project.actions");
          expect(init?.body).toBe(JSON.stringify({ threadIds: ["thr_test"] }));
        }
      } finally {
        setPluginErrorReporter(undefined);
      }
    },
  );

  it("shares only pending Canvas viewer reads within one plugin SDK", async () => {
    const { readCachedCanvasViewer } = await loadCanvasRpc();
    const sdk = {};
    const owner = { userId: "owner", role: "owner" };
    const member = { userId: "member", role: "member" };

    const fetchImpl = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, result: owner }))
      .mockResolvedValue(jsonResponse({ ok: true, result: member }));

    const client = () => ({
      call: callPluginRpc.bind(null, fetchImpl, "canvas"),
    });

    const first = readCachedCanvasViewer(client(), sdk);
    const second = readCachedCanvasViewer(client(), sdk);
    const other = readCachedCanvasViewer(client(), {});

    expect(await Promise.all([first, second, other])).toEqual([
      owner,
      owner,
      member,
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await expect(readCachedCanvasViewer(client(), sdk)).resolves.toEqual(
      member,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["project", "header timeout"],
    ["project", "body timeout"],
    ["project", "HTTP 503"],
    ["viewer", "header timeout"],
    ["viewer", "body timeout"],
  ])(
    "retries a Canvas %s read after %s without reporting the recovered failure",
    async (reader, failure) => {
      const { readProjectCanvas, readCachedCanvasViewer } =
        await loadCanvasRpc();

      const result =
        reader === "viewer"
          ? { userId: "viewer-test", role: "member", membershipGeneration: 1 }
          : { revision: 1 };

      const report = vi.fn();
      setPluginErrorReporter(report);
      vi.useFakeTimers();

      try {
        const fetchImpl = vi
          .fn<FetchLike>()
          .mockImplementationOnce(async (_url, init) => {
            if (failure === "HTTP 503")
              return jsonResponse(
                { ok: false, error: "Canvas starting" },
                false,
                503,
              );

            return failure === "header timeout"
              ? stalledRead(init)
              : { ok: true, status: 200, json: () => stalledRead(init) };
          })
          .mockResolvedValueOnce(jsonResponse({ ok: true, result }));

        const rpc = { call: callPluginRpc.bind(null, fetchImpl, "canvas") };

        const read =
          reader === "viewer"
            ? readCachedCanvasViewer(rpc, {})
            : readProjectCanvas(rpc, "proj_test");

        await Promise.all([
          expect(read).resolves.toEqual(result),
          vi.advanceTimersByTimeAsync(10_000),
        ]);
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(fetchImpl.mock.calls[1]?.[1]?.body).toBe(
          fetchImpl.mock.calls[0]?.[1]?.body,
        );
        expect(report).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        setPluginErrorReporter(undefined);
        vi.useRealTimers();
      }
    },
  );

  it.each([
    ["project", "slow headers"],
    ["project", "slow body"],
    ["project", "stalled body"],
    ["viewer", "slow body"],
    ["viewer", "stalled body"],
  ])(
    "applies the Canvas %s reader deadline to a response with %s",
    async (reader, phase) => {
      const { readProjectCanvas, readCachedCanvasViewer } =
        await loadCanvasRpc();

      const result =
        reader === "viewer"
          ? { userId: "viewer-test", role: "member", membershipGeneration: 1 }
          : { revision: 1 };

      const report = vi.fn();
      setPluginErrorReporter(report);
      vi.useFakeTimers();

      try {
        const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
          const delay = async () => {
            await new Promise((resolve) => setTimeout(resolve, 6_500));
            init?.signal?.throwIfAborted();
          };

          if (phase === "slow headers") await delay();

          return {
            ok: true,
            status: 200,
            async json() {
              if (phase === "stalled body") return stalledRead(init);

              if (phase === "slow body") await delay();

              return { ok: true, result };
            },
          };
        });

        const rpc = { call: callPluginRpc.bind(null, fetchImpl, "canvas") };

        const read =
          reader === "viewer"
            ? readCachedCanvasViewer(rpc, {})
            : readProjectCanvas(rpc, "proj_demo00000001");

        if (phase === "stalled body") {
          const signal = fetchImpl.mock.calls[0]?.[1]?.signal;

          const checkDeadline = async () => {
            await vi.advanceTimersByTimeAsync(9_999);
            expect(signal?.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(signal?.aborted).toBe(true);

            expect(report).not.toHaveBeenCalled();
            expect(fetchImpl).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(10_000);
          };

          await Promise.all([
            expect(read).rejects.toMatchObject({
              code: "timeout",
              stage: "response",
              status: 200,
            }),
            checkDeadline(),
          ]);
          expect(report).toHaveBeenCalledOnce();
        } else {
          await Promise.all([
            expect(read).resolves.toEqual(result),
            vi.advanceTimersByTimeAsync(6_500),
          ]);
        }

        expect(fetchImpl).toHaveBeenCalledTimes(
          phase === "stalled body" ? 2 : 1,
        );
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        setPluginErrorReporter(undefined);
        vi.useRealTimers();
      }
    },
  );

  it("accepts delayed Canvas mode headers within the extended page deadline", async () => {
    vi.useFakeTimers();

    try {
      const mode = {
        canvas: false,
        unseen: false,
        startedBy: null,
        movedTo: null,
      };

      const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
        await new Promise((resolve) => setTimeout(resolve, 6_100));
        init?.signal?.throwIfAborted();

        return jsonResponse({ ok: true, result: mode });
      });

      const read = callPluginRpc(
        fetchImpl,
        "canvas",
        "mode.get",
        { threadId: "thr_demo00000001" },
        { pageLoad: true, timeoutMs: 10_000 },
      );

      await vi.advanceTimersByTimeAsync(5_000);
      expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1_100);
      await expect(read).resolves.toEqual(mode);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { phase: "headers", seconds: 5 },
    { phase: "body", seconds: 5 },
    { phase: "headers", seconds: 10 },
    { phase: "body", seconds: 10 },
  ])(
    "aborts a stalled page read during $phase after $seconds seconds and permits a fresh read",
    async ({ phase, seconds }) => {
      vi.useFakeTimers();

      try {
        const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
          const stalled = stalledRead(init);

          return phase === "headers"
            ? stalled
            : { ok: true, status: 200, json: () => stalled };
        });

        const read = () =>
          callPluginRpc(
            fetchImpl,
            "team-chat",
            "bootstrap",
            {},
            { pageLoad: true, timeoutMs: seconds === 10 ? 10_000 : undefined },
          );

        const timedOut = expect(read()).rejects.toMatchObject({
          code: "timeout",
          message: expect.stringContaining(
            phase === "headers"
              ? `no response within ${seconds} seconds`
              : `response body did not finish within ${seconds} seconds`,
          ),
          errorId: expect.stringMatching(/^[a-f0-9]{32}$/u),
        });

        await vi.advanceTimersByTimeAsync(seconds * 1000);
        await timedOut;
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        fetchImpl.mockResolvedValueOnce(
          jsonResponse({ ok: true, result: "loaded" }),
        );
        await expect(read()).resolves.toBe("loaded");
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    { phase: "headers", outcome: "recovered" },
    { phase: "headers", outcome: "stalled" },
    { phase: "body", outcome: "delayed" },
    { phase: "body", outcome: "recovered" },
    { phase: "body", outcome: "stalled" },
  ])(
    "bounds the Canvas unread lookup during $phase ($outcome)",
    async ({ phase, outcome }) => {
      const { readProjectUnseen } = await loadCanvasRpc();
      vi.useFakeTimers();
      const report = vi.fn();
      setPluginErrorReporter(report);

      try {
        const unread = { sectionIds: ["sec_b"] };

        const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
          if (phase === "headers") return stalledRead(init);

          return {
            ok: true,
            status: 200,
            async json() {
              if (outcome !== "delayed") return stalledRead(init);
              await new Promise((resolve) => setTimeout(resolve, 7_000));
              init?.signal?.throwIfAborted();

              return { ok: true, result: unread };
            },
          };
        });

        const result = readProjectUnseen(
          { call: callPluginRpc.bind(null, fetchImpl, "canvas") },
          "proj_test",
        ).catch((error: unknown) => error);

        if (outcome === "delayed") {
          await vi.advanceTimersByTimeAsync(7_000);
          expect(await result).toEqual(unread);
          expect(fetchImpl).toHaveBeenCalledOnce();
          expect(report).not.toHaveBeenCalled();
          expect(vi.getTimerCount()).toBe(0);

          return;
        }

        if (outcome === "recovered")
          fetchImpl.mockResolvedValueOnce(
            jsonResponse({ ok: true, result: unread }),
          );

        await vi.advanceTimersByTimeAsync(10_000);
        expect(report).not.toHaveBeenCalled();
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(fetchImpl.mock.calls[1]?.[1]?.body).toBe(
          fetchImpl.mock.calls[0]?.[1]?.body,
        );

        if (outcome === "recovered") {
          expect(await result).toEqual(unread);
        } else {
          await vi.advanceTimersByTimeAsync(10_000);
          expect(fetchImpl).toHaveBeenCalledTimes(2);
          expect(await result).toMatchObject({
            code: "timeout",
            stage: phase === "headers" ? "transport" : "response",
            status: phase === "headers" ? null : 200,
          });
          expect(report).toHaveBeenCalledOnce();
        }

        expect(vi.getTimerCount()).toBe(0);
      } finally {
        setPluginErrorReporter(undefined);
        vi.useRealTimers();
      }
    },
  );

  it.each([
    { status: 200, retryOnBodyTimeout: undefined },
    { status: 403, retryOnBodyTimeout: true as const },
  ])(
    "does not retry a stalled HTTP $status body without a successful response and explicit opt-in",
    async ({ status, retryOnBodyTimeout }) => {
      vi.useFakeTimers();

      try {
        const fetchImpl = vi.fn<FetchLike>(async (_url, init) => ({
          ok: status === 200,
          status,
          json: () => stalledRead(init),
        }));

        const read = callPluginRpc(
          fetchImpl,
          "canvas",
          "project.unseen",
          {},
          {
            pageLoad: true,
            retryOnHeaderTimeout: true,
            retryOnBodyTimeout,
          },
        );

        await Promise.all([
          expect(read).rejects.toMatchObject({ code: "timeout", status }),
          vi.advanceTimersByTimeAsync(10_000),
        ]);
        expect(fetchImpl).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("serializes an omitted input as null", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({ ok: true, result: null }),
    );

    await callPluginRpc(fetchImpl, "demo", "ping");
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.body).toBe("null");
    expect(init?.signal).toBeUndefined();
  });

  it("surfaces { ok: false, error } as a thrown Error", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({ ok: false, error: "handler exploded" }, false, 500),
    );

    await expect(callPluginRpc(fetchImpl, "demo", "boom")).rejects.toThrow(
      "handler exploded",
    );
  });

  it("surfaces structured wire failures with stable code and issues", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse(
        {
          ok: false,
          error: {
            code: "invalid_input",
            message: "rpc input validation failed",
            issues: [{ path: ["id"], message: "Required" }],
          },
        },
        false,
        400,
      ),
    );

    const promise = callPluginRpc(fetchImpl, "demo", "lookup", {});
    await expect(promise).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("rpc input validation failed"),
      issues: [{ path: ["id"], message: "Required" }],
    });
  });

  it("preserves transport rejection identity with safe boundary metadata", async () => {
    const cause = new TypeError("Network request failed");
    const fetchImpl = vi.fn<FetchLike>().mockRejectedValue(cause);
    const result = callPluginRpc(fetchImpl, "glance", "cards.index");

    await expect(result).rejects.toBe(cause);
    expect(fetchImpl).toHaveBeenCalledOnce();
    await expect(result).rejects.toMatchObject({
      status: null,
      stage: "transport",
    });
  });

  it("retains HTTP status and structured error metadata before plugin invocation", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse(
        {
          ok: false,
          error: { code: "handler_error", message: "Plugin not running" },
        },
        false,
        503,
      ),
    );

    await expect(
      callPluginRpc(fetchImpl, "glance", "cards.index"),
    ).rejects.toMatchObject({
      status: 503,
      stage: "http",
      code: "handler_error",
      message: expect.stringContaining("Plugin not running"),
    });
  });

  it("preserves invalid response cause without losing actual HTTP status", async () => {
    const cause = new SyntaxError("Invalid JSON");

    const fetchImpl = vi.fn<FetchLike>(async () => ({
      ok: true,
      status: 200,
      json: () => Promise.reject(cause),
    }));

    await expect(
      callPluginRpc(fetchImpl, "glance", "cards.index"),
    ).rejects.toMatchObject({
      status: 200,
      stage: "response",
      code: "invalid_json",
      cause,
    });
  });

  it("rejects cyclic and non-finite inputs before fetch", async () => {
    const fetchImpl = vi.fn<FetchLike>();
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    await expect(
      callPluginRpc(fetchImpl, "demo", "cyclic", cyclic),
    ).rejects.toThrow("cyclic");
    await expect(
      callPluginRpc(fetchImpl, "demo", "nonFinite", { value: Number.NaN }),
    ).rejects.toThrow("non-finite");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("falls back to an HTTP-status message for non-JSON failures", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => ({
      ok: false,
      status: 503,
      json: () => Promise.reject(new Error("not json")),
    }));

    await expect(callPluginRpc(fetchImpl, "demo", "boom")).rejects.toThrow(
      "HTTP 503",
    );
  });
});

describe("fetchPluginSdkSettings", () => {
  it("keeps primitive setting values and excludes secret markers by shape", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({
        ok: true,
        schema: {},
        values: {
          greeting: "hello",
          enabled: true,
          apiKey: { set: true },
          retries: 4,
        },
      }),
    );

    await expect(fetchPluginSdkSettings(fetchImpl, "demo")).resolves.toEqual({
      greeting: "hello",
      enabled: true,
      retries: 4,
    });
    expect(fetchImpl).toHaveBeenCalledWith("/api/v1/plugins/demo/settings");
  });

  it("returns null when settings are unavailable", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({ ok: false, error: "not running" }, false, 404),
    );

    await expect(fetchPluginSdkSettings(fetchImpl, "demo")).resolves.toBeNull();
  });
});
