import { createDeferredPromise } from "@omnyo/test-helpers";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import {
  launchBotAttempt,
  createBotHost,
  type BotHostCommand,
  type BotLaunchOwner,
} from "./bot-attempt.js";

it("reserves isolated storage before launch and stops once at the wall deadline", async () => {
  const root = await mkdtemp(join(tmpdir(), "bot-process-"));
  const stop = vi.fn();
  const exit = createDeferredPromise<"stopped">();
  const launch = vi.fn(() => ({ stop, exited: exit.promise }));

  const owner: BotLaunchOwner = {
    root,
    hostId: "host",
    hostIdentity: "install",
    verify: vi.fn(),
    launch,
  };

  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });

  try {
    const request: BotHostCommand = {
      id: "operation",
      message: null,
      deadline: Date.now() + 1000,
      intent: {
        storeId: "store",
        operationKey: "key",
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
        contextDigest: "context",
        operationDigest: "operation",
        purpose: "private-ask",
        kind: "turn",
        mode: "interactive",
        rule: null,
        parentId: null,
        rootId: null,
        attemptId: "attempt",
        grants: [
          {
            issuer: "checks",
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
          tools: [],
          roots: [],
          destinations: [],
          credentialRefs: [],
        },
      },
    };

    const report = vi.fn();
    const daemon = createBotHost(owner, report);
    const pending = daemon.receive({ ...request, id: "early-stop" });
    daemon.stop("early-stop");
    await pending;
    expect(report).toHaveBeenCalledWith("early-stop", "unstarted");
    expect(launch).not.toHaveBeenCalled();
    const worker = await launchBotAttempt(owner, request);
    expect(launch).toHaveBeenCalledWith(request, {
      home: join(await realpath(root), ".omnyo-protected/operation/home"),
      temp: join(await realpath(root), ".omnyo-protected/operation/tmp"),
    });
    await expect(launchBotAttempt(owner, request)).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(launch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    worker.stop();
    expect(stop).toHaveBeenCalledTimes(1);
    exit.resolve("stopped");
    expect(await worker.exited).toBe("stopped");
  } finally {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  }
});
