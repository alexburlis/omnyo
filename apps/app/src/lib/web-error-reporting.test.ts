// @vitest-environment jsdom
import { defaultAppSettings } from "@omnyo/domain";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import { BrowserClient, captureException, getClient } from "@sentry/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { QueryClient } from "@tanstack/react-query";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import * as voiceDiagnostics from "./voice-diagnostics";
import { PluginAppOverlays } from "@/components/plugin/PluginAppOverlays";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import type { PluginRequestError } from "@omnyo/plugin-sdk";
import { identifyPluginError } from "./plugin-request-error";
import { callPluginRpc } from "./plugin-sdk-hooks";
import { defineSplit } from "./define-split";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "./plugin-frontend-boot-state";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "./plugin-slots";
import {
  recordSplitDownloadFailure,
  recordSplitImportFailure,
} from "./split-load";
import {
  applyWebErrorReporting,
  createRootErrorHandler,
  installWebErrorReporting,
  isWebErrorReportingActive,
  readLastDeliveredWebErrorEventId,
  resolveWebErrorReportingTarget,
  scrubReportedText,
  scrubReportedUrl,
  scrubWebErrorEvent,
  startShelfMoveTiming,
} from "./web-error-reporting";

type Envelope = Parameters<
  ReturnType<
    ConstructorParameters<typeof BrowserClient>[0]["transport"]
  >["send"]
>[0];

const FAKE_TOKEN = [
  "abcdefgh",
  "ijklmnop",
  "qrstuvwx",
  "yz012345",
  "6789",
].join("");

const TARGET = {
  dsn: "https://public@sentry.example.invalid/42",
  release: "0.46.300+private.1",
};

function recordingTransport() {
  const envelopes: Envelope[] = [];

  return {
    envelopes,
    transport: () => ({
      send: async (envelope: Envelope) => {
        envelopes.push(envelope);

        return { statusCode: 200 };
      },
      flush: async () => true,
    }),
  };
}

function sentEvents(envelopes: Envelope[]): Record<string, unknown>[] {
  return envelopes.flatMap(([, items]) =>
    items.flatMap(([header, payload]) =>
      header.type === "event" && typeof payload === "object" && payload !== null
        ? [payload as Record<string, unknown>]
        : [],
    ),
  );
}

afterEach(() => {
  applyWebErrorReporting(null);
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.querySelector('meta[name="omnyo-web-release"]')?.remove();
  document.querySelector('meta[name="omnyo-web-source"]')?.remove();
});

describe("resolveWebErrorReportingTarget", () => {
  const settings = {
    ...defaultAppSettings,
    showUnhandledProviderEvents: false,
  };

  it("requires the setting, a DSN and a release", () => {
    expect(resolveWebErrorReportingTarget(undefined)).toBeNull();
    expect(
      resolveWebErrorReportingTarget({ generalSettings: settings }),
    ).toBeNull();
    expect(
      resolveWebErrorReportingTarget({
        generalSettings: settings,
        diagnostics: { release: TARGET.release },
      }),
    ).toBeNull();
    expect(
      resolveWebErrorReportingTarget({
        generalSettings: { ...settings, crashReportsEnabled: false },
        diagnostics: { release: TARGET.release, sentryDsn: TARGET.dsn },
      }),
    ).toBeNull();
    expect(
      resolveWebErrorReportingTarget({
        generalSettings: settings,
        diagnostics: { release: TARGET.release, sentryDsn: TARGET.dsn },
      }),
    ).toEqual({
      dsn: TARGET.dsn,
      release: "web-development",
      runtimeRelease: TARGET.release,
    });
  });

  it("keeps the loaded web identity when the coordinator reports a newer runtime", () => {
    const meta = document.createElement("meta");
    meta.name = "omnyo-web-release";
    meta.content = `web-${"a".repeat(64)}`;
    const source = document.createElement("meta");
    source.name = "omnyo-web-source";
    source.content = "b".repeat(40);
    document.head.append(meta, source);

    const resolve = (runtime: string) =>
      resolveWebErrorReportingTarget({
        generalSettings: settings,
        diagnostics: { release: runtime, sentryDsn: TARGET.dsn },
      });

    expect(resolve("1.0.67")).toEqual({
      dsn: TARGET.dsn,
      release: meta.content,
      sourceRevision: source.content,
      runtimeRelease: "1.0.67",
    });
    expect(resolve("1.0.68")).toEqual({
      dsn: TARGET.dsn,
      release: meta.content,
      sourceRevision: source.content,
      runtimeRelease: "1.0.68",
    });
    meta.content = "private-untrusted-meta";
    source.content = "private-untrusted-source";
    expect(resolve("1.0.68")?.release).toBe("web-development");
  });
});

it("enables first-party voice diagnostics without a Sentry recipient and disables them on opt-out", () => {
  const queryClient = new QueryClient();
  const setEnabled = vi.spyOn(voiceDiagnostics, "setVoiceDiagnosticsEnabled");
  const queryKey = systemConfigQueryKey();
  installWebErrorReporting(queryClient);
  expect(setEnabled).toHaveBeenLastCalledWith(false);

  queryClient.setQueryData(queryKey, {
    generalSettings: { ...defaultAppSettings, crashReportsEnabled: true },
  });
  expect(setEnabled).toHaveBeenLastCalledWith(true);
  expect(isWebErrorReportingActive()).toBe(false);

  queryClient.setQueryData(queryKey, {
    generalSettings: { ...defaultAppSettings, crashReportsEnabled: false },
  });
  expect(setEnabled).toHaveBeenLastCalledWith(false);
  queryClient.clear();
});

