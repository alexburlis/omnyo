// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { threadPluginBootstrapQueryKey } from "@/hooks/queries/query-keys";
import { definePluginApp } from "./plugin-app-definition";
import {
  createPluginFrontendReconcileState,
  orderPluginFrontendCandidates,
  getThreadBootstrapFrontendPluginIds,
  reconcileDeferredSurface,
  reconcilePluginFrontends,
  type PluginFrontendCandidate,
  type PluginFrontendReconcileDeps,
} from "./plugin-frontend";

function candidate(
  pluginId: string,
  jsBytes: number,
  deferredSurfaces?: PluginFrontendCandidate["bundle"]["deferredSurfaces"],
  startupHints?: PluginFrontendCandidate["bundle"]["startupHints"],
): PluginFrontendCandidate {
  return {
    pluginId,
    bundle: {
      jsUrl: `/api/v1/plugins/${pluginId}/assets/app.js?h=h`,
      cssUrl: `/api/v1/plugins/${pluginId}/assets/app.css?h=h`,
      jsBytes,
      hash: "h",
      sdkMajor: 0,
      sdkVersion: "0.1.0",
      compatible: true,
      ...(deferredSurfaces === undefined ? {} : { deferredSurfaces }),
      ...(startupHints === undefined ? {} : { startupHints }),
    },
  };
}

function pluginModule(): Record<string, unknown> {
  return { default: definePluginApp(() => {}) };
}

function makeDeferredImports() {
  const started: string[] = [];
  const resolvers = new Map<string, () => void>();

  const importModule = vi.fn((url: string): Promise<unknown> => {
    started.push(url);

    return new Promise((resolve) => {
      resolvers.set(url, () => resolve(pluginModule()));
    });
  });

  return {
    importModule,
    started,
    resolveNext: async () => {
      const [url, resolve] = [...resolvers][0]!;
      resolvers.delete(url);
      resolve();

      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    },
  };
}

function makeDeps(
  candidates: PluginFrontendCandidate[],
  overrides: Partial<PluginFrontendReconcileDeps> = {},
): PluginFrontendReconcileDeps {
  return {
    fetchCandidates: async () => candidates,
    importModule: async () => pluginModule(),
    applyCss: vi.fn(),
    retainCss: vi.fn(() => vi.fn()),
    resetCrashedSlots: vi.fn(),
    setRegistrations: vi.fn(),
    removeRegistrations: vi.fn(),
    warn: vi.fn(),
    routePluginId: () => null,
    beginSlotBatch: () => () => {},
    ...overrides,
  };
}

describe("orderPluginFrontendCandidates", () => {
  it("puts the route-owning plugin first, then ascending bundle size", () => {
    const ordered = orderPluginFrontendCandidates(
      [
        candidate("automations", 1_060_000),
        candidate("secrets", 644_000),
        candidate("keep-awake", 309_000),
        candidate("side-chat", 242_000),
      ],
      "secrets",
    );

    expect(ordered.map((c) => c.pluginId)).toEqual([
      "secrets",
      "side-chat",
      "keep-awake",
      "automations",
    ]);
  });

  it("loads thread bootstrap contributors before unrelated smaller bundles", () => {
    const ordered = orderPluginFrontendCandidates(
      [
        candidate("tiny", 1),
        candidate("card-owner", 900),
        candidate("panel", 700),
      ],
      "panel",
      ["card-owner"],
    );

    expect(ordered.map((entry) => entry.pluginId)).toEqual([
      "panel",
      "card-owner",
      "tiny",
    ]);
  });

  it("keeps inventory order for equal sizes and does not mutate the input", () => {
    const input = [candidate("b", 10), candidate("a", 10), candidate("c", 5)];
    const ordered = orderPluginFrontendCandidates(input, null);
    expect(ordered.map((c) => c.pluginId)).toEqual(["c", "b", "a"]);
    expect(input.map((c) => c.pluginId)).toEqual(["b", "a", "c"]);
  });
});

