// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createDeferred } from "@omnyo/plugin-sdk/testing";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import {
  parseWorkProof,
  SuggestionInbox,
  SuggestionsPanel,
  type InboxClient,
} from "./bot-suggestion-inbox.js";
import type { Card, Choice, Inbox } from "./bot-suggestion-contract.js";

installTestPluginRuntime();

afterEach(cleanup);

it("forwards only a current Work reference to Automations", () => {
  const proof = { reference: "a".repeat(64), expiresAt: Date.now() + 60_000 };
  expect(parseWorkProof({ ...proof, facts: [{ title: "Private" }] })).toEqual(
    proof,
  );
  expect(() => parseWorkProof({ ...proof, expiresAt: Date.now() })).toThrow();
  expect(() => parseWorkProof({ ...proof, reference: "bad" })).toThrow();
});

const choice: Choice = {
  projectId: "proj_a",
  assignmentId: "a",
  generation: 1,
  profileId: "p",
  name: "Reviewer",
  project: "Project A",
};

function setup() {
  const issue: Card = {
    pin: { key: "k", revision: 1, binding: "b" },
    title: "Build 7",
    reason: "failure",
    change: "Lint failed on abc123",
    observedAt: Date.now(),
    action: "investigate",
    link: "https://github.com/o/r/pull/42",
  };

  const inbox: Inbox = {
    decisions: [
      {
        key: "approve",

        observedAt: issue.observedAt,
        title: "Approve changes",
        action: "open",
        reason: "request",
        change: "Decide",
        link: "/threads/t",
      },
    ],
    suggestions: [issue],
    problems: [],
    expiresAt: Date.now() + 60_000,
    omitted: 1,
    suppressed: 0,
  };

  const client: InboxClient = {
    choices: async () => [choice],
    open: async (target) => ({ inbox, request: { target, work: null } }),
    act: vi.fn(async () => {
      inbox.suggestions = [];
    }),
  };

  render(<SuggestionInbox client={client} choice={choice} />);

  return { client, inbox };
}

it("puts decisions first, explains omissions and returns focus after dismissal", async () => {
  setup();
  await screen.findByText("Build 7");
  expect(screen.getAllByRole("link").map((node) => node.textContent)).toEqual([
    "Approve changes",
    "Build 7",
  ]);
  expect(screen.getAllByRole("status")).toHaveLength(1);
  const summary = screen.getByText("How suggestions are ranked");
  fireEvent.click(summary);
  expect(screen.getByText(/1 more/)).toBeTruthy();
  fireEvent.keyDown(summary, { key: "Escape" });
  expect(document.activeElement).toBe(summary);
  fireEvent.click(
    screen.getByRole("button", { name: /Dismiss this change · Build 7/ }),
  );
  await screen.findByText("Change dismissed for 30 days.");
  expect(screen.queryByText("Build 7")).toBeNull();
  expect(document.activeElement).toBe(screen.getByText("Refresh"));
});

it("removes old titles immediately, ignores a late refresh and restores one current finding", async () => {
  const { client, inbox } = setup();
  await screen.findByText("Build 7");
  const old = client.open;

  const late = createDeferred<Awaited<ReturnType<InboxClient["open"]>>>();

  client.open = () => late.promise;
  fireEvent.click(screen.getByText("Refresh"));
  expect(screen.queryByText("Build 7")).toBeNull();
  client.open = async (target) => ({
    request: { target, work: null },
    inbox: {
      ...inbox,
      problems: ["GitHub"],
      suggestions: [],
      decisions: [],
      omitted: 0,
    },
  });
  fireEvent.click(screen.getByText("Refresh"));
  await screen.findByText(/incomplete · GitHub/);
  late.resolve(await old(choice));
  await waitFor(() => expect(screen.queryByText("Build 7")).toBeNull());
  expect(screen.queryByText(/1 more/)).toBeNull();
  client.open = old;
  fireEvent.click(screen.getByText("Refresh"));
  expect(await screen.findAllByText("Build 7")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /Review private/ })).toBeTruthy();
  expect(client.act).not.toHaveBeenCalled();
});