describe("web error scrubbing", () => {
  it("removes uncontrolled fields while keeping owned frames and debug IDs", () => {
    const marker = "private-customer-draft";

    const event = scrubWebErrorEvent({
      type: undefined,
      message: marker,
      release: marker,
      fingerprint: [marker],
      exception: {
        values: [
          {
            type: marker,
            value: marker,
            stacktrace: {
              frames: [
                {
                  filename: `https://example.test/private/${marker}.js`,
                  function: marker,
                },
                {
                  filename:
                    "https://example.test/assets/index-AbCd1234.js?private=draft",
                  function: "privateCustomerDraft73",
                  lineno: 1,
                },
              ],
            },
          },
        ],
      },
      debug_meta: {
        images: [
          {
            type: "sourcemap",
            code_file: "https://example.test/assets/index-AbCd1234.js",
            debug_id: "12345678-1234-4234-8234-123456789abc",
          },
        ],
      },
    });

    expect(JSON.stringify(event)).not.toContain(marker);
    expect(JSON.stringify(event)).not.toContain("privateCustomerDraft73");
    expect(event.fingerprint).toBeUndefined();
    expect(event.exception?.values?.[0]?.stacktrace?.frames).toEqual([
      {
        filename: "app:///assets/index-AbCd1234.js",
        lineno: 1,
      },
    ]);
    expect(event.debug_meta?.images).toEqual([
      {
        type: "sourcemap",
        code_file: "app:///assets/index-AbCd1234.js",
        debug_id: "12345678-1234-4234-8234-123456789abc",
      },
    ]);
  });

  it("strips origins, query strings and fragments from URLs", () => {
    expect(
      scrubReportedUrl(
        "https://device-348a629f.example-tailnet.ts.net:3000/assets/index-abc.js?v=1#x",
      ),
    ).toBe("app:///assets/index-abc.js");
    expect(scrubReportedUrl("blob:https://host.example/uuid-1")).toBe(
      "app:///uuid-1",
    );
  });

  it("redacts credentials, URL queries and home directories in messages", () => {
    const text = scrubReportedText(
      `load https://host.example/api/x?token=secret#frag failed for /Users/developer/project with Bearer ${FAKE_TOKEN}`,
    );

    expect(text).toContain("app:///api/x failed for ~/project");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("alex");
    expect(text).not.toContain(FAKE_TOKEN);
  });

  it("drops request, user, extra, breadcrumbs and contexts", () => {
    const scrubbed = scrubWebErrorEvent({
      type: undefined,
      request: { url: "https://host.example/chat?id=1" },
      user: { id: "u1", ip_address: "{{auto}}" },
      extra: { prompt: "hello" },
      breadcrumbs: [{ message: "clicked" }],
      contexts: { app: { app_name: "hello" } },
      tags: { other: "x" },
      exception: {
        values: [
          {
            type: "TypeError",
            value: "bad https://host.example/a?b=c",
            mechanism: {
              type: "onerror",
              handled: false,
              data: { handler: "draft" },
            },
            stacktrace: {
              frames: [
                {
                  filename: "https://host.example/assets/app.js?v=2",
                  function: "render",
                  lineno: 1,
                  colno: 2,
                  vars: { draft: "hello" },
                  context_line: "const draft = 'hello'",
                },
              ],
            },
          },
        ],
      },
    });

    expect(scrubbed).not.toHaveProperty("request");
    expect(scrubbed).not.toHaveProperty("user");
    expect(scrubbed).not.toHaveProperty("extra");
    expect(scrubbed).not.toHaveProperty("breadcrumbs");
    expect(scrubbed).not.toHaveProperty("contexts");
    expect(scrubbed.tags).toEqual({ service: "web" });
    expect(scrubbed.exception?.values?.[0]).toEqual({
      type: "TypeError",
      value: "TypeError",
      mechanism: { type: "onerror", handled: false },
      stacktrace: {
        frames: [
          {
            filename: "app:///assets/app.js",
            lineno: 1,
            colno: 2,
          },
        ],
      },
    });
  });
});

