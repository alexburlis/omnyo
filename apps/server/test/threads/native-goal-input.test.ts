import { expect, it } from "vitest";
import type { PromptInput, ProviderInfo } from "@omnyo/domain";
import { nativeGoalInput } from "../../src/services/threads/native-goal-input.js";

const providerWithGoals = (
  id: string,
): Pick<ProviderInfo, "id" | "composerActions"> => ({
  id,
  composerActions: [
    {
      kind: "goal",
      command: { trigger: "/", name: "goal", trailingText: " " },
    },
  ],
});

const prompt = (text: string): PromptInput[] => [
  { type: "text", text, mentions: [] },
];

it.each(["codex", "claude-code"])(
  "routes explicit goal requests for %s",
  (id) => {
    const provider = providerWithGoals(id);

    for (const text of [
      "/goal Pass all tests",
      "Create a goal: Pass all tests",
      "Create a goal to Pass all tests",
    ]) {
      const input = prompt(text);
      expect(
        nativeGoalInput(provider, { input, inputGroups: [input] }),
      ).toEqual({
        input: prompt("/goal Pass all tests"),
        inputGroups: [prompt("/goal Pass all tests")],
      });
      expect(input).toEqual(prompt(text));
    }

    for (const text of [
      "How do I create a goal?",
      "/goals",
      "Explain /goal",
      "Create a goal picker",
    ]) {
      expect(nativeGoalInput(provider, { input: prompt(text) })).toEqual({
        input: prompt(text),
      });
    }
  },
);

it("rejects unsupported commands and ambiguous batches before dispatch", () => {
  expect(() =>
    nativeGoalInput(
      { id: "pi", composerActions: [] },
      { input: prompt("/goal Verify") },
    ),
  ).toThrow(/does not support/);
  expect(() =>
    nativeGoalInput(providerWithGoals("claude-code"), {
      input: prompt("/goal pause"),
    }),
  ).toThrow(/cannot pause/);
  expect(() =>
    nativeGoalInput(providerWithGoals("codex"), {
      input: [...prompt("/goal Verify"), ...prompt("unrelated")],
    }),
  ).toThrow(/by itself/);
  expect(() =>
    nativeGoalInput(providerWithGoals("codex"), {
      input: prompt("create a goal: clear"),
    }),
  ).toThrow(/Give an objective/);
});
