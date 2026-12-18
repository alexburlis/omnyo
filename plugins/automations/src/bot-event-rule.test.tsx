// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RuleReview } from "./bot-event-rule.js";
import { reviewed, scope } from "./bot-event-fixture.js";
import {
  hold,
  level,
  type RuleInput,
  type RuleView,
} from "./bot-event-contract.js";

afterEach(cleanup);

it("shows one pending lookup and lets the user retry a failed search for waits", async () => {
  let reject!: (reason: Error) => void;

  const waits = vi.fn(
    () =>
      new Promise<never>((_, fail) => {
        reject = fail;
      }),
  );

  render(
    <RuleReview target={scope} call={async () => preview()} waits={waits} />,
  );
  fireEvent.click(await screen.findByText(/Advanced · Conditions/));
  const search = screen.getByRole("button", { name: "Find a machine wait" });
  fireEvent.click(search);
  fireEvent.click(search);
  expect(waits).toHaveBeenCalledOnce();
  expect(search.getAttribute("aria-busy")).toBe("true");
  await act(async () => reject(new Error("Unavailable")));
  expect(screen.getByText(/State Machines unavailable/)).toBeTruthy();
  expect(search.hasAttribute("disabled")).toBe(false);
});

it("opens only the active investigation's private intake scope without enabling another rule", async () => {
  const view = {
    ...preview(),
    revision: 3,
    enabledAt: 1000000,
    effective: reviewed("investigate"),
  };

  const call = vi.fn(async () => view);
  const open = vi.fn(async () => {});
  render(<RuleReview target={scope} call={call} reviewIntake={open} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Review GitHub event access" }),
  );
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: scope.projectId,
        scope: expect.objectContaining({
          assignmentId: scope.assignmentId,
          audience: "private",
          operation: "github.events.receive",
          resourceId: "github:44:acme/web#84",
          rule: { id: scope.triggerId, revision: 3 },
        }),
      }),
    ),
  );
  expect(call).toHaveBeenCalledOnce();
});

function preview(): RuleView {
  return {
    target: scope,
    revision: 0,
    enabledAt: null,
    effective: null,
    decision: null,
    lastRevision: null,
    lastReceipt: null,
    status: "Rule off",
    choices: level.options.map((level) => {
      const policy = { ...reviewed(level), edit: null };
      const reason = hold(policy);

      return { level, policy, reason, digest: reason ? null : "b".repeat(64) };
    }),
  };
}

it("keeps a held selection and the effective revision visible, then pauses without enabling a weaker level", async () => {
  const call = vi.fn(async ({ command }: RuleInput) => {
    const view = preview();

    if (command.kind === "enable")
      return {
        ...view,
        revision: 1,
        enabledAt: 1000000,
        effective: reviewed(command.level),
        status: "Waiting for a new matching event.",
      };

    return view;
  });

  render(<RuleReview target={scope} call={call} />);
  const field = await screen.findByRole("combobox", { name: "Response" });
  expect((field as HTMLSelectElement).value).toBe("investigate");
  expect(screen.getAllByRole("status")).toHaveLength(1);
  fireEvent.change(field, { target: { value: "notify" } });
  expect(screen.getByText(/No model starts/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Enable Notify" }));
  await screen.findByText(/Active revision 1/);
  expect(document.activeElement).toBe(field);

  for (const [value, name, problem] of [
    ["fix", "Fix locally", "Grant local edits"],
    ["draft", "Prepare a draft", "publication review"],
  ]) {
    fireEvent.change(field, { target: { value } });
    expect(screen.getByRole("status").textContent).toContain(problem);
    expect(
      screen
        .getByRole("button", { name: "Replace with " + name })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText(/Active revision 1 · Notify/)).toBeTruthy();
  }

  expect(call).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Pause rule" }));
  await waitFor(() => expect(screen.queryByText(/Active revision/)).toBeNull());
  expect(call.mock.calls.at(-1)?.[0].command).toEqual({
    kind: "pause",
    revision: 1,
  });
  expect((field as HTMLSelectElement).value).toBe("draft");
});

it("blocks a repeated enable on an unknown result until a fresh review", async () => {
  const call = vi.fn(async ({ command }: RuleInput) => {
    if (command.kind === "enable") throw new Error("reply lost");

    return preview();
  });

  render(<RuleReview target={scope} call={call} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Enable Investigate" }),
  );
  await screen.findByText(/status unknown/);
  expect(
    screen.queryByRole("button", { name: "Enable Investigate" }),
  ).toBeNull();
  const refresh = screen.getByRole("button", { name: "Refresh rule" });
  expect(document.activeElement).toBe(refresh);
  fireEvent.click(refresh);
  await screen.findByRole("combobox", { name: "Response" });
  expect(call.mock.calls.map(([i]) => i.command.kind)).toEqual([
    "view",
    "enable",
    "view",
  ]);
});

it("keeps the saved gate, focuses invalid bounds and only enables the exact reviewed edit", async () => {
  const gate = { family: "host" as const, target: "host" };

  const call = vi.fn(async (input: RuleInput) => {
    const view = preview();

    for (const choice of view.choices) {
      const options = input.options ?? { gate };
      choice.policy = { ...reviewed(choice.level), options };

      if (choice.level === "fix" && options.edit) {
        choice.reason = null;
        choice.digest = "c".repeat(64);
      }
    }

    return view;
  });

  render(<RuleReview target={scope} call={call} />);
  const response = await screen.findByRole("combobox", { name: "Response" });
  fireEvent.change(response, { target: { value: "fix" } });
  expect(
    (screen.getByLabelText("Assignment host ID") as HTMLInputElement).value,
  ).toBe("host");
  fireEvent.click(screen.getByRole("checkbox"));
  const file = screen.getByLabelText("Repository file");
  fireEvent.change(file, { target: { value: "../x" } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  expect(document.activeElement).toBe(file);
  expect(screen.getByRole("alert").textContent).toMatch(/relative/);
  expect(call).toHaveBeenCalledOnce();
  fireEvent.change(file, { target: { value: "src/web.ts" } });
  const command = screen.getByLabelText(/Test command/);

  for (const value of [
    "pnpm\n\ntest",
    "pnpm\n test",
    Array(65).fill("a").join("\n"),
  ]) {
    fireEvent.change(command, { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(document.activeElement).toBe(command);
    expect(call).toHaveBeenCalledOnce();
  }

  fireEvent.change(screen.getByLabelText(/Test command/), {
    target: { value: "pnpm\ntest" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  await waitFor(() => expect(document.activeElement).toBe(response));
  const enable = screen.getByRole("button", { name: "Enable Fix locally" });
  expect(enable.hasAttribute("disabled")).toBe(false);
  fireEvent.click(enable);
  await waitFor(() => expect(call).toHaveBeenCalledTimes(3));
  expect(call.mock.calls[2]![0]).toMatchObject({
    options: { gate, edit: { file: "src/web.ts", test: ["pnpm", "test"] } },
    command: { kind: "enable", level: "fix", digest: "c".repeat(64) },
  });
});
