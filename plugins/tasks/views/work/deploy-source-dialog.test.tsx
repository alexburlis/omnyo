// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DeploySourceCheck,
  WorkSession,
} from "../../shared/work-contract";
import { makeWorkSession, PRIYA } from "../../test-fixtures";
import { deployCheckResultLabel } from "./copy";
import {
  WORK_DIALOG_FOCUS_SCOPE_CLASS,
  WORK_OUTLINE_SOLID_CLASS,
} from "./focus";
import {
  DeploySourceCheckResult,
  DeploySourceDialog,
  type DeploySourceProject,
} from "./deploy-source-dialog";

const mocks = vi.hoisted(() => ({
  session: { data: undefined as WorkSession | undefined },
  list: vi.fn(),
  check: vi.fn(),
  set: vi.fn(),
}));

vi.mock("../../shell/data", () => ({ useWorkSession: () => mocks.session }));

vi.mock("./data", () => ({
  useWorkActions: () => ({
    listDeployEnvironments: mocks.list,
    checkDeploySource: mocks.check,
    setDeploySource: mocks.set,
  }),
}));

const project: DeploySourceProject = {
  projectId: "project_1",
  name: "Atlas",
  source: null,
};

const NOW = Date.parse("2026-12-05T12:00:00.000Z");

beforeEach(() => {
  mocks.session.data = makeWorkSession();
  mocks.list
    .mockReset()
    .mockResolvedValue({ environments: ["production", "preview"] });
  mocks.check.mockReset().mockResolvedValue({
    ok: true,
    environments: ["production"],
    latest: null,
  });
  mocks.set.mockReset().mockResolvedValue({ source: null });
});

afterEach(cleanup);

function setup(selected: DeploySourceProject = project) {
  const saved = vi.fn();
  const changed = vi.fn();
  render(
    <DeploySourceDialog
      open
      project={selected}
      suggestedRepo="example/work"
      onOpenChange={changed}
      onSaved={saved}
    />,
  );

  return { saved, changed };
}

async function save() {
  const environment = screen.getByRole("combobox", { name: "Environment" });
  await waitFor(() => expect(environment.hasAttribute("disabled")).toBe(false));
  fireEvent.click(environment);
  fireEvent.click(await screen.findByRole("option", { name: "production" }));
  const button = screen.getByRole("button", { name: "Check and save" });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
}

describe("Work deploy source dialog", () => {
  it("prefills the repo, loads environments, then checks before saving", async () => {
    const events: string[] = [];
    mocks.check.mockImplementation(async () => {
      events.push("check");

      return { ok: true, environments: ["production"], latest: null };
    });
    mocks.set.mockImplementation(async () => {
      events.push("save");

      return { source: null };
    });
    const callbacks = setup();
    expect(screen.getByRole("textbox", { name: "Repository" })).toHaveProperty(
      "value",
      "example/work",
    );
    await waitFor(() =>
      expect(mocks.list).toHaveBeenCalledWith("example/work"),
    );
    await save();
    await waitFor(() => expect(callbacks.saved).toHaveBeenCalledOnce());
    expect(events).toEqual(["check", "save"]);
    expect(mocks.check).toHaveBeenCalledWith("example/work", "production");
    expect(mocks.set).toHaveBeenCalledWith("project_1", {
      repo: "example/work",
      environment: "production",
    });
    expect(screen.getByRole("status").textContent).toBe(
      "No deployments to production yet.",
    );
    expect(callbacks.changed).toHaveBeenCalledWith(false);
  });

  it.each([
    [
      "not_found",
      "GitHub could not find example/work, or the server's GitHub login cannot read it.",
    ],
    ["no_environment", "example/work has no environment named production."],
  ] as const)("shows exact %s copy without saving", async (reason, message) => {
    mocks.check.mockResolvedValue({
      ok: false,
      reason,
      message: "Internal details must not replace product copy",
    });
    const callbacks = setup();
    await save();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      message,
    );
    expect(mocks.set).not.toHaveBeenCalled();
    expect(callbacks.saved).not.toHaveBeenCalled();
  });

  it("gives its buttons and the shared close button a solid focus outline", () => {
    setup({
      ...project,
      source: { repo: "example/work", environment: "production" },
    });

    for (const name of ["Remove deploy source", "Cancel", "Check and save"])
      expect(
        screen
          .getByRole("button", { name })
          .classList.contains(WORK_OUTLINE_SOLID_CLASS),
      ).toBe(true);

    const close = screen.getByRole("button", { name: "Close" });

    expect(close.parentElement?.getAttribute("role")).toBe("dialog");
    expect(
      close.parentElement?.classList.contains(WORK_DIALOG_FOCUS_SCOPE_CLASS),
    ).toBe(true);
    expect(close.matches("[role=dialog] > button")).toBe(true);
  });

  it("removes an existing source without running a deployment check", async () => {
    const callbacks = setup({
      ...project,
      source: { repo: "example/work", environment: "preview" },
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Remove deploy source" }),
    );
    await waitFor(() => expect(callbacks.saved).toHaveBeenCalledOnce());
    expect(mocks.set).toHaveBeenCalledWith("project_1", null);
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it.each(["member", "loading"] as const)(
    "never lists environments or renders owner controls for %s",
    (state) => {
      mocks.session.data =
        state === "member" ? makeWorkSession(PRIYA) : undefined;
      setup();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(mocks.list).not.toHaveBeenCalled();
      expect(mocks.check).not.toHaveBeenCalled();
      expect(mocks.set).not.toHaveBeenCalled();
    },
  );

  it("shows a rejected check without saving", async () => {
    mocks.check.mockRejectedValue(new Error("Check unavailable"));
    setup();
    await save();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Check unavailable",
    );
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("exposes fixture-only result rendering with no RPC", () => {
    const result: DeploySourceCheck = {
      ok: true,
      environments: ["production"],
      latest: { state: "SUCCESS", createdAt: "2026-12-05T09:00:00.000Z" },
    };

    render(
      <DeploySourceCheckResult
        result={result}
        repo="example/work"
        environment="production"
        now={NOW}
      />,
    );
    expect(screen.getByRole("status")).toHaveProperty(
      "textContent",
      "Found deployments to production. The latest success 3h ago.",
    );
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });
});

describe("deploy check result copy", () => {
  it("keeps a just-now deployment result grammatical", () => {
    expect(
      deployCheckResultLabel(
        {
          ok: true,
          environments: ["production"],
          latest: {
            state: "SUCCESS",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        "o/r",
        "production",
        "just now",
      ),
    ).toBe("Found deployments to production. The latest success just now.");
  });
});
