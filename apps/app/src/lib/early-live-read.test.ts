// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { installEarlyLiveRead } from "./early-live-read";

const template =
  '<!doctype html><html><body><nav></nav><header><button aria-label="Chats">Chats</button><h1></h1><small></small></header><main></main></body></html>';

const path = "/projects/p/threads/thr_t";

const replies = {
  "/api/v1/threads/thr_t?include=environment,host": {
    id: "thr_t",
    projectId: "p",
    title: "Actual title",
    visibility: "visible",
    deletedAt: null,
    archivedAt: null,
    environment: { path: "/workspace" },
  },
  "/api/v1/threads/thr_t/timeline?deferContent=false&deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1":
    {
      runtimeId: "runtime",
      rows: [
        {
          id: "message",
          kind: "conversation",
          threadId: "thr_t",
          role: "assistant",
          text: "Actual first screen",
          sourceSeqStart: 1,
        },
      ],
    },
  "/api/v1/server/runtime": { runtimeId: "runtime" },
  "/api/v1/sidebar-bootstrap": {
    readPrincipal: { userId: "member", role: "owner", hasExecutionHost: true },
    projects: [
      {
        id: "p",
        name: "Project",
        threads: [
          {
            id: "thr_t",
            projectId: "p",
            title: "Actual title",
            visibility: "visible",
            deletedAt: null,
            archivedAt: null,
            shelvedAt: null,
          },
        ],
      },
    ],
    personalProject: { id: "personal", name: "Personal", threads: [] },
    orderedProjectIds: ["p"],
  },
  "/api/v1/team/me": {
    userId: "member",
    role: "owner",
    hasExecutionHost: true,
  },
  "/api/v1/preferences/ui": {
    preferences: { "sidebar.threadListProvider": { value: "__automatic__" } },
  },
};

function setup(
  overrides: Record<string, unknown | Promise<Response>> = {},
  completed = true,
) {
  history.replaceState(null, "", path);
  Reflect.set(window, "__omnyoBootV1", {
    startedAt: Date.now(),
    promise: Promise.resolve({
      status: 200,
      text: JSON.stringify({
        version: 1,
        serverIdentity: "server",
        parts: {
          systemConfig: {
            status: 200,
            body: {
              generalSettings: {
                onboardingCompletedAt: completed ? "2026-01-01" : null,
              },
            },
          },
        },
      }),
    }),
  });
  Reflect.set(window, "__omnyoPeekRouteRead", (url: URL) => {
    const value =
      overrides[url.pathname + url.search] ??
      replies[(url.pathname + url.search) as keyof typeof replies] ??
      {};

    return value instanceof Promise
      ? value
      : Promise.resolve(Response.json(value));
  });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  installEarlyLiveRead(template);
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "__omnyoPeekRouteRead");
  Reflect.deleteProperty(window, "__omnyoBootV1");
  history.replaceState(null, "", "/");
});

it("paints authenticated first-screen text and navigable titles before any workspace mounts", async () => {
  setup();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-early-live-read]")).not.toBeNull(),
  );

  const iframe = document.querySelector<HTMLIFrameElement>(
    "[data-early-live-read]",
  )!;

  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(template);
  doc.close();
  iframe.dispatchEvent(new Event("load"));
  expect(doc.querySelector("main")?.textContent).toContain(
    "Actual first screen",
  );
  expect(
    doc
      .querySelector('a[data-sidebar-thread-id="thr_t"]')
      ?.getAttribute("href"),
  ).toBe(path);
  expect(document.getElementById("root")).toBeNull();
  expect(doc.querySelector("a")?.getAttribute("target")).toBe("_top");
  expect(iframe.getAttribute("sandbox")).toContain(
    "allow-popups-to-escape-sandbox",
  );
});

async function frame() {
  await vi.waitFor(() =>
    expect(document.querySelector("[data-early-live-read]")).not.toBeNull(),
  );

  const iframe = document.querySelector<HTMLIFrameElement>(
    "[data-early-live-read]",
  )!;

  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(template);
  doc.close();
  iframe.dispatchEvent(new Event("load"));

  return { iframe, doc };
}

it("accepts pending live responses after same-route foreground initialization", async () => {
  setup();
  window.dispatchEvent(new Event("omnyo-app-route"));
  const { doc } = await frame();

  expect(doc.querySelector("article")?.textContent).toBe("Actual first screen");
  expect(doc.querySelector("nav a")?.getAttribute("href")).toBe(path);
});