describe("applyWebErrorReporting", () => {
  it("limits repeated private status handler failures without hiding explicit requests or other failures", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);

    const fail = async (statusOnly: boolean, status = 500) => {
      await expect(
        callPluginRpc(
          async () => ({
            ok: false,
            status,
            json: async () => ({
              ok: false,
              error: { code: "handler_error", message: "private detail" },
            }),
          }),
          "automations",
          "bot_home_targets",
          { threadId: "private source", statusOnly },
        ),
      ).rejects.toMatchObject({ status, code: "handler_error" });
      await getClient()?.flush(1_000);
    };

    await fail(true);
    clock.mockReturnValue(299_999);
    await fail(true);
    expect(sentEvents(envelopes)).toHaveLength(1);
    await fail(false);
    await fail(true, 503);
    expect(sentEvents(envelopes)).toHaveLength(3);
    clock.mockReturnValue(300_000);
    await fail(true);
    expect(sentEvents(envelopes)).toHaveLength(4);
    applyWebErrorReporting(null);
    applyWebErrorReporting(TARGET, transport);
    await fail(true);
    expect(sentEvents(envelopes)).toHaveLength(5);
    expect(JSON.stringify(envelopes)).not.toContain("private detail");
    expect(JSON.stringify(envelopes)).not.toContain("private source");
  });

  it("keeps handled read receipt disconnects local and reports terminal RPC failures", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const options = { handlesConnectionFailure: true } as const;
    const input = { channelId: "ch_general", seq: 1 };

    const disconnected = async () => {
      throw new TypeError("Failed to fetch");
    };

    await expect(
      callPluginRpc(disconnected, "team-chat", "reads.mark", input, options),
    ).rejects.toMatchObject({
      stage: "transport",
      status: null,
      errorId: expect.any(String),
    });
    await getClient()?.flush(1_000);
    expect(sentEvents(envelopes)).toHaveLength(0);

    await expect(
      callPluginRpc(disconnected, "team-chat", "attention.list", {}),
    ).rejects.toMatchObject({ stage: "transport" });
    await expect(
      callPluginRpc(
        async () => ({ ok: false, status: 503, json: async () => null }),
        "team-chat",
        "reads.mark",
        input,
        options,
      ),
    ).rejects.toMatchObject({ stage: "http", status: 503 });
    await getClient()?.flush(1_000);
    expect(sentEvents(envelopes)).toMatchObject([
      { contexts: { diagnostic: { failureClass: "connection" } } },
      { contexts: { diagnostic: { status: 503 } } },
    ]);
  });

  it.each([
    ["connect", "status", undefined],
    ["team-chat", "search.messages", { pageLoad: true }],
  ] as const)(
    "reports the ID even when %s keeps only the message",
    async (plugin, method, options) => {
      const { envelopes, transport } = recordingTransport();
      applyWebErrorReporting(TARGET, transport);
      const cause = new TypeError("Failed to fetch");
      const fetchImpl = vi.fn().mockRejectedValue(cause);

      const message = await callPluginRpc(
        fetchImpl,
        plugin,
        method,
        { query: "private input" },
        options,
      ).catch((error: Error) => error.message);

      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(cause).toMatchObject({
        stage: "transport",
        status: null,
        errorId: expect.stringMatching(/^[a-f0-9]{32}$/u),
      });
      await getClient()?.flush(1_000);
      const events = sentEvents(envelopes);
      expect(events).toHaveLength(1);
      expect(message).toContain(`Error ID ${events[0]?.event_id}`);
      expect(events[0]).toMatchObject({
        contexts: {
          diagnostic: {
            stage: "connect",
            failureClass: "connection",
            outcome: "terminal",
          },
          pluginRequest:
            plugin === "connect"
              ? { plugin: "other", method: "rpc" }
              : { plugin, method },
        },
      });
      expect(JSON.stringify(events)).not.toContain("private input");
    },
  );

  it.each([
    {
      cause: new TypeError("Failed to fetch"),
      code: "body_read_failed",
      stage: "receive",
      failureClass: "connection",
    },
    {
      cause: new SyntaxError("Invalid JSON"),
      code: "invalid_json",
      stage: "decode",
      failureClass: "invalid-response",
    },
  ])(
    "reports $code after RPC headers without losing the HTTP status",
    async ({ cause, code, stage, failureClass }) => {
      const { envelopes, transport } = recordingTransport();
      applyWebErrorReporting(TARGET, transport);

      const fetchImpl = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: () => Promise.reject(cause),
      }));

      await expect(
        callPluginRpc(fetchImpl, "canvas", "project.actions"),
      ).rejects.toMatchObject({ cause, code, stage: "response", status: 200 });
      expect(fetchImpl).toHaveBeenCalledOnce();
      await getClient()?.flush(1_000);
      const events = sentEvents(envelopes);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        contexts: {
          diagnostic: { stage, failureClass, status: 200 },
          pluginRequest: { plugin: "canvas", method: "rpc", code },
        },
      });
    },
  );

  it("keeps a retrying disconnect local and reports only a failed final read", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);

    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: "loaded" }),
      })
      .mockRejectedValueOnce(new TypeError("Load failed"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const read = (willRetry: boolean) =>
      callPluginRpc(
        fetchImpl,
        "omnyo--account-usage",
        "snapshot",
        null,
        willRetry ? { willRetryOnDisconnect: true } : undefined,
      );

    await expect(read(true)).rejects.toMatchObject({
      stage: "transport",
      status: null,
    });
    await expect(read(false)).resolves.toBe("loaded");
    await getClient()?.flush(1_000);
    expect(sentEvents(envelopes)).toHaveLength(0);

    await expect(read(true)).rejects.toBeInstanceOf(TypeError);
    const message = await read(false).catch((error: Error) => error.message);
    await getClient()?.flush(1_000);
    const events = sentEvents(envelopes);
    expect(events).toHaveLength(1);
    expect(message).toContain(`Error ID ${events[0]?.event_id}`);
  });

  it("still reports unexpected TypeErrors on retryable reads", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const unexpected = new TypeError("Invalid request");
    await expect(
      callPluginRpc(
        vi.fn().mockRejectedValue(unexpected),
        "demo",
        "read",
        null,
        { willRetryOnDisconnect: true },
      ),
    ).rejects.toBe(unexpected);
    await getClient()?.flush(1_000);
    const events = sentEvents(envelopes);
    expect(events).toHaveLength(1);
    expect(unexpected).toMatchObject({ errorId: events[0]?.event_id });
  });

  it("matches each visible RPC error ID to one redacted event through both reporting boundaries", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);

    const fail = (plugin: string, method: string) =>
      callPluginRpc(
        async () => ({
          ok: false,
          status: 503,
          json: async () => ({
            ok: false,
            error: { code: "handler_error", message: "private handler detail" },
          }),
        }),
        plugin,
        method,
        { title: "private input" },
      ).then(
        () => {
          throw new Error("expected failure");
        },
        (cause: PluginRequestError) => cause,
      );

    const first = await fail("canvas", "board.get");
    expect(first.message).toContain(first.errorId);
    expect(first.message).toContain("private handler detail");
    expect(identifyPluginError("canvas", "resource", first, "resource")).toBe(
      first,
    );
    const second = await fail("private plugin", "private operation");
    expect(second.errorId).not.toBe(first.errorId);
    await getClient()?.flush(1_000);
    const events = sentEvents(envelopes);
    expect(events).toHaveLength(2);
    const accepted = events.map((event) => scrubWebErrorEvent(event, TARGET));
    expect(accepted[0]).toMatchObject({
      event_id: first.errorId,
      contexts: {
        pluginRequest: {
          plugin: "canvas",
          method: "board.get",
          code: "handler_error",
        },
        diagnostic: {
          operation: "plugin",
          stage: "receive",
          failureClass: "upstream-unavailable",
          status: 503,
        },
      },
    });
    expect(accepted[1]).toMatchObject({
      event_id: second.errorId,
      contexts: { pluginRequest: { plugin: "other", method: "rpc" } },
    });
    expect(JSON.stringify(envelopes)).not.toContain("private handler detail");
    expect(JSON.stringify(envelopes)).not.toContain("private input");
    expect(JSON.stringify(envelopes)).not.toContain("private operation");
    expect(JSON.stringify(envelopes)).not.toContain("private plugin");
    applyWebErrorReporting(null);
    const local = await fail("canvas", "board.get");
    expect(local.message).toContain(local.errorId);
    expect(sentEvents(envelopes)).toHaveLength(2);
  });

  it("sends only to the same-origin relay and cancels pending delivery on withdrawal", async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new Error("aborted");

      return new Response(null, { status: 204 });
    });

    vi.stubGlobal("fetch", fetch);
    applyWebErrorReporting(TARGET);
    const client = getClient();
    captureException(new Error("private-error"));
    await client?.flush(1_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/system/web-errors");
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      redirect: "error",
      headers: { "content-type": "application/json" },
    });
    expect(String(fetch.mock.calls[0]?.[1]?.body)).not.toContain(
      "private-error",
    );
    let signal: AbortSignal | null | undefined;
    fetch.mockImplementation(async (_url, init) => {
      signal = init?.signal;

      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      });
    });
    captureException(new Error("another-private-error"));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    applyWebErrorReporting(null);
    expect(signal?.aborted).toBe(true);
    await client?.flush(1_000);
    captureException(new Error("after-refusal"));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["http", "timeout", "network"] as const)(
    "includes safe split %s metadata from the original exception in the final envelope",
    async (kind) => {
      const { envelopes, transport } = recordingTransport();
      const release = `web-${"b".repeat(64)}`;
      applyWebErrorReporting(
        { ...TARGET, release, runtimeRelease: "1.0.68" },
        transport,
      );
      const error = new Error("private-origin/path?private=request-content");
      error.name = "SplitDownloadError";
      error.stack =
        "SplitDownloadError: private-request-content\n    at downloadBeforeImport (https://private.example/assets/index-AbCd1234.js:12:4)";
      recordSplitDownloadFailure(
        error,
        kind === "http"
          ? {
              kind,
              status: 503,
              assetName: "editor-AbCd1234.js",
              downloadPhase: "request",
              online: false,
            }
          : {
              kind,
              assetName: "editor-AbCd1234.js",
              downloadPhase: kind === "timeout" ? "request" : "body",
              online: true,
              ...(kind === "timeout"
                ? { assetAttemptId: "private/invalid-attempt" }
                : {}),
            },
        3,
      );
      captureException(error);
      await getClient()?.flush(1_000);
      const [event] = sentEvents(envelopes);
      expect(event).toMatchObject({
        release,
        contexts: {
          diagnostic: {
            operation: "split-load",
            stage: "download",
            kind,
            outcome: "terminal",
            attempt: 3,
            assetName: "editor-AbCd1234.js",
            downloadPhase: kind === "network" ? "body" : "request",
            online: kind !== "http",
            ...(kind === "http" ? { status: 503 } : {}),
          },
        },
        exception: {
          values: [
            {
              type: "SplitDownloadError",
              stacktrace: {
                frames: [
                  {
                    filename: "app:///assets/index-AbCd1234.js",
                    lineno: 12,
                    colno: 4,
                  },
                ],
              },
            },
          ],
        },
      });
      expect(JSON.stringify(envelopes)).not.toContain("private");
    },
  );

  it("keeps the cause unknown while classifying import refusal and rejecting unsafe asset names", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);

    const error = new TypeError(
      "Importing a module script failed. private-request-content",
    );

    const stack = error.stack;
    recordSplitImportFailure(
      error,
      "https://private.example/assets/private-document.js?private=draft",
      2,
      "downloaded",
    );
    captureException(error);
    await getClient()?.flush(1_000);
    expect(sentEvents(envelopes)[0]).toMatchObject({
      contexts: {
        diagnostic: {
          operation: "split-load",
          stage: "import",
          kind: "module",
          failureClass: "unknown",
          outcome: "terminal",
          attempt: 2,
          importFailure: "fetch",
          preflight: "downloaded",
          online: true,
        },
      },
    });
    expect(JSON.stringify(envelopes)).not.toContain("private-request");
    expect(JSON.stringify(envelopes)).not.toContain("private.example");
    expect(error.stack).toBe(stack);
  });

  it("does not replay old captures after withdrawal and regrant", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const oldClient = getClient();
    let release: (() => void) | undefined;
    oldClient?.addEventProcessor(
      (event) =>
        new Promise((resolve) => {
          release = () => resolve(event);
        }),
    );
    captureException(new Error("captured before withdrawal"));
    applyWebErrorReporting(null);
    applyWebErrorReporting(TARGET, transport);
    release?.();
    await oldClient?.flush(1_000);
    expect(sentEvents(envelopes)).toHaveLength(0);
    captureException(new Error("current grant"));
    await getClient()?.flush(1_000);
    expect(sentEvents(envelopes)).toHaveLength(1);
  });

  it("scrubs post-capture enrichment and keeps web and runtime identities separate", async () => {
    const { envelopes, transport } = recordingTransport();

    const target = {
      ...TARGET,
      release: `web-${"a".repeat(64)}`,
      runtimeRelease: "1.0.67",
    };

    applyWebErrorReporting(target, transport);
    const client = getClient();
    client?.on("beforeSendEvent", (event) => {
      event.release = "private-mutated-release";
      event.fingerprint = ["private-customer"];
      event.message = "private-prompt";
      event.tags = { private: "private-customer" };
    });
    captureException(new TypeError("private-error"));
    await client?.flush(1_000);
    expect(JSON.stringify(envelopes)).not.toContain("private-");
    expect(sentEvents(envelopes)[0]).toMatchObject({
      release: target.release,
      contexts: { artifact: { runtimeRelease: "1.0.67" } },
      exception: { values: [{ type: "TypeError", value: "TypeError" }] },
    });
  });

  it("sends scrubbed errors while enabled and stops immediately when disabled", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    expect(isWebErrorReportingActive()).toBe(true);
    const client = getClient();
    expect(client).toBeDefined();

    captureException(new Error("failed at /Users/developer/x?draft=1"));
    await client?.flush(1_000);

    const [event] = sentEvents(envelopes);
    expect(event).toMatchObject({
      release: TARGET.release,
      environment: "production",
      tags: { service: "web" },
    });
    expect(event).not.toHaveProperty("user");
    expect(event).not.toHaveProperty("request");
    expect(event).not.toHaveProperty("breadcrumbs");
    expect(JSON.stringify(event)).not.toContain("alex");

    applyWebErrorReporting(null);
    expect(isWebErrorReportingActive()).toBe(false);
    expect(getClient()).toBeUndefined();
    captureException(new Error("after opt-out"));
    await client?.flush(1_000);
    expect(sentEvents(envelopes)).toHaveLength(1);
  });

  it("emits one content-free warning for a slow Shelf move and ignores fast moves", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const client = getClient();
    client?.addEventProcessor((event) => ({
      ...event,
      contexts: {
        ...event.contexts,
        shelfMove: { ...event.contexts?.shelfMove, threadId: FAKE_TOKEN },
      },
    }));
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
      frames.push(callback),
    );

    const showFrame = () => {
      frames.shift()?.(performance.now());
      frames.shift()?.(performance.now());
    };

    const fast = startShelfMoveTiming();
    fast?.optimisticStarted();
    fast?.requestStarted();
    fast?.requestSettled();
    fast?.finish("saved");
    showFrame();

    const responseMetric = {
      name: "omnyo_shelve",
      description: "da16f59d-3243-439f-b838-624b285247e5",
    };

    class ResourceTiming {
      constructor(
        readonly serverTiming: (typeof responseMetric)[],
        readonly responseStart: number,
        readonly responseEnd: number,
      ) {}
    }

    const entries = [
      new ResourceTiming(
        [{ ...responseMetric, description: "other" }],
        200,
        500,
      ),
      new ResourceTiming([responseMetric], 2_420, 2_820),
    ];

    const disconnect = vi.fn();
    vi.stubGlobal("PerformanceResourceTiming", ResourceTiming);
    vi.stubGlobal(
      "PerformanceObserver",
      class {
        static supportedEntryTypes = ["resource"];
        observe() {}
        takeRecords() {
          return entries;
        }
        disconnect = disconnect;
      },
    );

    const slow = startShelfMoveTiming();
    clock.mockReturnValue(100);
    slow?.optimisticStarted();
    clock.mockReturnValue(120);
    slow?.requestStarted();
    clock.mockReturnValue(233);
    showFrame();
    slow?.responseTiming(
      `omnyo_shelve;dur=2150;desc="${responseMetric.description}"`,
    );
    clock.mockReturnValue(2_937);
    slow?.requestSettled();
    clock.mockReturnValue(2_938);
    slow?.finish("saved");

    expect(startShelfMoveTiming()).toBeUndefined();
    await client?.flush(1_000);

    const events = sentEvents(envelopes);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      message: "Slow Shelf move",
      level: "warning",
      fingerprint: ["slow-shelf-move"],
      release: TARGET.release,
      contexts: {
        shelfMove: {
          outcome: "saved",
          beforeOptimisticMs: 100,
          optimisticCommitMs: 20,
          foregroundFrameMs: 233,
          requestMs: 2_817,
          coordinatorMs: 2_150,
          responseStartMs: 2_300,
          responseEndMs: 2_700,
          totalMs: 2_938,
        },
      },
    });
    expect(JSON.stringify(events)).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify(events)).not.toContain(responseMetric.description);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(readLastDeliveredWebErrorEventId()).toBeNull();
  });

  it("drops a slow Shelf move observed across diagnostic withdrawal", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const client = getClient();
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const timing = startShelfMoveTiming();

    expect(timing).toBeDefined();
    applyWebErrorReporting(null);
    applyWebErrorReporting(TARGET, transport);
    clock.mockReturnValue(6_000);
    timing?.finish("failed");

    await client?.flush(1_000);
    await getClient()?.flush(1_000);
    expect(envelopes).toHaveLength(0);
  });

  it("remembers the last delivered error until reporting stops", async () => {
    const { envelopes, transport } = recordingTransport();
    expect(readLastDeliveredWebErrorEventId()).toBeNull();

    applyWebErrorReporting(TARGET, transport);
    captureException(new Error("first"));
    captureException(new Error("second"));
    await getClient()?.flush(1_000);

    const lastEventId = sentEvents(envelopes).at(-1)?.event_id;
    expect(lastEventId).toMatch(/^[0-9a-f]{32}$/);
    expect(readLastDeliveredWebErrorEventId()).toBe(lastEventId);

    applyWebErrorReporting(null);
    expect(readLastDeliveredWebErrorEventId()).toBeNull();
  });

  it("does not remember an error the server rejected", async () => {
    applyWebErrorReporting(TARGET, () => ({
      send: async () => ({ statusCode: 429 }),
      flush: async () => true,
    }));
    captureException(new Error("rate limited"));
    await getClient()?.flush(1_000);

    expect(readLastDeliveredWebErrorEventId()).toBeNull();
  });

  it("captures React root errors only while reporting is active", async () => {
    const logged: unknown[] = [];
    const handler = createRootErrorHandler((error) => logged.push(error));
    const inactiveError = new Error("inactive");
    handler(inactiveError, { componentStack: "\n    in App" });
    expect(inactiveError.cause).toBeUndefined();

    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    handler(new Error("render failed"), { componentStack: "\n    in App" });
    await getClient()?.flush(1_000);

    expect(logged).toHaveLength(2);
    expect(sentEvents(envelopes)).toHaveLength(1);
  });

  it.each([
    {
      hasPluginFrame: true,
      slotId: "privateWorkspaceLabel_4831",
    },
    {
      hasPluginFrame: false,
      slotId: "overlay-v1",
    },
    { hasPluginFrame: true, slotId: "a".repeat(97) },
  ])(
    "reports the caught overlay bundle without its slot ID (plugin frame: $hasPluginFrame)",
    async ({ hasPluginFrame, slotId }) => {
      const { envelopes, transport } = recordingTransport();
      const hash = "0123456789abcdef";
      const assetPath = `/api/v1/plugin-app-assets/${hash}/app.js`;

      function BrokenOverlay(): never {
        const error = new TypeError("private exception text");
        const url = `${window.location.origin}${assetPath}?retry=private-query`;
        error.stack = [
          "TypeError: private exception text",
          ...(hasPluginFrame ? [`    at privateFunction (${url}:19:87)`] : []),
          `    at foreignFrame (https://external.example.invalid${assetPath}:92:79)`,
          `    at staleFrame (${url.replace(hash, "fedcba9876543210")}:72:99)`,
          "    at render (https://app.example.invalid/assets/startup-shell.js:8:12)",
        ].join("\n");
        throw error;
      }

      vi.spyOn(console, "warn").mockImplementation(() => {});
      applyWebErrorReporting(TARGET, transport);
      markPluginFrontendsSettled();

      try {
        setPluginSlotRegistrations(
          "overlay-plugin",
          makePluginRegistrationSet({
            appOverlays: [{ id: slotId, component: BrokenOverlay }],
          }),
          hash,
        );
        render(createElement(PluginAppOverlays), {
          onCaughtError: createRootErrorHandler(() => {}),
        });
        await getClient()?.flush(1_000);
        const events = sentEvents(envelopes);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          contexts: expect.objectContaining({
            pluginOverlay: expect.objectContaining({
              pluginId: "overlay-plugin",
              bundleHash: hash,
            }),
          }),
          exception: {
            values: expect.arrayContaining([
              expect.objectContaining({
                type: "TypeError",
                value: "TypeError",
                stacktrace: {
                  frames: [
                    {
                      filename: "app:///assets/startup-shell.js",
                      lineno: 8,
                      colno: 12,
                      in_app: true,
                    },
                    ...(hasPluginFrame
                      ? [
                          {
                            filename: `app://${assetPath}`,
                            lineno: 19,
                            colno: 87,
                            in_app: true,
                          },
                        ]
                      : []),
                  ],
                },
              }),
            ]),
          },
        });
        const serialized = JSON.stringify(envelopes);
        expect(serialized).not.toMatch(
          /private exception text|privateFunction|private-query|https?:/,
        );

        expect(serialized).not.toContain(slotId);
      } finally {
        cleanup();
        resetAllCrashedPluginSlotsForTest();
        resetPluginSlotStoreForTest();
        resetPluginFrontendBootStateForTest();
      }
    },
  );
});

