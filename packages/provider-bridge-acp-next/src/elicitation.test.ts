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
    const plan = questions(
      planGeneric(form({ retries: { type: "integer" } })),
    );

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
    expect(
      planGeneric({ mode: "url", url: "https://example.com" }),
    ).toEqual({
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
});