it.each(["omnyo-app-route", "popstate", "hashchange"])(
  "preserves the same route on %s initialization and releases on navigation",
  async (eventName) => {
    setup();
    const { iframe, doc } = await frame();
    const article = doc.querySelector("article");

    window.dispatchEvent(new Event(eventName));
    expect(iframe.isConnected).toBe(true);
    expect(doc.querySelector("article")).toBe(article);
    expect(article?.textContent).toBe("Actual first screen");

    history.replaceState(null, "", "/projects/p/threads/thr_other");
    window.dispatchEvent(new Event(eventName));
    expect(iframe.isConnected).toBe(false);
    expect(window.__omnyoEarlyLiveImages).toBeUndefined();
  },
);

it.each(["?view=other", "#message"])(
  "releases content when the route gains %s",
  async (suffix) => {
    setup();
    const { iframe } = await frame();

    history.replaceState(null, "", path + suffix);
    window.dispatchEvent(new Event("omnyo-app-route"));
    expect(iframe.isConnected).toBe(false);
  },
);

it("preserves live content across unrelated storage events but still honors explicit revocation", async () => {
  setup();
  const { iframe, doc } = await frame();
  const article = doc.querySelector("article");

  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "omnyo.theme",
      newValue: "dark",
      storageArea: localStorage,
    }),
  );
  expect(iframe.isConnected).toBe(true);
  expect(doc.querySelector("article")).toBe(article);

  window.dispatchEvent(new Event("omnyo-saved-read-revoked"));
  expect(iframe.isConnected).toBe(false);
  expect(window.__omnyoEarlyLiveImages).toBeUndefined();
});

it.each(["omnyo.sidebar.scope", null])(
  "releases content when persisted sidebar scope changes (%s)",
  async (key) => {
    setup();
    const { iframe } = await frame();

    window.dispatchEvent(
      new StorageEvent("storage", { key, storageArea: localStorage }),
    );
    expect(iframe.isConnected).toBe(false);
  },
);

it("does not block authenticated text on sidebar preferences, and preserves message nodes when preferences arrive", async () => {
  let resolve!: (value: Response) => void;
  setup({
    "/api/v1/preferences/ui": new Promise<Response>((done) => {
      resolve = done;
    }),
  });
  const { doc } = await frame();
  const article = doc.querySelector("article");
  expect(article?.textContent).toBe("Actual first screen");
  expect(doc.querySelector("nav a")).toBeNull();
  resolve(Response.json(replies["/api/v1/preferences/ui"]));
  await vi.waitFor(() => expect(doc.querySelector("nav a")).not.toBeNull());
  expect(doc.querySelector("article")).toBe(article);
});

it("preserves explicit custom sidebar providers", async () => {
  setup({
    "/api/v1/preferences/ui": {
      preferences: { "sidebar.threadListProvider": { value: "custom/list" } },
    },
  });
  const { doc } = await frame();
  expect(doc.querySelector("article")?.textContent).toBe("Actual first screen");
  expect(doc.querySelector("nav a")).toBeNull();
});

it.each(["onboarding", "identity", "runtime", "route"])(
  "fails closed for %s ambiguity",
  async (kind) => {
    if (kind === "identity")
      setup({
        "/api/v1/team/me": { ...replies["/api/v1/team/me"], userId: "other" },
      });
    else if (kind === "runtime")
      setup({ "/api/v1/server/runtime": { runtimeId: "other" } });
    else if (kind === "route") {
      setup();
      history.replaceState(null, "", "/settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
    } else setup({}, false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.querySelector("[data-early-live-read]")).toBeNull();
  },
);

it("rejects external and escaping local images without fetching", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  setup({
    "/api/v1/threads/thr_t/timeline?deferContent=false&deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1":
      {
        runtimeId: "runtime",
        rows: [
          {
            id: "message",
            kind: "conversation",
            threadId: "thr_t",
            role: "assistant",
            text: "![x](https://outside.test/x.png) ![y](../escape.png)",
            sourceSeqStart: 1,
          },
        ],
      },
  });
  await frame();
  expect(fetcher).not.toHaveBeenCalled();
});