describe("split failure capture ownership", () => {
  it.each([
    { kind: "timeout", enabled: true, phase: "request" },
    { kind: "timeout", enabled: false, phase: "request" },
    { kind: "network", enabled: true, phase: "request" },
    { kind: "network", enabled: false, phase: "request" },
    { kind: "network", enabled: true, phase: "body" },
    { kind: "http", enabled: true, phase: "request" },
  ])(
    "correlates the final header failure ($kind, $phase, reporting $enabled)",
    async ({ kind, enabled, phase }) => {
      const { envelopes, transport } = recordingTransport();

      if (enabled) applyWebErrorReporting(TARGET, transport);
      vi.useFakeTimers();
      const id = `capture-${kind}-${phase}-${enabled}`;
      const manifest = document.createElement("script");
      manifest.id = "omnyo-prefetch-manifest";
      manifest.type = "application/json";
      manifest.textContent = JSON.stringify({
        files: [`/assets/${id}-AbCd1234.js`],
        splits: { [id]: [0] },
      });
      document.head.append(manifest);

      let requests = 0;

      const fetch = vi.fn(async (_url: string, options: RequestInit) => {
        requests += 1;

        if (kind === "timeout")
          return new Promise<Response>((_resolve, reject) => {
            options.signal?.addEventListener(
              "abort",
              () => reject(new Error("aborted")),
              { once: true },
            );
          });

        if (requests === 3) {
          if (kind === "http") return new Response(null, { status: 404 });

          if (phase === "body")
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new TypeError("private body failure"));
                },
              }),
            );
        }

        throw new TypeError("private request failure");
      });

      vi.stubGlobal("fetch", fetch);
      const load = vi.fn(async () => () => null);
      const Split = defineSplit({ id, load, loading: () => null });

      try {
        render(createElement(Split), {
          onCaughtError: createRootErrorHandler(() => {}),
        });
        await act(async () => vi.advanceTimersByTimeAsync(32_000));
        expect(
          screen.getByRole("button", {
            name: kind === "http" ? "Reload Omnyo" : "Try again",
          }),
        ).toBeTruthy();
        expect(load).not.toHaveBeenCalled();

        const attemptIds = fetch.mock.calls.map(([, options]) =>
          new Headers(options.headers).get("x-omnyo-asset-attempt"),
        );

        expect(attemptIds).toEqual([
          null,
          null,
          enabled ? expect.stringMatching(/^[a-f0-9-]{36}$/) : null,
        ]);
        vi.useRealTimers();
        await getClient()?.flush(1_000);
        const events = sentEvents(envelopes);
        expect(events).toHaveLength(enabled ? 1 : 0);

        if (enabled) {
          expect(events[0]).toMatchObject({
            contexts: {
              diagnostic: {
                kind,
                downloadPhase: phase,
                attempt: 3,
                ...(kind === "http" ? { status: 404 } : {}),
              },
            },
          });

          if (phase === "request" && kind !== "http")
            expect(events[0]).toHaveProperty(
              "contexts.diagnostic.assetAttemptId",
              attemptIds[2],
            );
          else
            expect(events[0]).not.toHaveProperty(
              "contexts.diagnostic.assetAttemptId",
            );
          expect(JSON.stringify(envelopes)).not.toContain("private ");
        }
      } finally {
        manifest.remove();
      }
    },
  );

  it.each([
    [
      new TypeError(
        "Failed to fetch dynamically imported module: private-value",
      ),
      "fetch",
    ],
    [new Error("Unable to preload CSS for private-value"), "css-preload"],
    [new SyntaxError("private-value"), "syntax"],
    [new TypeError("private-value"), "exception"],
  ] as const)(
    "classifies an owned import without sending its message",
    async (error, importFailure) => {
      const { envelopes, transport } = recordingTransport();
      applyWebErrorReporting(TARGET, transport);
      recordSplitImportFailure(error, undefined, 1, "unlisted");
      captureException(error);
      await getClient()?.flush(1_000);
      expect(sentEvents(envelopes)[0]).toMatchObject({
        contexts: {
          diagnostic: { importFailure, preflight: "unlisted", online: true },
        },
      });
      expect(JSON.stringify(envelopes)).not.toContain("private-value");
    },
  );

  it("does not capture a failed speculative preload that recovers when opened", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const load = vi.fn<() => Promise<() => ReturnType<typeof createElement>>>();
    load.mockRejectedValueOnce(
      new TypeError("Importing a module script failed."),
    );
    load.mockResolvedValueOnce(() =>
      createElement("p", null, "Recovered feature"),
    );

    const Split = defineSplit({
      id: "capture-recovered",
      load,
      loading: () => null,
    });

    await Split.preload();
    render(createElement(Split), {
      onCaughtError: createRootErrorHandler(() => {}),
    });
    expect(await screen.findByText("Recovered feature")).toBeTruthy();
    await getClient()?.flush(1_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(sentEvents(envelopes)).toHaveLength(0);
  });

  it("captures one terminal feature failure after React shows its recovery action", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);

    const load = vi.fn(async () => {
      throw new TypeError("Importing a module script failed. private-value");
    });

    const Split = defineSplit({
      id: "capture-terminal",
      load,
      loading: () => null,
    });

    render(createElement(Split), {
      onCaughtError: createRootErrorHandler(() => {}),
    });
    expect(
      await screen.findByRole("button", { name: "Reload Omnyo" }),
    ).toBeTruthy();
    await act(async () => {
      await getClient()?.flush(1_000);
    });
    expect(load).toHaveBeenCalledOnce();
    expect(sentEvents(envelopes)).toHaveLength(1);
    expect(sentEvents(envelopes)[0]).toMatchObject({
      contexts: {
        diagnostic: {
          importFailure: "fetch",
          preflight: "unlisted",
          outcome: "terminal",
        },
      },
    });
    expect(JSON.stringify(envelopes)).not.toContain("private-value");
  });
});

