// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { searchPluginCatalog } from "./hooks/queries/plugin-catalog-queries";
import { createBootReads, PAGE_BOOT_ACCEPT_MS } from "./lib/boot-reads";
import { takeInlinePageBoot } from "./lib/app-boot";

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
  vi.restoreAllMocks();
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

    const inline = Reflect.get(window, "__omnyoBootV1");
    const page = takeInlinePageBoot(inline);
    expect(page?.settled).toBe(false);
    expect(takeInlinePageBoot(inline)).toBeNull();
    expect(await page?.outcome).toMatchObject({
      kind: "ok",
      response: bootResponse(),
    });
    expect(inline.settled).toBe(true);
    expect(inline).not.toHaveProperty("promise");
    expect(inline).not.toHaveProperty("result");
  });

  it.each([true, false])(
    "checks local auth only for a non-gate challenge without consuming boot (gate %s)",
    async (gate) => {
      vi.stubGlobal("fetch", async () =>
        Response.json(
          { code: "local_auth_required" },
          { status: 401, headers: gate ? { "x-omnyo-gate-reauth": "1" } : {} },
        ),
      );
      new Function(bootScript())();
      const inline = Reflect.get(window, "__omnyoBootV1");
      expect(await inline.checkLocal).toBe(!gate);
      expect(await takeInlinePageBoot(inline)?.outcome).toEqual({
        kind: "signed-out",
      });
      expect(takeInlinePageBoot(inline)).toBeNull();
    },
  );

  it("preserves a signed-out answer until a delayed app claims it once", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
    new Function(bootScript())();

    const inline = Reflect.get(window, "__omnyoBootV1");
    await inline.promise;
    vi.spyOn(Date, "now").mockReturnValue(
      inline.startedAt + PAGE_BOOT_ACCEPT_MS + 1,
    );
    const page = takeInlinePageBoot(inline);
    expect(page?.settled).toBe(true);
    expect(await page?.outcome).toEqual({ kind: "signed-out" });
    expect(takeInlinePageBoot(inline)).toBeNull();
    expect(inline).not.toHaveProperty("result");
  });

  it("keeps the identity and sequence of a late handoff without serving expired data", async () => {
    const response = { ...bootResponse(), realtimeSeq: 0 };
    vi.stubGlobal("fetch", async () => Response.json(response));
    new Function(bootScript())();

    const inline = Reflect.get(window, "__omnyoBootV1");
    await inline.promise;
    vi.spyOn(Date, "now").mockReturnValue(
      inline.startedAt + PAGE_BOOT_ACCEPT_MS + 1,
    );
    const page = takeInlinePageBoot(inline);

    const reads = createBootReads({
      origin: location.origin,
      page,
      requestBoot: vi.fn(),
    });

    expect(await page?.outcome).toMatchObject({ kind: "ok", response });
    expect(await reads.getInitialRealtimeSeq()).toBe(0);
    expect(reads.serve("/api/v1/system/version", {}, vi.fn())).toBeNull();
    expect(takeInlinePageBoot(inline)).toBeNull();
    expect(inline).not.toHaveProperty("result");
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

  it.each(["/plugins", "/Plugins/"])(
    "starts the identity read independently of boot at %s",
    async (path) => {
      history.replaceState(null, "", path);

      const fetchSpy = vi.fn(async (_url: string) =>
        Response.json(bootResponse()),
      );

      vi.stubGlobal("fetch", fetchSpy);
      new Function(bootScript())();

      expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
        "/api/v1/team/me",
        expect.stringContaining(
          "/api/v1/boot?parts=systemConfig,uiPreferences",
        ),
      ]);
      expect(fetchSpy.mock.calls[1]?.[0]).not.toContain("sidebarBootstrap");
      const page = takeInlinePageBoot(Reflect.get(window, "__omnyoBootV1"));
      expect(page?.requestedParts?.has("sidebarBootstrap")).toBe(false);
      const url = new URL("/api/v1/team/me", location.origin);
      expect((await window.__omnyoTakeRouteRead?.(url))?.ok).toBe(true);
      expect(window.__omnyoTakeRouteRead?.(url)).toBeNull();
    },
  );

  it("lets the sidebar load on demand even while the Plugins boot response is pending", () => {
    history.replaceState(null, "", "/plugins");
    vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
    new Function(bootScript())();
    const page = takeInlinePageBoot(Reflect.get(window, "__omnyoBootV1"));

    const reads = createBootReads({
      origin: location.origin,
      page,
      requestBoot: vi.fn(),
    });

    const network = vi.fn();
    expect(
      reads.serve("/api/v1/sidebar-bootstrap", undefined, network),
    ).toBeNull();
    expect(
      reads.serve("/api/v1/system/config", undefined, network),
    ).toBeInstanceOf(Promise);
  });

  it.each([
    [200, "1", true],
    [200, "0", false],
    [200, "unknown", false],
    [403, "1", false],
  ] as const)(
    "uses the catalog preload hint without cloning identity (%i, %s)",
    async (status, hint, expected) => {
      history.replaceState(null, "", "/plugins");

      const team = Response.json(
        { role: "owner" },
        {
          status,
          headers: { "x-omnyo-preload-catalog": hint },
        },
      );

      const clone = vi.spyOn(team, "clone");

      const fetchSpy = vi.fn(async (url: string) =>
        url === "/api/v1/team/me" ? team : Response.json(bootResponse()),
      );

      vi.stubGlobal("fetch", fetchSpy);
      new Function(bootScript())();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(clone).not.toHaveBeenCalled();
      const search = "/api/v1/plugin-catalog/search?q=";
      expect(
        fetchSpy.mock.calls.filter(([url]) => url === search),
      ).toHaveLength(expected ? 1 : 0);
      const url = new URL("/api/v1/team/me", location.origin);
      const claimed = await window.__omnyoTakeRouteRead?.(url);

      if (!expected) expect(claimed).toBe(team);
      expect(claimed?.bodyUsed).toBe(false);
      expect(claimed?.status).toBe(status);
      expect(claimed?.headers.get("x-omnyo-preload-catalog")).toBe(hint);
      expect(await claimed?.json()).toEqual({ role: "owner" });
      expect(window.__omnyoTakeRouteRead?.(url)).toBeNull();
    },
  );

  it.each(["body", "error"] as const)(
    "reads unclaimed owner identity while the catalog starts and preserves the %s",
    async (outcome) => {
      history.replaceState(null, "", "/plugins");
      let settle!: ReadableStreamDefaultController<Uint8Array>;

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          settle = controller;
        },
      });

      const team = new Response(body, {
        headers: {
          "x-omnyo-preload-catalog": "1",
          "content-type": "application/json",
        },
      });

      const fetchSpy = vi.fn(async (url: string) =>
        url === "/api/v1/team/me" ? team : Response.json(bootResponse()),
      );

      vi.stubGlobal("fetch", fetchSpy);
      new Function(bootScript())();
      await vi.waitFor(() =>
        expect(fetchSpy.mock.calls.map(([url]) => url)).toContain(
          "/api/v1/plugin-catalog/search?q=",
        ),
      );
      expect(team.bodyUsed).toBe(true);
      const url = new URL("/api/v1/team/me", location.origin);
      const pending = window.__omnyoTakeRouteRead?.(url);
      expect(window.__omnyoTakeRouteRead?.(url)).toBeNull();

      if (outcome === "error") {
        settle.error(new Error("broken identity stream"));
        await expect(pending).rejects.toThrow("broken identity stream");
      } else {
        const raw = ' { "role": "owner", "displayName": "Zoë" } ';
        settle.enqueue(new TextEncoder().encode(raw));
        settle.close();
        const response = await pending;
        expect(response?.headers.get("content-type")).toBe("application/json");
        expect(await response?.text()).toBe(raw);
      }
    },
  );

  it("does not consume an identity body already claimed by React", async () => {
    history.replaceState(null, "", "/plugins");

    const team = Response.json(
      { role: "owner" },
      {
        headers: { "x-omnyo-preload-catalog": "1" },
      },
    );

    const fetchSpy = vi.fn(async (url: string) =>
      url === "/api/v1/team/me" ? team : Response.json(bootResponse()),
    );

    vi.stubGlobal("fetch", fetchSpy);
    new Function(bootScript())();
    const url = new URL("/api/v1/team/me", location.origin);
    expect(await window.__omnyoTakeRouteRead?.(url)).toBe(team);
    expect(team.bodyUsed).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("hands an owner catalog read to the real SDK once and keeps team data readable", async () => {
    history.replaceState(null, "", "/plugins");
    const catalogUrl = "/api/v1/plugin-catalog/search?q=";

    const fetchSpy = vi.fn(async (url: string) => {
      if (url === "/api/v1/team/me") return Response.json({ role: "owner" });

      if (url.startsWith("/api/v1/plugin-catalog/search")) {
        return Response.json({ results: [], categories: [], collections: [] });
      }

      return Response.json(bootResponse());
    });

    vi.stubGlobal("fetch", fetchSpy);
    new Function(bootScript())();

    const reads = () =>
      fetchSpy.mock.calls.filter(([url]) => url === catalogUrl);

    await vi.waitFor(() => expect(reads()).toHaveLength(1));

    const team = new URL("/api/v1/team/me", location.origin);
    expect(await (await window.__omnyoTakeRouteRead?.(team))?.json()).toEqual({
      role: "owner",
    });
    await searchPluginCatalog(fetch, "other");
    await expect(searchPluginCatalog(fetch, "")).resolves.toMatchObject({
      entries: [],
    });
    expect(reads()).toHaveLength(1);
    await searchPluginCatalog(fetch, "");
    expect(reads()).toHaveLength(2);
  });

  it.each([
    "claimed",
    "left",
    "hidden",
    "member",
    "failure",
    "malformed",
    "expired",
  ])("skips early catalog reads when identity is %s", async (scenario) => {
    history.replaceState(null, "", "/plugins");

    const fetchSpy = vi.fn(async (url: string) => {
      if (url !== "/api/v1/team/me") return Response.json(bootResponse());

      if (scenario === "malformed") return new Response("invalid");

      return Response.json(
        { role: scenario === "member" ? "member" : "owner" },
        {
          status: scenario === "failure" ? 403 : 200,
        },
      );
    });

    vi.stubGlobal("fetch", fetchSpy);
    new Function(bootScript())();

    if (scenario === "expired")
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 20001);

    if (scenario === "left") history.replaceState(null, "", "/");

    if (scenario === "hidden") window.dispatchEvent(new Event("pagehide"));
    const team = new URL("/api/v1/team/me", location.origin);

    if (scenario === "claimed")
      expect(window.__omnyoTakeRouteRead?.(team)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchSpy.mock.calls.map(([url]) => url)).not.toContain(
      "/api/v1/plugin-catalog/search?q=",
    );
  });

  it("does not start catalog reads for details", () => {
    history.replaceState(null, "", "/plugins/github");
    const fetchSpy = vi.fn(async () => Response.json(bootResponse()));
    vi.stubGlobal("fetch", fetchSpy);
    new Function(bootScript())();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(window.__omnyoTakeRouteRead).toBeUndefined();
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

    const page = takeInlinePageBoot(Reflect.get(window, "__omnyoBootV1"));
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
