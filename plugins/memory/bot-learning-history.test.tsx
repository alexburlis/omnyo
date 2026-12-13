// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, render, fireEvent, waitFor } from "@testing-library/react";
import Database from "better-sqlite3";
import { createHash, webcrypto } from "node:crypto";
import type { PluginMessageActionContext } from "@omnyo/plugin-sdk/app";
import type { MemorySelection } from "./bot-memory-contract.js";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { BotLearningHistory } from "./bot-learning-history.js";
import {
  BotMemoryStore,
  botMemoryMigration,
  type MemoryAccess,
} from "./bot-memory.js";
import { createMemoryHandlers } from "./bot-memory-rpc.js";
import { factSchema, type Intent } from "./bot-memory-contract.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const destination = {
  name: "Reviewer",
  project: "Web",
  target: { projectId: "web", assignmentId: "a", generation: 1 },
};

function fixture(
  selection?: (
    a: MemoryAccess,
    pick: MemorySelection,
  ) => { literal: string; observedAt: number } | null,
) {
  const db = new Database(":memory:");
  db.exec(botMemoryMigration);
  const store = new BotMemoryStore(db);

  const access: MemoryAccess = {
    authority: "owner",
    actor: "me",
    revision: "1",
    scope: {
      ...destination.target,
      workspaceId: "workspace",
      botId: "reviewer",
      audience: "me",
      audienceKind: "owner",
      epoch: 1,
    },
    authorized: () => true,
    current: () => true,
    invalidate: vi.fn(),
    uses: () => [{ requestId: "run-1", outcome: "provided", at: 100 }],
  };

  const handlers = createMemoryHandlers(store, {
    ready: () => true,
    selection,
    protectedThread: () => true,
    verifyIntent: () => true,
    destinations: () => [destination.target],
    owner: () => ({
      access,
      name: destination.name,
      project: destination.project,
    }),
  });

  const caller = {
    experimental_caller: { kind: "client" },
    experimental_callerUser: { role: "owner", userId: "me" },
    callerSurface: "app",
    experimental_humanActionContext: {
      ownerInteractive: true,
      ownerAdminInteractive: true,
      sessionId: "me",
      ownerKey: "workspace",
      expiresAt: Date.now() + 100000,
    },
    experimental_signal: new AbortController().signal,
  } as const;

  const call = vi.fn(async (method: keyof typeof handlers, input: never) => {
    expect(input).toStrictEqual(JSON.parse(JSON.stringify(input)));

    return handlers[method](input, caller);
  });

  const client = { call: call as never };
  const props = { destination, client, availability: "ready" as const };

  function save(
    name: string,
    inputs: ReturnType<BotMemoryStore["confirm"]>["heads"] = [],
  ) {
    const fact = factSchema.parse({
      subject: name,
      property: "step",
      kind: "procedure",
      value: "Run " + name,
      summary: name,
      observedAt: 42,
      evidence: [
        {
          issuer: "checks",
          object: name,
          revision: "1",
          authorization: "grant",
          proof: "check",
          digest: "one",
        },
      ],
    });

    const intent: Intent = {
      kind: "learn",
      operation: inputs.length ? "merge" : "save",
      inputs,
      outputs: [{ expected: null, fact }],
      reason: "Verified",
    };

    return store.confirm(
      access,
      crypto.randomUUID(),
      intent,
      store.preview(access, intent).digest,
    );
  }

  return { props, save, call, store, access, caller, handlers };
}

