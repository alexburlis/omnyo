import { describe, expect, it } from "vitest";
import {
  providerInteractionOutcomeSchema,
  type UserQuestionPendingInteractionPayload,
  type UserQuestionPendingInteractionResolution,
} from "@omnyo/plugin-sdk/provider-bridge";
import {
  buildClaudeApprovalInteractionPayload,
  buildClaudeInteractiveResponse,
  buildClaudeUserQuestionPayload,
} from "./interactions.js";
import {
  claudeUserQuestionInputSchema,
  type ClaudePermissionRequestApprovalParams,
} from "./interactive-contract.js";

const BASE_REQ = {
  threadId: "thr_1",
  providerThreadId: "claude-session-1",
  reason: "Needs approval",
  permissions: { network: null, fileSystem: null },
  suggestedRules: [],
};

const approvalParams = (
  overrides: Partial<ClaudePermissionRequestApprovalParams> &
    Pick<
      ClaudePermissionRequestApprovalParams,
      "turnId" | "itemId" | "toolName" | "input"
    >,
): ClaudePermissionRequestApprovalParams => ({ ...BASE_REQ, ...overrides });

const TARGET_QUESTION_PROMPT = "Which deployment target should I use?";

const QUESTION_ID = "toolu_question:question-1";

const STAGING_OPTION = {
  value: `${QUESTION_ID}:option-1`,
  label: "Staging",
  description: "Deploy to the staging environment.",
};

const PROD_OPTION = {
  value: `${QUESTION_ID}:option-2`,
  label: "Production",
  description: "Deploy to production.",
};

function createUserQuestionPayload(
  overrides: Partial<
    UserQuestionPendingInteractionPayload["questions"][number]
  > = {},
): UserQuestionPendingInteractionPayload {
  return {
    kind: "user_question",
    questions: [
      {
        id: QUESTION_ID,
        prompt: TARGET_QUESTION_PROMPT,
        shortLabel: "Target",
        multiSelect: false,
        options: [STAGING_OPTION, PROD_OPTION],
        allowFreeText: true,
        ...overrides,
      },
    ],
  };
}

const claudeOption = (
  o: { label: string; description: string },
  extra = {},
) => ({
  label: o.label,
  description: o.description,
  ...extra,
});

type Outcome = Parameters<typeof buildClaudeInteractiveResponse>[0];

type ApprovalOutcome = Extract<Outcome, { payload: { kind: "approval" } }>;

type QuestionOutcome = Extract<Outcome, { payload: { kind: "user_question" } }>;

const respondApproval = (
  payload: ApprovalOutcome["payload"],
  resolution: ApprovalOutcome["resolution"],
  suggestedRules: Parameters<typeof buildClaudeInteractiveResponse>[1] = [],
) => buildClaudeInteractiveResponse({ payload, resolution }, suggestedRules);

const respondQuestion = (
  payload: QuestionOutcome["payload"],
  resolution: QuestionOutcome["resolution"],
) => buildClaudeInteractiveResponse({ payload, resolution }, []);

const INVALID_ANSWERS: {
  name: string;
  resolution: UserQuestionPendingInteractionResolution;
  expectedMessage: string;
}[] = [
  {
    name: "missing answer",
    resolution: { kind: "user_answer", answers: {} },
    expectedMessage: "Missing answer for user question",
  },
  {
    name: "unknown selected option",
    resolution: {
      kind: "user_answer",
      answers: {
        [QUESTION_ID]: { selected: [`${QUESTION_ID}:option-missing`] },
      },
    },
    expectedMessage: "Unknown selected option",
  },
  {
    name: "empty answer",
    resolution: {
      kind: "user_answer",
      answers: { [QUESTION_ID]: { selected: [] } },
    },
    expectedMessage: "Answer for user question",
  },
];

