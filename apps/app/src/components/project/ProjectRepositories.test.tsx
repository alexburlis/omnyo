// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  RepositoryAction,
  RepositoryMember,
  RepositoryReport,
} from "@omnyo/server-contract";
import { RepositoryEditor } from "./ProjectRepositories";

const { send, lookup } = vi.hoisted(() => ({ send: vi.fn(), lookup: vi.fn() }));

vi.mock("@/lib/sdk", () => ({ sdk: { environments: { repositories: send } } }));

vi.mock("@/components/dialogs/RemotePathBrowser", () => ({
  RemotePathBrowser: () => null,
}));

vi.mock("@/components/secondary-panel/NewTabFileSearch", () => ({
  NewTabFileSearch: ({
    environmentId,
    onSelect,
  }: {
    environmentId: string;
    onSelect: (selection: unknown) => void;
  }) => (
    <div>
      <input
        aria-label="Find a file"
        onChange={(e) => lookup(environmentId, e.target.value)}
      />
      <button
        onClick={() =>
          onSelect({
            source: "workspace",
            path: "same.txt",
            position: { environmentId },
          })
        }
      >
        same.txt
      </button>
      <button
        onClick={() =>
          onSelect({
            source: "workspace",
            path: "wrong.txt",
            position: { environmentId: "retired" },
          })
        }
      >
        Old result
      </button>
    </div>
  ),
}));

vi.mock("@/lib/mutation-errors", () => ({
  getMutationErrorMessage: () => "Try again",
}));

vi.mock("@/hooks/queries/environment-queries", () => ({
  useEnvironmentPullRequest: () => ({
    data: { outcome: "absent" },
    dataUpdatedAt: 1000,
  }),
  useEnvironmentFilePreview: (id: string) => ({
    data: { kind: "text", content: "file for " + id },
  }),
}));

const member = (label: string): RepositoryMember => ({
  id: label,
  revision: 2,
  state: label === "Client" ? "failed" : "ready",
  checkoutId: label === "Client" ? null : "env-" + label,
  source: "/src/" + label,
  path: "/work/" + label,
  remote: "local",
  base: "main",
  pin: "1".repeat(40),
  branch: "test",
  ownership: label === "Docs" ? "adopt" : "create",
  label,
  error: null,
  updatedAt: 123,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("repository recovery", () => {
  it("selects only the requested member, cancels cleanup and retries one checkout", async () => {
    let members = ["API", "Client", "Docs"].map(member);
    send.mockImplementation(
      async ({
        request: q,
      }: {
        request: RepositoryAction;
      }): Promise<RepositoryReport> => {
        if (q.action === "retry")
          members = members.map((m) =>
            m.id === q.id
              ? { ...m, checkoutId: "env-Client", state: "ready" }
              : m,
          );

        const report = {
          members,
          ready: members.every((m) => m.state === "ready"),
        };

        if (q.action === "inspect" || q.action === "reviewRemoval")
          return {
            ...report,
            token: "t",
            observation: {
              id: q.id,
              dirty: false,
              ahead: 1,
              behind: 0,
              checkedAt: 1,
              branch: "test",
              retain: null,
              head: "1",
            },
          };

        return report;
      },
    );
    render(
      <RepositoryEditor
        projectId="demo"
        environmentId="group"
        hostId="sample"
      />,
    );
    await screen.findByText(/Full task on hold/);

    for (const label of ["API", "Docs"]) {
      fireEvent.click(screen.getByText("Inspect " + label));
      const search = await screen.findByLabelText("Find a file");
      fireEvent.change(search, { target: { value: "same" } });
      fireEvent.click(screen.getByText("Old result"));
      expect(screen.queryByText(/wrong.txt/u)).toBeNull();
      fireEvent.click(screen.getByText("same.txt"));
      expect(lookup).toHaveBeenLastCalledWith("env-" + label, "same");
      expect(screen.getByText("file for env-" + label)).toBeTruthy();
    }

    fireEvent.click(screen.getByText("Review cleanup for API"));
    await screen.findByText("Cancel cleanup");
    expect(
      screen.getByLabelText("Retained repositories").textContent,
    ).toContain("Adopted checkout");
    fireEvent.click(screen.getByText("Cancel cleanup"));
    fireEvent.click(screen.getByText("Retry Client"));
    await screen.findByText(/All repositories ready/);
    expect(
      send.mock.calls.map(([x]) => [x.request.action, x.request.id]),
    ).toEqual([
      ["list", undefined],
      ["inspect", "API"],
      ["inspect", "Docs"],
      ["reviewRemoval", "API"],
      ["retry", "Client"],
    ]);
  });
  it("stops preparation at the in-flight checkout and leaves cleanup to the owner", async () => {
    const rows = ["API", "Client"].map((label) => ({
      ...member(label),
      checkoutId: null,
      state: "planned" as const,
    }));

    let complete!: (report: RepositoryReport) => void;

    const first = new Promise<RepositoryReport>((done) => {
      complete = done;
    });

    send
      .mockResolvedValueOnce({ members: [], ready: false })
      .mockResolvedValueOnce({ members: rows, ready: false, token: "preview" })
      .mockResolvedValueOnce({ members: rows, ready: false })
      .mockReturnValueOnce(first);
    render(
      <RepositoryEditor
        projectId="demo"
        environmentId="group"
        hostId="sample"
      />,
    );
    const preview = await screen.findByText("Preview repositories");

    for (const [index, name] of ["API", "Client"].entries()) {
      for (const [field, value] of [
        ["Label", name],
        ["Source folder", "/src/" + name],
        ["New branch", "topic"],
      ] as const)
        fireEvent.change(screen.getAllByLabelText(field)[index]!, {
          target: { value },
        });
    }

    fireEvent.click(preview);
    fireEvent.click(await screen.findByText("Prepare repositories"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    fireEvent.click(screen.getByText("Stop after current repository"));
    complete({ members: [member("API"), rows[1]!], ready: false });
    await screen.findByText(/Preparation stopped/u);
    expect(screen.getByText("Prepare Client")).toBeTruthy();
    fireEvent.click(screen.getByText("Review cleanup for Client"));
    fireEvent.click(screen.getByText("Cancel cleanup"));
    expect(send.mock.calls.map(([x]) => x.request.action)).toEqual([
      "list",
      "preview",
      "reserve",
      "prepare",
    ]);
  });
  it("keeps a failed preview editable and restores keyboard focus after recovery", async () => {
    send
      .mockResolvedValueOnce({ members: [], ready: false })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        members: [member("API"), member("Client")],
        ready: false,
        token: "test",
      });
    render(
      <RepositoryEditor
        projectId="demo"
        environmentId="group"
        hostId="sample"
      />,
    );
    await screen.findByText("Preview repositories");

    for (const [index, name] of ["API", "Client"].entries()) {
      for (const [field, value] of [
        ["Label", name],
        ["Source folder", "/src/" + name],
        ["New branch", "topic"],
      ] as const) {
        fireEvent.change(screen.getAllByLabelText(field)[index]!, {
          target: { value },
        });
      }
    }

    fireEvent.click(screen.getByText("Preview repositories"));
    await screen.findByText("Try again");
    expect(screen.getByDisplayValue("/src/Client")).toBeTruthy();
    fireEvent.click(screen.getByText("Preview repositories"));
    await screen.findByText("Prepare repositories");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("status")),
    );
    fireEvent.click(screen.getByText("Edit repositories"));
    expect(screen.getByDisplayValue("/src/API")).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(3);
  });
});
