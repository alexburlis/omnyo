// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { WorkItemDetail } from "../../shared/work-contract";
import { makeTask, rpcInput } from "../../test-fixtures";
import { WorkDetail, type WorkDetailProps } from "./detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useWorkActions } from "./data";
import {
  MEMBER_SESSION,
  STORY_MILESTONES,
  STORY_NOW,
  WORK_DETAIL,
  WORK_SESSION,
} from "./story-fixtures";

afterEach(cleanup);

function props(overrides: Partial<WorkDetailProps> = {}): WorkDetailProps {
  return {
    detail: WORK_DETAIL,
    session: WORK_SESSION,
    now: STORY_NOW,
    activity: <p>Fixture activity</p>,
    onClose: vi.fn(),
    onOpenTaskPage: vi.fn(),
    onOpenChat: vi.fn(),
    onOwnerChange: vi.fn(),
    onFollowEvidence: vi.fn(),
    onReviewPr: vi.fn(),
    onLinkPullRequest: vi.fn(),
    milestones: [],
    onMilestoneChange: vi.fn(),
    ...overrides,
  };
}

function tab(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), {
    button: 0,
    ctrlKey: false,
  });
}

function ActionHarness({ detail }: { detail: WorkItemDetail }) {
  const actions = useWorkActions();

  return (
    <WorkDetail
      {...props({ detail })}
      onOwnerChange={async (userId) => {
        await actions.setOwner(detail.id, userId);
      }}
      onFollowEvidence={async () => {
        await actions.followEvidence(detail.id);
      }}
      milestones={STORY_MILESTONES.filter(
        (milestone) => milestone.projectId === detail.projectId,
      )}
      onMilestoneChange={async (milestoneId) => {
        await actions.setMilestone(detail.id, milestoneId);
      }}
    />
  );
}

