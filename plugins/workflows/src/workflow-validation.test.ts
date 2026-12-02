import { describe, expect, it } from "vitest";
import {
  validateWorkflowSource,
  type WorkflowCatalogDependencies,
} from "./workflow-validation.js";

const SOURCE = `export const meta = {
  name: "catalog-test",
  description: "Validate a literal selection",
};
return agent("review", {
  provider: "codex",
  model: "gpt-test",
  reasoningLevel: "medium",
});`;

function catalog(
  overrides: Partial<WorkflowCatalogDependencies> = {},
): WorkflowCatalogDependencies {
  return {
    validateEnvironment: async () => undefined,
    listProviders: async () => [{ id: "codex", available: true }],
    loadModels: async () => ({
      modelLoadError: null,
      selectedOnlyModels: [],
      models: [
        {
          id: "gpt-test",
          model: "gpt-test",
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
        },
      ],
    }),
    ...overrides,
  };
}

describe("workflow validation", () => {
  it.each([
    { requested: "medium", accepted: true },
    { requested: "high", accepted: false },
  ] as const)(
    "accepts only the default for a model without reasoning levels: $requested",
    async ({ requested, accepted }) => {
      const validation = validateWorkflowSource(
        SOURCE.replace(
          'reasoningLevel: "medium"',
          `reasoningLevel: "${requested}"`,
        ),
        "env-1",
        catalog({
          loadModels: async () => ({
            modelLoadError: null,
            selectedOnlyModels: [],
            models: [
              {
                id: "gpt-test",
                model: "gpt-test",
                supportedReasoningEfforts: [],
                defaultReasoningEffort: "medium",
              },
            ],
          }),
        }),
      );

      if (accepted) {
        await expect(validation).resolves.toMatchObject({ valid: true });
      } else {
        await expect(validation).rejects.toThrow("Unsupported reasoning level");
      }
    },
  );

  it("discovers reasoning levels for a model whose levels are unknown", async () => {
    const requests: Array<string | undefined> = [];
    await expect(
      validateWorkflowSource(
        `${SOURCE}\nreturn agent("again", { provider: "codex", model: "gpt-test", reasoningLevel: "high" });`.replace(
          'reasoningLevel: "medium"',
          'reasoningLevel: "high"',
        ),
        "env-1",
        catalog({
          loadModels: async (_environmentId, _providerId, selectedModel) => {
            requests.push(selectedModel);

            return {
              modelLoadError: null,
              selectedOnlyModels: [],
              models: [
                selectedModel === "gpt-test"
                  ? {
                      id: "gpt-test",
                      model: "gpt-test",
                      reasoningDiscovery: "known",
                      defaultReasoningEffort: "medium",
                      supportedReasoningEfforts: [
                        { reasoningEffort: "medium" },
                        { reasoningEffort: "high" },
                      ],
                    }
                  : {
                      id: "gpt-test",
                      model: "gpt-test",
                      reasoningDiscovery: "unknown",
                      defaultReasoningEffort: "medium",
                      supportedReasoningEfforts: [],
                    },
              ],
            };
          },
        }),
      ),
    ).resolves.toMatchObject({ valid: true });
    expect(requests).toEqual(["gpt-test"]);
  });

  it("validates every safely discoverable literal tuple", async () => {
    await expect(
      validateWorkflowSource(SOURCE, "env-1", catalog()),
    ).resolves.toMatchObject({
      valid: true,
      metadata: { name: "catalog-test" },
      literalSelections: [
        {
          provider: "codex",
          model: "gpt-test",
          reasoningLevel: "medium",
        },
      ],
    });
  });

  it("returns canonical phase metadata and validates native display options", async () => {
    const source = `export const meta = {
      name: "phase-validation",
      description: "Validate phases",
      phases: [{ title: "Inspect", detail: "Read first" }, { title: "Verify" }],
    };
    return agent("review", {
      label: "Reader",
      phase: "Inspect",
      schema: { type: "object" },
    });`;

    await expect(
      validateWorkflowSource(source, "env-1", catalog()),
    ).resolves.toMatchObject({
      metadata: {
        phases: [
          { title: "Inspect", detail: "Read first" },
          { title: "Verify", detail: null },
        ],
      },
    });
  });

  it("distinguishes provider, model-load, model, and reasoning failures", async () => {
    await expect(
      validateWorkflowSource(
        SOURCE,
        "env-1",
        catalog({ listProviders: async () => [] }),
      ),
    ).rejects.toThrow("Unavailable provider");
    await expect(
      validateWorkflowSource(
        SOURCE,
        "env-1",
        catalog({
          loadModels: async () => ({
            models: [],
            selectedOnlyModels: [],
            modelLoadError: { providerId: "codex", code: "auth_required" },
          }),
        }),
      ),
    ).rejects.toThrow("Model-load error");
    await expect(
      validateWorkflowSource(
        SOURCE,
        "env-1",
        catalog({
          loadModels: async () => {
            throw new Error("host disconnected");
          },
        }),
      ),
    ).rejects.toThrow("Model-load error for provider codex: host disconnected");
    await expect(
      validateWorkflowSource(
        SOURCE,
        "env-1",
        catalog({
          loadModels: async () => ({
            models: [],
            selectedOnlyModels: [],
            modelLoadError: null,
          }),
        }),
      ),
    ).rejects.toThrow("Model mismatch");
    await expect(
      validateWorkflowSource(
        SOURCE,
        "env-1",
        catalog({
          loadModels: async () => ({
            selectedOnlyModels: [],
            modelLoadError: null,
            models: [
              {
                id: "gpt-test",
                model: "gpt-test",
                defaultReasoningEffort: "high",
                supportedReasoningEfforts: [{ reasoningEffort: "high" }],
              },
            ],
          }),
        }),
      ),
    ).rejects.toThrow("Unsupported reasoning");
  });

  it("accepts selected-only models for explicit literal selections", async () => {
    await expect(
      validateWorkflowSource(
        SOURCE,
        "env-1",
        catalog({
          loadModels: async () => ({
            models: [],
            selectedOnlyModels: [
              {
                id: "gpt-test",
                model: "gpt-test",
                defaultReasoningEffort: "medium",
                supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
              },
            ],
            modelLoadError: null,
          }),
        }),
      ),
    ).resolves.toMatchObject({ valid: true });
  });
});

