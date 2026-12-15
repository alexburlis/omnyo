// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, test, vi } from "vitest";
import { scheduleDraft, type ScheduleReview } from "./bot-schedule-contract.js";

installTestPluginRuntime();

const { BotSchedulePanel } = await import("./bot-schedule-panel.js");

afterEach(cleanup);

function mount() {
  const target = {
    projectId: "web",
    assignmentId: "assignment",
    generation: 1,
  };

  const row = {
    automationId: "delayed",
    phase: "active",
    runs: [],
    next: null,
  };

  let review: ScheduleReview;

  const confirm = vi.fn(() =>
    review.draft.source.kind === "job"
      ? {
          ...row,
          automationId: review.draft.source.automationId,
          phase: "handover",
          review,
        }
      : { ...row, review },
  );

  const cancel = vi.fn(() =>
    review.draft.source.kind === "job"
      ? null
      : { ...row, review, phase: "cancelled" },
  );

  renderSlot(
    { component: BotSchedulePanel },
    { projectId: "web", attachments: [{ id: "report", revision: "v3" }] },
    {
      rpc: {
        bot_schedule_list: () => ({
          targets: [{ ...target, name: "Reviewer" }],
          jobs: [
            {
              id: "morning",
              name: "Morning checks",
              mode: "agent",
              trigger: {
                triggerType: "schedule",
                cron: "30 2 * * *",
                timezone: "Europe/Berlin",
              },
            },
          ],
          schedules: [],
          recovery: [],
        }),
        bot_schedule_preview: (input) => {
          const draft = scheduleDraft.parse(input);
          const job = draft.source.kind === "job";
          review = {
            draft,
            name: job ? "Morning checks" : "Private question",
            mode: "agent",
            summary: draft.source.kind === "ask" ? draft.source.question : "",
            trigger: job
              ? {
                  triggerType: "schedule",
                  cron: "30 2 * * *",
                  timezone: "Europe/Berlin",
                }
              : { triggerType: "once", runAt: Date.parse("2026-10-25T00:30Z") },
            jobDigest: "digest",
            revision: "revision",
            activeRun: job ? "previous" : null,
            currentRevision: null,
            current: "Standalone",
            check: null,
            dates: (job ? ["25", "26", "27"] : ["25"]).map((day) => {
              const offset = day === "25" ? "+02:00" : "+01:00";
              const local = "2026-10-" + day + "T02:30";

              return {
                at: Date.parse(local + offset),
                local,
                offset,
                timezone: "Europe/Berlin",
              };
            }),
            access: {
              target,
              ownerId: "owner",
              workspaceId: "workspace",
              botId: "review",
              project: "Web",
              name: "Reviewer",
              audience: "private",
              destination: "Private home",
              roleRevision: 1,
              grantId: "grant",
              grantRevision: 1,
              assignmentRevision: 1,
              executionRevision: 1,
              policyRevision: 1,
              inputGrant: { id: "input-grant", revision: 2 },
              ruleRevision: 1,
              ceiling: "read",
              hostId: "host",
              hostIdentity: "host-key",
              dependencies: [],
              model: {
                providerId: "codex",
                model: "alias",
                reasoningLevel: "medium",
                profileId: null,
                accountId: "account",
                accountRevision: 2,
                launcherRevision: "native",
                allowanceId: "allowance",
                cap: 1,
                included: true,
              },
            },
          };

          return review;
        },
        bot_schedule_confirm: confirm,
        bot_schedule_control: cancel,
      },
    },
  );

  return { confirm, cancel };
}

test("Escape keeps the draft, then schedule and cancel the single private question", async () => {
  const { confirm, cancel } = mount();

  const opener = screen.getByRole("button", {
    name: "Schedules and Ask later",
  });

  fireEvent.click(opener);
  const question = await screen.findByLabelText("Question");
  fireEvent.change(question, { target: { value: "What changed?" } });
  fireEvent.change(screen.getByLabelText("Local date and time"), {
    target: { value: "2026-10-25T02:30" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  const heading = await screen.findByRole("heading", { name: "Ask once?" });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(screen.getByText(/UTC\+02:00/)).toBeTruthy();
  expect(screen.getByText(/Access will be checked again/)).toBeTruthy();
  fireEvent.keyDown(heading, { key: "Escape" });
  expect(question).toHaveProperty("value", "What changed?");
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  fireEvent.click(await screen.findByRole("button", { name: "Schedule once" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel question" }),
  );
  await screen.findByRole("heading", { name: "Question cancelled" });
  expect(confirm).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
  fireEvent.click(
    screen.getByRole("button", { name: "Close schedule review" }),
  );
  expect(document.activeElement).toBe(opener);
});

test("review three dates and cancel the handover while the standalone job is running", async () => {
  const { confirm, cancel } = mount();
  fireEvent.click(
    screen.getByRole("button", { name: "Schedules and Ask later" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Attach existing job" }),
  );
  expect(
    screen.getByRole("option", { name: "Morning checks · agent" }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Existing job"), {
    target: { value: "morning" },
  });
  fireEvent.change(screen.getByLabelText("Time zone"), {
    target: { value: "Europe/Berlin" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  await screen.findByRole("heading", { name: "Attach Morning checks?" });
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual([
    "2026-10-25 02:30 · UTC+02:00 · 2026-10-25 00:30 UTC",
    "2026-10-26 02:30 · UTC+01:00 · 2026-10-26 01:30 UTC",
    "2026-10-27 02:30 · UTC+01:00 · 2026-10-27 01:30 UTC",
  ]);
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Attach schedule" }));
  await screen.findByRole("heading", { name: "The current run is finishing" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel change" }));
  await screen.findByText(/Still standalone/);
  expect(confirm).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
});

test("recover a restricted job without reading the old schedule or resuming it", async () => {
  const target = {
    projectId: "web",
    assignmentId: "a",
    generation: 1,
    name: "Reviewer",
  };

  const control = vi.fn(() => null);

  const list = () => ({
    targets: [target],
    schedules: [],
    jobs: control.mock.calls.length
      ? [
          {
            id: "morning",
            name: "Paused job",
            mode: "agent",
            trigger: {
              triggerType: "schedule",
              cron: "30 2 * * *",
              timezone: "Europe/Berlin",
            },
          },
        ]
      : [],
    recovery: [
      {
        automationId: "morning",
        revision: "v1",
        action: control.mock.calls.length ? "review" : "pause",
      },
    ],
  });

  renderSlot(
    { component: BotSchedulePanel },
    { projectId: "web" },
    { rpc: { bot_schedule_list: list, bot_schedule_control: control } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Schedules and Ask later" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Pause schedule" }),
  );
  expect(control).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "web",
      action: "pause",
      automationId: "morning",
      revision: "v1",
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Review paused schedule" }),
  );
  expect(screen.getByLabelText("Existing job")).toHaveProperty(
    "value",
    "morning",
  );
  expect(screen.getByText(/Past results stay private/)).toBeTruthy();
  expect(control).toHaveBeenCalledTimes(1);
});