describe("web runtime error classification", () => {
  it("classifies OmnyoHttpError, DOMException, and common JS errors without leaking raw text", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const client = getClient();

    captureException(
      new OmnyoHttpError({
        status: 500,
        code: "db_busy",
        message: "private-db-secret",
        body: { code: "db_busy", message: "private-db-secret" },
      }),
    );
    captureException(
      new DOMException("private-quota-path", "QuotaExceededError"),
    );
    captureException(
      new TypeError(
        "Cannot read properties of undefined (reading 'privateProp')",
      ),
    );

    await client?.flush(1_000);
    const events = sentEvents(envelopes);
    expect(events).toHaveLength(3);
    expect(JSON.stringify(events)).not.toContain("private-");

    expect(events[0]).toMatchObject({
      tags: { service: "web", failure_code: "db_busy" },
      contexts: {
        diagnostic: {
          operation: "web-runtime",
          stage: "receive",
          failureClass: "upstream-unavailable",
          status: 500,
          failureCode: "db_busy",
        },
      },
      exception: {
        values: [
          {
            value: "Web runtime error: upstream-unavailable [db_busy]",
          },
        ],
      },
    });

    expect(events[1]).toMatchObject({
      tags: { service: "web", failure_code: "dom_quota_exceeded" },
      contexts: {
        diagnostic: {
          operation: "web-runtime",
          failureClass: "internal",
          failureCode: "dom_quota_exceeded",
        },
      },
    });

    expect(events[2]).toMatchObject({
      tags: { service: "web", failure_code: "web_null_dereference" },
      contexts: {
        diagnostic: {
          operation: "web-runtime",
          failureClass: "internal",
          failureCode: "web_null_dereference",
        },
      },
    });
  });

  it("leaves unclassified TypeError messages untouched and tag-free", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const client = getClient();

    captureException(new TypeError("private-unclassified-error"));
    await client?.flush(1_000);

    const [event] = sentEvents(envelopes);
    expect(JSON.stringify(event)).not.toContain("private-");
    expect(event?.tags).toEqual({ service: "web" });
    expect(event).toMatchObject({
      exception: {
        values: [{ type: "TypeError", value: "TypeError" }],
      },
    });
  });

  it("extracts bounded reactErrorCode and maps standard DOMException and JS error subclasses", async () => {
    const { envelopes, transport } = recordingTransport();
    applyWebErrorReporting(TARGET, transport);
    const client = getClient();

    captureException(
      new Error(
        "Minified React error #310; visit https://react.dev/errors/310?args[]=private-hook-state",
      ),
    );
    captureException(new Error("Minified React error #private-non-numeric"));
    captureException(new RangeError("private-range-detail"));
    captureException(new ReferenceError("private-ref-detail"));
    captureException(new URIError("private-uri-detail"));
    captureException(new DOMException("private-abort-detail", "AbortError"));
    captureException(
      new DOMException("private-permission-detail", "NotAllowedError"),
    );
    captureException(
      new DOMException("private-state-detail", "InvalidStateError"),
    );
    captureException(
      new DOMException("private-security-detail", "SecurityError"),
    );

    await client?.flush(1_000);
    const events = sentEvents(envelopes);
    expect(events).toHaveLength(9);
    expect(JSON.stringify(events)).not.toContain("private-");
    expect(JSON.stringify(events)).not.toContain("react.dev");

    expect(events[0]).toMatchObject({
      tags: { service: "web", failure_code: "web_react_invariant" },
      fingerprint: [
        "{{ default }}",
        "web-runtime",
        "internal",
        "web_react_invariant",
        "react-310",
      ],
      contexts: {
        diagnostic: {
          operation: "web-runtime",
          stage: "execute",
          failureClass: "internal",
          outcome: "terminal",
          failureCode: "web_react_invariant",
          reactErrorCode: 310,
        },
      },
      exception: {
        values: [
          {
            value: "Web runtime error: internal [web_react_invariant #310]",
          },
        ],
      },
    });

    expect(events[1]).toMatchObject({
      tags: { service: "web", failure_code: "web_react_invariant" },
      contexts: {
        diagnostic: {
          operation: "web-runtime",
          failureCode: "web_react_invariant",
        },
      },
    });
    expect(
      (events[1]?.contexts as Record<string, unknown> | undefined)?.diagnostic,
    ).not.toHaveProperty("reactErrorCode");

    const expectedCodes = [
      "web_range_error",
      "web_reference_error",
      "web_uri_error",
      "dom_abort_error",
      "dom_not_allowed",
      "dom_invalid_state",
      "dom_security_error",
    ];

    for (let index = 0; index < expectedCodes.length; index += 1) {
      const code = expectedCodes[index]!;
      expect(events[index + 2]).toMatchObject({
        tags: { service: "web", failure_code: code },
        contexts: {
          diagnostic: {
            operation: "web-runtime",
            failureCode: code,
          },
        },
      });
    }
  });
});