it("validates literal model selections against their target environments without catalog collisions", async () => {
  const events: string[] = [];

  const source =
    SOURCE.replace("return agent", "await agent") +
    `
    return agent("other", { environmentId: "env-target", provider: "codex", model: "target-model", reasoningLevel: "medium" });`;

  await expect(
    validateWorkflowSource(
      source,
      "env-origin",
      catalog({
        validateEnvironment: async (id) => {
          events.push(`environment:${id}`);
        },
        listProviders: async (id) => {
          events.push(`providers:${id}`);

          return [{ id: "codex", available: true }];
        },
        loadModels: async (id) => ({
          models: [
            {
              id: id === "env-target" ? "target-model" : "gpt-test",
              model: id === "env-target" ? "target-model" : "gpt-test",
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
            },
          ],
          selectedOnlyModels: [],
          modelLoadError: null,
        }),
      }),
    ),
  ).resolves.toMatchObject({ valid: true });
  expect(events).toEqual([
    "environment:env-target",
    "providers:env-origin",
    "providers:env-target",
  ]);
});

it("defers dynamic targets instead of validating their model against the origin", async () => {
  const events: string[] = [];

  const source = SOURCE.replace(
    'provider: "codex",',
    'environmentId: args.environmentId, provider: "codex",',
  );

  await expect(
    validateWorkflowSource(
      source,
      "env-origin",
      catalog({
        listProviders: async (id) => {
          events.push(id);

          return [];
        },
      }),
    ),
  ).resolves.toMatchObject({ valid: true });
  expect(events).toEqual([]);
});

it("rejects an ineligible literal target before loading any model catalog", async () => {
  const events: string[] = [];

  const source = SOURCE.replace(
    'provider: "codex",',
    'environmentId: "wrong-project", provider: "codex",',
  );

  await expect(
    validateWorkflowSource(
      source,
      "env-origin",
      catalog({
        validateEnvironment: async () => {
          throw new Error("different project");
        },
        listProviders: async (id) => {
          events.push(id);

          return [];
        },
      }),
    ),
  ).rejects.toThrow("different project");
  expect(events).toEqual([]);
});

it("rejects literal workflow selections targeting an interactive-only provider", async () => {
  const source = SOURCE.replace(
    'provider: "codex",',
    'provider: "acp-antigravity",',
  );

  await expect(
    validateWorkflowSource(
      source,
      "env-1",
      catalog({
        listProviders: async () => [
          {
            id: "acp-antigravity",
            available: true,
            capabilities: { interactiveOnly: true },
          },
        ],
      }),
    ),
  ).rejects.toThrow(/Interactive-only provider acp-antigravity/u);
});
