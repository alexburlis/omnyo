// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { webcrypto } from "node:crypto";
import type { PluginMessageActionContext } from "@omnyo/plugin-sdk/app";
import { afterEach, expect, it, vi } from "vitest";
import {
  PrivateAskPanel,
  PrivateStatusBanner,
  openPrivateAsk,
} from "../bot-home-picker.js";
import { BotHome } from "../bot-home.js";
import type { HomeInspection, HomeDraft } from "./bot-home-contract.js";

const rpc = vi.hoisted(() => ({ call: vi.fn() }));

const navigate = vi.hoisted(() => vi.fn());

vi.mock("@omnyo/plugin-sdk/app", () => ({
  useRpc: () => rpc,
  useComposer: () => ({ scope: { kind: "thread", threadId: "shared" } }),
  experimental_useAppNavigate: () => ({ toPluginPanel: navigate }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  rpc.call.mockReset();
});

const target = { projectId: "web", assignmentId: "a", generation: 1 };

const base: HomeInspection = {
  target,
  name: "Reviewer",
  project: "Web",
  role: "Review checks",
  roleRevision: "r1",
  route: "Codex on Mac",
  usage: "One start",
  hold: null,
  paused: false,
  homeId: null,
  requests: [],
  active: false,
  obligations: [],
};

const selection = {
  kind: "picked" as const,
  threadId: "shared",
  messageId: "message",
  revision: "m1",
  start: 0,
  end: 4,
  digest: "a".repeat(64),
};

it("offers only a private status link in the source chat and clears it after an access change", async () => {
  rpc.call
    .mockResolvedValueOnce([
      { target, name: "Reviewer", project: "Web", hasConversation: true },
    ])
    .mockRejectedValueOnce(new Error("Revoked"));
  render(<PrivateStatusBanner />);

  const button = await screen.findByRole("button", {
    name: "Private status with @Reviewer",
  });

  expect(rpc.call).toHaveBeenCalledWith("bot_home_targets", {
    threadId: "shared",
    statusOnly: true,
  });
  fireEvent.click(button);
  expect(navigate).toHaveBeenCalledWith("automations", {
    subPath: "home/web/a/1",
  });
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(screen.queryByText(/Reviewer/)).toBeNull());
});

it("keeps a selection out of tab history and requires a deliberate recipient pick before preview", async () => {
  vi.stubGlobal("crypto", webcrypto);

  const context = {
    threadId: "shared",
    composer: null,
    selectedText: "private text",
    message: {
      id: "item",
      threadId: "shared",
      role: "assistant" as const,
      sourceSeqEnd: 4,
      experimental_messageSeq: 3,
      text: "not sent private text not sent",
    },
  };

  const openPanel = vi.fn<PluginMessageActionContext["openPanel"]>(() => true);
  expect(await openPrivateAsk({ ...context, openPanel })).toBe(true);
  const params = openPanel.mock.calls[0][0].params!;
  expect(JSON.stringify(params)).not.toContain("private text");
  expect(params).toMatchObject({ start: 9, end: 21, messageId: "3" });
  expect(
    await openPrivateAsk({ ...context, openPanel, selectedText: "not sent" }),
  ).toBe(false);
  expect(openPanel).toHaveBeenCalledTimes(1);
  rpc.call
    .mockResolvedValueOnce([
      { target, name: "Reviewer", project: "Web", hasConversation: false },
    ])
    .mockResolvedValueOnce(base)
    .mockResolvedValueOnce({ excerpt: "private text" });
  render(<PrivateAskPanel threadId="shared" params={params} />);
  const pick = await screen.findByRole("button", { name: /Ask @Reviewer/ });
  expect(rpc.call).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("private text")).toBeNull();
  fireEvent.click(pick);
  await screen.findByText("private text");
  expect(rpc.call.mock.calls.map(([method]) => method)).toEqual([
    "bot_home_targets",
    "bot_home_inspect",
    "bot_home_preview",
  ]);
});

