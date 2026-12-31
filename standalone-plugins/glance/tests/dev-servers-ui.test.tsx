import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadPluginApp,
  renderSlot,
  type PluginRpcTestHandlers,
} from "@omnyo/plugin-sdk/testing/app";
import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { setupGlance } from "../app";
import {
  ComposerDevServers,
  DevServers,
  DevServersIndexSync,
  HeaderDevServers,
  resetDevServersCacheForTests,
} from "../components/dev-servers";
import {
  serversRealtimeChannel,
  type DevServerRow,
  type DevServerShelf,
  type GlanceRpcContract,
} from "../contract";

const empty: DevServerShelf = { active: [], recent: null };

class ViewportQuery extends EventTarget implements MediaQueryList {
  onchange = null;
  readonly media = "(max-width: 767px)";
  matches = false;

  addListener() {}

  removeListener() {}

  resize(matches: boolean) {
    this.matches = matches;
    this.dispatchEvent(new Event("change"));
  }
}

let viewport: ViewportQuery;

function server(
  id: string,
  state: DevServerRow["status"]["state"],
  lastObservedOnlineAt: number | null = null,
): DevServerRow {
  return {
    preview: {
      id,
      projectId: "project-one",
      threadId: "thread-one",
      environmentId: "environment-one",
      hostId: "host-one",
      hostName: "Preview Mac",
      url: `http://localhost:4310/${id}?fixture=1#ready`,
      remoteUrl: `/preview/${id}/${id}?fixture=1#ready`,
      createdAt: 10,
    },
    status: { state, checkedAt: Date.now(), detail: null, runId: null },
    lastObservedOnlineAt,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

function pendingRefreshRead() {
  const pending = deferred<DevServerShelf>();

  const read = vi
    .fn<PluginRpcTestHandlers<GlanceRpcContract>["servers.read"]>()
    .mockImplementationOnce(() => ({ active: [server("live", "online")], recent: null }))
    .mockImplementation(() => pending.promise);

  return { pending, read };
}

function handlers(
  read: PluginRpcTestHandlers<GlanceRpcContract>["servers.read"],
  restart: PluginRpcTestHandlers<GlanceRpcContract>["servers.restart"] = () => empty,
  index: PluginRpcTestHandlers<GlanceRpcContract>["servers.index"] = () => ({ shelves: [] }),
): PluginRpcTestHandlers<GlanceRpcContract> {
  return {
    "servers.index": index,
    "servers.remember": () => ({ active: [], recent: null }),
    "servers.read": read,
    "servers.restart": restart,
    "card.read": () => ({ view: null }),
    "card.get": () => ({ view: null, conversationSeq: 0 }),
    "card.diff": () => ({
      seenRevision: null,
      revision: null,
      conversationSeq: 0,
      changes: [],
      newReplies: 0,
      moreActivity: false,
    }),
    "card.markSeen": () => ({ ok: true }),
    "cards.index": () => ({ cards: [] }),
  };
}

function renderDevServers(
  read: PluginRpcTestHandlers<GlanceRpcContract>["servers.read"],
  restart?: PluginRpcTestHandlers<GlanceRpcContract>["servers.restart"],
  openUrl?: () => boolean,
) {
  return renderSlot(
    { component: DevServers },
    { threadId: "thread-one" },
    { rpc: handlers(read, restart), realtimeConnectionState: "connecting", openUrl },
  );
}

function renderComposerServers(
  component: typeof ComposerDevServers,
  read: PluginRpcTestHandlers<GlanceRpcContract>["servers.read"],
  threadId = "thread-one",
  restart?: PluginRpcTestHandlers<GlanceRpcContract>["servers.restart"],
) {
  return renderSlot(
    { component },
    {},
    {
      rpc: handlers(read, restart),
      composer: { scope: { kind: "thread", threadId } },
      realtimeConnectionState: "connecting",
    },
  );
}

function renderHeaderServers(
  read: PluginRpcTestHandlers<GlanceRpcContract>["servers.read"],
  isCompactViewport = true,
) {
  return renderSlot(
    { component: HeaderDevServers },
    { threadId: "thread-one", projectId: "project-one", isCompactViewport },
    {
      rpc: handlers(read),
      composer: { scope: { kind: "thread", threadId: "thread-one" } },
      realtimeConnectionState: "connecting",
    },
  );
}

beforeEach(() => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  viewport = new ViewportQuery();
  vi.stubGlobal("matchMedia", () => viewport);

  if (globalThis.ResizeObserver === undefined) {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

afterEach(() => {
  cleanup();
  resetDevServersCacheForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Dev server shelf", () => {
  it.each([1, 3])(
    "shows a compact trigger and the full list for %i servers in the phone composer",
    async (count) => {
      viewport.resize(true);
      const active = Array.from({ length: count }, (_, index) => server("app-" + index, "online"));
      renderSlot(
        {
          component: () => (
            <ComposerDevServers
              experimental_panel={({ title, trigger, triggerLabel, children }) => (
                <section aria-label={title}>
                  <button type="button" aria-label={triggerLabel}>
                    {trigger}
                  </button>
                  {children}
                </section>
              )}
            />
          ),
        },
        {},
        {
          rpc: handlers(() => ({ active, recent: null })),
          composer: { scope: { kind: "thread", threadId: "thread-one" } },
          realtimeConnectionState: "connecting",
        },
      );
      const trigger = await screen.findByRole("button", { name: /Show dev servers/u });
      const content = trigger.querySelector("[title]");
      expect(content?.children).toHaveLength(2);
      expect(content?.firstElementChild?.getAttribute("data-icon")).toBe("Server");
      expect(content?.lastElementChild?.textContent).toBe(String(count));
      expect(content?.getAttribute("title")).toContain("dev servers running");
      const list = screen.getByRole("list", { name: "Dev servers" });
      expect(within(list).getAllByRole("link")).toHaveLength(count);
      expect(within(list).getAllByRole("button", { name: /Restart/u })).toHaveLength(count);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("settles with an empty current bootstrap in the composer", async () => {
    const read = vi.fn(() => empty);
    let commits = 0;

    renderSlot(
      {
        component: () => (
          <Profiler
            id="composer-dev-servers"
            onRender={() => {
              if (++commits > 5) throw new Error("Empty bootstrap kept updating the composer");
            }}
          >
            <ComposerDevServers />
          </Profiler>
        ),
      },
      {},
      {
        rpc: handlers(read),
        composer: { scope: { kind: "thread", threadId: "thread-one" } },
        realtimeConnectionState: "connected",
        threadBootstrapData: {
          "thread-one:servers.read": {
            status: "ready",
            result: empty,
            updatedAt: Date.now(),
            current: true,
          },
        },
      },
    );

    await act(async () => {});

    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Server details/u })).toBeNull();
  });

  it("labels IPv4 loopback servers as localhost while preserving distinct ports and IPv6", async () => {
    const first = server("first", "online");
    first.preview.url = "http://127.0.0.1:3227/";
    const second = server("second", "online");
    second.preview.url = "http://127.0.0.1:3237/path?fixture=1#ready";
    const ipv6 = server("ipv6", "online");
    ipv6.preview.url = "http://[::1]:3227/path?fixture=1#ready";

    renderDevServers(() => ({ active: [first, second, ipv6], recent: null }));

    const list = await screen.findByRole("list", { name: "Dev servers" });
    expect(await within(list).findAllByRole("listitem")).toHaveLength(3);

    const firstLink = within(list).getByRole("link", { name: "Open localhost:3227" });

    const secondLink = within(list).getByRole("link", {
      name: "Open localhost:3237/path?fixture=1#ready",
    });

    const ipv6Link = within(list).getByRole("link", {
      name: "Open [::1]:3227/path?fixture=1#ready",
    });

    expect(firstLink.getAttribute("href")).toBe(
      new URL(first.preview.remoteUrl, window.location.href).href,
    );
    expect(secondLink.getAttribute("href")).toBe(
      new URL(second.preview.remoteUrl, window.location.href).href,
    );
    expect(ipv6Link.getAttribute("href")).toBe(
      new URL(ipv6.preview.remoteUrl, window.location.href).href,
    );
  });

  it("registers inline dev-server controls without a composer popup box", async () => {
    const captured = await loadPluginApp(definePluginApp(setupGlance));

    const customization = captured.composerCustomizations.find(
      (entry) => entry.id === "glance-dev-servers",
    );

    expect(customization?.actions?.map((action) => action.id)).toEqual(["dev-servers"]);
    expect(customization?.experimental_popups ?? []).toEqual([]);
  });

  it("shows inline Open and Restart on chatbar chips with a compact anchored details popover", async () => {
    let shelf: DevServerShelf = { active: [server("first", "online")], recent: null };
    const restart = vi.fn<PluginRpcTestHandlers<GlanceRpcContract>["servers.restart"]>(() => shelf);

    renderComposerServers(ComposerDevServers, () => shelf, "thread-one", restart);

    const openDetails = await screen.findByRole("button", {
      name: "localhost:4310/first?fixture=1#ready, Running. Server details",
    });

    expect(openDetails.textContent).toBe("localhost:4310");

    const link = screen.getByRole("link", {
      name: "Open localhost:4310/first?fixture=1#ready",
    });

    expect(link.getAttribute("href")).toBe(
      new URL("/preview/first/first?fixture=1#ready", window.location.href).href,
    );
    expect(
      screen.getByRole("button", { name: "Restart localhost:4310/first?fixture=1#ready" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Dev servers" })).toBeNull();

    shelf = { active: [], recent: server("saved", "stopped") };
    fireEvent.focus(window);

    const stopped = await screen.findByRole("button", {
      name: "localhost:4310/saved?fixture=1#ready, Stopped. Server details",
    });

    expect(stopped.textContent).toBe("localhost:4310");
    expect(stopped.querySelector('[data-tone="error"]')).not.toBeNull();
    expect(screen.queryByText("Stopped")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();

    const stoppedRestart = screen.getByRole("button", {
      name: "Restart localhost:4310/saved?fixture=1#ready",
    });

    expect(stoppedRestart.hasAttribute("disabled")).toBe(false);
    fireEvent.click(stoppedRestart);
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    expect(restart).toHaveBeenLastCalledWith({
      threadId: "thread-one",
      previewId: "saved",
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
    });

    fireEvent.click(
      await screen.findByRole("button", {
        name: "localhost:4310/saved?fixture=1#ready, Stopped. Server details",
      }),
    );

    const popover = await screen.findByRole("dialog", {
      name: "Dev server localhost:4310/saved?fixture=1#ready",
    });

    expect(popover.querySelector('[data-tone="error"]')).not.toBeNull();
    expect(within(popover).queryByText("Stopped")).toBeNull();
    expect(within(popover).getByText("Not seen running yet")).toBeTruthy();
    expect(
      within(popover).getByRole("button", { name: "Restart localhost:4310/saved?fixture=1#ready" }),
    ).toBeTruthy();
    expect(within(popover).getByRole("button", { name: "Copy URL" })).toBeTruthy();
    expect(within(popover).queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Previews this chat started/u)).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("toggles one menu for two servers and keeps each action with its own address", async () => {
    const live = server("live", "online");
    live.preview.url = "http://127.0.0.1:4100";
    const saved = server("saved", "stopped");
    saved.preview.url = "http://127.0.0.1:4101";
    const shelf = { active: [live], recent: saved };
    const pending = deferred<DevServerShelf>();
    const restart = vi.fn(() => pending.promise);
    renderComposerServers(ComposerDevServers, () => shelf, "thread-one", restart);

    const toggle = await screen.findByRole("button", {
      name: "1 of 2 dev servers running. Show dev servers",
    });

    expect(toggle.textContent).toContain("2 servers");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(toggle);

    const menu = await screen.findByRole("dialog", { name: "Dev servers" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(menu).getByText("1 of 2 running")).toBeTruthy();
    const rows = within(menu).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    const [first, second] = rows;

    if (!first || !second) throw new Error("Missing server rows");
    const running = within(first);
    const stopped = within(second);
    expect(running.getByText("localhost:4100")).toBeTruthy();
    expect(running.getByRole("link", { name: "Open localhost:4100" }).getAttribute("href")).toBe(
      new URL(live.preview.remoteUrl, window.location.href).href,
    );
    expect(running.getByRole("button", { name: "Restart localhost:4100" })).toBeTruthy();
    expect(stopped.getByText("localhost:4101")).toBeTruthy();
    expect(stopped.queryByRole("link")).toBeNull();
    expect(stopped.getByRole("button", { name: "Copy URL for localhost:4101" })).toBeTruthy();
    const start = stopped.getByRole("button", { name: "Restart localhost:4101" });
    fireEvent.click(start);
    expect(start.getAttribute("aria-busy")).toBe("true");
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    expect(restart).toHaveBeenCalledWith({
      threadId: "thread-one",
      previewId: "saved",
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
    });
    expect(running.getByRole("link")).toBeTruthy();
    await act(async () =>
      pending.resolve({
        active: [live, { ...saved, status: { ...saved.status, state: "online" } }],
        recent: null,
      }),
    );
    expect(stopped.getByRole("link", { name: "Open localhost:4101" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "2 of 2 dev servers running. Show dev servers" }),
    ).toBe(toggle);
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a longer list compact and drops stale running counts", async () => {
    let failing = false;
    renderComposerServers(ComposerDevServers, () => {
      if (failing) throw new Error("offline");

      return {
        active: [server("first", "online"), server("second", "online"), server("third", "online")],
        recent: null,
      };
    });

    const summary = await screen.findByRole("button", {
      name: "3 of 3 dev servers running. Show dev servers",
    });

    expect(summary.textContent).toContain("3 servers");
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(summary);
    const list = await screen.findByRole("list", { name: "Dev servers" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    failing = true;
    fireEvent.focus(window);
    await screen.findByRole("button", { name: "Could not check dev servers. Show dev servers" });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/3 of 3 running/u)).toBeNull();
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findAllByRole("link")).toHaveLength(3);
  });

  it("removes the composer shelf and its polling on mobile, and restores it after resizing", async () => {
    viewport.resize(true);
    const read = vi.fn(() => ({ active: [server("live", "online")], recent: null }));
    renderComposerServers(ComposerDevServers, read);

    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Dev servers" })).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await act(async () => viewport.resize(false));
    await screen.findByRole("link");
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => viewport.resize(true));
    fireEvent.focus(window);
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Dev servers" })).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("keeps all active servers and the recent stopped server beside full private preview links", async () => {
    const recent = server("recent", "stopped", 5);
    const shelf = { active: [server("first", "online"), server("second", "online")], recent };

    const slot = renderDevServers(
      () => shelf,
      undefined,
      () => true,
    );

    const list = await screen.findByRole("list", { name: "Dev servers" });
    expect(await within(list).findAllByRole("listitem")).toHaveLength(3);
    expect(within(list).queryByText("Stopped")).toBeNull();
    expect(list.querySelector('[data-tone="error"]')).not.toBeNull();
    expect(within(list).getByText(/Last seen running /u)).toBeTruthy();
    expect(within(list).getAllByText("Running")).toHaveLength(2);

    const link = within(list).getByRole("link", {
      name: "Open localhost:4310/first?fixture=1#ready",
    });

    const expected = new URL("/preview/first/first?fixture=1#ready", window.location.href).href;
    expect(link.getAttribute("href")).toBe(expected);
    expect(within(list).getByText("localhost:4310/first?fixture=1#ready")).toBeTruthy();
    expect(within(link).getByText("Open")).toBeTruthy();
    fireEvent.click(link);
    expect(slot.inspection.navigateCalls).toHaveLength(1);
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "openUrl", url: expected });
  });

  it("sends one saved-server restart with an idempotency identity and opens only after readiness", async () => {
    const pending = deferred<DevServerShelf>();

    const restart = vi.fn<PluginRpcTestHandlers<GlanceRpcContract>["servers.restart"]>(
      () => pending.promise,
    );

    const row = server("saved", "stopped");

    const slot = renderDevServers(() => ({ active: [], recent: row }), restart);

    const button = await screen.findByRole("button", {
      name: "Restart localhost:4310/saved?fixture=1#ready",
    });

    expect(screen.getByText("Not seen running yet")).toBeTruthy();
    expect(screen.queryByText("Stopped")).toBeNull();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("link")).toBeNull();
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    const call = slot.inspection.rpcCalls.find((entry) => entry.method === "servers.restart");
    expect(call?.input).toEqual({
      threadId: "thread-one",
      previewId: "saved",
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
    });
    await act(async () =>
      pending.resolve({ active: [server("saved", "online", Date.now())], recent: null }),
    );
    expect(
      await screen.findByRole("link", { name: "Open localhost:4310/saved?fixture=1#ready" }),
    ).toBeTruthy();

    const onlineRestart = screen.getByRole("button", {
      name: "Restart localhost:4310/saved?fixture=1#ready",
    });

    expect(onlineRestart.hasAttribute("disabled")).toBe(false);
    fireEvent.click(onlineRestart);
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(2));
    expect(restart).toHaveBeenLastCalledWith({
      threadId: "thread-one",
      previewId: "saved",
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
      force: true,
    });
  });

  it.each([
    ["host-offline", "Computer offline"],
    ["conflict", "Port in use"],
    ["unknown", "Status unknown"],
  ] as const)(
    "keeps %s visible without offering an unsafe open or restart",
    async (state, text) => {
      const row = server("unavailable", state, 5);
      row.status.detail = "The owner could not provide a ready server";
      renderDevServers(() => ({ active: [], recent: row }));

      await screen.findByText(text);
      expect(screen.getByText(/Last seen running /u)).toBeTruthy();
      expect(screen.getByText(row.status.detail)).toBeTruthy();
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.queryByRole("button", { name: /Restart/u })).toBeNull();
    },
  );

  it("shows starting without replaying the launch and keeps failed starts restartable", async () => {
    const shelf = { active: [server("starting", "starting")], recent: server("failed", "error") };
    const restart = vi.fn(() => empty);
    renderDevServers(() => shelf, restart);

    const starting = await screen.findByRole("button", {
      name: "Restart localhost:4310/starting?fixture=1#ready",
    });

    expect(starting.hasAttribute("disabled")).toBe(true);
    fireEvent.click(starting);
    expect(restart).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("button", { name: "Restart localhost:4310/failed?fixture=1#ready" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("withdraws stale controls on a failed refresh and restores them only after Retry observes readiness", async () => {
    let failing = false;

    const read = vi.fn(() => {
      if (failing) throw new Error("fixture transport failure");

      return { active: [server("live", "online")], recent: null };
    });

    renderDevServers(read);
    await screen.findByRole("link");
    failing = true;
    fireEvent.focus(window);
    await screen.findByText("Could not check dev servers.");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Status unknown")).toBeTruthy();
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("link")).toBeTruthy();
    expect(screen.queryByText("Could not check dev servers.")).toBeNull();
  });

  it("reconciles a failed restart through Retry without automatically launching again", async () => {
    let shelf: DevServerShelf = { active: [], recent: server("saved", "stopped") };

    const restart = vi.fn(() => {
      throw new Error("fixture ambiguous response");
    });

    renderDevServers(() => shelf, restart);
    fireEvent.click(await screen.findByRole("button", { name: /Restart/u }));
    await screen.findByText("Could not start the dev server. Retry checks its current state.");
    expect(screen.queryByRole("button", { name: /Restart/u })).toBeNull();
    shelf = { active: [server("saved", "online")], recent: null };
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("link")).toBeTruthy();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it("discards another chat's pending read when the composer changes scope", async () => {
    const pending = deferred<DevServerShelf>();

    const read = vi.fn<PluginRpcTestHandlers<GlanceRpcContract>["servers.read"]>((input) =>
      input.threadId === "thread-one"
        ? pending.promise
        : { active: [server("new-chat", "online")], recent: null },
    );

    const slot = renderComposerServers(ComposerDevServers, read);

    await slot.behavior.setComposerScope({ kind: "thread", threadId: "thread-two" });
    await screen.findByRole("link", { name: "Open localhost:4310/new-chat?fixture=1#ready" });
    await act(async () =>
      pending.resolve({ active: [server("old-chat", "online")], recent: null }),
    );
    expect(
      screen.queryByRole("link", { name: "Open localhost:4310/old-chat?fixture=1#ready" }),
    ).toBeNull();
    await slot.behavior.setComposerScope({ kind: "new-thread", projectId: "project-one" });
    expect(screen.queryByRole("region", { name: "Dev servers" })).toBeNull();
  });

  it("expires enabled controls while a status refresh remains unresolved", async () => {
    vi.useFakeTimers();
    const { pending, read } = pendingRefreshRead();

    const slot = renderDevServers(read);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByRole("link")).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16000);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button", { name: /Restart/u })).toBeNull();
    expect(screen.getByText("Server status expired. Retry to check it.")).toBeTruthy();
    slot.unmount();
    await act(async () => {
      pending.resolve(empty);
    });
  });

  it("pauses polling while hidden, resumes one poll chain, and cancels it on unmount", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "hidden", "get");
    const read = vi.fn(() => ({ active: [server("live", "online")], recent: null }));

    const slot = renderDevServers(read);

    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(read).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("link")).toBeNull();
    visibility.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(3);
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(read).toHaveBeenCalledTimes(4);
    slot.unmount();
    await act(() => vi.advanceTimersByTimeAsync(30000));
    fireEvent.focus(window);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("omits an empty shelf and refuses an online observation older than the freshness window", async () => {
    let shelf = empty;
    renderComposerServers(ComposerDevServers, () => shelf);
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Dev servers" })).toBeNull();
    const row = server("stale", "online");
    row.status.checkedAt = Date.now() - 20000;
    shelf = { active: [row], recent: null };
    fireEvent.focus(window);
    await screen.findByRole("region", { name: "Dev servers" });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Status unknown")).toBeTruthy();
  });
});

describe("Mobile dev servers", () => {
  it("shows a live header count and opens a compact popover without calling composer popups", async () => {
    renderHeaderServers(() => ({
      active: [server("first", "online"), server("second", "online")],
      recent: server("saved", "stopped"),
    }));

    const button = await screen.findByRole("button", { name: "Dev servers, 2 running, 3 total" });
    expect(button.textContent).toBe("3");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(screen.queryByRole("list", { name: "Dev servers" })).toBeNull();

    fireEvent.click(button);
    const list = await screen.findByRole("list", { name: "Dev servers" });
    expect(await within(list).findAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByText(/Previews this chat started/u)).toBeNull();
  });

  it("does not mount a header observer on desktop and resets pending reads when its chat changes", async () => {
    const pending = deferred<DevServerShelf>();

    const read = vi.fn<PluginRpcTestHandlers<GlanceRpcContract>["servers.read"]>((input) =>
      input.threadId === "thread-one"
        ? pending.promise
        : { active: [server("new-chat", "online")], recent: null },
    );

    const slot = renderHeaderServers(read, false);

    await act(async () => {});
    expect(read).not.toHaveBeenCalled();
    slot.rerender(
      <HeaderDevServers threadId="thread-one" projectId="project-one" isCompactViewport />,
    );
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    slot.rerender(
      <HeaderDevServers threadId="thread-two" projectId="project-one" isCompactViewport />,
    );
    await screen.findByRole("button", { name: "Dev servers, 1 running, 1 total" });
    await act(async () =>
      pending.resolve({
        active: [server("old-one", "online"), server("old-two", "online")],
        recent: null,
      }),
    );
    expect(screen.getByRole("button", { name: "Dev servers, 1 running, 1 total" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dev servers, 2 running, 2 total" })).toBeNull();
  });

  it("replaces expired header counts with an unknown status while a refresh is unresolved", async () => {
    vi.useFakeTimers();
    const { pending, read } = pendingRefreshRead();

    const slot = renderHeaderServers(read);

    await act(async () => {});
    expect(
      screen.getByRole("button", { name: "Dev servers, 1 running, 1 total" }).textContent,
    ).toBe("1");
    await act(() => vi.advanceTimersByTimeAsync(16000));
    expect(screen.getByRole("button", { name: "Dev servers, status unknown" }).textContent).toBe(
      "?",
    );
    slot.unmount();
    await act(async () => pending.resolve(empty));
  });

  it("omits an empty header badge and keeps a failed check discoverable", async () => {
    let failing = false;
    renderHeaderServers(() => {
      if (failing) throw new Error("fixture transport failure");

      return empty;
    });

    await act(async () => {});
    expect(screen.queryByRole("button")).toBeNull();
    failing = true;
    fireEvent.focus(window);
    const button = await screen.findByRole("button", { name: "Dev servers, status unknown" });
    expect(button.textContent).toBe("?");
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("binds composer and list controls to their thread and explains an empty server list", async () => {
    let shelf: DevServerShelf = { active: [server("live", "online")], recent: null };
    const read = vi.fn(() => shelf);

    const slot = renderSlot(
      { component: DevServers },
      { threadId: "thread-two" },
      { rpc: handlers(read), realtimeConnectionState: "connecting" },
    );

    await screen.findByRole("link", { name: /Open/u });
    expect(slot.inspection.rpcCalls.find((call) => call.method === "servers.read")?.input).toEqual({
      threadId: "thread-two",
    });
    shelf = empty;
    fireEvent.focus(window);
    await screen.findByText("This chat hasn't started a dev server yet.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("does not clobber a restart or refresh error when the 15s freshness window elapses", async () => {
    vi.useFakeTimers();
    let reads = 0;

    const read = vi.fn(() => {
      reads += 1;

      if (reads === 1) return { active: [], recent: server("saved", "stopped") };

      return new Promise<DevServerShelf>(() => {});
    });

    const restart = vi.fn(() => {
      throw new Error("Restart failed");
    });

    renderDevServers(read, restart);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    fireEvent.click(screen.getByRole("button", { name: /Restart/u }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(
      screen.getByText("Could not start the dev server. Retry checks its current state."),
    ).toBeTruthy();

    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(
      screen.getByText("Could not start the dev server. Retry checks its current state."),
    ).toBeTruthy();
    expect(screen.queryByText("Server status expired. Retry to check it.")).toBeNull();
  });

  it("applies both concurrent restarts without dropping the first result", async () => {
    const first = deferred<DevServerShelf>();
    const second = deferred<DevServerShelf>();

    const restart = vi.fn<PluginRpcTestHandlers<GlanceRpcContract>["servers.restart"]>((input) =>
      input.previewId === "one" ? first.promise : second.promise,
    );

    const rowOne = server("one", "stopped");
    const rowTwo = server("two", "stopped");

    renderDevServers(() => ({ active: [rowOne, rowTwo], recent: null }), restart);

    const buttonOne = await screen.findByRole("button", {
      name: "Restart localhost:4310/one?fixture=1#ready",
    });

    const buttonTwo = screen.getByRole("button", {
      name: "Restart localhost:4310/two?fixture=1#ready",
    });

    fireEvent.click(buttonOne);
    fireEvent.click(buttonTwo);

    await act(async () => {
      first.resolve({
        active: [server("one", "online", Date.now()), rowTwo],
        recent: null,
      });
    });

    expect(
      screen.getByRole("link", { name: "Open localhost:4310/one?fixture=1#ready" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Restart localhost:4310/two?fixture=1#ready" })
        .getAttribute("aria-busy"),
    ).toBe("true");

    await act(async () => {
      second.resolve({
        active: [server("one", "online", Date.now()), server("two", "online", Date.now())],
        recent: null,
      });
    });

    expect(
      screen.getByRole("link", { name: "Open localhost:4310/two?fixture=1#ready" }),
    ).toBeTruthy();
  });

  it("renders bootstrap shelves synchronously without firing a duplicate initial read", async () => {
    const read = vi.fn(() => empty);
    const bootRow = server("boot", "online");

    renderSlot(
      { component: DevServers },
      { threadId: "thread-one" },
      {
        rpc: handlers(read),
        realtimeConnectionState: "connected",
        threadBootstrapData: {
          "thread-one:servers.read": {
            status: "ready",
            result: { active: [bootRow], recent: null },
            updatedAt: Date.now(),
            current: true,
          },
        },
      },
    );

    expect(
      screen.getByRole("link", { name: "Open localhost:4310/boot?fixture=1#ready" }),
    ).toBeTruthy();

    await act(async () => {});

    expect(read).not.toHaveBeenCalled();
  });

  it("renders retained shelves synchronously on chat switch even past the freshness window and updates over realtime", async () => {
    const keptRow = server("kept", "online");

    const first = renderSlot(
      { component: DevServers },
      { threadId: "thread-kept" },
      {
        rpc: handlers(() => ({ active: [keptRow], recent: null })),
        realtimeConnectionState: "connecting",
      },
    );

    await screen.findByRole("link", { name: "Open localhost:4310/kept?fixture=1#ready" });
    first.unmount();

    const pending = deferred<DevServerShelf>();
    const staleRow = server("stale-kept", "online");
    staleRow.status.checkedAt = Date.now() - 20000;

    const firstStale = renderSlot(
      { component: DevServers },
      { threadId: "thread-stale" },
      {
        rpc: handlers(() => ({ active: [staleRow], recent: null })),
        realtimeConnectionState: "connecting",
      },
    );

    await screen.findByText("localhost:4310/stale-kept?fixture=1#ready");
    firstStale.unmount();

    const secondStale = renderSlot(
      { component: DevServers },
      { threadId: "thread-stale" },
      {
        rpc: handlers(() => pending.promise),
        realtimeConnectionState: "connecting",
      },
    );

    expect(screen.getByText("localhost:4310/stale-kept?fixture=1#ready")).toBeTruthy();
    expect(screen.getByText("Status unknown")).toBeTruthy();
    expect(screen.queryByText("Server status expired. Retry to check it.")).toBeNull();
    secondStale.unmount();

    const switchedBack = renderSlot(
      { component: DevServers },
      { threadId: "thread-kept" },
      {
        rpc: handlers(() => pending.promise),
        realtimeConnectionState: "connecting",
      },
    );

    expect(
      screen.getByRole("link", { name: "Open localhost:4310/kept?fixture=1#ready" }),
    ).toBeTruthy();

    await switchedBack.behavior.emitRealtime(serversRealtimeChannel, {
      threadId: "thread-kept",
      shelf: { active: [server("updated", "online")], recent: null },
    });

    expect(
      screen.getByRole("link", { name: "Open localhost:4310/updated?fixture=1#ready" }),
    ).toBeTruthy();

    switchedBack.unmount();
    await act(async () => {
      pending.resolve(empty);
    });
  });

  it("pre-warms the retained shelf cache from servers.index on startup", async () => {
    const prewarmedRow = server("prewarmed", "online");

    const index = vi.fn(() => ({
      shelves: [{ threadId: "thread-prewarmed", shelf: { active: [prewarmedRow], recent: null } }],
    }));

    const syncSlot = renderSlot(
      { component: DevServersIndexSync },
      {},
      {
        rpc: handlers(
          () => empty,
          () => empty,
          index,
        ),
        realtimeConnectionState: "connecting",
      },
    );

    await waitFor(() => expect(index).toHaveBeenCalledTimes(1));
    syncSlot.unmount();

    const pending = deferred<DevServerShelf>();

    const shelfSlot = renderSlot(
      { component: DevServers },
      { threadId: "thread-prewarmed" },
      {
        rpc: handlers(() => pending.promise),
        realtimeConnectionState: "connecting",
      },
    );

    expect(
      screen.getByRole("link", { name: "Open localhost:4310/prewarmed?fixture=1#ready" }),
    ).toBeTruthy();

    shelfSlot.unmount();
    await act(async () => {
      pending.resolve(empty);
    });
  });

  it("shows compact error text without verbose guidance paragraphs", async () => {
    const failed = server("failed", "error");
    failed.status.detail = "The server did not become ready within 30 seconds.";

    const stopped = server("stopped", "stopped");

    renderDevServers(() => ({ active: [failed], recent: stopped }));

    const badge = await screen.findByText("An error occurred");

    expect(badge.getAttribute("title")).toBe("The server did not become ready within 30 seconds.");
    expect(screen.queryByText("The server did not become ready within 30 seconds.")).toBeNull();
    expect(screen.queryByText(/Fix the cause/u)).toBeNull();
    expect(screen.queryByText(/saved command/u)).toBeNull();

    const restartButton = screen.getByRole("button", {
      name: "Restart localhost:4310/failed?fixture=1#ready",
    });

    expect(restartButton.hasAttribute("disabled")).toBe(false);
  });

  it("renders inline Open and Restart on the online chip, opens compact details popover, and keeps unknown visible", async () => {
    const unknown = server("unknown", "unknown");
    let shelf: DevServerShelf = { active: [server("live", "online")], recent: null };

    const restart = vi.fn<PluginRpcTestHandlers<GlanceRpcContract>["servers.restart"]>(() => ({
      active: [server("live", "online", Date.now())],
      recent: null,
    }));

    const slot = renderComposerServers(ComposerDevServers, () => shelf, "thread-one", restart);

    const inlineOpen = await screen.findByRole("link", {
      name: "Open localhost:4310/live?fixture=1#ready",
    });

    const inlineRestart = screen.getByRole("button", {
      name: "Restart localhost:4310/live?fixture=1#ready",
    });

    expect(inlineOpen).toBeTruthy();
    fireEvent.click(inlineRestart);
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    expect(restart).toHaveBeenCalledWith({
      threadId: "thread-one",
      previewId: "live",
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
      force: true,
    });

    fireEvent.click(
      await screen.findByRole("button", {
        name: "localhost:4310/live?fixture=1#ready, Running. Server details",
      }),
    );

    const popover = await screen.findByRole("dialog", {
      name: "Dev server localhost:4310/live?fixture=1#ready",
    });

    expect(
      within(popover).getByRole("link", { name: "Open localhost:4310/live?fixture=1#ready" }),
    ).toBeTruthy();
    expect(
      within(popover).getByRole("button", { name: "Restart localhost:4310/live?fixture=1#ready" }),
    ).toBeTruthy();
    expect(within(popover).getByRole("button", { name: "Copy URL" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });

    shelf = { active: [], recent: unknown };
    fireEvent.focus(window);

    const unknownChip = await screen.findByRole("button", {
      name: "localhost:4310/unknown?fixture=1#ready, Status unknown. Server details",
    });

    expect(unknownChip.textContent).toBe("localhost:4310Status unknown");
    const statusText = within(unknownChip).getByText("Status unknown");
    expect(statusText.className).not.toContain("sr-only");
    expect(screen.queryByRole("button", { name: /Restart/u })).toBeNull();
    slot.unmount();
  });

  it("prefers fresh retained state over an aged current bootstrap and keeps sibling mounts in sync", async () => {
    const staleBootRow = server("live", "online");
    staleBootRow.status.checkedAt = Date.now() - 20000;

    const freshRow = server("live", "online", Date.now());
    freshRow.status.checkedAt = Date.now();

    const syncRead = vi.fn(() => ({ active: [freshRow], recent: null }));

    const chipSlot = renderSlot(
      { component: ComposerDevServers },
      {},
      {
        rpc: handlers(syncRead),
        composer: { scope: { kind: "thread", threadId: "thread-one" } },
        realtimeConnectionState: "connected",
        threadBootstrapData: {
          "thread-one:servers.read": {
            status: "ready",
            result: { active: [staleBootRow], recent: null },
            updatedAt: Date.now(),
            current: true,
          },
        },
      },
    );

    // Aged bootstrap (checkedAt > 15s old) must trigger an immediate poll even though bootstrap.current is true.
    await waitFor(() => expect(syncRead).toHaveBeenCalledTimes(1));

    const popupPending = deferred<DevServerShelf>();
    const popupRead = vi.fn(() => popupPending.promise);

    const popupSlot = renderSlot(
      { component: DevServers },
      { threadId: "thread-one" },
      {
        rpc: handlers(popupRead),
        realtimeConnectionState: "connected",
        threadBootstrapData: {
          "thread-one:servers.read": {
            status: "ready",
            result: { active: [staleBootRow], recent: null },
            updatedAt: Date.now(),
            current: true,
          },
        },
      },
    );

    expect(
      screen.getAllByRole("link", { name: "Open localhost:4310/live?fixture=1#ready" }).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      screen.getAllByRole("button", { name: "Restart localhost:4310/live?fixture=1#ready" }).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("Status unknown")).toBeNull();

    popupSlot.unmount();
    chipSlot.unmount();
    await act(async () => {
      popupPending.resolve(empty);
    });
  });

  it("propagates a restart or stopped realtime update between ComposerDevServers and DevServers immediately", async () => {
    const initialRow = server("live", "stopped");
    const restartedRow = server("live", "online", Date.now());

    const read = vi.fn(() => ({ active: [initialRow], recent: null }));
    const restart = vi.fn(() => ({ active: [restartedRow], recent: null }));

    const chipSlot = renderSlot(
      { component: ComposerDevServers },
      {},
      {
        rpc: handlers(read, restart),
        composer: { scope: { kind: "thread", threadId: "thread-one" } },
        realtimeConnectionState: "connected",
      },
    );

    await screen.findByRole("button", {
      name: "localhost:4310/live?fixture=1#ready, Stopped. Server details",
    });

    const popupPending = deferred<DevServerShelf>();

    const popupSlot = renderSlot(
      { component: DevServers },
      { threadId: "thread-one" },
      {
        rpc: handlers(() => popupPending.promise, restart),
        realtimeConnectionState: "connected",
      },
    );

    const restartButtons = screen.getAllByRole("button", {
      name: "Restart localhost:4310/live?fixture=1#ready",
    });

    const restartBtn = restartButtons[restartButtons.length - 1];

    if (restartBtn === undefined) throw new Error("Expected Restart button");

    fireEvent.click(restartBtn);
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));

    await screen.findByRole("button", {
      name: "localhost:4310/live?fixture=1#ready, Running. Server details",
    });

    popupSlot.unmount();
    chipSlot.unmount();
    await act(async () => {
      popupPending.resolve(empty);
    });
  });
});
