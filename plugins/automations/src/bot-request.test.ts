import { expect, it, vi } from "vitest";
import type { BotSubmissionApi } from "@omnyo/plugin-sdk";
import { prepareBotRequest } from "./bot-request.js";

it("keeps one reviewed request across two clicks and a lost acceptance reply", async () => {
  const review: Parameters<typeof prepareBotRequest>[1] = {
    text: "Inspect",
    threadId: null,
    intent: {
      storeId: "store",
      workspaceId: "workspace",
      botId: "bot",
      projectId: "project",
      assignmentId: "assignment",
      generation: 1,
      assignmentRevision: 1,
      roleRevision: 1,
      policyRevision: 1,
      executionRevision: 1,
      audience: "owner",
      destination: "home",
      contextDigest: "digest",
      purpose: "private-ask",
      kind: "turn",
      mode: "interactive",
      rule: null,
      parentId: null,
      rootId: null,
      attemptId: "attempt",
      grants: [
        {
          issuer: "automations",
          artifact: "trusted",
          grantId: "grant",
          revision: 1,
          connectionRevision: "c1",
          operation: "private.ask",
          resourceId: "project",
          accountId: "account",
          organizationId: "org",
        },
      ],
      route: {
        hostId: "host",
        hostIdentity: "install",
        environment: "/work",
        providerId: "codex",
        launcherRevision: "1",
        profileId: null,
        accountId: "A",
        accountRevision: 1,
        allowanceId: "a",
        routeId: "route",
        model: "model",
        reasoningLevel: "high",
        permissionMode: "accept-edits",
        tools: ["read"],
        roots: ["/work"],
        destinations: [],
        credentialRefs: [],
      },
    },
  };

  const accepted = {
    requestId: "server-id",
    threadId: "thread",
    queuedMessageId: "message",
    digest: "digest",
    lastContact: null,
    state: { phase: "queued" as const },
  };

  const submit = vi
    .fn<BotSubmissionApi["submit"]>()
    .mockRejectedValueOnce(new Error("Disconnected"));

  const lookupReceipt = vi
    .fn<BotSubmissionApi["lookupReceipt"]>()
    .mockResolvedValue(accepted);

  const api = {
    experimental_botSubmissions: {
      submit,
      lookupReceipt,
      reserve: vi.fn<BotSubmissionApi["reserve"]>(),
    },
  };

  const command = prepareBotRequest(api, review);
  const first = command.send();
  expect(command.send()).toBe(first);
  review.intent.route.tools.push("changed");
  await expect(first).rejects.toThrow("Disconnected");
  expect(await command.send()).toEqual(accepted);
  expect(submit).toHaveBeenCalledTimes(1);
  const original = submit.mock.calls[0]![0];
  expect(original.intent.operationKey).toBe(command.operationKey);
  expect(original.intent.route.tools).toEqual(["read"]);
  expect(lookupReceipt).toHaveBeenCalledWith(original.intent);
  expect(prepareBotRequest(api, review).operationKey).not.toBe(
    command.operationKey,
  );
  expect(() => prepareBotRequest({}, review)).toThrow(/update/i);
});