it("shows delivered private scheduled replies in Ask and Activity without starting a chat", async () => {
  rpc.call.mockResolvedValue({
    ...base,
    scheduledReplies: [
      {
        id: "run",
        intended: 1,
        title: "What changed?",
        result: "Reviewed reply",
      },
    ],
  });
  render(<BotHome target={target} />);
  await screen.findByText("Reviewed reply");
  fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
  expect(screen.getByText("What changed?")).toBeTruthy();
  expect(screen.getByText("Reviewed reply")).toBeTruthy();
  expect(rpc.call).toHaveBeenCalledTimes(1);
});

it("removes a picked excerpt, keeps focus and cancels one queued private request", async () => {
  rpc.call.mockImplementation(async (method: string, input: HomeDraft) => {
    if (method === "bot_home_preview") return { excerpt: "private text" };

    if (method === "bot_home_ask")
      return {
        ...base,
        homeId: "home",
        active: true,
        requests: [
          {
            id: "r1",
            requestKey: input.operationKey,
            phase: "queued",
            position: 1,
            question: input.question,
            answer: null,
          },
        ],
      };

    return base;
  });
  render(<BotHome target={target} selection={selection} />);
  await screen.findByText("private text");
  expect(rpc.call).toHaveBeenCalledTimes(2);
  const field = screen.getByRole("textbox");
  fireEvent.click(screen.getByText("Ask privately"));
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "What failed?" } });
  fireEvent.click(screen.getByText("Remove excerpt"));
  expect(screen.queryByText("private text")).toBeNull();
  fireEvent.click(screen.getByText("Ask privately"));
  await screen.findByText(/Queue position 1/);
  expect(rpc.call).toHaveBeenCalledWith(
    "bot_home_ask",
    expect.objectContaining({
      selection: null,
      question: "What failed?",
      target,
    }),
  );
  fireEvent.click(screen.getByText("Cancel question 1"));
  await screen.findByText("Request cancelled.");
  expect(screen.queryByText(/Queue position/)).toBeNull();
});

it("denies unavailable excerpts, clears the previous audience before loading a new project and handles arrow keys", async () => {
  rpc.call.mockResolvedValueOnce(base).mockRejectedValueOnce(new Error("gone"));
  const view = render(<BotHome target={target} selection={selection} />);
  await screen.findByText(/Excerpt unavailable/);
  expect(
    (screen.getByText("Ask privately") as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.keyDown(screen.getByRole("tab", { name: "Ask" }), {
    key: "ArrowRight",
  });
  expect(document.activeElement?.textContent).toBe("Activity");
  rpc.call.mockResolvedValueOnce({ ...base, name: "Other", project: "Mobile" });
  view.rerender(<BotHome target={{ ...target, projectId: "mobile" }} />);
  expect(screen.queryByText(/Reviewer/)).toBeNull();
  await screen.findByText(/Other · Mobile/);
});

it("shows uncertainty and files once, drops the answer on revocation and preserves the draft", async () => {
  const req = {
    id: "r",
    question: "Investigate",
    phase: "completed",
    answer: {
      outcome: "granted answer",
      uncertainty: "not reproduced",
      files: "None",
      evidence: [],
    },
  };

  rpc.call
    .mockResolvedValueOnce({ ...base, requests: [req] })
    .mockResolvedValueOnce({
      ...base,
      requests: [{ id: "r", phase: "restricted", reason: "Review access" }],
    });
  render(<BotHome target={target} />);
  await screen.findByText("granted answer");
  expect(screen.getByText(/not reproduced/)).toBeTruthy();
  const field = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "draft" } });
  fireEvent.click(screen.getByText("Inspect current status"));
  await waitFor(() => expect(screen.queryByText("granted answer")).toBeNull());
  expect(field.value).toBe("draft");
  expect(screen.getAllByRole("status")).toHaveLength(1);
});
