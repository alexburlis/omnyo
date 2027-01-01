import "./dom";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createElement, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { Action, Run } from "../contract";
import { usePlacement } from "../placement";
import { ProjectActionsBarView, type ProjectActionsBarViewProps } from "../bar-view";

afterEach(cleanup);

const launchMac: Action = {
  id: "launch-mac",
  label: "Launch Mac",
  kind: "command",
  hostId: "host-a",
  cwd: "/repo",
  argv: ["/bin/bash", "scripts/launch-mac.sh"],
  timeoutMs: 60000,
};

const openLanding: Action = {
  id: "open-landing",
  label: "Open landing",
  kind: "url",
  url: "https://example.com",
};

const extraTool: Action = {
  id: "extra-tool",
  label: "Extra tool",
  kind: "url",
  url: "https://example.com/extra",
};

function baseProps(
  overrides: Partial<ProjectActionsBarViewProps> = {},
): ProjectActionsBarViewProps {
  return {
    compact: false,
    menuOnly: new Set(),
    onMoveToMenu: () => {},
    snapshot: {
      revision: 1,
      actions: [launchMac, openLanding],
      runs: [],
      states: [],
    },
    loadError: null,
    starting: new Map(),
    actionErrors: new Map(),
    dismissedRunFailures: new Map(),
    openErrorActionId: null,
    confirming: null,
    flashing: new Set(),
    now: 10_000,
    onExecute: () => {},
    onForceQuit: () => {},
    onArmStop: () => {},
    onDismissStop: () => {},
    onOpenError: () => {},
    onCloseError: () => {},
    onDismissError: () => {},
    onRefresh: () => {},
    ...overrides,
  };
}

const failed: Run = {
  id: launchMac.id,
  status: "failed",
  detail: "Helper tools failed: missing Xcode",
  url: null,
  startedAt: null,
  activity: null,
};

const running: Run = {
  ...failed,
  status: "running",
  detail: "",
  startedAt: 7000,
  activity: { text: "Launching example", progress: { current: 4, total: 4 } },
};

function bar(props: ProjectActionsBarViewProps) {
  return createElement(TooltipProvider, {
    delayDuration: 0,
    children: createElement(ProjectActionsBarView, props),
  });
}

function actionsWith(run: Run) {
  return { revision: 1, actions: [launchMac, openLanding], runs: [run], states: [] };
}

test("failure is attached to the failing action but floats outside the clipped row", () => {
  let retry: string | undefined;
  let dismissed;

  const { container } = render(
    bar(
      baseProps({
        snapshot: actionsWith(failed),
        openErrorActionId: launchMac.id,
        onExecute: (action) => {
          retry = action.id;
        },
        onDismissError: (id, detail) => {
          dismissed = { id, detail };
        },
      }),
    ),
  );

  assert.equal(screen.queryByLabelText("More project actions"), null);
  const dialog = screen.getByRole("dialog", { name: "Launch Mac failed", hidden: true });
  assert.equal(container.contains(dialog), false);
  assert.ok(dialog.hasAttribute("data-omnyo-portaled-overlay"));
  const launch = screen.getByRole("button", { name: "Launch Mac" });
  assert.equal(launch.getAttribute("aria-controls"), dialog.id);
  assert.ok(launch.closest(".pa-failed"));
  assert.equal(screen.getByRole("button", { name: "Open landing" }).closest(".pa-failed"), null);
  const alert = within(dialog).getByRole("alert", { hidden: true });
  assert.match(alert.textContent ?? "", /Launch Mac failed/);
  assert.ok(alert.textContent?.includes(failed.detail));
  fireEvent.click(within(alert).getByText("Retry"));
  fireEvent.click(within(alert).getByText("Dismiss"));
  assert.equal(retry, launchMac.id);
  assert.deepEqual(dismissed, { id: launchMac.id, detail: failed.detail });
});

test("More signals only overflow failures, opens outside the row and releases focus on Escape", async () => {
  const actions = [launchMac, openLanding, extraTool];

  const { container, rerender } = render(
    bar(baseProps({ snapshot: { ...actionsWith(failed), actions } })),
  );

  const more = screen.getByRole("button", { name: "More project actions" });
  assert.equal(more.querySelector(".pa-glyph-failed"), null);

  rerender(
    bar(
      baseProps({
        snapshot: { revision: 1, actions, runs: [], states: [] },
        actionErrors: new Map([[extraTool.id, "Cannot open"]]),
      }),
    ),
  );
  assert.ok(more.querySelector(".pa-glyph-failed"));
  fireEvent.click(more);
  const panel = screen.getByRole("dialog", { hidden: true });
  assert.equal(container.contains(panel), false);
  assert.ok(within(panel).getByText("Cannot open"));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => assert.ok(!screen.queryByRole("dialog", { hidden: true })));
  await waitFor(() => assert.ok(document.activeElement === more));
});