it("reviews private checks, cancels and recovers a Work result through the original owner RPCs", async () => {
  const work = { reference: "a".repeat(64), expiresAt: Date.now() + 60000 };
  const pin = { key: "s", revision: 2, binding: "b" };

  const check = {
    watchId: "watch",
    head: "b".repeat(40),
    epoch: 1,
    revision: "check",
  };

  const actions: string[] = [];
  let connected = true;

  const slot = renderSlot(
    { component: SuggestionsPanel },
    {},
    {
      projectScope: { projectId: choice.projectId },
      rpc: {
        botSuggestionTargets: () => [choice],
        botSuggestions: (input) => {
          expect(input).toMatchObject({ work });

          return {
            expiresAt: work.expiresAt,
            decisions: [],
            omitted: 0,
            suppressed: 0,
            problems: connected ? [] : ["GitHub"],
            suggestions: connected
              ? [
                  {
                    pin,
                    title: "Lint",
                    change: "Lint failed",
                    observedAt: Date.now(),
                    action: "investigate",
                    reason: "failure",
                    link: "https://github.com/o/r/pull/42",
                    shareable: true,
                  },
                ]
              : [],
          };
        },
        botSuggestionAction: (input) => {
          expect(input).toMatchObject({ pin, work });

          if (
            !connected ||
            (actions.includes("workAccept") &&
              (input as { command: string }).command === "publish")
          )
            throw new Error("Offer closed");

          return {
            state: "review",
            action:
              (input as { command: string }).command === "publish"
                ? "publish"
                : "investigate",
            check,
            destinations: [{ id: "w", name: "Team Web" }],
          };
        },
      },
      sdk: {
        plugins: {
          async callRpc({ pluginId, method, input, outputSchema }) {
            actions.push(method);

            if (method === "privateInvestigation") {
              expect(pluginId).toBe("workspace-github");
              expect(input).toMatchObject({
                ...check,
                action: { kind: "review" },
              });

              return outputSchema.parse({
                kind: "finding",
                bot: "Reviewer",
                project: "Web",
                repo: "o/r",
                prNumber: 42,
                head: check.head,
                checks: [{ name: "Lint", attempt: 1 }],
                evidence: ["Job log"],
                review: {
                  decisionId: "d",
                  model: "m",
                  host: "local",
                  reads: 2,
                  wallMs: 10000,
                  destination: "Detail",
                },
              });
            }

            expect(pluginId).toBe("tasks");

            if (method === "botEvidenceSlice")
              return outputSchema.parse({
                ...work,
                facts: [{ title: "Private" }],
              });

            if (method === "workReview") {
              expect(input).toMatchObject({
                projectId: "w",
                appProjectId: choice.projectId,
                action: {
                  source: { selected: ["check"], suggestion: { pin, work } },
                },
              });

              return outputSchema.parse({
                project: "Team Web",
                key: "WEB-1",
                request: "request",
                audience: ["Owner", "Member"],
                fields: [{ label: "Title", after: "Investigate Lint" }],
                hold: null,
              });
            }

            expect(input).toEqual({ request: "request" });

            if (method === "workAccept") throw new Error("Lost response");

            if (method === "workReceipt")
              return outputSchema.parse({
                state: "complete",
                result: { key: "WEB-1" },
              });
            throw new Error(method);
          },
        },
      },
    },
  );

  fireEvent.click(
    await screen.findByRole("button", { name: /Review private/ }),
  );
  fireEvent.click(await screen.findByText("Review limits"));
  const start = await screen.findByText("Start private investigation");
  expect(screen.getByText(/Read-only · local/)).toBeTruthy();
  expect(document.activeElement?.textContent).toContain(
    "Private investigation",
  );
  fireEvent.keyDown(start, { key: "Escape" });
  fireEvent.click(
    await screen.findByRole("button", { name: /Review sharing/ }),
  );
  const project = await screen.findByLabelText("Work project");
  expect(screen.getByText("Review Work item").hasAttribute("disabled")).toBe(
    true,
  );
  fireEvent.change(project, { target: { value: "w" } });
  fireEvent.click(screen.getByText("Review Work item"));
  expect(await screen.findByText("Visible to Owner, Member")).toBeTruthy();
  expect(actions).not.toContain("workAccept");
  fireEvent.click(screen.getByText("Create Work item"));
  await screen.findByText("Check outcome");
  await slot.behavior.emitRealtime("bot-suggestions-changed", {});
  fireEvent.click(await screen.findByText("Check outcome"));
  expect(await screen.findByText("Open WEB-1")).toBeTruthy();
  expect(actions.filter((a) => a === "workAccept")).toHaveLength(1);
  expect(actions.filter((a) => a === "privateInvestigation")).toHaveLength(1);
  fireEvent.click(screen.getByText("Close"));
  await screen.findByText("Lint");
  fireEvent.click(screen.getByRole("button", { name: /Review private/ }));
  await screen.findByText("Review limits");
  connected = false;
  await slot.behavior.emitRealtime("bot-suggestions-changed", {});
  await screen.findByText(/incomplete · GitHub/);
  expect(screen.queryByText("Lint")).toBeNull();
  connected = true;
  await slot.behavior.emitRealtime("bot-suggestions-changed", {});
  expect(await screen.findAllByText("Lint")).toHaveLength(1);
});
