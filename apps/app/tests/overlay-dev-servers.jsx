import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  ComposerDevServers,
  HeaderDevServers,
  resetDevServersCacheForTests,
} from "../../../standalone-plugins/glance/components/dev-servers";
import { serversRealtimeChannel } from "../../../standalone-plugins/glance/contract";
import { installPluginRuntime } from "../src/lib/plugin-frontend";
import {
  assertClipDetected,
  assertReachable,
  escapeAndRestore,
  nextFrame,
  settle,
} from "./overlay-interactions.mjs";

const lateError =
  "The preview port is already in use by another process. Check the project's dev server configuration and choose an available port before starting this preview again.";

function makeShelf(threadId, count) {
  const checkedAt = Date.now();

  return {
    active: Array.from({ length: count }, (_, index) => {
      const port = 4100 + index;

      return {
        preview: {
          id: "fixture-" + port,
          projectId: "fixture",
          threadId,
          environmentId: "fixture",
          hostId: "fixture",
          hostName: "Fixture Mac",
          url: "http://127.0.0.1:" + port,
          remoteUrl: "https://preview.example.invalid/" + port,
          createdAt: checkedAt,
        },
        status: {
          state: count === 2 && index === 0 ? "online" : "stopped",
          checkedAt,
          detail: null,
          runId: null,
        },
        lastObservedOnlineAt: null,
      };
    }),
    recent: null,
  };
}

function installServerTransport(threadId, shelf) {
  const runtime = globalThis.__omnyoPluginRuntime;
  const previous = runtime.pluginSdkApp;
  const listeners = new Set();
  const unexpectedCalls = [];
  let currentShelf = shelf;

  const rpc = {
    async call(method, input) {
      if (method === "servers.read" && input?.threadId === threadId)
        return currentShelf;

      unexpectedCalls.push(method);
      throw new Error("Unexpected Glance fixture RPC " + method);
    },
  };

  runtime.pluginSdkApp = {
    ...previous,
    useComposer: () => ({ scope: { kind: "thread", threadId } }),
    useRpc: () => rpc,
    useRealtimeConnectionState: () => "connected",
    experimental_usePluginId: () => "overlay-fixture-glance",
    experimental_useThreadBootstrapData: () => ({
      status: "ready",
      current: true,
      result: shelf,
    }),
    useRealtime(channel, receive) {
      useEffect(() => {
        if (channel !== serversRealtimeChannel)
          throw new Error("Unexpected Glance fixture channel " + channel);

        listeners.add(receive);

        return () => listeners.delete(receive);
      }, [channel, receive]);
    },
  };

  return {
    deliverError() {
      if (!listeners.size)
        throw new Error("Missing Glance realtime subscriber");

      currentShelf = {
        ...shelf,
        active: shelf.active.map((row, index) => ({
          ...row,
          status: {
            ...row.status,
            checkedAt: Date.now(),
            ...(index === 0 ? { state: "conflict", detail: lateError } : {}),
          },
        })),
      };

      for (const receive of listeners)
        receive({ threadId, shelf: currentShelf });
    },
    assertSafe() {
      if (unexpectedCalls.length)
        throw new Error(
          "Unexpected Glance fixture RPC " + unexpectedCalls.join(", "),
        );
    },
    restore() {
      runtime.pluginSdkApp = previous;
      resetDevServersCacheForTests();
    },
  };
}

function findPanel(label) {
  const labeled = document.querySelector(
    `[aria-label="${label}"]:is([role="dialog"], [data-persistent-drawer-content] > div)`,
  );

  return (
    labeled?.closest(
      '[data-omnyo-portaled-overlay][role="dialog"][data-state="open"]',
    ) ?? null
  );
}

