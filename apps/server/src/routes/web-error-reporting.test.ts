import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerChangedMessage } from "../ws/hub.js";
import type { AppDeps } from "../types.js";

let crashReportsEnabled = true;

vi.mock("../services/system/diagnostics-policy.js", () => ({
  effectiveCrashReportsEnabled: () => crashReportsEnabled,
}));

import { registerWebErrorReportingRoutes } from "./web-error-reporting.js";

function makeEnvelope(eventId = "a".repeat(32)): string {
  return [
    JSON.stringify({ event_id: eventId }),
    JSON.stringify({ type: "event" }),
    JSON.stringify({
      event_id: eventId,
      level: "error",
      message: "boom",
      tags: { service: "web" },
    }),
  ].join("\n");
}

function createHarness() {
  const listeners = new Set<(message: ServerChangedMessage) => void>();
  const app = new Hono();

  const deps = {
    config: {
      errorReportingDsn: "https://publicKey@127.0.0.1/42",
      appVersion: "1.0.0",
      isDevelopment: false,
    },
    db: {},
    hub: {
      onChangedMessage(listener: (message: ServerChangedMessage) => void) {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
    },
  } as unknown as AppDeps;

  registerWebErrorReportingRoutes(app, deps);

  return {
    app,
    emitConfigChanged() {
      for (const listener of listeners) {
        listener({
          type: "changed",
          entity: "system",
          changes: ["config-changed"],
        });
      }
    },
  };
}

function postEnvelope(app: Hono, envelope = makeEnvelope()) {
  return app.request("/system/web-errors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ envelope }),
  });
}

beforeEach(() => {
  crashReportsEnabled = true;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("registerWebErrorReportingRoutes", () => {
  it("returns 204 immediately while forwarding asynchronously in the background", async () => {
    let resolveFetch!: (response: Response) => void;

    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const { app } = createHarness();

    const response = await postEnvelope(app);
    expect(response.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(new Response(null, { status: 200 }));
  });

  it("preserves 400, 403, and 503 validation and policy responses", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { app } = createHarness();

    expect((await postEnvelope(app, "bad-envelope")).status).toBe(400);

    crashReportsEnabled = false;
    expect((await postEnvelope(app)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();

    crashReportsEnabled = true;
    const noDsnApp = new Hono();
    registerWebErrorReportingRoutes(noDsnApp, {
      config: { errorReportingDsn: "", appVersion: "1.0.0" },
      db: {},
      hub: { onChangedMessage: () => () => {} },
    } as unknown as AppDeps);
    expect((await postEnvelope(noDsnApp)).status).toBe(503);
  });

  it("backs off for 60s after 3 consecutive upstream 5xx or network failures", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const { app } = createHarness();

    for (let index = 0; index < 3; index += 1) {
      expect((await postEnvelope(app)).status).toBe(204);
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(fetchMock).toHaveBeenCalledTimes(3);

    expect((await postEnvelope(app)).status).toBe(204);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(60_000);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await postEnvelope(app)).status).toBe(204);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("caps queued reports and clears pending work when crash reporting is disabled", async () => {
    let releaseFirst!: () => void;

    const fetchMock = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
          releaseFirst = () => resolve(new Response(null, { status: 200 }));
        }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const { app, emitConfigChanged } = createHarness();

    for (let index = 0; index < 40; index += 1) {
      expect((await postEnvelope(app)).status).toBe(204);
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);

    crashReportsEnabled = false;
    emitConfigChanged();
    releaseFirst();
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
