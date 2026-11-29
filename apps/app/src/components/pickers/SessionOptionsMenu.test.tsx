// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AvailableModel, ThreadSessionOption } from "@omnyo/domain";
import type { ThreadTimelineSessionOption } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SessionOptionsMenu,
  buildSessionOptionMenuSections,
  declaredSessionOptionViews,
  resolveScopedPickerSessionOptions,
  sessionOptionViewSelections,
  sessionOptionsTriggerLabel,
  splitSessionOptionsByPlacement,
} from "./SessionOptionsMenu";
import type { ModelPickerOption } from "./model-picker-option";
import { expectNonmodalPicker } from "@/test/nonmodal-picker";

const mode: ThreadTimelineSessionOption = {
  type: "select",
  id: "mode",
  label: "Mode",
  description: "How the agent works",
  category: "mode",
  value: "agent",
  pendingValue: null,
  values: [
    { id: "agent", label: "Agent", description: null, group: null },
    { id: "plan", label: "Plan", description: "Read only", group: null },
  ],
};

const web: ThreadTimelineSessionOption = {
  type: "boolean",
  id: "web",
  label: "Web search",
  description: null,
  category: null,
  value: false,
  pendingValue: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("session option placement", () => {
  it("keeps only the mode option in the footer", () => {
    const placed = splitSessionOptionsByPlacement([web, mode]);
    expect(placed.footer.map((option) => option.id)).toEqual(["mode"]);
    expect(placed.picker.map((option) => option.id)).toEqual(["web"]);

    const withoutMode = splitSessionOptionsByPlacement([web, mode], {
      excludeMode: true,
    });

    expect(withoutMode.footer).toEqual([]);
    expect(withoutMode.picker.map((option) => option.id)).toEqual(["web"]);
  });

  it("reads the value each option will have on the next turn", () => {
    expect(
      sessionOptionViewSelections([{ ...mode, pendingValue: "plan" }, web], {
        web: true,
      }),
    ).toEqual({ mode: "plan", web: true });
  });
});

describe("declared session option views", () => {
  const declaredDaybreak: ThreadSessionOption = {
    type: "boolean",
    id: "daybreak",
    label: "Daybreak",
    value: false,
  };

  const declaredDepth: ThreadSessionOption = {
    type: "select",
    id: "depth",
    label: "Search depth",
    value: "shallow",
    values: [
      { id: "shallow", label: "Shallow" },
      { id: "deep", label: "Deep" },
    ],
  };

  it("shows what the user chose before the thread exists", () => {
    expect(
      declaredSessionOptionViews(
        [declaredDaybreak, declaredDepth],
        { daybreak: true, depth: "deep" },
        [],
      ).map((option) => [option.id, option.value, option.pendingValue]),
    ).toEqual([
      ["daybreak", true, null],
      ["depth", "deep", null],
    ]);
  });

  it("shows the selected model's own value for an option the user has not touched", () => {
    expect(
      declaredSessionOptionViews([declaredDaybreak, declaredDepth], {}, [
        { ...declaredDaybreak, value: true, fixed: true },
        { ...declaredDepth, value: "deep" },
      ]).map((option) => [option.id, option.value]),
    ).toEqual([
      ["daybreak", true],
      ["depth", "deep"],
    ]);
  });

  it("ignores a stored choice of the wrong kind", () => {
    expect(
      declaredSessionOptionViews([declaredDaybreak], { daybreak: "yes" }, [])[0]
        ?.value,
    ).toBe(false);
  });
});

describe("session option menu sections", () => {
  it("shows the local choice first, then the server's pending value, then the agent's value", () => {
    const pendingMode = { ...mode, pendingValue: "plan" };
    expect(
      buildSessionOptionMenuSections([mode], {}).map((section) => [
        section.selectedLabel,
        section.appliesOnNextTurn,
      ]),
    ).toEqual([["Agent", false]]);
    expect(
      buildSessionOptionMenuSections([pendingMode], {}).map((section) => [
        section.selectedLabel,
        section.appliesOnNextTurn,
      ]),
    ).toEqual([["Plan", true]]);
    expect(
      buildSessionOptionMenuSections([pendingMode], { mode: "agent" }).map(
        (section) => [section.selectedLabel, section.appliesOnNextTurn],
      ),
    ).toEqual([["Agent", false]]);
  });

  it("names the trigger after the agent's mode, a lone option, or nothing in particular", () => {
    const label = (options: ThreadTimelineSessionOption[]) =>
      sessionOptionsTriggerLabel(buildSessionOptionMenuSections(options, {}));

    expect(label([web, mode])).toBe("Agent");
    expect(label([web])).toBe("Web search: Off");
    expect(label([web, { ...web, id: "brave", label: "Brave" }])).toBe(
      "Options",
    );
  });
});

describe("SessionOptionsMenu", () => {
  it("renders nothing when the agent reports no options", () => {
    const { container } = render(
      <SessionOptionsMenu options={[]} choices={{}} onChange={vi.fn()} />,
    );

    expect(container.innerHTML).toBe("");
  });

  it("keeps the page interactive and closes when focus leaves", async () => {
    render(
      <SessionOptionsMenu
        options={[mode, web]}
        choices={{}}
        onChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Agent options" });
    await expectNonmodalPicker({
      trigger,
      open: () => fireEvent.keyDown(trigger, { key: "Enter" }),
      content: () => screen.queryByRole("menu"),
    });
  });

  it("reports a select choice by value id and a boolean choice as a boolean", async () => {
    const onChange = vi.fn();
    render(
      <SessionOptionsMenu
        options={[mode, web]}
        choices={{}}
        onChange={onChange}
      />,
    );

    const open = () =>
      fireEvent.keyDown(screen.getByRole("button", { name: "Agent options" }), {
        key: "Enter",
      });

    open();
    fireEvent.click(await screen.findByRole("menuitem", { name: /Plan/ }));
    expect(onChange).toHaveBeenLastCalledWith("mode", "plan");

    open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "On" }));
    expect(onChange).toHaveBeenLastCalledWith("web", true);
  });
});

