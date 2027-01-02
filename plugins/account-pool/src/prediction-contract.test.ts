import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  composerPredictionPrompt,
  composerPredictionResultSchema,
  predictionResult,
} from "./prediction-contract.js";

const tags = [
  { id: "fix", description: "Defects and regressions" },
  { id: "build", description: "Features and refactors" },
];

const schemaSchema = z.object({
  properties: z.record(z.string(), z.json()),
  required: z.array(z.string()),
});

function promptSchema(prompt: string) {
  return schemaSchema.parse(
    JSON.parse(prompt.slice(prompt.lastIndexOf("schema: ") + 8, -1)),
  );
}

describe("archive-readiness prediction instructions", () => {
  it("assesses the whole requested outcome without inventing later stages", () => {
    const prompt = composerPredictionPrompt();

    expect(prompt).toContain("delivered with proportionate evidence");
    expect(prompt).toContain("each requested result");
    expect(prompt).toContain("Both completed kinds qualify");
    expect(prompt).toContain("keep the chat open");
    expect(prompt).not.toContain("Only action qualifies for archive");
    expect(prompt).toContain(
      "Use informational for delivered answers, read-only investigations",
    );
    expect(prompt).toContain(
      "earlier commitments, later corrections and agreed scope changes",
    );
    expect(prompt).toContain(
      "unrequested implementation, speculative follow-up",
    );
    expect(prompt).toContain(
      "only if its answer is necessary to complete the existing requested outcome",
    );
    expect(prompt).toContain("A disclosed gap does not close an obligation");
    expect(prompt).toContain("Use open for a known material obligation");
    expect(prompt).toContain("Use unassessed when");
    expect(prompt).toContain("omitted history");
    expect(prompt).not.toContain("implementation is likely to continue");
  });

  it("requires material evidence gaps while preserving proportionate completion", () => {
    const prompt = composerPredictionPrompt();

    expect(prompt).toContain("missing core verification");
    expect(prompt).toContain(
      "A missing screenshot, timed-out test or untested edge does not automatically block",
    );
    expect(prompt).toContain("active or verified as offered");
    expect(prompt).toContain(
      "Owner installation, relaunch or trying an offered update does not by itself keep the chat open",
    );
    expect(prompt).toContain(
      "A legitimate no-suggestion result can verify automatic prediction",
    );
    expect(prompt).toContain(
      "Superseded failures, optional polish and an assistant-proposed next step do not create material work",
    );
    expect(prompt).not.toContain(
      "unless the agent says the requested outcome is not reached",
    );
  });

  it("ignores other chats' changes and requires a concrete completion reason", () => {
    const prompt = composerPredictionPrompt();

    expect(prompt).toContain("Foreign workspace changes never block");
    expect(prompt).toContain(
      "For both completed kinds, give the decisive evidence in reason",
    );
    expect(prompt).toContain(
      "For open, name the material unmet result and concrete next actor/action",
    );
    expect(prompt).toContain(
      "Set recap to one terse plain-English phrase (aim <= 80 characters, at most 140) telling a busy CTO what this chat accomplished, result first",
    );
    expect(prompt).toContain(
      'A "Not ready:" sentence is an agent report to assess against this rule, not an unconditional veto',
    );
  });

  it("requires the model to name an external wait or return null", () => {
    const prompt = composerPredictionPrompt();

    const schema = z
      .object({
        properties: z.object({
          archiveReadiness: z.object({
            properties: z.object({
              kind: z.json(),
              ready: z.json(),
              owner: z.json(),
              reason: z.json(),
              waitingOn: z.json(),
              ask: z.json(),
              recap: z.json(),
            }),
            required: z.array(z.string()),
          }),
        }),
      })
      .parse(JSON.parse(prompt.slice(prompt.lastIndexOf("schema: ") + 8, -1)));

    expect(schema.properties.archiveReadiness.required).toContain("waitingOn");
    expect(schema.properties.archiveReadiness.required).toEqual([
      "kind",
      "ready",
      "objective",
      "owner",
      "reason",
      "waitingOn",
      "ask",
      "recap",
    ]);
    expect(schema.properties.archiveReadiness.properties).toMatchObject({
      kind: {
        type: "string",
        enum: ["action", "informational", "open", "unassessed"],
      },
      ready: { type: "boolean" },
      owner: {
        type: ["string", "null"],
        enum: ["agent", "user", "external", "unknown", null],
      },
      reason: { type: "string", minLength: 1, maxLength: 180 },
    });
    expect(schema.properties.archiveReadiness.properties.ask).toEqual({
      type: ["string", "null"],
      minLength: 1,
      maxLength: 200,
    });
    expect(schema.properties.archiveReadiness.properties.recap).toEqual({
      type: ["string", "null"],
      minLength: 1,
      maxLength: 140,
    });
    expect(schema.properties.archiveReadiness.properties.waitingOn).toEqual({
      type: ["string", "null"],
      maxLength: 120,
    });
    expect(prompt).toContain(
      "set kind to open and waitingOn to a short noun phrase",
    );
    expect(prompt).toContain(
      "Decisions, approvals, access and work still owed by the user or agent are not external waits",
    );
  });
});

