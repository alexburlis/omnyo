import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { Action } from "../contract";
import { ProjectActionsBarView, type ProjectActionsBarViewProps } from "../bar-view";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });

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

function collectText(node: ReactTestInstance): string {
  return node.children
    .map((child) =>
      child instanceof Object && "children" in child ? collectText(child) : String(child),
    )
    .join(" ");
}

function classList(node: ReactTestInstance): string {
  return String(node.props.className ?? "");
}

test("visible action failure renders on the failing action without spawning a More menu", async () => {
  let retriedId: string | null = null;
  let dismissed: { id: string; detail: string | null } | null = null;

  let root: ReactTestRenderer;
  await act(async () => {
    root = create(
      createElement(
        ProjectActionsBarView,
        baseProps({
          snapshot: {
            revision: 1,
            actions: [launchMac, openLanding],
            runs: [
              {
                id: "launch-mac",
                status: "failed",
                detail: "Helper tools failed: missing Xcode",
                url: null,
                startedAt: null,
                activity: null,
              },
            ],
            states: [],
          },
          openErrorActionId: "launch-mac",
          onExecute: (action) => {
            retriedId = action.id;
          },
          onDismissError: (id, detail) => {
            dismissed = { id, detail };
          },
        }),
      ),
    );
  });

  assert.equal(root!.root.findAllByType("details").length, 0);

  const alerts = root!.root.findAll((node) => node.type === "div" && node.props.role === "alert");

  assert.equal(alerts.length, 1);
  assert.match(collectText(alerts[0]!), /Launch Mac failed/);
  assert.match(collectText(alerts[0]!), /Helper tools failed: missing Xcode/);

  const groups = root!.root.findAll(
    (node) => node.type === "div" && classList(node).includes("pa-group"),
  );

  assert.equal(groups.length, 2);
  assert.match(String(groups[0]!.props.className), /\bpa-failed\b/);
  assert.doesNotMatch(String(groups[1]!.props.className), /\bpa-failed\b/);
  assert.equal(groups[0]!.findAll((node) => node.props.role === "alert").length, 1);
  assert.equal(groups[1]!.findAll((node) => node.props.role === "alert").length, 0);

  const retryButton = alerts[0]!.find(
    (node) => node.type === "button" && collectText(node).trim() === "Retry",
  );

  const dismissButton = alerts[0]!.find(
    (node) => node.type === "button" && collectText(node).trim() === "Dismiss",
  );

  await act(async () => {
    retryButton.props.onClick();
    dismissButton.props.onClick();
  });

  assert.equal(retriedId, "launch-mac");
  assert.deepEqual(dismissed, {
    id: "launch-mac",
    detail: "Helper tools failed: missing Xcode",
  });

  await act(async () => {
    root!.unmount();
  });
});

test("More summary shows no error glyph when a visible action failed and only shows it for overflow failures", async () => {
  let root: ReactTestRenderer;
  await act(async () => {
    root = create(
      createElement(
        ProjectActionsBarView,
        baseProps({
          snapshot: {
            revision: 1,
            actions: [launchMac, openLanding, extraTool],
            runs: [
              {
                id: "launch-mac",
                status: "failed",
                detail: "Build failed",
                url: null,
                startedAt: null,
                activity: null,
              },
            ],
            states: [],
          },
        }),
      ),
    );
  });

  const summary = root!.root.findByType("summary");
  assert.equal(summary.findAll((node) => classList(node).includes("pa-glyph-failed")).length, 0);

  await act(async () => {
    root!.update(
      createElement(
        ProjectActionsBarView,
        baseProps({
          snapshot: {
            revision: 1,
            actions: [launchMac, openLanding, extraTool],
            runs: [],
            states: [],
          },
          actionErrors: new Map([["extra-tool", "Omnyo could not open the URL."]]),
        }),
      ),
    );
  });

  assert.equal(
    root!.root.findByType("summary").findAll((node) => classList(node).includes("pa-glyph-failed"))
      .length,
    1,
  );

  await act(async () => {
    root!.unmount();
  });
});