it("shares exact responsive thumbnail bytes, retries handoff on image load, and releases on last consumer", async () => {
  const src =
    "/api/v1/projects/p/attachments/content?path=shot.png&thumbnailWidth=640&thumbnailMode=fast";

  const create = vi.fn(() => "blob:exact"),
    revoke = vi.fn();

  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );

  const fetcher = vi.fn(
    async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/png" },
      }),
  );

  vi.stubGlobal("fetch", fetcher);
  setup({
    "/api/v1/threads/thr_t/timeline?deferContent=false&deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1":
      {
        runtimeId: "runtime",
        rows: [
          {
            id: "message",
            kind: "conversation",
            threadId: "thr_t",
            role: "assistant",
            text: "![x](" + src + ")",
            sourceSeqStart: 1,
          },
        ],
      },
  });
  const { iframe, doc } = await frame();
  await vi.waitFor(() =>
    expect(doc.querySelector("img")?.src).toBe("blob:exact"),
  );
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    src.replace("640", "960"),
    expect.objectContaining({ cache: "no-store", credentials: "same-origin" }),
  );

  const srcSet = [320, 640, 960, 1280]
    .map((width) => src.replace("640", String(width)) + ` ${width}w`)
    .join(", ");

  const handle = window.__omnyoEarlyLiveImages!.read(
    "thr_t",
    src,
    srcSet,
    "720px",
  )!;

  expect(handle.url).toBe("blob:exact");
  expect(
    window.__omnyoEarlyLiveImages!.read("other", src, srcSet, "720px"),
  ).toBeNull();
  expect(
    window.__omnyoEarlyLiveImages!.read(
      "thr_t",
      src,
      src.replace("640", "320") + " 320w",
      "720px",
    ),
  ).toBeNull();
  const release = window.__omnyoEarlyLiveImages!.retain(handle);
  const root = document.createElement("section");
  root.dataset.chatReadThread = "thr_t";
  root.dataset.chatReadPainted = path;
  root.innerHTML = "<p data-message-column>Canonical content</p><img>";
  root.getBoundingClientRect = () => ({
    width: 500,
    height: 500,
    top: 0,
    bottom: 500,
    left: 0,
    right: 500,
    x: 0,
    y: 0,
    toJSON() {},
  });
  const image = root.querySelector("img")!;
  image.src = "blob:exact";
  image.getBoundingClientRect = root.getBoundingClientRect;
  Object.defineProperties(image, {
    complete: { value: false, configurable: true },
    naturalWidth: { value: 0, configurable: true },
  });
  document.body.append(root);
  window.dispatchEvent(
    new CustomEvent("omnyo-chat-read-painted", { detail: { path } }),
  );
  expect(iframe.isConnected).toBe(true);
  Object.defineProperties(image, {
    complete: { value: true },
    naturalWidth: { value: 100 },
  });
  image.dispatchEvent(new Event("load", { bubbles: true }));
  await vi.waitFor(() => expect(iframe.isConnected).toBe(false));
  expect(revoke).not.toHaveBeenCalled();
  release();
  expect(revoke).toHaveBeenCalledWith("blob:exact");
});

it("paints text from independently authenticated reads while the catalog is pending", async () => {
  setup({ "/api/v1/sidebar-bootstrap": new Promise<Response>(() => {}) });
  const { doc } = await frame();
  expect(doc.querySelector("article")?.textContent).toBe("Actual first screen");
  expect(doc.querySelector("nav a")).toBeNull();
});

it("removes content on confirmed revocation and never publishes a denied read", async () => {
  setup();
  const { iframe } = await frame();
  window.dispatchEvent(new Event("omnyo-saved-read-revoked"));
  expect(iframe.isConnected).toBe(false);
  setup({
    "/api/v1/server/runtime": Promise.resolve(
      new Response("denied", { status: 403 }),
    ),
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(document.querySelector("[data-early-live-read]")).toBeNull();
});

it.each([false, true])(
  "selects actual latest rows in a long response (nested=%s)",
  async (nested) => {
    const messages = Array.from({ length: 1200 }, (_, i) => ({
      id: `m${i}`,
      kind: "conversation",
      threadId: "thr_t",
      role: "assistant",
      text: `Message ${i}`,
    }));

    setup({
      "/api/v1/threads/thr_t/timeline?deferContent=false&deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1":
        {
          runtimeId: "runtime",
          rows: nested
            ? [{ kind: "turn", threadId: "thr_t", children: messages }]
            : messages,
        },
    });
    const { doc } = await frame();
    expect(
      [...doc.querySelectorAll("article")].map(
        (row) => row.dataset.timelineRowId,
      ),
    ).toEqual(messages.slice(-8).map((row) => row.id));
  },
);

it("hands off readable content despite an unrelated broken avatar", async () => {
  setup();
  const { iframe } = await frame();
  const root = document.createElement("section");
  root.dataset.chatReadThread = "thr_t";
  root.dataset.chatReadPainted = path;
  root.innerHTML =
    '<p data-message-column>Interactive canonical chat</p><img src="/broken-avatar.png">';
  root.getBoundingClientRect = () => ({
    width: 500,
    height: 500,
    top: 0,
    bottom: 500,
    left: 0,
    right: 500,
    x: 0,
    y: 0,
    toJSON() {},
  });
  const avatar = root.querySelector("img")!;
  avatar.getBoundingClientRect = root.getBoundingClientRect;
  Object.defineProperties(avatar, {
    complete: { value: true },
    naturalWidth: { value: 0 },
  });
  document.body.append(root);
  window.dispatchEvent(
    new CustomEvent("omnyo-chat-read-painted", { detail: { path } }),
  );
  await vi.waitFor(() => expect(iframe.isConnected).toBe(false));
});