describe("required suggestion", () => {
  const required = composerPredictionPrompt([], true);
  const optional = composerPredictionPrompt();

  const assessment = {
    kind: "open",
    ready: false,
    owner: "user",
    reason: "Delivery waits on the release request.",
    waitingOn: null,
    ask: "Request the release.",
    recap: null,
  };

  const output = (
    suggestion: string | null,
    noSuggestionReason: string | null,
  ) =>
    JSON.stringify({
      suggestion,
      noSuggestionReason,
      archiveReadiness: assessment,
    });

  it("makes a nonempty reply part of the required schema", () => {
    expect(promptSchema(required).properties).toMatchObject({
      suggestion: { type: "string", minLength: 1 },
    });
    expect(promptSchema(optional).properties).toMatchObject({
      suggestion: { type: ["string", "null"] },
      noSuggestionReason: { type: ["string", "null"] },
    });
    expect(required).toContain("Never set suggestion to null.");
    expect(required).not.toContain("When suggestion is null or blank");
  });

  it.each([
    ["a missing reply", output(null, "The release needs Alex's approval.")],
    ["a blank reply", output("  ", null)],
  ])("rejects %s when a reply is required", (_, value) => {
    expect(() => predictionResult(value, [], true)).toThrow(
      "invalid prediction",
    );
    expect(
      predictionResult(output("Ship the release.", null), [], true).text,
    ).toBe("Ship the release.");
  });

  it.each([
    ["the required", required],
    ["the optional", optional],
  ])(
    "lets %s prompt ask for the approval the chat awaits instead of omitting it",
    (_, prompt) => {
      expect(prompt).not.toContain("or the work is complete");
      expect(prompt).not.toContain("Never let the suggestion grant authority");
      expect(prompt).toContain(
        "it may ask for the approval or decision the assistant is waiting on",
      );
      expect(prompt).toContain("Do not repeat the user's latest request");
    },
  );

  it("favors a useful reply even when the user has a decision to make", () => {
    for (const prompt of [optional, required]) {
      expect(prompt).toContain("Default to one useful draft");
      expect(prompt).toContain("recommendation");
      expect(prompt).toContain("last verified result");
      expect(prompt).toContain("retry limit");
    }
  });

  it("keeps a useful question and its follow-through in one draft", () => {
    for (const prompt of [optional, required]) {
      expect(prompt).toContain(
        "Keep a question when its answer changes what to do",
      );
      expect(prompt).toContain("In the same draft");
      expect(prompt).toContain("use the result");
      expect(prompt).not.toContain("only when a direct instruction cannot");
    }
  });

  it("allows silence for owned work and for a goal with no useful follow-up", () => {
    expect(optional).toContain("already owns the next step");
    expect(optional).toContain("no meaningful next step");

    for (const prompt of [optional, required]) {
      expect(prompt).toContain("fix the root cause");
      expect(prompt).toContain("verify");
      expect(prompt).toContain("Never draft a choice on their behalf");
    }

    expect(required).toContain(
      "does not change how you assess archive readiness",
    );
  });
});

