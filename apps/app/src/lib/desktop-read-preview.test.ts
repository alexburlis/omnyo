// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installDesktopReadPreview } from "./desktop-read-preview";

const template =
  '<main>Real saved document</main><script id="saved-context"></script>';

const route = "/projects/p/threads/thr_t";

const state = { revoke: () => {} };

const grant = () => ({
  serverOrigin: location.origin,
  serverIdentity: "server$&",
  memberId: "member",
  runtimeId: "runtime",
  projectIds: ["p"],
  threadIds: ["thr_t", "thr_two"],
  issuedAt: Date.now() - 1000,
  expiresAt: Date.now() + 1000,
});

const api = () => ({
  readReplicaGrant: vi.fn(async () => grant()),
  getReadReplicaScope: vi.fn(async () => ({
    serverOrigin: location.origin,
    serverIdentity: "server$&",
  })),
  onReadReplicaScopeChange: (listener: () => void) => {
    state.revoke = listener;

    return () => {};
  },
});

const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  history.replaceState(null, "", route);
  document.body.replaceChildren();
  vi.stubGlobal("omnyoDesktop", api());
});

afterEach(() => {
  window.dispatchEvent(new Event("omnyo-saved-read-revoked"));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("requests both native proofs concurrently and preserves literal grant data in its local document", async () => {
  const desktop = api();
  let resolve: (value: ReturnType<typeof grant>) => void = () => {};

  desktop.readReplicaGrant.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  vi.stubGlobal("omnyoDesktop", desktop);
  installDesktopReadPreview(template);
  expect(desktop.readReplicaGrant).toHaveBeenCalledWith("get");
  expect(desktop.getReadReplicaScope).toHaveBeenCalledOnce();
  expect(document.querySelector("iframe")).toBeNull();
  resolve(grant());
  await tick();
  expect(document.querySelector("iframe")?.srcdoc).toContain(
    '"serverIdentity":"server$&"',
  );
  state.revoke();
  expect(document.querySelector("iframe")).toBeNull();
});

it("mounts when the parser creates the body while deferred application scripts are still pending", async () => {
  const body = document.body;
  body.remove();

  try {
    installDesktopReadPreview(template);
    await tick();
    document.documentElement.append(body);
    await tick();
    expect(document.querySelector("iframe")?.title).toBe("Saved chat");
  } finally {
    if (!document.body) document.documentElement.append(body);
  }
});

it("lets the saved reader paint before evaluating the full desktop app and bounds the wait on a stalled read", async () => {
  installDesktopReadPreview(template);
  await tick();
  const iframe = document.querySelector("iframe")!;
  const ready = vi.fn();

  const start = (
    window as Window & { __omnyoPrioritizeSavedRead: () => Promise<void> }
  ).__omnyoPrioritizeSavedRead;

  const waiting = start().then(ready);
  await tick();
  expect(ready).not.toHaveBeenCalled();
  window.dispatchEvent(
    new MessageEvent("message", {
      source: iframe.contentWindow,
      origin: location.origin,
      data: { type: "omnyo-saved-document", kind: "painted", path: route },
    }),
  );
  await waiting;
  expect(ready).toHaveBeenCalledOnce();
  state.revoke();
  installDesktopReadPreview(template);
  await tick();

  const stalled = (
    window as Window & { __omnyoPrioritizeSavedRead: () => Promise<void> }
  ).__omnyoPrioritizeSavedRead();

  await vi.advanceTimersByTimeAsync(200);
  await stalled;
});

it("keeps speculative downloads parked after the app recovery deadline until the saved reader paints", async () => {
  installDesktopReadPreview(template);
  await tick();
  const iframe = document.querySelector("iframe")!;
  const start = window.__omnyoPrioritizeSavedRead!;
  const boot = vi.fn();
  const preload = vi.fn();
  void start().then(boot);
  const pending = start("preload").then(preload);
  await vi.advanceTimersByTimeAsync(250);
  expect(boot).toHaveBeenCalledOnce();
  expect(preload).not.toHaveBeenCalled();
  window.dispatchEvent(
    new MessageEvent("message", {
      source: iframe.contentWindow,
      origin: location.origin,
      data: { type: "omnyo-saved-document", kind: "painted", path: route },
    }),
  );
  await pending;
  expect(preload).toHaveBeenCalledOnce();
});

it("runs the actual serialized hook without module-loader dependencies", async () => {
  const code = `(${installDesktopReadPreview.toString()})(${JSON.stringify(template)});`;
  new Function(code)();
  await tick();
  expect(document.querySelector("iframe")).not.toBeNull();
  await vi.advanceTimersByTimeAsync(1001);
  expect(document.querySelector("iframe")).toBeNull();
});

it.each(["/", "/settings", "/projects/p/compose"])(
  "does not overlay unrelated route %s",
  async (path) => {
    history.replaceState(null, "", path);
    const desktop = api();
    vi.stubGlobal("omnyoDesktop", desktop);
    installDesktopReadPreview(template);
    await tick();
    expect(desktop.readReplicaGrant).not.toHaveBeenCalled();
    expect(document.querySelector("iframe")).toBeNull();
  },
);

it("does not run in ordinary browsers or for a mismatching server", async () => {
  vi.stubGlobal("omnyoDesktop", undefined);
  installDesktopReadPreview(template);
  await tick();
  expect(document.querySelector("iframe")).toBeNull();
  const desktop = api();
  desktop.getReadReplicaScope.mockResolvedValue({
    serverOrigin: location.origin,
    serverIdentity: "different",
  });
  vi.stubGlobal("omnyoDesktop", desktop);
  installDesktopReadPreview(template);
  await tick();
  expect(document.querySelector("iframe")).toBeNull();
});

it("rejects foreign frame navigation and retains the reader until the matching real thread paints", async () => {
  installDesktopReadPreview(template);
  await tick();
  const iframe = document.querySelector("iframe")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window,
      origin: location.origin,
      data: {
        type: "omnyo-saved-document",
        kind: "navigate",
        path: "/projects/p/threads/thr_two",
      },
    }),
  );
  expect(location.pathname).toBe(route);
  window.dispatchEvent(
    new CustomEvent("omnyo-chat-read-painted", { detail: { path: route } }),
  );
  expect(document.querySelector("iframe")).toBe(iframe);
  const root = document.createElement("div");
  root.dataset.chatReadThread = "thr_t";
  root.dataset.chatReadPainted = route;
  root.innerHTML = "<div data-message-column>Actual React body</div>";
  root.getBoundingClientRect = () => new DOMRect(0, 0, 500, 300);
  document.body.append(root);
  window.dispatchEvent(
    new CustomEvent("omnyo-chat-read-painted", {
      detail: { path: "/projects/p/threads/thr_two" },
    }),
  );
  expect(document.querySelector("iframe")).toBe(iframe);
  window.dispatchEvent(
    new CustomEvent("omnyo-chat-read-painted", { detail: { path: route } }),
  );
  expect(document.querySelector("iframe")).toBeNull();
});