describe("claude-code interactive requests", () => {
  it("decodes Claude permission approval requests into pending interactions", () => {
    expect(
      buildClaudeApprovalInteractionPayload(
        approvalParams({
          turnId: "turn-provider",
          itemId: "toolu_1",
          toolName: "WebFetch",
          input: { url: "https://example.com" },
          permissions: { network: { enabled: true }, fileSystem: null },
        }),
      ),
    ).toEqual({
      kind: "approval",
      subject: {
        kind: "permission_grant",
        itemId: "toolu_1",
        toolName: "WebFetch",
        permissions: { network: { enabled: true }, fileSystem: null },
      },
      reason: "Needs approval",
      availableDecisions: ["allow_once", "allow_for_session", "deny"],
    });
  });

  it("decodes Claude Bash approvals with command execution scope", () => {
    const fileSystem = { read: ["/tmp/project"], write: ["/tmp/project"] };
    expect(
      buildClaudeApprovalInteractionPayload(
        approvalParams({
          turnId: "turn-bash",
          itemId: "toolu_bash",
          toolName: "Bash",
          input: { command: "git status", cwd: "/tmp/project" },
          permissions: { network: null, fileSystem },
        }),
      ),
    ).toMatchObject({
      kind: "approval",
      subject: {
        kind: "command",
        itemId: "toolu_bash",
        command: "git status",
        cwd: "/tmp/project",
        actions: [{ type: "unknown", command: "git status" }],
        sessionGrant: { network: null, fileSystem },
      },
    });
  });

  it("offers a session approval for Bash commands when Claude Code suggests a rule", () => {
    expect(
      buildClaudeApprovalInteractionPayload(
        approvalParams({
          turnId: "turn-bash-rule",
          itemId: "toolu_bash_rule",
          toolName: "Bash",
          input: { command: "npm --version" },
          reason: "This command requires approval",
          suggestedRules: [{ toolName: "Bash", ruleContent: "npm --version" }],
        }),
      ),
    ).toMatchObject({
      kind: "approval",
      subject: {
        kind: "command",
        sessionGrant: { network: null, fileSystem: null },
      },
      availableDecisions: ["allow_once", "allow_for_session", "deny"],
    });
  });

  it("offers only allow once for Bash commands without a suggested rule or folder", () => {
    expect(
      buildClaudeApprovalInteractionPayload(
        approvalParams({
          turnId: "turn-bash-plain",
          itemId: "toolu_bash_plain",
          toolName: "Bash",
          input: { command: "git push origin main" },
          reason: "Push the branch to origin",
        }),
      ),
    ).toMatchObject({
      kind: "approval",
      availableDecisions: ["allow_once", "deny"],
    });
  });

  it("decodes ExitPlanMode approvals into a plan review the user can judge", () => {
    expect(
      buildClaudeApprovalInteractionPayload(
        approvalParams({
          turnId: "turn-plan",
          itemId: "toolu_plan",
          toolName: "ExitPlanMode",
          input: {
            plan: "# Plan\n\nShip it.",
            planFilePath: "/tmp/plans/ship-it.md",
          },
          reason: null,
        }),
      ),
    ).toMatchObject({
      kind: "approval",
      availableDecisions: ["allow_once", "deny"],
      subject: {
        kind: "plan",
        itemId: "toolu_plan",
        plan: "# Plan\n\nShip it.",
        planFilePath: "/tmp/plans/ship-it.md",
      },
    });
  });

  it("tells the model to gather feedback when the user rejects a plan", () => {
    expect(
      respondApproval(
        {
          kind: "approval",
          reason: null,
          availableDecisions: ["allow_once", "deny"],
          subject: {
            kind: "plan",
            itemId: "toolu_plan",
            plan: "# Plan",
            planFilePath: null,
          },
        },
        { decision: "deny" },
      ),
    ).toMatchObject({
      behavior: "deny",
      message: expect.stringContaining("AskUserQuestion"),
    });
  });

  it("decodes Claude Edit approvals with file-change execution scope", () => {
    const fileSystem = { read: [], write: ["/tmp/project"] };
    expect(
      buildClaudeApprovalInteractionPayload(
        approvalParams({
          turnId: "turn-edit",
          itemId: "toolu_edit",
          toolName: "Edit",
          input: {
            file_path: "/tmp/project/README.md",
            old_string: "before",
            new_string: "after",
          },
          permissions: { network: null, fileSystem },
        }),
      ),
    ).toMatchObject({
      kind: "approval",
      subject: {
        kind: "file_change",
        itemId: "toolu_edit",
        writeScope: null,
        sessionGrant: { network: null, fileSystem },
      },
    });
  });

  it("decodes Claude AskUserQuestion requests into user-question interactions", () => {
    expect(
      buildClaudeUserQuestionPayload({
        threadId: "thr_1",
        providerThreadId: "claude-session-1",
        turnId: "turn-question",
        itemId: "toolu_question",
        questions: [
          {
            question: TARGET_QUESTION_PROMPT,
            header: "Target",
            options: [
              claudeOption(STAGING_OPTION),
              claudeOption(PROD_OPTION, { preview: "prod" }),
            ],
            multiSelect: false,
          },
        ],
      }),
    ).toEqual(createUserQuestionPayload());
  });

  it("rejects Claude AskUserQuestion requests with duplicate prompts", () => {
    expect(
      claudeUserQuestionInputSchema.safeParse({
        questions: [
          {
            question: TARGET_QUESTION_PROMPT,
            header: "Target",
            options: [claudeOption(STAGING_OPTION), claudeOption(PROD_OPTION)],
            multiSelect: false,
          },
          {
            question: TARGET_QUESTION_PROMPT,
            header: "Fallback",
            options: [
              {
                label: "Rollback",
                description: "Rollback to the previous release.",
              },
              { label: "Pause", description: "Pause deployment." },
            ],
            multiSelect: false,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("builds Claude permission approval responses", () => {
    const permissions = { network: { enabled: true }, fileSystem: null };
    expect(
      respondApproval(
        {
          kind: "approval",
          subject: {
            kind: "permission_grant",
            itemId: "toolu_3",
            toolName: "WebFetch",
            permissions,
          },
          reason: "Needs network",
          availableDecisions: ["allow_once", "allow_for_session", "deny"],
        },
        { decision: "allow_for_session", grantedPermissions: permissions },
      ),
    ).toEqual({
      kind: "permission_request",
      behavior: "allow",
      decisionClassification: "user_permanent",
      updatedPermissions: [
        {
          type: "addRules",
          rules: [{ toolName: "WebFetch" }],
          behavior: "allow",
          destination: "session",
        },
      ],
    });
  });

  it("builds Claude AskUserQuestion answer responses", () => {
    expect(
      respondQuestion(createUserQuestionPayload(), {
        kind: "user_answer",
        answers: {
          [QUESTION_ID]: {
            selected: [STAGING_OPTION.value],
            freeText: "Use staging until QA signs off.",
          },
        },
      }),
    ).toEqual({
      kind: "user_question",
      behavior: "allow",
      updatedInput: {
        questions: [
          {
            question: TARGET_QUESTION_PROMPT,
            header: "Target",
            options: [claudeOption(STAGING_OPTION), claudeOption(PROD_OPTION)],
            multiSelect: false,
          },
        ],
        answers: {
          [TARGET_QUESTION_PROMPT]: "Staging; Use staging until QA signs off.",
        },
        annotations: {
          [TARGET_QUESTION_PROMPT]: {
            notes: "Use staging until QA signs off.",
          },
        },
      },
    });
  });

  it("keeps free-text-only Claude AskUserQuestion answers in the primary answer text", () => {
    expect(
      respondQuestion(
        createUserQuestionPayload({ options: [STAGING_OPTION] }),
        {
          kind: "user_answer",
          answers: {
            [QUESTION_ID]: {
              selected: [],
              freeText: "Use the target from the release ticket.",
            },
          },
        },
      ),
    ).toMatchObject({
      updatedInput: {
        answers: {
          [TARGET_QUESTION_PROMPT]: "Use the target from the release ticket.",
        },
      },
    });
  });

  it("combines multi-select and free-text Claude AskUserQuestion answers", () => {
    const prompt = "Which deployment targets should I use?";
    expect(
      respondQuestion(
        createUserQuestionPayload({
          prompt,
          shortLabel: "Targets",
          multiSelect: true,
        }),
        {
          kind: "user_answer",
          answers: {
            [QUESTION_ID]: {
              selected: [STAGING_OPTION.value, PROD_OPTION.value],
              freeText: "Use staging first.",
            },
          },
        },
      ),
    ).toMatchObject({
      updatedInput: {
        answers: { [prompt]: "Staging, Production; Use staging first." },
        annotations: { [prompt]: { notes: "Use staging first." } },
      },
    });
  });

  it("rejects Claude AskUserQuestion responses with duplicate prompts", () => {
    const payload = createUserQuestionPayload();
    const first = payload.questions[0]!;
    expect(() =>
      respondQuestion(
        {
          ...payload,
          questions: [first, { ...first, id: "toolu_question:question-2" }],
        },
        {
          kind: "user_answer",
          answers: {
            [QUESTION_ID]: { selected: [STAGING_OPTION.value] },
            "toolu_question:question-2": { selected: [PROD_OPTION.value] },
          },
        },
      ),
    ).toThrow(
      `Claude user-question prompts must be unique; duplicate prompt '${TARGET_QUESTION_PROMPT}'`,
    );
  });

  it.each(INVALID_ANSWERS)(
    "rejects invalid Claude AskUserQuestion answers: $name",
    ({ resolution, expectedMessage }) => {
      expect(() =>
        respondQuestion(createUserQuestionPayload(), resolution),
      ).toThrow(expectedMessage);
    },
  );

  it("cannot pair an AskUserQuestion payload with an approval decision: the wire parse rejects it", () => {
    expect(
      providerInteractionOutcomeSchema.safeParse({
        payload: createUserQuestionPayload(),
        resolution: { decision: "deny" },
      }).success,
    ).toBe(false);
  });

  it("rejects Claude AskUserQuestion response payloads without returnable options", () => {
    expect(() =>
      respondQuestion(createUserQuestionPayload({ options: undefined }), {
        kind: "user_answer",
        answers: {
          [QUESTION_ID]: {
            selected: [],
            freeText: "Use the target from the release ticket.",
          },
        },
      }),
    ).toThrow("has no options to return to Claude");
  });

  it("fills missing Claude AskUserQuestion option descriptions with option labels", () => {
    expect(
      respondQuestion(
        createUserQuestionPayload({
          options: [
            { value: STAGING_OPTION.value, label: "Staging" },
            { value: PROD_OPTION.value, label: "Production" },
          ],
        }),
        {
          kind: "user_answer",
          answers: { [QUESTION_ID]: { selected: [STAGING_OPTION.value] } },
        },
      ),
    ).toMatchObject({
      kind: "user_question",
      updatedInput: {
        questions: [
          {
            options: [
              { label: "Staging", description: "Staging" },
              { label: "Production", description: "Production" },
            ],
          },
        ],
      },
    });
  });

  it("builds Claude session permission updates for command approvals", () => {
    const grant = {
      network: null,
      fileSystem: { read: ["/tmp/project"], write: ["/tmp/project"] },
    };

    expect(
      respondApproval(
        {
          kind: "approval",
          subject: {
            kind: "command",
            itemId: "toolu_3b",
            command: "pwd",
            cwd: null,
            actions: [],
            sessionGrant: grant,
          },
          reason: "Needs approval",
          availableDecisions: ["allow_once", "allow_for_session", "deny"],
        },
        { decision: "allow_for_session", grantedPermissions: grant },
      ),
    ).toEqual({
      kind: "permission_request",
      behavior: "allow",
      decisionClassification: "user_permanent",
      updatedPermissions: [
        {
          type: "addDirectories",
          directories: ["/tmp/project"],
          destination: "session",
        },
      ],
    });
  });

  it("returns Claude Code's suggested rules for Bash session approvals", () => {
    const grant = { network: null, fileSystem: null };
    const rules = [{ toolName: "Bash", ruleContent: "npm --version" }];
    expect(
      respondApproval(
        {
          kind: "approval",
          subject: {
            kind: "command",
            itemId: "toolu_bash_rule",
            command: "npm --version",
            cwd: null,
            actions: [],
            sessionGrant: grant,
          },
          reason: "This command requires approval",
          availableDecisions: ["allow_once", "allow_for_session", "deny"],
        },
        { decision: "allow_for_session", grantedPermissions: grant },
        rules,
      ),
    ).toEqual({
      kind: "permission_request",
      behavior: "allow",
      decisionClassification: "user_permanent",
      updatedPermissions: [
        {
          type: "addRules",
          rules,
          behavior: "allow",
          destination: "session",
        },
      ],
    });
  });

  it("builds Claude session directory updates for file-change approvals", () => {
    const grant = {
      network: null,
      fileSystem: { read: [], write: ["/tmp/project"] },
    };

    expect(
      respondApproval(
        {
          kind: "approval",
          subject: {
            kind: "file_change",
            itemId: "toolu_3d",
            writeScope: null,
            sessionGrant: grant,
          },
          reason: "Needs file access",
          availableDecisions: ["allow_once", "allow_for_session", "deny"],
        },
        { decision: "allow_for_session", grantedPermissions: grant },
      ),
    ).toEqual({
      kind: "permission_request",
      behavior: "allow",
      decisionClassification: "user_permanent",
      updatedPermissions: [
        {
          type: "addDirectories",
          directories: ["/tmp/project"],
          destination: "session",
        },
      ],
    });
  });

  it("rejects session-scoped Claude approvals without an explicit resolution grant", () => {
    expect(() =>
      respondApproval(
        {
          kind: "approval",
          subject: {
            kind: "file_change",
            itemId: "toolu_3e",
            writeScope: null,
            sessionGrant: null,
          },
          reason: "Needs file access",
          availableDecisions: ["allow_once", "allow_for_session", "deny"],
        },
        { decision: "allow_for_session", grantedPermissions: null },
      ),
    ).toThrow("Session approval resolution must include granted permissions");
  });

  it("keeps turn-scoped Claude permission approvals scoped to the current tool request", () => {
    expect(
      respondApproval(
        {
          kind: "approval",
          subject: {
            kind: "command",
            itemId: "toolu_3c",
            command: "pwd",
            cwd: null,
            actions: [],
            sessionGrant: null,
          },
          reason: "Needs approval",
          availableDecisions: ["allow_once", "deny"],
        },
        { decision: "allow_once", grantedPermissions: null },
      ),
    ).toEqual({
      kind: "permission_request",
      behavior: "allow",
      decisionClassification: "user_temporary",
    });
  });
});
