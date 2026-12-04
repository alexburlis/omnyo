import { describe, expect, it } from "vitest";
import { planAcpElicitation } from "./elicitation.js";

function planGeneric(params: unknown) {
  return planAcpElicitation(params, { descriptionIsHeading: false });
}

function planOmp(params: unknown) {
  return planAcpElicitation(params, { descriptionIsHeading: true });
}

function form(properties: Record<string, unknown>, message = "Pick a plan") {
  return {
    sessionId: "s1",
    mode: "form",
    message,
    requestedSchema: { type: "object", properties },
  };
}

function questions(plan: ReturnType<typeof planAcpElicitation>) {
  if (plan.kind !== "questions") {
    throw new Error(`expected questions, got ${JSON.stringify(plan)}`);
  }

  return plan;
}

describe("planAcpElicitation", () => {
  it("turns each field kind into a question and decodes the answers back to typed content", () => {
    const plan = questions(
      planGeneric(
        form({
          strategy: {
            type: "string",
            title: "Strategy",
            description: "How far to go",
            enum: ["conservative", "balanced", "aggressive"],
          },
          targets: {
            type: "array",
            items: {
              anyOf: [
                { const: "web", title: "Web app" },
                { const: "cli", title: "CLI" },
              ],
            },
          },
          dryRun: { type: "boolean" },
          retries: { type: "integer", title: "Retries" },
        }),
      ),
    );

    expect(plan.payload.questions).toEqual([
      {
        id: "strategy",
        prompt: "Pick a plan\n\nStrategy\nHow far to go",
        shortLabel: "Strategy",
        multiSelect: false,
        options: [
          { value: "conservative", label: "conservative" },
          { value: "balanced", label: "balanced" },
          { value: "aggressive", label: "aggressive" },
        ],
        allowFreeText: false,
      },
      {
        id: "targets",
        prompt: "targets",
        shortLabel: "targets",
        multiSelect: true,
        options: [
          { value: "web", label: "Web app" },
          { value: "cli", label: "CLI" },
        ],
        allowFreeText: false,
      },
      {
        id: "dryRun",
        prompt: "dryRun",
        shortLabel: "dryRun",
        multiSelect: false,
        options: [
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ],
        allowFreeText: false,
      },
      {
        id: "retries",
        prompt: "Retries\nEnter a whole number.",
        shortLabel: "Retries",
        multiSelect: false,
        allowFreeText: true,
      },
    ]);

    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: {
          strategy: { selected: ["balanced"] },
          targets: { selected: ["web", "cli"] },
          dryRun: { selected: ["false"] },
          retries: { selected: [], freeText: " 3 " },
        },
      }),
    ).toEqual({
      action: "accept",
      content: {
        strategy: "balanced",
        targets: ["web", "cli"],
        dryRun: false,
        retries: 3,
      },
    });
  });

  it("declines when an answer does not fit its field", () => {
    const plan = questions(planGeneric(form({ retries: { type: "integer" } })));

    for (const freeText of ["many", "2.5"]) {
      expect(
        plan.toResponse({
          kind: "user_answer",
          answers: { retries: { selected: [], freeText } },
        }),
      ).toEqual({ action: "decline" });
    }

    expect(plan.toResponse({ kind: "user_answer", answers: {} })).toEqual({
      action: "decline",
    });
  });

  it("asks for a typed answer when a choice has more options than the card can list, and matches it by value or label", () => {
    const plan = questions(
      planGeneric(
        form({
          branch: {
            type: "string",
            oneOf: ["main", "dev", "release", "hotfix", "next"].map(
              (value) => ({ const: value, title: value.toUpperCase() }),
            ),
          },
        }),
      ),
    );

    expect(plan.payload.questions[0]).toMatchObject({
      allowFreeText: true,
      prompt: "Pick a plan\n\nbranch\nOne of: MAIN, DEV, RELEASE, HOTFIX, NEXT",
    });
    expect(plan.payload.questions[0]?.options).toBeUndefined();
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { branch: { selected: [], freeText: "Hotfix" } },
      }),
    ).toEqual({ action: "accept", content: { branch: "hotfix" } });
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { branch: { selected: [], freeText: "staging" } },
      }),
    ).toEqual({ action: "decline" });
  });

  it("shows a form without fields as accept or decline", () => {
    const plan = questions(planGeneric(form({}, "Deploy now?")));
    expect(plan.payload.questions).toMatchObject([
      {
        prompt: "Deploy now?",
        options: [{ label: "Accept" }, { label: "Decline" }],
      },
    ]);
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { confirm: { selected: ["accept"] } },
      }),
    ).toEqual({ action: "accept", content: {} });
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { confirm: { selected: ["decline"] } },
      }),
    ).toEqual({ action: "decline" });
  });

  it("shows omp's lone question once when it is both the message and the field title", () => {
    const plan = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "What goes into this change?",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "array",
              title: "What goes into this change?",
              description: "Search fixes",
              items: {
                anyOf: [
                  { const: "Quick fixes", title: "Quick fixes" },
                  { const: "Big indexes", title: "Big indexes" },
                ],
              },
            },
          },
        },
      }),
    );

    expect(plan.payload.questions[0]?.prompt).toBe(
      "What goes into this change?\nSearch fixes",
    );
  });

  it("heads omp's question with its field description and keeps each option's description (#7111)", () => {
    const question = "Which color theme should this demo use?";

    const plan = questions(
      planOmp({
        sessionId: "s1",
        mode: "form",
        message: question,
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: question,
              description: "Theme",
              oneOf: [
                {
                  const: "Light",
                  title: "Light",
                  description: "Use a light background and dark text.",
                },
                { const: "Dark", title: "Dark", description: "  " },
              ],
            },
          },
        },
      }),
    );

    expect(plan.payload.questions).toEqual([
      {
        id: "q0",
        prompt: question,
        shortLabel: "Theme",
        multiSelect: false,
        options: [
          {
            value: "Light",
            label: "Light",
            description: "Use a light background and dark text.",
          },
          { value: "Dark", label: "Dark" },
        ],
        allowFreeText: false,
      },
    ]);
  });

  it("refuses forms it cannot show, with the reason", () => {
    expect(planGeneric({ mode: "url", url: "https://example.com" })).toEqual({
      kind: "unsupported",
      reason: 'Omnyo does not offer the "url" elicitation mode',
    });
    expect(
      planGeneric(
        form(
          Object.fromEntries(
            ["a", "b", "c", "d", "e"].map((name) => [name, { type: "string" }]),
          ),
        ),
      ),
    ).toEqual({
      kind: "unsupported",
      reason: "the form has 5 fields and Omnyo shows at most 4",
    });
    expect(planGeneric(form({ nested: { type: "object" } }))).toEqual({
      kind: "unsupported",
      reason: 'Omnyo cannot show the field "nested"',
    });
  });

  it("folds Antigravity companion *_other fields into option questions and strips generic count boilerplate", () => {
    const plan = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "The agent has 2 questions.",
        requestedSchema: {
          type: "object",
          properties: {
            q1: {
              type: "string",
              title: "Which production surfaces should Omnyo 1.0.255 ship to?",
              oneOf: [
                {
                  const: "1",
                  title:
                    "(Recommended) Private Omnyo runtime + Public macOS + Demo",
                },
                { const: "3", title: "Push to origin/main only" },
              ],
            },
            q1_other: {
              type: "string",
              title: "Other",
              description:
                "Optional free-form answer to: Which production surfaces should Omnyo 1.0.255 ship to?",
            },
            q2: {
              type: "string",
              title: "How should we sequence 1.0.255?",
              oneOf: [
                { const: "1", title: "Wait for 1.0.254" },
                { const: "2", title: "Push and supersede 1.0.254 now" },
              ],
            },
            q2_other: {
              type: "string",
              title: "Other",
              description:
                "Optional free-form answer to: How should we sequence 1.0.255?",
            },
          },
        },
      }),
    );

    expect(plan.payload.questions).toEqual([
      {
        id: "q1",
        prompt: "Which production surfaces should Omnyo 1.0.255 ship to?",
        shortLabel: "Which production surfaces should Omnyo 1.0.255 ship to?",
        multiSelect: false,
        options: [
          {
            value: "1",
            label: "(Recommended) Private Omnyo runtime + Public macOS + Demo",
          },
          { value: "3", label: "Push to origin/main only" },
        ],
        allowFreeText: true,
      },
      {
        id: "q2",
        prompt: "How should we sequence 1.0.255?",
        shortLabel: "How should we sequence 1.0.255?",
        multiSelect: false,
        options: [
          { value: "1", label: "Wait for 1.0.254" },
          { value: "2", label: "Push and supersede 1.0.254 now" },
        ],
        allowFreeText: true,
      },
    ]);

    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: {
          q1: { selected: ["3"] },
          q2: { selected: ["1"] },
        },
      }),
    ).toEqual({
      action: "accept",
      content: { q1: "3", q2: "1" },
    });

    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: {
          q1: { selected: [], freeText: "Staging only" },
          q2: { selected: ["1"] },
        },
      }),
    ).toEqual({
      action: "accept",
      content: { q1_other: "Staging only", q2: "1" },
    });
  });

  it("folds companion *_other on multi-select questions and supports options, free text, or both", () => {
    const plan = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "The agent has a question.",
        requestedSchema: {
          type: "object",
          properties: {
            q1: {
              type: "array",
              title: "Which environments?",
              items: {
                anyOf: [
                  { const: "1", title: "Staging" },
                  { const: "2", title: "Production" },
                ],
              },
            },
            q1_other: {
              type: "string",
              title: "Other",
              description: "Optional free-form answer to: Which environments?",
            },
          },
        },
      }),
    );

    expect(plan.payload.questions).toEqual([
      {
        id: "q1",
        prompt: "Which environments?",
        shortLabel: "Which environments?",
        multiSelect: true,
        options: [
          { value: "1", label: "Staging" },
          { value: "2", label: "Production" },
        ],
        allowFreeText: true,
      },
    ]);

    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { q1: { selected: ["1", "2"] } },
      }),
    ).toEqual({ action: "accept", content: { q1: ["1", "2"] } });

    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { q1: { selected: [], freeText: "Custom target" } },
      }),
    ).toEqual({ action: "accept", content: { q1_other: "Custom target" } });

    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { q1: { selected: ["1"], freeText: "Custom target" } },
      }),
    ).toEqual({
      action: "accept",
      content: { q1: ["1"], q1_other: "Custom target" },
    });

    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { q1: { selected: [] } },
      }),
    ).toEqual({ action: "decline" });
  });

  it("counts folded questions against the 4-question limit instead of raw property pairs", () => {
    const buildProperties = (count: number) => {
      const properties: Record<string, unknown> = {};

      for (let i = 1; i <= count; i++) {
        properties[`q${i}`] = {
          type: "string",
          title: `Question ${i}`,
          oneOf: [
            { const: "a", title: "Option A" },
            { const: "b", title: "Option B" },
          ],
        };
        properties[`q${i}_other`] = {
          type: "string",
          title: "Other",
          description: `Optional free-form answer to: Question ${i}`,
        };
      }

      return properties;
    };

    const fourPlan = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "The agent has 4 questions.",
        requestedSchema: { type: "object", properties: buildProperties(4) },
      }),
    );

    expect(fourPlan.payload.questions).toHaveLength(4);
    expect(fourPlan.payload.questions.map((q) => q.id)).toEqual([
      "q1",
      "q2",
      "q3",
      "q4",
    ]);

    expect(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "The agent has 5 questions.",
        requestedSchema: { type: "object", properties: buildProperties(5) },
      }),
    ).toEqual({
      kind: "unsupported",
      reason: "the form has 5 fields and Omnyo shows at most 4",
    });
  });

  it("keeps standalone free-text *_other fields and folds companions regardless of key order", () => {
    const standalone = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "The agent has a question.",
        requestedSchema: {
          type: "object",
          properties: {
            q1_other: {
              type: "string",
              title: "What should the release note say?",
            },
          },
        },
      }),
    );

    expect(standalone.payload.questions).toEqual([
      {
        id: "q1_other",
        prompt: "What should the release note say?",
        shortLabel: "What should the release note say?",
        multiSelect: false,
        allowFreeText: true,
      },
    ]);
    expect(
      standalone.toResponse({
        kind: "user_answer",
        answers: { q1_other: { selected: [], freeText: "Ship fixes" } },
      }),
    ).toEqual({ action: "accept", content: { q1_other: "Ship fixes" } });

    const reversed = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "The agent has a question.",
        requestedSchema: {
          type: "object",
          properties: {
            q1_other: {
              type: "string",
              title: "Other",
              description: "Optional free-form answer to: Pick one",
            },
            q1: {
              type: "string",
              title: "Pick one",
              oneOf: [{ const: "1", title: "One" }],
            },
          },
        },
      }),
    );

    expect(reversed.payload.questions).toHaveLength(1);
    expect(reversed.payload.questions[0]?.id).toBe("q1");
    expect(reversed.payload.questions[0]?.allowFreeText).toBe(true);
  });

  it("supports custom free-text fallback on typedChoice with companion *_other and respects required fields", () => {
    const typedWithOther = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "The agent has a question.",
        requestedSchema: {
          type: "object",
          properties: {
            q1: {
              type: "string",
              title: "Target branch",
              oneOf: ["main", "dev", "release", "hotfix", "next"].map(
                (value) => ({ const: value, title: value.toUpperCase() }),
              ),
            },
            q1_other: {
              type: "string",
              title: "Other",
              description: "Optional free-form answer to: Target branch",
            },
          },
        },
      }),
    );

    expect(typedWithOther.payload.questions[0]).toMatchObject({
      id: "q1",
      allowFreeText: true,
      prompt:
        "Target branch\nOne of: MAIN, DEV, RELEASE, HOTFIX, NEXT (or enter your own answer).",
    });
    expect(
      typedWithOther.toResponse({
        kind: "user_answer",
        answers: { q1: { selected: [], freeText: "Hotfix" } },
      }),
    ).toEqual({ action: "accept", content: { q1: "hotfix" } });
    expect(
      typedWithOther.toResponse({
        kind: "user_answer",
        answers: { q1: { selected: [], freeText: "staging" } },
      }),
    ).toEqual({ action: "accept", content: { q1_other: "staging" } });

    const requiredOther = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "Confirm",
        requestedSchema: {
          type: "object",
          required: ["q1_other"],
          properties: {
            q1: {
              type: "string",
              title: "Option",
              enum: ["a", "b"],
            },
            q1_other: {
              type: "string",
              title: "Other",
              description: "Optional free-form answer to: Option",
            },
          },
        },
      }),
    );

    expect(requiredOther.payload.questions.map((q) => q.id)).toEqual([
      "q1",
      "q1_other",
    ]);

    const requiredPrimary = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "Confirm",
        requestedSchema: {
          type: "object",
          required: ["q1"],
          properties: {
            q1: {
              type: "string",
              title: "Option",
              enum: ["a", "b"],
            },
            q1_other: {
              type: "string",
              title: "Other",
              description: "Optional free-form answer to: Option",
            },
          },
        },
      }),
    );

    expect(requiredPrimary.payload.questions.map((q) => q.id)).toEqual([
      "q1",
      "q1_other",
    ]);
  });
});
