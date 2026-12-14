// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  renderSlot,
  installTestPluginRuntime,
  loadPluginApp,
} from "@omnyo/plugin-sdk/testing/app";
import { readWebhook } from "./webhook-fields.js";
import { connectorOptions } from "./bot-access-contract.js";
import { WebhookSample } from "./bot-webhook-panel.js";
import type { WebhookView, webhookContract } from "./bot-webhook-contract.js";

afterEach(cleanup);

const base: WebhookView = {
  scope: "1".repeat(64),
  projectId: "web",
  actorId: "builder",
  principalId: "owner",
  status: "paused",
  definition: {
    hookId: "release",
    eventType: "release.failed",
    version: 1,
    fields: [{ field: "releaseId", type: "text", parameter: "release" }],
    action: { kind: "state-machine", id: "triage", revision: 4 },
  },
  receiptCount: 0,
  last: null,
};

it("pins the selected automation revision and typed mapping, with no route supplied by the sample", () => {
  const form = new FormData();

  for (const [field, value] of Object.entries({
    automation: "triage",
    actionRevision: "4",
    pinned: "r3",
    connectionId: "ci",
    resourceId: "release",
    accountId: "builder",
    eventType: "release.failed",
    schemaVersion: "1",
    credentialKey: "ci",
    field: "releaseId",
    fieldType: "text",
    parameter: "release",
  }))
    form.append(field, value);
  const draft = readWebhook(form, 1);
  expect(draft).toMatchObject({
    unattended: true,
    audience: "private",
    rule: { id: "installation-ci", revision: 1 },
    connector: {
      actors: ["builder"],
      events: ["release.failed"],
      details: { version: "r3" },
    },
  });
  expect(JSON.parse(draft!.connector.details.definition)).toEqual({
    ...base.definition,
    action: { kind: "automation", id: "triage", revision: 4 },
  });

  const large = {
    ...draft!.connector,
    details: {
      ...draft!.connector.details,
      definition: JSON.stringify({
        ...base.definition,
        fields: Array.from({ length: 32 }, (_, n) => ({
          field: "key" + n,
          type: "integer",
          parameter: "input" + n,
        })),
      }),
    },
  };

  expect(large.details.definition.length).toBeGreaterThan(512);
  expect(connectorOptions.safeParse(large).success).toBe(true);

  for (const oversized of [
    { definition: "x".repeat(8193) },
    { appId: "x".repeat(513) },
  ])
    expect(
      connectorOptions.safeParse({
        ...large,
        details: { ...large.details, ...oversized },
      }).success,
    ).toBe(false);

  form.set("parameter", "hostId");
  expect(readWebhook(form, 1)).toBeUndefined();
});

it.each([
  { last: null, expected: "Unknown", count: 0 },
  {
    last: { at: 1700000000000, outcome: "rejected" as const },
    expected: "Rejected by schema",
    count: 0,
  },
  {
    last: { at: 1700000000000, outcome: "accepted" as const },
    expected: "Accepted for intake",
    count: 3,
  },
])(
  "keeps live evidence $expected separate from sample validation",
  ({ last, expected, count }) => {
    const onKeyDown = vi.fn();
    const view = { ...base, last, receiptCount: count };
    render(
      <div onKeyDown={onKeyDown}>
        <WebhookSample view={view} />
      </div>,
    );
    const editor = screen.getByRole("textbox", { name: "Local JSON sample" });
    const check = screen.getByRole("button", { name: "Check sample locally" });
    const history = screen.getByText(/Last live event/).textContent;
    expect(history).toContain(expected);
    expect(history).toContain("Receipts " + count);
    expect(screen.getByText(/Connection · Paused/)).toBeDefined();
    expect(screen.getByText(/POST .*webhooks\/release/)).toBeDefined();
    expect(
      screen.getByText(/release.failed · v1 · JSON up to 64 KiB/),
    ).toBeDefined();

    const invalid = '{"private":"not-for-notices"}';
    fireEvent.change(editor, { target: { value: invalid } });
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
    fireEvent.click(check);
    expect(screen.getByRole("status").textContent).toContain(
      "Missing releaseId",
    );
    expect(screen.getByRole("status").textContent).not.toContain(
      "not-for-notices",
    );
    expect(document.activeElement).toBe(editor);
    expect(screen.getByDisplayValue(invalid)).toBe(editor);
    fireEvent.click(
      screen.getByRole("button", { name: "Use corrected sample" }),
    );
    expect(document.activeElement).toBe(editor);
    fireEvent.click(check);
    expect(screen.getByRole("status").textContent).toContain(
      "Sample matches v1. Signing and live delivery remain untested.",
    );
    expect(screen.getByText(/Last live event/).textContent).toBe(history);
    expect(screen.getByText(/Connection · Paused/)).toBeDefined();
    fireEvent.change(editor, { target: { value: "{}" } });
    expect(screen.getByRole("status").textContent).toBe("");
  },
);

it("never sends sample contents and preserves the edit across a live refresh", async () => {
  let view = base;
  installTestPluginRuntime();
  const app = await loadPluginApp(() => import("../app.js"));
  let unavailable = false;

  const panel = renderSlot<{ subPath: string }, typeof webhookContract>(
    { component: app.navPanels[0]!.component },
    { subPath: "webhooks/release" },
    {
      rpc: {
        bot_webhook_read: async () => {
          if (unavailable) throw new Error("Access changed");

          return view;
        },
      },
    },
  );

  const editor = await screen.findByRole("textbox", {
    name: "Local JSON sample",
  });

  const sample = '{"releaseId":"local-test"}';
  fireEvent.change(editor, { target: { value: sample } });
  fireEvent.click(screen.getByRole("button", { name: "Check sample locally" }));
  const read = { method: "bot_webhook_read", input: { hookId: "release" } };
  expect(panel.rpcCalls).toEqual([read]);
  view = { ...base, last: { outcome: "rejected", at: 1700000000000 } };
  fireEvent.click(screen.getByRole("button", { name: "Refresh live status" }));
  expect(await screen.findByText(/Rejected by schema/)).toBeDefined();
  expect(screen.getByDisplayValue(sample)).toBe(editor);
  expect(panel.rpcCalls).toEqual([read, read]);
  unavailable = true;
  const refresh = screen.getByRole("button", { name: "Refresh live status" });
  fireEvent.click(refresh);
  expect(await screen.findByText(/Webhook unavailable/)).toBeDefined();
  expect(screen.queryByDisplayValue(sample)).toBeNull();
  unavailable = false;
  fireEvent.click(refresh);
  expect(await screen.findByDisplayValue(sample)).toBeDefined();
  view = { ...base, scope: "2".repeat(64), projectId: "another" };
  fireEvent.click(refresh);
  await screen.findByText(/another · builder/);
  expect(screen.queryByDisplayValue(sample)).toBeNull();
});