describe("type-of-work tag prediction", () => {
  it("leaves the prompt without a tag when no tags are offered", () => {
    const prompt = composerPredictionPrompt([]);

    expect(prompt).toBe(composerPredictionPrompt());
    expect(prompt).not.toContain("choose the one tag");
    expect(promptSchema(prompt).required).toEqual([
      "suggestion",
      "noSuggestionReason",
      "archiveReadiness",
    ]);
  });

  it("requires one offered tag id or null when tags are offered", () => {
    const prompt = composerPredictionPrompt(tags);

    expect(prompt).toContain(
      "choose the one tag that best describes the type of work in this chat",
    );
    expect(prompt).toContain(JSON.stringify(tags));
    expect(promptSchema(prompt).required).toEqual([
      "suggestion",
      "noSuggestionReason",
      "archiveReadiness",
      "tag",
    ]);
    expect(promptSchema(prompt).properties.tag).toEqual({
      type: ["string", "null"],
      enum: ["fix", "build", null],
    });
  });

  it("accepts host results from before tags", () => {
    expect(
      composerPredictionResultSchema.parse({
        text: null,
        promptVersion: "older-v1",
        archiveReadiness: null,
      }),
    ).not.toHaveProperty("tag");
  });
});

describe("assessment ask and recap compatibility", () => {
  const legacy = {
    ready: false,
    reason: "A decision remains.",
    waitingOn: null,
  };

  const payload = (archiveReadiness: unknown) =>
    JSON.stringify({
      suggestion: null,
      noSuggestionReason: "The user must decide.",
      archiveReadiness,
    });

  it.each([
    { kind: "action", ready: true },
    { kind: "action", ready: false },
    { kind: "informational", ready: true },
    { kind: "informational", ready: false },
  ])(
    "separates delivered $kind from archive preference $ready",
    ({ kind, ready }) => {
      const delivered = {
        kind,
        ready,
        objective: {
          goal: "Analyze the delay",
          status: "fulfilled",
          commitments: [
            {
              requestSeq: 1,
              task: "Analyze the delay",
              status: "verified",
              evidence: "Checked the recording",
              referenceSeq: null,
            },
          ],
        },
        reason: "Checked the recording.",
        recap: "Analyzed the delay.",
        ask: null,
        waitingOn: null,
      };

      const result = predictionResult(
        payload({ ...delivered, owner: null }),
        [],
      );

      expect(result.archiveReadiness).toEqual(delivered);
      expect(
        composerPredictionResultSchema.parse({
          ...result,
          promptVersion: "current",
        }).archiveReadiness,
      ).toEqual(delivered);
    },
  );

  it.each([
    {
      kind: "open",
      owner: "agent",
      reason: "The agent must verify the live result.",
    },
    {
      kind: "open",
      owner: "user",
      reason: "A decision remains.",
      ask: "Choose the destination.",
    },
    {
      kind: "open",
      owner: "external",
      reason: "The review is pending.",
      waitingOn: "Store review",
    },
    {
      kind: "unassessed",
      owner: "unknown",
      reason: "The original request is missing.",
    },
  ])("never recommends archiving $kind work owned by $owner", (fields) => {
    const result = predictionResult(payload({ ...fields, ready: true }), []);

    expect(result.archiveReadiness).toEqual({
      ready: false,
      recap: null,
      ask: null,
      waitingOn: null,
      ...fields,
    });
    expect(
      composerPredictionResultSchema.parse({
        ...result,
        promptVersion: "current",
      }).archiveReadiness,
    ).toEqual(result.archiveReadiness);
  });

  it("preserves uncertainty without inventing user input or an external dependency", () => {
    const unresolved = { ...legacy, owner: null, kind: "open" };
    expect(
      predictionResult(payload(unresolved), []).archiveReadiness,
    ).toMatchObject({
      kind: "open",
      owner: "unknown",
      ready: false,
      waitingOn: null,
      ask: null,
    });
    expect(
      predictionResult(
        payload({
          ...unresolved,
          kind: "unassessed",
          ask: "Decide.",
          waitingOn: "Approval",
        }),
        [],
      ).archiveReadiness,
    ).toMatchObject({
      kind: "unassessed",
      owner: "unknown",
      ready: false,
      waitingOn: null,
      ask: null,
    });
  });

  it.each([undefined, "ongoing", "uncertain"])(
    "withholds a turn-only answer (%s)",
    (status) => {
      const result = predictionResult(
        payload({
          kind: "informational",
          ready: true,
          reason: "Calculated costs",
          owner: null,
          objective: status && { goal: "Plan the campaign", status },
        }),
        [],
      );

      expect(result.archiveReadiness?.ready).toBe(false);
    },
  );

  it("reads older host results but requires classification in new model output", () => {
    const expected = { ...legacy, ask: null, recap: null };
    expect(
      composerPredictionResultSchema.parse({
        text: null,
        promptVersion: "older-v1",
        archiveReadiness: legacy,
      }).archiveReadiness,
    ).toEqual(expected);
    expect(() => predictionResult(payload(legacy), [])).toThrow(
      "invalid prediction",
    );
  });

  it.each([
    { owner: "agent", ask: null, waitingOn: null },
    { owner: "user", ask: "Approve the release.", waitingOn: null },
    { owner: "external", ask: null, waitingOn: "Store approval" },
  ])(
    "keeps the recap and a conflicting $owner obligation visible",
    (fields) => {
      const pending = {
        ...fields,
        reason: "Delivery is pending.",
        recap: "The release candidate passed its checks.",
      };

      expect(
        predictionResult(
          payload({ ...pending, kind: "action", ready: true }),
          [],
        ).archiveReadiness,
      ).toEqual({ ...pending, kind: "open", ready: false });
    },
  );

  it.each([
    { ask: "x".repeat(201), recap: null },
    { ask: null, recap: "x".repeat(401) },
  ])("rejects oversized assessment fields %j", (fields) => {
    expect(() =>
      predictionResult(
        payload({
          kind: "open",
          owner: "user",
          ready: false,
          reason: legacy.reason,
          ...fields,
        }),
        [],
      ),
    ).toThrow("invalid prediction");
  });
});

