import { resolveExecutable } from "@omnyo/process-utils";
import {
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  providerHealthResultSchema,
} from "@omnyo/provider-bridge-protocol";
import {
  assembleCapturedThreadEvents,
  captureBridgeJsonRpcOutput,
  type BridgeJsonRpcOutputMessage,
  type CapturedBridgeJsonRpcOutput,
} from "@omnyo/provider-bridge-protocol/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { handleLine } from "./bridge.js";

const AGY_EXECUTABLE = resolveExecutable("agy", {
  cwd: process.cwd(),
  env: process.env,
});

const LIVE_TIMEOUT_MS = 90_000;

const ANTIGRAVITY_LAUNCH_SPEC = {
  displayName: "Antigravity",
  command: "agy",
  args: ["acp"],
  env: {},
  permissionCli: {
    full: ["--dangerously-skip-permissions"],
  },
  nativeReasoning: {
    configId: "thought_level",
    supportedLevels: ["low", "medium", "high", "xhigh"] as const,
    defaultLevel: "high" as const,
  },
};

const modelListResultSchema = z.object({
  models: z.array(
    z.object({
      id: z.string(),
      model: z.string(),
      displayName: z.string(),
      isDefault: z.boolean(),
      reasoningDiscovery: z.string().optional(),
      defaultReasoningEffort: z.string(),
      supportedReasoningEfforts: z.array(
        z.object({ reasoningEffort: z.string() }),
      ),
      sessionOptions: z
        .array(
          z.object({
            id: z.string(),
            type: z.string(),
            category: z.string().nullable().optional(),
            value: z.union([z.string(), z.boolean()]),
            values: z.array(z.object({ id: z.string() })).optional(),
          }),
        )
        .optional(),
    }),
  ),
  selectedOnlyModels: z.array(z.unknown()),
});

