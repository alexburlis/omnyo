import { expect, it, vi } from "vitest";
import { runClaudeInvestigation } from "../bridge.js";
import {
  buildClaudeSessionParams,
  buildClaudeTurnParams,
} from "../../session-params.js";

const executionConfinement = {
  operationId: "one",
  intentDigest: "a".repeat(64),
};

it("keeps plan approval, external tools and restores out of the protected session", async () => {
  const query = vi.fn(async () => "report");
  const request = { model: "model", text: "selected", executionConfinement };
  await expect(
    runClaudeInvestigation(request, { query, verify: async () => true }),
  ).resolves.toBe("report");
  expect(query).toHaveBeenCalledWith(
    "selected",
    expect.objectContaining({
      permissionMode: "plan",
      tools: [],
      disallowedTools: expect.arrayContaining(["ExitPlanMode"]),
      settingSources: [],
      persistSession: false,
      env: {},
      maxTurns: 1,
    }),
  );
  await expect(
    runClaudeInvestigation(request, { query, verify: async () => false }),
  ).rejects.toThrow("isolation");
  expect(query).toHaveBeenCalledTimes(1);
});

it("blocks ambient start, resume, turn and steering options before restoring permissions", () => {
  const options = {
    permissionMode: "full",
    permissionScope: "full",
    approvalReviewer: null,
    permissionEscalation: null,
    providerOptions: {
      executionConfinement,
      additionalWorkspaceWriteRoots: ["/extra"],
    },
  } as const;

  expect(() =>
    buildClaudeSessionParams({
      options,
      threadId: "private",
      cwd: "/checkout",
      instructionMode: "append",
    }),
  ).toThrow("isolated");
  expect(() =>
    buildClaudeTurnParams({
      options,
      threadId: "private",
      providerThreadId: "old",
      expectedTurnId: "steer",
      input: [],
    }),
  ).toThrow("isolated");
});