describe("optional Glance card prediction", () => {
  const assessment = {
    kind: "action",
    ready: true,
    owner: null,
    reason: "Checks passed.",
    waitingOn: null,
    ask: null,
    recap: "The timeline fix is verified.",
  };

  it("keeps the existing schema and prompt unchanged when includeGlance is false", () => {
    const prompt = composerPredictionPrompt();

    expect(prompt).not.toContain("status card in `glance`");
    expect(promptSchema(prompt).required).not.toContain("glance");
    expect(
      predictionResult(
        JSON.stringify({
          suggestion: "Ship it.",
          noSuggestionReason: null,
          archiveReadiness: assessment,
        }),
        [],
      ),
    ).not.toHaveProperty("glance");
  });

  it("adds glance instructions, schema, and invariant normalization when includeGlance is true", () => {
    const prompt = composerPredictionPrompt([], false, true);
    const schema = promptSchema(prompt);

    expect(prompt).toContain("status card in `glance`");
    expect(schema.required).toContain("glance");
    expect(schema.properties.glance).toMatchObject({
      anyOf: [
        {
          type: "object",
          additionalProperties: false,
          required: [
            "status",
            "phase",
            "goal",
            "headline",
            "sidebarSummary",
            "blocker",
            "next",
          ],
        },
        { type: "null" },
      ],
    });

    expect(
      predictionResult(
        JSON.stringify({
          suggestion: null,
          noSuggestionReason: "Work is complete.",
          archiveReadiness: assessment,
          glance: {
            status: "done",
            phase: "done",
            goal: "Fix\nthe timeline",
            headline: "Timeline fix is live\nand verified",
            sidebarSummary: "Timeline fixed",
            blocker: "Should be cleared",
            next: "Should also be cleared",
          },
        }),
        [],
        false,
        true,
      ).glance,
    ).toEqual({
      status: "done",
      phase: "done",
      goal: "Fix the timeline",
      headline: "Timeline fix is live and verified",
      sidebarSummary: "Timeline fixed",
      blocker: null,
      next: null,
    });

    expect(
      predictionResult(
        JSON.stringify({
          suggestion: "Share token",
          noSuggestionReason: null,
          archiveReadiness: {
            ...assessment,
            kind: "open",
            owner: "external",
            ready: false,
          },
          glance: {
            status: "blocked",
            phase: "ship",
            goal: "",
            headline: "Waiting on Apple approval",
            sidebarSummary: "Should be cleared",
            blocker: "",
            next: "Owner submits the build",
          },
        }),
        [],
        false,
        true,
      ).glance,
    ).toEqual({
      status: "blocked",
      phase: "ship",
      goal: null,
      headline: "Waiting on Apple approval",
      sidebarSummary: null,
      blocker: "Waiting on Apple approval",
      next: "Owner submits the build",
    });

    expect(
      composerPredictionResultSchema.parse({
        text: null,
        promptVersion: "older-v1",
        archiveReadiness: null,
      }),
    ).not.toHaveProperty("glance");
  });
});