describe("resolveScopedPickerSessionOptions", () => {
  const plannerOption: ThreadTimelineSessionOption = {
    type: "select",
    id: "antigravity_orchestrator_planner",
    label: "Planner",
    description: null,
    category: "orchestrator",
    value: "gemini-4-neon",
    pendingValue: null,
    values: [
      {
        id: "gemini-4-neon",
        label: "Gemini 4 Neon",
        description: null,
        group: null,
      },
      {
        id: "gemini-3.8-flash",
        label: "Gemini 3.8 Flash",
        description: null,
        group: null,
      },
    ],
  };

  const plannerEffortOption: ThreadTimelineSessionOption = {
    type: "select",
    id: "antigravity_orchestrator_planner_effort",
    label: "Planner effort",
    description: null,
    category: "orchestrator",
    value: "xhigh",
    pendingValue: null,
    values: [
      { id: "low", label: "Low", description: null, group: null },
      { id: "medium", label: "Medium", description: null, group: null },
      { id: "high", label: "High", description: null, group: null },
      { id: "xhigh", label: "XHigh", description: null, group: null },
    ],
  };

  const executorOption: ThreadTimelineSessionOption = {
    type: "select",
    id: "antigravity_orchestrator_executor",
    label: "Executor",
    description: null,
    category: "orchestrator",
    value: "gemini-4-carbon",
    pendingValue: null,
    values: [
      {
        id: "gemini-4-carbon",
        label: "Gemini 4 Carbon",
        description: null,
        group: null,
      },
      {
        id: "gemini-3.8-flash",
        label: "Gemini 3.8 Flash",
        description: null,
        group: null,
      },
    ],
  };

  const executorEffortOption: ThreadTimelineSessionOption = {
    type: "select",
    id: "antigravity_orchestrator_executor_effort",
    label: "Executor effort",
    description: null,
    category: "orchestrator",
    value: "xhigh",
    pendingValue: null,
    values: [
      { id: "low", label: "Low", description: null, group: null },
      { id: "medium", label: "Medium", description: null, group: null },
      { id: "high", label: "High", description: null, group: null },
      { id: "xhigh", label: "XHigh", description: null, group: null },
    ],
  };

  const orchestratorModel: AvailableModel = {
    id: "antigravity-orchestrator",
    model: "antigravity-orchestrator",
    displayName: "Orchestrator",
    description: "Plans with one model and executes with another.",
    isDefault: false,
    supportedReasoningEfforts: [],
    defaultReasoningEffort: "high",
    sessionOptions: [
      {
        type: "select",
        id: "antigravity_orchestrator_planner",
        label: "Planner",
        value: "gemini-4-neon",
        values: [],
      },
      {
        type: "select",
        id: "antigravity_orchestrator_planner_effort",
        label: "Planner effort",
        value: "xhigh",
        values: [],
      },
      {
        type: "select",
        id: "antigravity_orchestrator_executor",
        label: "Executor",
        value: "gemini-4-carbon",
        values: [],
      },
      {
        type: "select",
        id: "antigravity_orchestrator_executor_effort",
        label: "Executor effort",
        value: "medium",
        values: [],
      },
    ],
  };

  const standaloneModel: AvailableModel = {
    id: "gemini-4-neon",
    model: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    description: "Gemini 4 Neon",
    isDefault: true,
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: [
      { reasoningEffort: "low", description: "" },
      { reasoningEffort: "xhigh", description: "" },
    ],
  };

  const pickerModelOptions: ModelPickerOption[] = [
    {
      value: "gemini-4-neon",
      label: "Gemini 4 Neon",
      reasoningOptions: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
        { value: "xhigh", label: "XHigh" },
      ],
      defaultReasoningLevel: "high",
      serviceTierOptions: [],
    },
    {
      value: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      reasoningOptions: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
      ],
      defaultReasoningLevel: "high",
      serviceTierOptions: [],
    },
    {
      value: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      reasoningOptions: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
      ],
      defaultReasoningLevel: "medium",
      serviceTierOptions: [],
    },
  ];

  it("hides orchestrator options for non-orchestrator models while keeping general options", () => {
    const result = resolveScopedPickerSessionOptions({
      options: [web, plannerOption, plannerEffortOption],
      activeModel: standaloneModel,
      modelOptions: pickerModelOptions,
      choices: {},
    });

    expect(result.options.map((option) => option.id)).toEqual(["web"]);
  });

  it("constrains planner and executor efforts to each chosen model's supported levels", () => {
    const result = resolveScopedPickerSessionOptions({
      options: [
        web,
        plannerOption,
        plannerEffortOption,
        executorOption,
        executorEffortOption,
      ],
      activeModel: orchestratorModel,
      modelOptions: pickerModelOptions,
      choices: {
        antigravity_orchestrator_planner: "gemini-3.8-flash",
        antigravity_orchestrator_planner_effort: "xhigh",
        antigravity_orchestrator_executor: "gemini-4-carbon",
        antigravity_orchestrator_executor_effort: "high",
      },
    });

    const scopedPlannerEffort = result.options.find(
      (option) => option.id === "antigravity_orchestrator_planner_effort",
    );

    const scopedExecutorEffort = result.options.find(
      (option) => option.id === "antigravity_orchestrator_executor_effort",
    );

    expect(scopedPlannerEffort?.type).toBe("select");
    expect(
      scopedPlannerEffort?.type === "select"
        ? scopedPlannerEffort.values.map((v) => v.id)
        : [],
    ).toEqual(["low", "medium", "high"]);
    expect(scopedPlannerEffort?.value).toBe("high");
    expect(result.choices.antigravity_orchestrator_planner_effort).toBe("high");

    expect(
      scopedExecutorEffort?.type === "select"
        ? scopedExecutorEffort.values.map((v) => v.id)
        : [],
    ).toEqual(["low", "medium"]);
    expect(scopedExecutorEffort?.value).toBe("medium");
    expect(result.choices.antigravity_orchestrator_executor_effort).toBe(
      "medium",
    );
  });
});