test("running status stays accessible, yields to a peer and never covers Retry", async () => {
  const props = baseProps({ snapshot: actionsWith(running) });
  const { container, rerender } = render(bar(props));
  const status = screen.getByRole("status");
  assert.ok(status.textContent?.includes("Step 4 of 4"));
  const trigger = screen.getByRole("button", { name: /^Launch Mac/ });
  assert.equal(trigger.getAttribute("aria-describedby"), status.id);
  fireEvent.pointerMove(trigger);
  const hint = await screen.findByRole("tooltip", { hidden: true });
  assert.equal(container.contains(hint), false);
  assert.ok(hint.textContent?.includes("Launching example"));
  rerender(bar({ ...props, snapshot: actionsWith(failed), openErrorActionId: launchMac.id }));
  await waitFor(() => assert.ok(!screen.queryByRole("tooltip", { hidden: true })));
  assert.ok(screen.getByText("Retry"));
});

test("opening a peer removes a running hint and blocks a keyboard hint", async () => {
  render(bar(baseProps({ snapshot: actionsWith(running) })));
  const trigger = screen.getByRole("button", { name: /^Launch Mac/ });
  fireEvent.pointerMove(trigger);
  await screen.findByRole("tooltip", { hidden: true });
  const peer = document.createElement("div");
  peer.setAttribute("role", "dialog");
  peer.setAttribute("data-omnyo-portaled-overlay", "");
  document.body.append(peer);

  try {
    await waitFor(() => assert.ok(!screen.queryByRole("tooltip", { hidden: true })));
    fireEvent.pointerLeave(trigger);
    fireEvent.keyDown(document, { key: "Tab" });
    fireEvent.focus(trigger);
    assert.ok(!screen.queryByRole("tooltip", { hidden: true }));
  } finally {
    peer.remove();
  }
});

test("a late failure preserves an active peer's focus and remains available from its button", async () => {
  const peer = document.createElement("div");
  peer.setAttribute("role", "dialog");
  peer.setAttribute("data-omnyo-portaled-overlay", "");
  peer.tabIndex = -1;
  document.body.append(peer);

  try {
    peer.focus();

    function Failure() {
      const [open, setOpen] = useState<string | null>(launchMac.id);

      return bar(
        baseProps({
          snapshot: actionsWith(failed),
          openErrorActionId: open,
          onOpenError: setOpen,
          onCloseError: () => setOpen(null),
        }),
      );
    }

    render(createElement(Failure));
    const trigger = screen.getByRole("button", { name: "Launch Mac" });
    await waitFor(() => assert.equal(trigger.getAttribute("aria-expanded"), "false"));
    assert.ok(document.activeElement === peer);
    assert.equal(screen.queryByText("Retry"), null);
    peer.remove();
    fireEvent.click(trigger);
    assert.ok(screen.getByText("Retry"));
  } finally {
    peer.remove();
  }
});

test("load errors use the same portal and preserve refresh", () => {
  let refreshed = false;

  const { container } = render(
    bar(
      baseProps({
        snapshot: { revision: 1, actions: [], runs: [], states: [] },
        loadError: "Load unavailable",
        onRefresh: () => {
          refreshed = true;
        },
      }),
    ),
  );

  fireEvent.click(screen.getByLabelText("Project actions failed to load"));
  const alert = screen.getByRole("alert", { hidden: true });
  assert.equal(container.contains(alert), false);
  fireEvent.click(within(alert).getByText("Retry"));
  assert.ok(refreshed);
});

test("idle project buttons stay pinned and move individually to the menu", async () => {
  let moved = "";

  const { rerender, container } = render(
    bar(
      baseProps({
        onMoveToMenu: (id) => {
          moved = id;
        },
      }),
    ),
  );

  const launch = screen.getByRole("button", { name: "Launch Mac" });
  assert.ok(launch.closest('[data-pinned="true"]'));
  fireEvent.contextMenu(launch);
  fireEvent.click(await screen.findByText("Move to ••• menu"));
  assert.equal(moved, launchMac.id);
  rerender(bar(baseProps({ menuOnly: new Set([moved]) })));
  assert.equal(screen.queryByRole("button", { name: "Launch Mac" }), null);
  assert.ok(screen.getByRole("button", { name: "Open landing" }));
  rerender(bar(baseProps({ menuOnly: new Set([moved, openLanding.id]) })));
  assert.equal(container.querySelector(".pa-bar"), null);
});

test("placement syncs across open views, survives remount and stays project-specific", () => {
  const header = renderHook(() => usePlacement("first"));
  const menu = renderHook(() => usePlacement("first"));
  const other = renderHook(() => usePlacement("second"));
  act(() => {
    header.result.current.setMenuOnly("build", true);
  });
  assert.ok(menu.result.current.menuOnly.has("build"));
  assert.equal(other.result.current.menuOnly.size, 0);
  header.unmount();
  const again = renderHook(() => usePlacement("first"));
  assert.ok(again.result.current.menuOnly.has("build"));
  act(() => {
    menu.result.current.setMenuOnly("build", false);
  });
  assert.equal(again.result.current.menuOnly.size, 0);
});