describe("Bot learning history", () => {
  it("keeps unavailable states explicit, reviews setup and never replays missed work", async () => {
    const { props, call, store, access } = fixture();
    const setup = vi.fn();

    const ui = render(
      <BotLearningHistory {...props} availability="missing" setup={setup} />,
    );

    expect(ui.getByText(/not installed/)).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(ui.getByText("Review Memory setup"));
    expect(setup).toHaveBeenCalledOnce();
    ui.rerender(<BotLearningHistory {...props} />);
    await ui.findByText(/No eligible facts/);
    fireEvent.click(ui.getByText("Remember a fact"));
    fireEvent.change(ui.getByLabelText("Subject"), {
      target: { value: "A long project name" },
    });

    for (const availability of [
      "disabled",
      "unsupported",
      "unavailable",
    ] as const) {
      ui.rerender(
        <BotLearningHistory {...props} availability={availability} />,
      );
      expect(ui.getByText(/No missed turns/)).toBeTruthy();
      expect(ui.queryByLabelText("Subject")).toBeNull();
    }

    ui.rerender(<BotLearningHistory {...props} />);
    expect(ui.getByDisplayValue("A long project name")).toBeTruthy();
    expect(store.history(access).total).toBe(0);
    expect(
      call.mock.calls.every(([method]) => method === "botMemoryList"),
    ).toBe(true);
  });
  it("edits one reflection and verifies the receipt after a lost response", async () => {
    const { props, store, access, save, call } = fixture();
    const [expected] = save("Web").heads;
    const fact = store.list(access).items[0]!.fact;

    const candidateId = store.propose(
      { ...access, authority: "proposer" },
      {
        kind: "learn",
        operation: "save",
        inputs: [],
        outputs: [
          { expected: expected!, fact: { ...fact, tags: ["needs-review"] } },
        ],
        reason: "Check observed build",
      },
      "reflection",
      "apply-web",
    );

    expect(candidateId).toBe("apply-web");
    const ui = render(<BotLearningHistory {...props} />);

    const edit = await ui.findByRole("button", {
      name: "Edit proposal for Web",
    });

    expect(ui.getByText("Source · checks · Web · 1")).toBeTruthy();
    edit.focus();
    fireEvent.click(edit);
    const field = ui.getByLabelText("Proposed value 1");
    fireEvent.change(field, { target: { value: "  " } });
    fireEvent.click(ui.getByText("Review edits"));
    expect(document.activeElement).toBe(field);
    expect(ui.getByRole("alert").textContent).toContain("400");
    fireEvent.change(field, { target: { value: "Run the web tests" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).toBe(edit);
    fireEvent.click(edit);
    expect(ui.getByDisplayValue("Run the web tests")).toBeTruthy();
    fireEvent.click(ui.getByText("Review edits"));
    const apply = await ui.findByRole("button", { name: "Accept proposal" });
    expect(ui.getByText("Owner edited proposal")).toBeTruthy();
    const deliver = call.getMockImplementation()!;
    call.mockImplementationOnce(async (method, input) => {
      await deliver(method, input);
      throw new Error("Missing acknowledgement");
    });
    fireEvent.click(apply);
    fireEvent.click(await ui.findByRole("button", { name: "Check receipt" }));
    await ui.findByText(/Knowledge updated/);
    expect(
      call.mock.calls.filter(([m]) => m === "botMemoryConfirm"),
    ).toHaveLength(1);
    expect(store.list(access).items[0]!.fact).toMatchObject({
      value: "Run the web tests",
      summary: "Run the web tests",
      evidence: fact.evidence,
      tags: ["needs-review"],
    });
    fireEvent.click(await ui.findByRole("button", { name: "Undo" }));
    fireEvent.click(await ui.findByRole("button", { name: "Revert change" }));
    await waitFor(() =>
      expect(store.list(access).items[0]!.fact.value).toBe("Run Web"),
    );
  });
  it("uses arrows and Escape to review a merge, returns focus and commits once", async () => {
    const { props, save, store, access } = fixture();
    const A = save("c1");
    const B = save("b4");
    save("c2");
    save("c3", [...A.heads, ...B.heads]);

    const ui = render(
      <div style={{ width: 360 }}>
        <BotLearningHistory {...props} />
      </div>,
    );

    await ui.findByText("c3 · step v1");
    fireEvent.keyDown(ui.getByRole("tab", { name: "Knowledge" }), {
      key: "ArrowRight",
    });
    fireEvent.change(ui.getByLabelText("Subject or keyword"), {
      target: { value: "c1" },
    });
    fireEvent.click(
      await ui.findByRole("button", { name: "History for c1 · step v1" }),
    );
    await ui.findAllByText(/Provided to run-1/);

    const trigger = ui.getByRole("button", {
      name: "Revert change c1 · step v1",
    });

    trigger.focus();
    fireEvent.click(trigger);
    const title = await ui.findByRole("heading", { name: "Revert change?" });
    expect(document.activeElement).toBe(title);
    expect(ui.getByText("Unchanged · c2")).toBeTruthy();
    expect(ui.getByText(/withdrawn · c3/)).toBeTruthy();
    expect(ui.getByText(/active · b4/)).toBeTruthy();
    fireEvent.keyDown(title, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(
      store
        .list(access)
        .items.map((v) => v.fact.subject)
        .sort(),
    ).toEqual(["c2", "c3"]);
    fireEvent.click(trigger);
    fireEvent.click(await ui.findByRole("button", { name: "Revert change" }));
    await ui.findByText(/Knowledge updated/);
    expect(
      store
        .list(access)
        .items.map((v) => v.fact.subject)
        .sort(),
    ).toEqual(["b4", "c2"]);
    fireEvent.click(ui.getByText("Back to History"));
    expect(ui.getByDisplayValue("c1")).toBeTruthy();
  });
  it("preserves an acknowledged edit across a lost response and checks the receipt without resending", async () => {
    const { props, call, store, access } = fixture();
    const ui = render(<BotLearningHistory {...props} />);
    await ui.findByText(/No eligible facts/);
    fireEvent.click(ui.getByText("Remember a fact"));

    for (const name of ["Subject", "Property", "Value", "Summary", "Reason"])
      fireEvent.change(ui.getByLabelText(name), {
        target: { value: name + " example" },
      });
    fireEvent.click(ui.getByText("Review change"));
    await ui.findByRole("heading", { name: "Remember?" });
    const deliver = call.getMockImplementation()!;
    call.mockImplementationOnce(async (method, input) => {
      await deliver(method, input);
      throw new Error("lost");
    });
    fireEvent.click(ui.getByRole("button", { name: "Remember" }));
    fireEvent.click(await ui.findByRole("button", { name: "Check receipt" }));
    await ui.findByText("Learned · v1");
    expect(store.history(access).total).toBe(1);
    expect(
      call.mock.calls.filter(([m]) => m === "botMemoryConfirm"),
    ).toHaveLength(1);
  });
});

describe("registered bot knowledge panel", () => {
  it("navigates from settings, preserves drafts on disconnect and drops revoked content", async () => {
    const app = await loadPluginApp(() => import("./app"));
    const { save, handlers, caller, access } = fixture();
    save("ci");

    const settings = renderSlot(
      app.settingsSections[0]!,
      {},
      { rpc: { listMemories: () => ({ memories: [] }) } },
    );

    fireEvent.click(
      await settings.findByRole("button", { name: "Bot knowledge" }),
    );
    expect(settings.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "knowledge",
    });
    const panel = app.navPanels.find((p) => p.path === "knowledge")!;

    const rpc = {
      botLearningSettings: () => ({
        revision: 0,
        canChange: true,
        allowed: {
          remember: true,
          automatic: true,
          recall: true,
          reflection: false,
        },
        effective: {
          remember: true,
          automatic: false,
          recall: true,
          reflection: false,
        },
      }),
      botMemoryTargets: () => handlers.botMemoryTargets(null, caller),
      botMemoryList: (input: unknown) =>
        handlers.botMemoryList(input as never, caller),
    };

    const list = renderSlot(panel, { subPath: "" }, { rpc });
    fireEvent.click(
      await list.findByRole("button", { name: "Reviewer · Web" }),
    );
    expect(list.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "knowledge",
      options: { subPath: "web/a/1" },
    });
    list.unmount();
    const view = renderSlot(panel, { subPath: "web/a/1" }, { rpc });
    await view.findByText("ci · step v1");
    fireEvent.click(view.getByText("Remember a fact"));
    fireEvent.change(view.getByLabelText("Subject"), {
      target: { value: "unsaved" },
    });
    await view.behavior.setRealtimeConnectionState("reconnecting");
    expect(view.queryByLabelText("Subject")).toBeNull();
    await view.behavior.setRealtimeConnectionState("connected");
    await view.findByDisplayValue("unsaved");
    access.current = () => false;
    await view.behavior.emitRealtime("bot-knowledge-changed", {});
    await view.findByText(/Check Memory and your assignment access/);
    expect(view.queryByDisplayValue("unsaved")).toBeNull();
    expect(view.queryByText("ci · step v1")).toBeNull();
  });
  it.each([
    "web/a/2",
    "other/a/1",
    "web/other/1",
    "web/a/01",
    "web/a/1/extra/path",
  ])("refuses stale or malformed destination %s", async (subPath) => {
    const app = await loadPluginApp(() => import("./app"));

    const view = renderSlot(
      app.navPanels.find((p) => p.path === "knowledge")!,
      { subPath },
      { rpc: { botMemoryTargets: () => [destination] } },
    );

    await view.findByText(/assignment changed/);
    expect(view.inspection.rpcCalls.map((c) => c.method)).toEqual([
      "botMemoryTargets",
    ]);
  });
});

async function selectedMessage(selectedText: string | undefined) {
  vi.stubGlobal("crypto", webcrypto);
  const app = await loadPluginApp(() => import("./app"));
  const text = "surrounding detail \u{1F9EA} run pnpm test surrounding detail";
  const openPanel = vi.fn<PluginMessageActionContext["openPanel"]>(() => true);
  const threadId = "chat";
  await app.messageActions
    .find((a) => a.id === "remember-selection")!
    .run({
      threadId,
      message: {
        id: "m",
        threadId,
        text,
        role: "assistant",
        experimental_messageSeq: 3,
        sourceSeqEnd: 9,
      },
      composer: null,
      selectedText,
      openPanel,
    });
  const args = openPanel.mock.calls[0]![0];
  const panel = app.threadPanelActions.find((a) => a.id === args.actionId)!;

  return { panel, props: { threadId, params: args.params ?? null }, text };
}

it.each([
  undefined,
  "surrounding detail",
  " run pnpm test",
  "absent",
  "x".repeat(401),
])(
  "rejects ambiguous or invalid text without opening a destination",
  async (selectedText) => {
    const { panel, props } = await selectedMessage(selectedText);
    expect(props.params).toBeNull();
    const ui = renderSlot(panel, props);
    expect(ui.getByText(/occur only once/)).toBeTruthy();
    expect(ui.inspection.rpcCalls).toEqual([]);
  },
);

it("previews only a verified span, checks a lost response and undoes the saved revision in place", async () => {
  const literal = "run pnpm test";
  const { panel, props, text } = await selectedMessage(literal);
  const start = text.indexOf(literal);
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");

  const selection = {
    threadId: "chat",
    messageId: "3",
    revision: sha(text),
    start,
    end: start + literal.length,
    digest: sha(literal),
  };

  expect(props.params).toEqual(selection);

  const { handlers, caller, access, store } = fixture((_, picked) => {
    expect(picked).toEqual(selection);

    return { literal, observedAt: 100 };
  });

  const calls = Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      (input: unknown) => handler(input as never, caller),
    ]),
  );

  const remember = vi.fn(async (input: unknown) => {
    await calls.botMemoryRemember!(input);
    throw new Error("Receipt lost");
  });

  const view = renderSlot(panel, props, {
    projectScope: { projectId: "web" },
    rpc: { ...calls, botMemoryRemember: remember },
  });

  const choose = await view.findByRole("button", { name: "Reviewer · Web" });
  expect(view.inspection.rpcCalls.map((c) => c.method)).toEqual([
    "botMemoryTargets",
  ]);
  fireEvent.click(choose);
  await view.findByText(literal);
  expect(view.queryByText(/surrounding detail/)).toBeNull();
  expect(view.getByText(/Reviewer · Web · Private to you/)).toBeTruthy();
  expect(view.getByRole("button", { name: "Remember" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(view.getByLabelText("Subject"), { target: { value: "CI" } });
  fireEvent.change(view.getByLabelText("Property"), {
    target: { value: "Test command" },
  });
  fireEvent.click(view.getByRole("button", { name: "Remember" }));
  fireEvent.click(await view.findByRole("button", { name: "Check receipt" }));
  await view.findByText("Learned · v1");
  expect(remember).toHaveBeenCalledOnce();
  expect(remember).toHaveBeenCalledWith(
    expect.objectContaining({
      target: destination.target,
      selection,
      operationKey: expect.any(String),
      draft: {
        subject: "CI",
        property: "Test command",
        kind: "fact",
        value: literal,
        summary: literal,
        expected: null,
        conditions: "",
        exception: "",
        reason: expect.any(String),
      },
    }),
  );
  expect(store.list(access).items[0]?.fact).toMatchObject({
    value: literal,
    evidence: [
      expect.objectContaining({
        issuer: "chat",
        object: "chat#msg=3",
        revision: selection.revision,
      }),
    ],
  });
  expect(
    view.inspection.rpcCalls.some((c) => c.method === "botMemoryList"),
  ).toBe(false);
  fireEvent.click(view.getByRole("button", { name: "Undo" }));
  fireEvent.click(await view.findByRole("button", { name: "Revert change" }));
  await view.findByText(/Knowledge updated/);
  expect(store.list(access).total).toBe(0);
});

it("drops a stale selection preview and refuses a restored tab in another thread", async () => {
  const { panel, props } = await selectedMessage("run pnpm test");
  const other = renderSlot(panel, { ...props, threadId: "other" });
  expect(other.inspection.rpcCalls).toEqual([]);
  other.unmount();
  let active = true;

  const view = renderSlot(panel, props, {
    rpc: {
      botMemoryTargets: () => [destination],
      botMemorySelection: () => ({
        literal: active ? "run pnpm test" : "different",
      }),
    },
  });

  fireEvent.click(await view.findByText("Reviewer · Web"));
  await view.findByText("run pnpm test");
  active = false;
  await view.behavior.emitRealtime("bot-knowledge-changed", {});
  await view.findByText(/Selection unavailable/);
  expect(view.queryByText("run pnpm test")).toBeNull();
  expect(view.queryByText("Remember")).toBeNull();
});