export async function measureServerOverlay(ProjectHeader, { compact, count }) {
  installPluginRuntime();
  const threadId = "fixture-dev-servers-" + count;

  const transport = installServerTransport(
    threadId,
    makeShelf(threadId, count),
  );

  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const individual = count === 1;
  const label = individual ? "Dev server localhost:4100" : "Dev servers";
  const hint = () => document.querySelector(".pa-status");

  try {
    root.render(
      <>
        <ProjectHeader>
          {compact && (
            <HeaderDevServers threadId={threadId} isCompactViewport />
          )}
        </ProjectHeader>
        {!compact && (
          <div
            style={{
              position: "fixed",
              right: 24,
              bottom: 8,
              width: 168,
              height: 32,
              overflow: "clip",
              transform: "translateZ(0)",
            }}
          >
            <ComposerDevServers />
          </div>
        )}
      </>,
    );
    await settle();

    const projectAction = node.querySelector(".pa-running");

    if (!projectAction)
      throw new Error("Missing Project Actions progress trigger");

    projectAction.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerType: "mouse",
      }),
    );

    for (let i = 0; i < 80 && !hint(); i++) await nextFrame();
    await settle();

    if (!hint()?.textContent.includes("Step 4 of 4"))
      throw new Error("Missing Project Actions progress hint");

    const openerLabel = compact
      ? '[aria-label="Dev servers, 0 running, 3 total"]'
      : individual
        ? '[aria-label="localhost:4100, Stopped. Server details"]'
        : count === 2
          ? '[aria-label="1 of 2 dev servers running. Show dev servers"]'
          : '[aria-label="0 of 3 dev servers running. Show dev servers"]';

    const opener = node.querySelector(openerLabel);
    assertReachable(opener);
    opener.focus();
    opener.click();

    for (let i = 0; i < 80 && !findPanel(label); i++) await nextFrame();
    await settle();

    const panel = findPanel(label);

    if (!panel || node.contains(panel) || panel.textContent.includes(lateError))
      throw new Error("Missing initial Glance dev server overlay " + label);

    if (count === 2) {
      if (document.activeElement !== panel)
        throw new Error("Opening the server list focused an action");

      if (node.querySelector('[aria-label^="Restart localhost:"]'))
        throw new Error("Two servers should share a single composer control");

      for (const name of [
        "Open localhost:4100",
        "Restart localhost:4100",
        "Restart localhost:4101",
      ]) {
        assertReachable(panel.querySelector(`[aria-label="${name}"]`));
      }
    }

    const last = Array.from(
      panel.querySelectorAll("button:not(:disabled),a[href]"),
    ).at(-1);

    const expectedAction = individual
      ? "Copy URL"
      : `Copy URL for localhost:${4100 + count - 1}`;

    if (
      (last?.getAttribute("aria-label") ?? last?.textContent) !== expectedAction
    )
      throw new Error("Missing last Glance action " + expectedAction);

    last.focus({ preventScroll: true });
    transport.deliverError();
    await settle();

    const message = Array.from(panel.querySelectorAll("p")).find(
      (element) => element.textContent === lateError,
    );

    if (findPanel(label) !== panel || !message)
      throw new Error("Late dev server error did not update the open overlay");

    if (document.activeElement !== last)
      throw new Error(
        "Late dev server error moved focus from " + expectedAction,
      );

    for (let i = 0; i < 80 && hint()?.dataset.state === "closed"; i++)
      await nextFrame();

    if (hint())
      throw new Error("Project Actions hint persisted above " + label);

    message.scrollIntoView({ block: "nearest", behavior: "instant" });
    await nextFrame();
    assertReachable(message);
    const errorSample = window.inspectGeometry(panel);

    if (errorSample.issues.length)
      throw new Error(
        "Clipped Glance server error " + JSON.stringify(errorSample),
      );

    last.scrollIntoView({ block: "nearest", behavior: "instant" });
    await nextFrame();
    assertReachable(last);
    assertClipDetected(panel);
    const sample = window.inspectGeometry(panel);

    await escapeAndRestore(last, opener);

    if (opener.getAttribute("aria-expanded") !== "false")
      throw new Error("Dev server opener stayed expanded after Escape");

    transport.assertSafe();

    return sample;
  } finally {
    root.unmount();
    node.remove();
    transport.restore();
  }
}