describe.skipIf(AGY_EXECUTABLE === undefined)(
  "acp bridge live e2e against agy acp",
  () => {
    let output: CapturedBridgeJsonRpcOutput;
    let workspaceDir: string;
    let nextId = 0;
    const activeThreads: { threadId: string; providerThreadId: string }[] = [];

    function sendRequest(
      method: string,
      params: Record<string, unknown>,
    ): number {
      nextId += 1;
      const id = nextId;
      handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));

      return id;
    }

    function threadEvents() {
      return assembleCapturedThreadEvents(output.messages, "acp-antigravity");
    }

    async function waitFor<T>(
      read: () => T | undefined,
      label: string,
      timeoutMs = LIVE_TIMEOUT_MS,
    ): Promise<T> {
      const deadline = Date.now() + timeoutMs;

      while (Date.now() < deadline) {
        const value = read();

        if (value !== undefined) {
          return value;
        }

        await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      }

      throw new Error(`Timed out waiting for ${label}`);
    }

    async function waitForResponse(
      id: number,
    ): Promise<BridgeJsonRpcOutputMessage> {
      return waitFor(
        () => output.messages.find((message) => message.id === id),
        `JSON-RPC response #${id}`,
      );
    }

    beforeEach(() => {
      output = captureBridgeJsonRpcOutput();
      workspaceDir = mkdtempSync(join(tmpdir(), "omnyo-agy-live-"));
      nextId = 0;
      activeThreads.length = 0;
    });

    afterEach(async () => {
      try {
        for (const active of activeThreads.splice(0)) {
          const stopId = sendRequest("thread/stop", {
            threadId: active.threadId,
            providerThreadId: active.providerThreadId,
            intent: "interrupt",
            activeTurnId: null,
          });

          await waitForResponse(stopId).catch(() => undefined);
        }
      } finally {
        output.restore();
        rmSync(workspaceDir, { recursive: true, force: true });
      }
    });

    it(
      "drives initialize, health, model/reasoning discovery, mode switching, and a real prompt turn",
      async () => {
        const initResponse = await waitForResponse(
          sendRequest("initialize", {
            protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
            client: { name: "omnyo", version: "1.0.0" },
          }),
        );

        expect(initResponse.error).toBeUndefined();
        expect(initResponse.result).toMatchObject({
          protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
        });

        const healthResponse = await waitForResponse(
          sendRequest("provider/health", {
            providerId: "acp-antigravity",
            providerOptions: { acpLaunchSpec: ANTIGRAVITY_LAUNCH_SPEC },
          }),
        );

        expect(healthResponse.error).toBeUndefined();
        const health = providerHealthResultSchema.parse(healthResponse.result);
        expect(health.supported).toBe(true);

        if (!health.supported) {
          throw new Error("Expected acp-antigravity health to be supported");
        }

        expect(health.health.status).toBe("ready");
        expect(health.health.installedVersion).toMatch(/^\d+\.\d+\.\d+/u);

        const defaultCatalogResponse = await waitForResponse(
          sendRequest("model/list", {
            providerOptions: { acpLaunchSpec: ANTIGRAVITY_LAUNCH_SPEC },
          }),
        );

        expect(defaultCatalogResponse.error).toBeUndefined();

        const defaultCatalog = modelListResultSchema.parse(
          defaultCatalogResponse.result,
        );

        const modelIds = defaultCatalog.models.map((model) => model.id);
        expect(modelIds).toContain("gemini-4-neon");
        expect(modelIds).toContain("gemini-3.8-flash");
        expect(modelIds).toContain("antigravity-orchestrator");
        expect(modelIds).not.toContain("gemini-4-neon-high");

        const orchestratorModel = defaultCatalog.models.find(
          (model) => model.id === "antigravity-orchestrator",
        );

        expect(orchestratorModel).toMatchObject({
          id: "antigravity-orchestrator",
          displayName: "Orchestrator",
          supportedReasoningEfforts: [],
        });
        expect(
          orchestratorModel?.sessionOptions
            ?.filter((option) => option.category === "orchestrator")
            .map((option) => option.id),
        ).toEqual([
          "antigravity_orchestrator_planner",
          "antigravity_orchestrator_planner_effort",
          "antigravity_orchestrator_executor",
          "antigravity_orchestrator_executor_effort",
        ]);

        const defaultModel = defaultCatalog.models.find(
          (model) => model.isDefault,
        );

        expect(defaultModel).toBeDefined();
        expect(
          defaultModel?.supportedReasoningEfforts.map(
            (effort) => effort.reasoningEffort,
          ),
        ).toEqual(["low", "medium", "high", "xhigh"]);

        const modeOption = defaultModel?.sessionOptions?.find(
          (option) => option.id === "mode",
        );

        expect(modeOption).toBeUndefined();

        const flashCatalogResponse = await waitForResponse(
          sendRequest("model/list", {
            selectedModel: "gemini-3.8-flash",
            providerOptions: { acpLaunchSpec: ANTIGRAVITY_LAUNCH_SPEC },
          }),
        );

        expect(flashCatalogResponse.error).toBeUndefined();

        const flashCatalog = modelListResultSchema.parse(
          flashCatalogResponse.result,
        );

        const flashModel = flashCatalog.models.find(
          (model) => model.id === "gemini-3.8-flash",
        );

        expect(
          flashModel?.supportedReasoningEfforts.map(
            (effort) => effort.reasoningEffort,
          ),
        ).toEqual(["low", "medium", "high"]);

        const threadId = "thr_agy_live_1";

        const startResponse = await waitForResponse(
          sendRequest("thread/start", {
            threadId,
            cwd: workspaceDir,
            instructionMode: "append",
            options: {
              model: "gemini-3.8-flash",
              reasoningLevel: "low",
              permissionMode: "accept-edits",
              permissionScope: "workspace",
              approvalReviewer: "user",
              permissionEscalation: "ask",
              providerOptions: { acpLaunchSpec: ANTIGRAVITY_LAUNCH_SPEC },
            },
          }),
        );

        expect(startResponse.error).toBeUndefined();

        const startResult = z
          .object({
            providerThreadId: z.string().min(1),
            sessionRestorable: z.boolean(),
          })
          .parse(startResponse.result);

        activeThreads.push({
          threadId,
          providerThreadId: startResult.providerThreadId,
        });

        expect(startResult.sessionRestorable).toBe(true);

        const turnResponse = await waitForResponse(
          sendRequest("turn/start", {
            threadId,
            providerThreadId: startResult.providerThreadId,
            clientRequestId: "creq_agye2etest",
            input: [
              {
                type: "text",
                text: "Reply with exactly: OK",
                mentions: [],
              },
            ],
            options: {
              model: "gemini-3.8-flash",
              reasoningLevel: "low",
              permissionMode: "accept-edits",
              promptMode: "plan",
              permissionScope: "workspace",
              approvalReviewer: "user",
              permissionEscalation: "ask",
              providerOptions: { acpLaunchSpec: ANTIGRAVITY_LAUNCH_SPEC },
            },
          }),
        );

        expect(turnResponse.error).toBeUndefined();

        const completed = await waitFor(
          () => threadEvents().find((event) => event.type === "turn/completed"),
          "live agy acp turn completion",
        );

        expect(completed).toMatchObject({ status: "completed" });

        const allEvents = threadEvents();
        expect(
          allEvents.filter((event) => event.type === "provider/error"),
        ).toEqual([]);

        const sessionOptionStates = allEvents.flatMap((event) =>
          event.type === "thread/extensionState/updated" &&
          event.kind === "core/session-options"
            ? [event.payload]
            : [],
        );

        for (const payload of sessionOptionStates) {
          const parsedPayload = z
            .object({
              options: z.array(z.object({ id: z.string() }).passthrough()),
            })
            .parse(payload);

          expect(
            parsedPayload.options.find((option) => option.id === "mode"),
          ).toBeUndefined();
        }

        const textsByItemId = new Map<string, string>();

        for (const event of allEvents) {
          if (event.type === "item/agentMessage/delta") {
            textsByItemId.set(
              event.itemId,
              (textsByItemId.get(event.itemId) ?? "") + event.delta,
            );
          } else if (
            event.type === "item/completed" &&
            event.item.type === "agentMessage"
          ) {
            textsByItemId.set(event.item.id, event.item.text);
          }
        }

        expect([...textsByItemId.values()].join("\n")).toContain("OK");
      },
      LIVE_TIMEOUT_MS,
    );

    it(
      "runs antigravity-orchestrator over stream-json with independent planner and executor models and reloads on option change",
      async () => {
        const threadId = "thr_agy_orch_live_1";

        const initialSessionOptions = {
          antigravity_orchestrator_planner: "gemini-4-neon",
          antigravity_orchestrator_planner_effort: "xhigh",
          antigravity_orchestrator_executor: "gemini-4-carbon",
          antigravity_orchestrator_executor_effort: "medium",
        };

        const startResponse = await waitForResponse(
          sendRequest("thread/start", {
            threadId,
            cwd: workspaceDir,
            instructionMode: "append",
            options: {
              model: "antigravity-orchestrator",
              permissionMode: "accept-edits",
              permissionScope: "workspace",
              approvalReviewer: "user",
              permissionEscalation: "ask",
              sessionOptions: initialSessionOptions,
              providerOptions: { acpLaunchSpec: ANTIGRAVITY_LAUNCH_SPEC },
            },
          }),
        );

        expect(startResponse.error).toBeUndefined();

        const startResult = z
          .object({
            providerThreadId: z.string().min(1),
            sessionRestorable: z.boolean(),
          })
          .parse(startResponse.result);

        activeThreads.push({
          threadId,
          providerThreadId: startResult.providerThreadId,
        });

        const turn1Response = await waitForResponse(
          sendRequest("turn/start", {
            threadId,
            providerThreadId: startResult.providerThreadId,
            clientRequestId: "creq_agytest22a",
            input: [
              {
                type: "text",
                text: "Reply with exactly: ORCH_OK",
                mentions: [],
              },
            ],
            options: {
              model: "antigravity-orchestrator",
              permissionMode: "accept-edits",
              permissionScope: "workspace",
              approvalReviewer: "user",
              permissionEscalation: "ask",
              sessionOptions: initialSessionOptions,
              providerOptions: { acpLaunchSpec: ANTIGRAVITY_LAUNCH_SPEC },
            },
          }),
        );

        expect(turn1Response.error).toBeUndefined();

        const turn1Completed = await waitFor(
          () =>
            threadEvents().filter(
              (event) => event.type === "turn/completed",
            )[0],
          "live agy orchestrator turn 1 completion",
        );

        expect(turn1Completed).toMatchObject({ status: "completed" });

        const updatedSessionOptions = {
          ...initialSessionOptions,
          antigravity_orchestrator_executor_effort: "low",
        };

        const turn2Response = await waitForResponse(
          sendRequest("turn/start", {
            threadId,
            providerThreadId: startResult.providerThreadId,
            clientRequestId: "creq_agytest22b",
            input: [
              {
                type: "text",
                text: "Reply with exactly: ORCH_TURN2",
                mentions: [],
              },
            ],
            options: {
              model: "antigravity-orchestrator",
              permissionMode: "accept-edits",
              permissionScope: "workspace",
              approvalReviewer: "user",
              permissionEscalation: "ask",
              sessionOptions: updatedSessionOptions,
              providerOptions: { acpLaunchSpec: ANTIGRAVITY_LAUNCH_SPEC },
            },
          }),
        );

        expect(turn2Response.error).toBeUndefined();

        const turn2Completed = await waitFor(
          () =>
            threadEvents().filter(
              (event) => event.type === "turn/completed",
            )[1],
          "live agy orchestrator turn 2 completion",
        );

        expect(turn2Completed).toMatchObject({ status: "completed" });

        const allThreadEvents = threadEvents();

        expect(
          allThreadEvents.filter((event) => event.type === "provider/error"),
        ).toEqual([]);

        const textsByItemId = new Map<string, string>();

        for (const event of allThreadEvents) {
          if (event.type === "item/agentMessage/delta") {
            textsByItemId.set(
              event.itemId,
              (textsByItemId.get(event.itemId) ?? "") + event.delta,
            );
          } else if (
            event.type === "item/completed" &&
            event.item.type === "agentMessage"
          ) {
            textsByItemId.set(event.item.id, event.item.text);
          }
        }

        const combined = [...textsByItemId.values()].join("\n");
        expect(combined).toContain("ORCH_OK");
        expect(combined).toContain("ORCH_TURN2");
      },
      LIVE_TIMEOUT_MS,
    );
  },
);