it("retains authorized sidebar titles while an unsynced selected chat waits for the server", async () => {
  installDesktopReadPreview(template);
  await tick();
  const iframe = document.querySelector("iframe")!;
  iframe.contentDocument!.body.innerHTML =
    '<nav><a data-sidebar-thread-id="thr_two">Second saved chat</a></nav>';
  iframe.contentDocument!.querySelector("nav")!.getBoundingClientRect = () =>
    new DOMRect(0, 0, 240, 600);
  window.dispatchEvent(
    new MessageEvent("message", {
      source: iframe.contentWindow,
      origin: location.origin,
      data: { type: "omnyo-saved-document", kind: "missing", path: route },
    }),
  );
  expect(document.querySelector("iframe")).toBe(iframe);
  expect(iframe.style.clipPath).toContain("240px");
  await window.__omnyoPrioritizeSavedRead?.();
  const liveRow = document.createElement("a");
  liveRow.dataset.sidebarThreadId = "thr_two";
  liveRow.getBoundingClientRect = () => new DOMRect(0, 0, 240, 30);
  document.body.append(liveRow);
  await tick();
  expect(document.querySelector("iframe")).toBeNull();
});

it("removes a saved overlay when the normal app changes to another route", async () => {
  installDesktopReadPreview(template);
  await tick();
  expect(document.querySelector("iframe")).not.toBeNull();
  history.pushState(null, "", "/settings");
  window.dispatchEvent(new Event("omnyo-app-route"));
  expect(document.querySelector("iframe")).toBeNull();
});

it("reads fresh native proofs on Back after the first workspace handoff", async () => {
  const desktop = api();
  vi.stubGlobal("omnyoDesktop", desktop);
  installDesktopReadPreview(template);
  await tick();
  const root = document.createElement("div");
  root.dataset.chatReadThread = "thr_t";
  root.dataset.chatReadPainted = route;
  root.innerHTML = "<div data-message-column>Current chat</div>";
  root.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300);
  document.body.append(root);
  window.dispatchEvent(
    new CustomEvent("omnyo-chat-read-painted", { detail: { path: route } }),
  );
  expect(document.querySelector("iframe")).toBeNull();
  history.pushState(null, "", "/settings");
  window.dispatchEvent(new Event("omnyo-app-route"));
  root.remove();
  history.replaceState(null, "", route);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.dispatchEvent(new Event("omnyo-app-route"));
  await tick();
  expect(desktop.readReplicaGrant).toHaveBeenCalledTimes(2);
  expect(desktop.getReadReplicaScope).toHaveBeenCalledTimes(2);
  const frame = document.querySelector("iframe")!;
  expect(frame.srcdoc).toContain('"routePath":"' + route + '"');
  expect(frame.style.visibility).toBe("hidden");
  window.dispatchEvent(
    new MessageEvent("message", {
      source: frame.contentWindow,
      origin: location.origin,
      data: { type: "omnyo-saved-document", kind: "content", path: route },
    }),
  );
  expect(frame.style.visibility).toBe("");
});

it("rejects stale authorization that resolves after leaving the returning chat", async () => {
  history.replaceState(null, "", "/settings");
  const desktop = api();
  let finish!: (value: ReturnType<typeof grant>) => void;
  desktop.readReplicaGrant.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("omnyoDesktop", desktop);
  installDesktopReadPreview(template);
  history.replaceState(null, "", route);
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(desktop.readReplicaGrant).toHaveBeenCalledOnce();
  history.replaceState(null, "", "/settings");
  window.dispatchEvent(new Event("omnyo-app-route"));
  finish(grant());
  await tick();
  expect(document.querySelector("iframe")).toBeNull();
});

it("cannot reopen saved data through Back after explicit access loss", async () => {
  const desktop = api();
  vi.stubGlobal("omnyoDesktop", desktop);
  installDesktopReadPreview(template);
  await tick();
  history.pushState(null, "", "/settings");
  window.dispatchEvent(new Event("omnyo-app-route"));
  window.dispatchEvent(new Event("omnyo-saved-read-revoked"));
  history.replaceState(null, "", route);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await tick();
  expect(desktop.readReplicaGrant).toHaveBeenCalledOnce();
  expect(document.querySelector("iframe")).toBeNull();
});