describe("Work detail", () => {
  it.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "binds lifecycle position %i from stored evidence",
    (lifecycleIndex) => {
      const { container } = render(
        <WorkDetail
          {...props({ detail: { ...WORK_DETAIL, lifecycleIndex } })}
        />,
      );

      const list = screen.getByRole("list", { name: "Lifecycle" });
      expect(list.children).toHaveLength(7);
      const current = container.querySelector('[aria-current="step"]');

      if (lifecycleIndex === 7) expect(current).toBeNull();
      else expect([...list.children].indexOf(current!)).toBe(lifecycleIndex);
    },
  );

  it("keeps dated historical proof separate from an unknown deployment and an intact merge", () => {
    const pr = WORK_DETAIL.pullRequests[0]!;

    const detail: WorkItemDetail = {
      ...WORK_DETAIL,
      deploySource: null,
      pullRequests: [
        {
          ...pr,
          access: "approved",
          state: "merged",
          mergedAt: "2026-03-10T12:00:00Z",
          mergeCommitSha: "a".repeat(40),
        },
      ],
      deploymentHistory: [
        {
          repo: pr.repo,
          number: pr.number,
          status: "historical",
          environment: "production",
          deploymentId: 9,
          mergeSha: "a".repeat(40),
          deploySha: "b".repeat(40),
          ancestry: "descendant",
          deployedAt: "2026-03-11T12:00:00Z",
        },
      ],
    };

    const fixture = props({ detail });
    render(<WorkDetail {...fixture} />);
    expect(screen.getByText(/Deployment unknown · No matching/)).toBeDefined();
    const deployed = screen.getByText(/Previous deployment · production ·/);
    const deployedAt = deployed.querySelector("time");

    expect(deployedAt?.textContent).toBe("269d ago");
    expect(deployedAt?.getAttribute("dateTime")).toBe("2026-03-11T12:00:00Z");
    expect(screen.queryByText(/2026-03-1\d/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Open merge commit/ }));
    expect(fixture.onReviewPr).toHaveBeenCalledWith(
      `https://github.com/${pr.repo}/commit/${"a".repeat(40)}`,
    );
  });
  it("shows the dated review banner and opens the requested PR", () => {
    const fixture = props();
    render(<WorkDetail {...fixture} />);
    expect(screen.getByText("Review requested · 40m ago")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review PR #2210" }));
    expect(fixture.onReviewPr).toHaveBeenCalledWith(
      "https://github.com/example/atlas/pull/2210",
    );
  });

  it("omits a guessed age when the review request time is unknown", () => {
    const review = WORK_DETAIL.needsReview;

    if (!review) throw new Error("Review fixture missing");
    render(
      <WorkDetail
        {...props({
          detail: {
            ...WORK_DETAIL,
            needsReview: { ...review, requestedAt: null },
          },
        })}
      />,
    );
    expect(screen.getByText("Review requested")).toBeTruthy();
  });

  it("disables another person's chat with the exact accessible restriction", async () => {
    const fixture = props({ session: MEMBER_SESSION });
    render(<WorkDetail {...fixture} />, { wrapper: TooltipProvider });
    tab("Chats 1");
    const open = screen.getByRole("button", { name: "Open chat" });
    expect(open.hasAttribute("disabled")).toBe(true);
    fireEvent.click(open);
    expect(fixture.onOpenChat).not.toHaveBeenCalled();

    const restriction = screen.getByLabelText(
      "Only Morgan Reyes can open this chat",
    );

    fireEvent.keyDown(document, { key: "Tab" });
    act(() => restriction.focus());
    expect(
      await screen.findByRole("tooltip", {
        name: "Only Morgan Reyes can open this chat",
      }),
    ).toBeTruthy();
  });

  it("opens a caller-owned chat and never enables a foreign canOpen flag", () => {
    const fixture = props();
    render(<WorkDetail {...fixture} />);
    tab("Chats 1");
    fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
    expect(fixture.onOpenChat).toHaveBeenCalledWith(
      WORK_DETAIL.chats[0]?.threadId,
    );
  });

  it("opens only the assigned item’s verified check in Workspace GitHub", async () => {
    const detail = {
      ...WORK_DETAIL,
      responsibility: {
        bot: "Reviewer",
        human: null,
        proposal: null,
        pending: false,
        resume: null,
        history: [],
      },
    };

    const head = "a".repeat(40);

    const slot = renderSlot(
      { component: ActionHarness },
      { detail },
      {
        rpc: {
          workChoices: () => ({
            profiles: [],
            unavailable: [],
            findings: [
              {
                watchId: "watch",
                head,
                epoch: 1,
                pull: { repo: "acme/web", number: 84 },
                checks: [{ revision: "check", label: "Lint" }],
              },
            ],
          }),
        },
      },
    );

    fireEvent.click(screen.getByText("Investigate privately"));
    fireEvent.click(await screen.findByText(/Review acme\/web #84/));
    expect(
      slot.inspection.rpcCalls.find((c) => c.method === "workChoices")?.input,
    ).toEqual({
      taskId: detail.id,
      projectId: detail.projectId,
      appProjectId: detail.appProjectId,
    });
    expect(slot.inspection.navigateCalls.at(-1)).toMatchObject({
      method: "toPluginPanel",
      options: { subPath: "pulls/acme/web/84/work/" + detail.id },
    });
  });

  it("changes owner through updateTask and clears the owner explicitly", async () => {
    const updates: Record<string, unknown>[] = [];
    renderSlot(
      { component: ActionHarness },
      { detail: WORK_DETAIL },
      {
        rpc: {
          updateTask: (raw: unknown) => {
            updates.push(rpcInput(raw));

            return { task: makeTask({ id: WORK_DETAIL.id }) };
          },
        },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "owner" }));
    fireEvent.click(await screen.findByRole("button", { name: "Priya Shah" }));
    await waitFor(() =>
      expect(updates).toEqual([
        { taskId: WORK_DETAIL.id, ownerUserId: "usr_priya" },
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "owner" }));
    fireEvent.click(await screen.findByRole("button", { name: "No owner" }));
    await waitFor(() =>
      expect(updates[1]).toEqual({ taskId: WORK_DETAIL.id, ownerUserId: null }),
    );
  });

  it("sets and clears the milestone through updateTask", async () => {
    const updates: Record<string, unknown>[] = [];
    renderSlot(
      { component: ActionHarness },
      { detail: WORK_DETAIL },
      {
        rpc: {
          updateTask: (raw: unknown) => {
            updates.push(rpcInput(raw));

            return { task: makeTask({ id: WORK_DETAIL.id }) };
          },
        },
      },
    );
    const select = screen.getByRole("combobox", { name: "Milestone" });
    expect(select.textContent).toContain("Beta");
    fireEvent.click(select);
    fireEvent.click(
      await screen.findByRole("option", { name: "Public launch" }),
    );
    await waitFor(() =>
      expect(updates).toEqual([
        { taskId: WORK_DETAIL.id, milestoneId: STORY_MILESTONES[1]?.id },
      ]),
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Milestone" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "No milestone" }),
    );
    await waitFor(() =>
      expect(updates[1]).toEqual({ taskId: WORK_DETAIL.id, milestoneId: null }),
    );
  });

  it("shows a refused milestone change instead of dropping it", async () => {
    render(
      <WorkDetail
        {...props({
          milestones: STORY_MILESTONES,
          onMilestoneChange: () => {
            throw new Error("Milestone belongs to another project.");
          },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Milestone" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Spring clean" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Milestone belongs to another project.",
    );
  });

  it("follows evidence through setWorkStatusSource", async () => {
    const calls: Record<string, unknown>[] = [];
    renderSlot(
      { component: ActionHarness },
      { detail: { ...WORK_DETAIL, statusSource: "manual" } },
      {
        rpc: {
          setWorkStatusSource: (raw: unknown) => {
            calls.push(rpcInput(raw));

            return { task: makeTask({ id: WORK_DETAIL.id }) };
          },
        },
      },
    );
    expect(screen.getByText("Status set by hand")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Follow evidence" }));
    await waitFor(() =>
      expect(calls).toEqual([{ taskId: WORK_DETAIL.id, source: "derived" }]),
    );
  });

  it("renders PR checks, member-safe approval copy and link actions", async () => {
    const basePr = WORK_DETAIL.pullRequests[0];

    if (!basePr) throw new Error("PR fixture missing");

    const fixture = props({
      session: MEMBER_SESSION,
      detail: {
        ...WORK_DETAIL,
        pullRequests: [
          { ...basePr, access: "not_approved", title: null, state: "unknown" },
        ],
      },
      onApproveRepository: vi.fn(),
    });

    const view = render(<WorkDetail {...fixture} />);
    tab("PR");
    expect(
      screen.getByText(
        "This repository isn't connected to Work. Ask the workspace owner to add it.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Let Work read/ })).toBeNull();
    fireEvent.change(
      screen.getByRole("textbox", { name: "Link a pull request" }),
      { target: { value: "https://github.com/example/work/pull/12" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Link a pull request" }),
    );
    await waitFor(() =>
      expect(fixture.onLinkPullRequest).toHaveBeenCalledWith(
        "https://github.com/example/work/pull/12",
      ),
    );
    view.rerender(<WorkDetail {...props()} />);
    expect(screen.getByText("9 of 9 checks passed")).toBeTruthy();
  });

  it("supports fixture activity without live reads and reports rejected actions", async () => {
    render(
      <WorkDetail
        {...props({
          activity: null,
          detail: { ...WORK_DETAIL, statusSource: "manual" },
          onFollowEvidence: async () => {
            throw new Error("Evidence unavailable");
          },
        })}
      />,
    );
    expect(screen.queryByText("Fixture activity")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Follow evidence" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Evidence unavailable",
    );
  });
});
