// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { makeTask } from "../../test-fixtures";
import { LinearTriage, type LinearRule, type Triage } from "./linear-triage";
import type { LinearWork } from "./linear-review";

afterEach(cleanup);

const rule: LinearRule = {
  workspace: "Studio",
  teams: ["Web"],
  account: "Triage app",
  assignee: "Mia",
  project: "Web",
  status: "Review",
  enabled: ["entered"],
};

const issue = {
  identifier: "ABC-24",
  team: "Web",
  actor: "Ana",
  assignee: "Mia",
  current: "Review",
  previous: "Doing",
  kind: "entered",
  evidenceAt: "2026-10-10T12:15:00Z",
  url: "https://linear.app/studio/issue/ABC-24",
} as const;

const project = {
  id: "work",
  name: "Website",
  prefix: "ABC",
  linkedAppProjectId: "proj_a",
  createdAt: "today",
  color: "blue",
  folderId: null,
  nextTaskNumber: 25,
};

const task = makeTask({ key: "ABC-24", projectId: "work", ownerUserId: "mia" });

const draft: Extract<Triage, { state: "draft" }> = {
  state: "draft",
  body: "Private observations",
  evidence: issue,
  source: {
    appProjectId: "proj_a",
    assignmentId: "assignment",
    generation: 1,
    bindingRevision: "one",
    audience: "private",
    organizationId: "org",
    issueId: "issue",
    identifier: issue.identifier,
    reference: "ref",
    fingerprint: "fingerprint",
  },
  directory: {
    projects: [
      project,
      { ...project, id: "other", linkedAppProjectId: "proj_b" },
    ],
    tasks: [
      task,
      makeTask({
        id: "unrelated",
        key: "SECRET-1",
        title: "Unrelated",
        projectId: "other",
      }),
    ],
  },
};

const reference = "Linear · ABC-24 · org/issue";

function publication() {
  const call = vi.fn().mockResolvedValueOnce({
    request: "review",
    key: "ABC-24",
    label: "Link to ABC-24",
    project: "Web / Website",
    audience: ["Mia", "Ana"],
    fields: [{ label: "Reference", before: null, after: reference }],
    hold: null,
    assignee: "Mia",
  });

  const work: LinearWork = {
    verify: async () => draft.source,
    directory: async () => draft.directory,
    call,
  };

  render(
    <LinearTriage rule={rule} triage={draft} work={work} refresh={vi.fn()} />,
  );

  return call;
}

async function link() {
  fireEvent.change(screen.getByLabelText("Work item"), {
    target: { value: task.id },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review link" }));

  return screen.findByRole("button", { name: "Link to ABC-24" });
}

it("explains the baseline, holds missing history and offers a private refresh", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);

  const { rerender } = render(
    <LinearTriage
      rule={rule}
      triage={{ state: "baseline" }}
      refresh={refresh}
      work={null}
    />,
  );

  expect(screen.getByRole("status").textContent).toContain("Baseline saved");
  rerender(
    <LinearTriage
      rule={rule}
      triage={{ state: "history", evidence: { ...issue, previous: null } }}
      refresh={refresh}
      work={null}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Verify issue history" }));
  expect(refresh).toHaveBeenCalledOnce();
  rerender(
    <LinearTriage rule={rule} triage={draft} refresh={refresh} work={null} />,
  );
  expect(await screen.findByText("Doing → Review")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("filters hidden tasks, restores focus on Escape, and publishes only the confirmed reference", async () => {
  const call = publication();
  expect(screen.queryByText(/SECRET-1/)).toBeNull();
  expect(screen.getByText(/Possible match · ABC-24/)).toBeTruthy();
  const confirm = await link();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Link to ABC-24" }),
  );
  expect(screen.getByText(reference)).toBeTruthy();
  expect(screen.getByText(/assignee \(Mia\)/)).toBeTruthy();
  fireEvent.keyDown(confirm, { key: "Escape" });
  expect(call).toHaveBeenCalledTimes(1);
  const opener = screen.getByRole("button", { name: "Review link" });
  expect(document.activeElement).toBe(opener);
  expect(call).toHaveBeenCalledWith("workReview", {
    projectId: "work",
    appProjectId: "proj_a",
    action: {
      kind: "link",
      taskId: task.id,
      source: {
        kind: "linear",
        request: draft.source.reference,
        fingerprint: draft.source.fingerprint,
        reference,
      },
    },
  });
  call
    .mockResolvedValueOnce({
      ...(await call.mock.results[0]!.value),
      request: "second",
    })
    .mockResolvedValueOnce({ action: "link", key: "ABC-24", taskId: task.id });
  fireEvent.click(opener);
  fireEvent.click(
    await screen.findByRole("button", { name: "Link to ABC-24" }),
  );
  expect(
    await screen.findByRole("heading", { name: "Linked in Work · ABC-24" }),
  ).toBeTruthy();
  expect(call).toHaveBeenLastCalledWith("workAccept", { request: "second" });
  expect(screen.queryByRole("button")).toBeNull();
});

it("holds an interrupted acceptance until the same Work receipt is complete", async () => {
  const call = publication();
  call.mockRejectedValueOnce(new Error("lost receipt")).mockResolvedValueOnce({
    state: "complete",
    result: { key: "ABC-24", taskId: task.id, action: "link" },
  });
  fireEvent.click(await link());
  fireEvent.click(
    await screen.findByRole("button", { name: "Check Work receipt" }),
  );
  expect(await screen.findByText("Linked in Work · ABC-24")).toBeTruthy();
  expect(call.mock.calls.map((args) => args[0])).toEqual([
    "workReview",
    "workAccept",
    "workReceipt",
  ]);
  expect(call).toHaveBeenLastCalledWith("workReceipt", { request: "review" });
});

it("reviews a new item without including evidence or copying an assignee", async () => {
  const call = vi.fn().mockResolvedValueOnce({
    request: "new",
    key: "ABC-25",
    label: "Create Work item",
    project: "Web / Website",
    audience: ["Mia"],
    fields: [
      { label: "Reference", before: null, after: reference },
      { label: "Title", before: null, after: "Triage ABC-24" },
    ],
    hold: null,
    assignee: "Unassigned",
  });

  const work: LinearWork = {
    verify: async () => draft.source,
    directory: async () => draft.directory,
    call,
  };

  render(
    <LinearTriage rule={rule} triage={draft} work={work} refresh={vi.fn()} />,
  );
  fireEvent.change(screen.getByLabelText("Work item"), {
    target: { value: "new" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review new item" }));
  expect(await screen.findByText("Triage ABC-24")).toBeTruthy();
  expect(call).toHaveBeenCalledWith("workReview", {
    projectId: "work",
    appProjectId: "proj_a",
    action: {
      kind: "create",
      title: "Triage ABC-24",
      source: {
        kind: "linear",
        request: draft.source.reference,
        fingerprint: draft.source.fingerprint,
        reference,
      },
      summary: null,
      owner: null,
      milestone: null,
      proposal: null,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Keep private" }));
  expect(call).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Private observations")).toBeTruthy();
});
