// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readInlinePageBoot } from "./lib/app-boot";

const indexHtml = readFileSync(
  resolve(import.meta.dirname, "../index.html"),
  "utf8",
);

function bootScript(): string {
  const match = /<head>\s*<script>([\s\S]*?)<\/script>/u.exec(indexHtml);

  if (match?.[1] === undefined)
    throw new Error("index.html does not start with an inline script");

  return match[1];
}

function bootResponse() {
  return {
    version: 1,
    serverIdentity: "a".repeat(64),
    parts: { systemVersion: { status: 200, body: { currentVersion: "1" } } },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  Reflect.deleteProperty(window, "__omnyoTakeRouteRead");
  Reflect.deleteProperty(window, "__omnyoBootV1");
  Reflect.deleteProperty(window, "omnyo");
});

describe("index.html startup read", () => {
  it("declares asset CDN compatibility so relay can safely offload /assets/*", () => {
    expect(indexHtml).toContain(
      '<meta name="omnyo-asset-cdn-compat" content="1" />',
    );
  });

  it("starts the combined startup read before the app script and records its answer", async () => {
    const fetchSpy = vi.fn(async () => Response.json(bootResponse()));
    vi.stubGlobal("fetch", fetchSpy);

    new Function(bootScript())();

    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/v1/boot?parts=systemConfig,uiPreferences,serverMove,appUpdate,pluginInstallJobs,pluginUpdateJobs,hosts,sidebarBootstrap,plugins,systemVersion,systemProviders,pluginSafeMode,threadAttention",
      {
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "x-omnyo-app-surface": "web",
          "x-omnyo-boot-compact": "1",
        },
      },
    );

    const page = readInlinePageBoot(Reflect.get(window, "__omnyoBootV1"));
    expect(page?.settled).toBe(false);
    expect(await page?.outcome).toMatchObject({
      kind: "ok",
      response: bootResponse(),
    });
    expect(Reflect.get(Reflect.get(window, "__omnyoBootV1"), "settled")).toBe(
      true,
    );
  });

  it("starts the selected timeline and sidebar independently and hands each read to the route only once", async () => {
    history.replaceState(
      null,
      "",
      "/projects/proj_fixture/threads/thr_fixture",
    );
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const fetchSpy = vi.fn(async () => Response.json({ rows: [] }));
    vi.stubGlobal("fetch", fetchSpy);
    new Function(bootScript())();

    const timeline = new URL(
      "/api/v1/threads/thr_fixture/timeline?segmentLimit=8&runtimeIdentity=server-v1&deltaFormat=assistant-text-append-v1&deferContent=false",
      location.origin,
    );

    expect((await window.__omnyoTakeRouteRead?.(timeline))?.ok).toBe(true);
    expect(window.__omnyoTakeRouteRead?.(timeline)).toBeNull();
    expect(fetchSpy.mock.calls).toHaveLength(7);
    expect(
      await window.__omnyoTakeRouteRead?.(
        new URL("/api/v1/team/me", location.origin),
      ),
    ).toBeInstanceOf(Response);
    expect(
      await window.__omnyoTakeRouteRead?.(
        new URL("/api/v1/sidebar-bootstrap", location.origin),
      ),
    ).toBeInstanceOf(Response);
    history.replaceState(null, "", "/threads/thr_other");
    expect(
      window.__omnyoTakeRouteRead?.(
        new URL("/api/v1/server/runtime", location.origin),
      ),
    ).toBeNull();
  });

  it("names the phone app surface inside the native shell", () => {
    const fetchSpy = vi.fn(async (_input: string, _init: RequestInit) =>
      Response.json(bootResponse()),
    );

    vi.stubGlobal("fetch", fetchSpy);
    Reflect.set(window, "omnyo", { native: {} });

    new Function(bootScript())();

    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      headers: {
        "x-omnyo-app-surface": "mobile",
        "x-omnyo-boot-compact": "1",
      },
    });
  });

  it("records a failed startup read as failed so each item loads separately", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
    );

    new Function(bootScript())();

    const page = readInlinePageBoot(Reflect.get(window, "__omnyoBootV1"));
    expect(await page?.outcome).toEqual({ kind: "failed" });
  });
});

it("shares one canonical response with unchanged headers inside the route lifetime", async () => {
  history.replaceState(null, "", "/threads/thr_fixture");

  const request = vi.fn(
    async (_input: string) =>
      new Response("private-body", { headers: { "x-fixture": "same" } }),
  );

  vi.stubGlobal("fetch", request);
  new Function(bootScript())();
  const url = new URL("/api/v1/server/runtime", location.origin);
  const canonical = await window.__omnyoTakeRouteRead?.(url);
  expect(await canonical?.text()).toBe("private-body");
  expect(canonical?.headers.get("x-fixture")).toBe("same");
  expect(
    request.mock.calls.filter((args) => args[0] === "/api/v1/server/runtime"),
  ).toHaveLength(1);
  expect(window.__omnyoTakeRouteRead?.(url)).toBeNull();
  const start = Reflect.get(Reflect.get(window, "__omnyoBootV1"), "startedAt");
  vi.spyOn(Date, "now").mockReturnValue(start + 20001);
  expect(
    window.__omnyoTakeRouteRead?.(new URL("/api/v1/team/me", location.origin)),
  ).toBeNull();
  vi.restoreAllMocks();
});