describe("reconcilePluginFrontends load scheduling", () => {
  it("imports at most PLUGIN_FRONTEND_LOAD_CONCURRENCY bundles at once, in priority order", async () => {
    const imports = makeDeferredImports();
    const state = createPluginFrontendReconcileState();

    const deps = makeDeps(
      [
        candidate("big", 900),
        candidate("mid", 500),
        candidate("small", 100),
        candidate("tiny", 10),
        candidate("panel", 700),
      ],
      { importModule: imports.importModule, routePluginId: () => "panel" },
    );

    const done = reconcilePluginFrontends(state, deps);

    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    expect(imports.started).toEqual([
      "/api/v1/plugins/panel/assets/app.js?h=h",
      "/api/v1/plugins/tiny/assets/app.js?h=h",
      "/api/v1/plugins/small/assets/app.js?h=h",
    ]);

    await imports.resolveNext();
    expect(imports.started).toHaveLength(4);
    expect(imports.started[3]).toBe("/api/v1/plugins/mid/assets/app.js?h=h");

    await imports.resolveNext();
    expect(imports.started).toHaveLength(5);
    expect(imports.started[4]).toBe("/api/v1/plugins/big/assets/app.js?h=h");

    await imports.resolveNext();
    await imports.resolveNext();
    await imports.resolveNext();
    await done;
    expect([...state.records.keys()].sort()).toEqual([
      "big",
      "mid",
      "panel",
      "small",
      "tiny",
    ]);
    expect(deps.setRegistrations).toHaveBeenCalledTimes(5);
  });

  it("prioritizes newly available thread bootstrap contributors in the next free lane", async () => {
    const imports = makeDeferredImports();
    let bootstrapPluginIds: readonly string[] = [];

    const deps = makeDeps(
      [
        candidate("first", 1),
        candidate("second", 2),
        candidate("third", 3),
        candidate("other", 4),
        candidate("card-owner", 900),
      ],
      {
        importModule: imports.importModule,
        threadBootstrapPluginIds: () => bootstrapPluginIds,
      },
    );

    const done = reconcilePluginFrontends(
      createPluginFrontendReconcileState(),
      deps,
    );

    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(imports.started).toHaveLength(3);
    bootstrapPluginIds = ["card-owner"];
    await imports.resolveNext();
    expect(imports.started[3]).toBe(
      "/api/v1/plugins/card-owner/assets/app.js?h=h",
    );
    await imports.resolveNext();
    await imports.resolveNext();
    await imports.resolveNext();
    await imports.resolveNext();
    await done;
  });

  it("a rejected import in one lane does not stall the remaining candidates", async () => {
    const state = createPluginFrontendReconcileState();

    const deps = makeDeps(
      [candidate("broken", 1), candidate("fine", 2), candidate("also", 3)],
      {
        importModule: async (url) => {
          if (url.includes("/broken/")) throw new Error("boom");

          return pluginModule();
        },
      },
    );

    await reconcilePluginFrontends(state, deps);
    expect(state.records.get("broken")?.status).toBe("failed");
    expect(state.records.get("fine")?.status).toBe("loaded");
    expect(state.records.get("also")?.status).toBe("loaded");
  });

  it("defers surface-scoped bundles at boot and loads them when their surface activates", async () => {
    const state = createPluginFrontendReconcileState();
    const loadedUrls: string[] = [];

    const deps = makeDeps(
      [
        candidate("eager", 10),
        candidate("settings-only", 20, ["settings"]),
        candidate("route-target", 30, ["settings"]),
      ],
      {
        routePluginId: () => "route-target",
        importModule: async (url) => {
          loadedUrls.push(url);

          return pluginModule();
        },
      },
    );

    await reconcilePluginFrontends(state, deps);
    expect(loadedUrls).toEqual([
      "/api/v1/plugins/route-target/assets/app.js?h=h",
      "/api/v1/plugins/eager/assets/app.js?h=h",
    ]);
    expect(state.records.get("settings-only")).toBeUndefined();

    state.activatedDeferredSurfaces.add("settings");
    await reconcileDeferredSurface("settings", state, deps);
    expect(loadedUrls).toEqual([
      "/api/v1/plugins/route-target/assets/app.js?h=h",
      "/api/v1/plugins/eager/assets/app.js?h=h",
      "/api/v1/plugins/settings-only/assets/app.js?h=h",
    ]);
    expect(state.records.get("settings-only")?.status).toBe("loaded");
  });

  it("prioritizes automatic thread-list winner, prefix blockers, and sidebar-items over bundled chat-topics", () => {
    const ordered = orderPluginFrontendCandidates(
      [
        candidate("tasks", 1_160_000),
        candidate("chat-topics", 284_000, undefined, [
          "sidebar-items",
          "thread-list",
        ]),
        candidate("state-machines", 470_000, undefined, ["sidebar-items"]),
        candidate("ask-user-question", 70_000),
        candidate("b-custom-list", 352_000, undefined, ["thread-list"]),
        candidate("canvas", 360_000, undefined, ["sidebar-items"]),
        candidate("route-owner", 900_000),
      ],
      "route-owner",
      [],
      { threadListProviderPreference: "__automatic__" },
    );

    expect(ordered.map((c) => c.pluginId)).toEqual([
      "route-owner",
      "b-custom-list",
      "ask-user-question",
      "canvas",
      "state-machines",
      "chat-topics",
      "tasks",
    ]);
  });

  it("does not promote bundled chat-topics in lane 2 while hinted primary is in flight, and promotes fallback on primary failure", async () => {
    const started: string[] = [];

    const resolvers = new Map<
      string,
      { resolve: () => void; reject: (err: Error) => void }
    >();

    const importModule = vi.fn((url: string): Promise<unknown> => {
      started.push(url);

      return new Promise((resolve, reject) => {
        resolvers.set(url, {
          resolve: () => resolve(pluginModule()),
          reject,
        });
      });
    });

    const state = createPluginFrontendReconcileState();
    const preloadStylesheet = vi.fn();

    const deps = makeDeps(
      [
        candidate("chat-topics", 10, undefined, ["thread-list"]),
        candidate("b-custom-list", 500, undefined, ["thread-list"]),
        candidate("alpha", 900),
        candidate("state-machines", 800, undefined, ["sidebar-items"]),
        candidate("zebra", 5),
      ],
      {
        importModule,
        preloadStylesheet,
        threadListProviderPreference: () => "__automatic__",
        registeredThreadListSlots: () => [],
      },
    );

    const done = reconcilePluginFrontends(state, deps);

    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    expect(started).toEqual([
      "/api/v1/plugins/b-custom-list/assets/app.js?h=h",
      "/api/v1/plugins/alpha/assets/app.js?h=h",
      "/api/v1/plugins/state-machines/assets/app.js?h=h",
    ]);
    expect(preloadStylesheet).toHaveBeenCalledWith(
      "/api/v1/plugins/b-custom-list/assets/app.css?h=h",
    );
    expect(preloadStylesheet).not.toHaveBeenCalledWith(
      "/api/v1/plugins/chat-topics/assets/app.css?h=h",
    );

    resolvers
      .get("/api/v1/plugins/b-custom-list/assets/app.js?h=h")!
      .reject(new Error("boom"));

    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    expect(started[3]).toBe("/api/v1/plugins/chat-topics/assets/app.js?h=h");

    for (const url of [
      "/api/v1/plugins/alpha/assets/app.js?h=h",
      "/api/v1/plugins/state-machines/assets/app.js?h=h",
      "/api/v1/plugins/chat-topics/assets/app.js?h=h",
      "/api/v1/plugins/zebra/assets/app.js?h=h",
    ]) {
      resolvers.get(url)?.resolve();

      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    }

    await done;
  });

  it("prioritizes an explicit pin without dragging unrelated alphabetically earlier plugins ahead of sidebar-items", () => {
    const ordered = orderPluginFrontendCandidates(
      [
        candidate("alpha", 10),
        candidate("chat-topics", 20, undefined, ["thread-list"]),
        candidate("state-machines", 800, undefined, ["sidebar-items"]),
        candidate("b-custom-list", 500, undefined, ["thread-list"]),
      ],
      null,
      [],
      { threadListProviderPreference: "b-custom-list/inbox" },
    );

    expect(ordered.map((c) => c.pluginId)).toEqual([
      "b-custom-list",
      "state-machines",
      "alpha",
      "chat-topics",
    ]);
  });

  it("keeps deferredSurfaces bundles eligible at boot when hinted for thread-list or explicitly pinned", async () => {
    const state = createPluginFrontendReconcileState();
    const loadedUrls: string[] = [];

    const deps = makeDeps(
      [
        candidate("b-custom-list", 100, ["settings"], ["thread-list"]),
        candidate("pinned-custom", 200, ["settings"]),
        candidate("settings-only", 20, ["settings"]),
      ],
      {
        threadListProviderPreference: () => "pinned-custom/list",
        importModule: async (url) => {
          loadedUrls.push(url);

          return pluginModule();
        },
      },
    );

    await reconcilePluginFrontends(state, deps);

    expect(loadedUrls).toEqual([
      "/api/v1/plugins/pinned-custom/assets/app.js?h=h",
      "/api/v1/plugins/b-custom-list/assets/app.js?h=h",
    ]);
  });

  it("coalesces overlapping reconcileDeferredSurface calls for the same bundle hash", async () => {
    const state = createPluginFrontendReconcileState();
    let resolveDeferred: (() => void) | null = null;

    const importModule = vi.fn((url: string): Promise<unknown> =>
      url.includes("settings-only")
        ? new Promise((resolve) => {
            resolveDeferred = () => resolve(pluginModule());
          })
        : Promise.resolve(pluginModule()),
    );

    const deps = makeDeps(
      [
        candidate("eager", 10),
        candidate("settings-only", 20, ["settings", "browser"]),
      ],
      { importModule },
    );

    await reconcilePluginFrontends(state, deps);
    expect(importModule).toHaveBeenCalledTimes(1);

    const first = reconcileDeferredSurface("settings", state, deps);
    const second = reconcileDeferredSurface("browser", state, deps);

    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(importModule).toHaveBeenCalledTimes(2);

    resolveDeferred!();
    await Promise.all([first, second]);

    expect(importModule).toHaveBeenCalledTimes(2);
    expect(deps.setRegistrations).toHaveBeenCalledTimes(2);
  });
});

describe("thread bootstrap frontend priority", () => {
  it("uses only the exact route thread contribution owners", () => {
    const client = new QueryClient();
    client.setQueryData(threadPluginBootstrapQueryKey("thr_current"), {
      id: "thr_current",
      experimental_pluginData: [
        {
          pluginId: "card-owner",
          method: "card.read",
          outcome: { ok: true, result: null },
        },
      ],
    });
    client.setQueryData(threadPluginBootstrapQueryKey("thr_other"), {
      id: "thr_wrong",
      experimental_pluginData: [{ pluginId: "wrong-owner" }],
    });

    expect(
      getThreadBootstrapFrontendPluginIds(
        client,
        "/projects/proj_one/threads/thr_current",
      ),
    ).toEqual(["card-owner"]);
    expect(
      getThreadBootstrapFrontendPluginIds(
        client,
        "/projects/proj_one/threads/thr_other",
      ),
    ).toEqual([]);
    expect(getThreadBootstrapFrontendPluginIds(client, "/")).toEqual([]);
    client.clear();
  });
});
