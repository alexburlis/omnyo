import {
  hostDaemonToolCallRequestSchema,
  typedRoutes,
  type HostDaemonInternalSchema,
} from "@omnyo/host-daemon-contract";
import type { ToolCallResponse } from "@omnyo/domain";
import type { Hono } from "hono";
import type { AppDeps } from "../types.js";
import { ApiError } from "../errors.js";
import { requireThreadEnvironment } from "../services/lib/entity-lookup.js";
import {
  findPluginAgentTool,
  invokePluginAgentTool,
  isLoadedPluginActive,
} from "../services/plugins/plugin-agent-contributions.js";
import {
  handleOmnyoLookupToolCall,
  OMNYO_LOOKUP_TOOL_NAME,
  validateCompactToolCallDispatch,
} from "../services/threads/context-catalog.js";
import { deliverDetachedToolResult } from "../services/plugins/detached-tool-result-delivery.js";
import { loadThreadHistoryCredentialValues } from "../services/threads/thread-history-redaction.js";
import { requirePluginToolCallRegistry } from "../services/plugins/plugin-tool-calls.js";
import {
  handleUpdateEnvironmentDirectoryToolCall,
  UPDATE_ENVIRONMENT_DIRECTORY_TOOL,
  UPDATE_ENVIRONMENT_DIRECTORY_TOOL_NAME,
} from "../services/threads/thread-environment-directory.js";
import { PARALLEL_TASKS_TOOL } from "../services/threads/parallel-task-tool.js";
import { handleParallelTasks } from "../services/threads/parallel-tasks.js";
import { requireAuthenticatedDaemonSession } from "./session-state.js";
import { proposeYield, YIELD_TOOL } from "../services/inbox/yield-boundary.js";
import { awaitRequestEventsThrough } from "../services/hosts/event-receipt-watermarks.js";

const textEncoder = new TextEncoder();

function streamToolCallResponse(
  result: Promise<ToolCallResponse>,
  abortController: AbortController,
): Response {
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const body = new ReadableStream<Uint8Array>({
    cancel() {
      clearInterval(heartbeat);
      abortController.abort();
    },
    start(controller) {
      heartbeat = setInterval(() => {
        controller.enqueue(textEncoder.encode(" "));
      }, 30_000);
      heartbeat.unref();
      void result.then(
        (response) => {
          clearInterval(heartbeat);

          try {
            controller.enqueue(textEncoder.encode(JSON.stringify(response)));
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
        (error) => {
          clearInterval(heartbeat);
          controller.error(error);
        },
      );
    },
  });

  return new Response(body, {
    headers: {
      "content-type": "application/json; charset=UTF-8",
      "cache-control": "no-transform",
    },
  });
}

export function registerInternalToolCallRoutes(app: Hono, deps: AppDeps): void {
  const { post } = typedRoutes<HostDaemonInternalSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  post(
    "/session/tool-call",
    hostDaemonToolCallRequestSchema,
    async (context, payload) => {
      const session = requireAuthenticatedDaemonSession({
        context,
        db: deps.db,
        sessionId: payload.sessionId,
      });

      const { environment, thread } = requireThreadEnvironment(
        deps.db,
        payload.threadId,
      );

      if (environment.hostId !== session.hostId) {
        throw new ApiError(
          403,
          "invalid_request",
          "Thread does not belong to the session host",
        );
      }

      if (payload.tool === YIELD_TOOL.name) {
        const yieldCheck = validateCompactToolCallDispatch({
          threadId: thread.id,
          catalogRevision: payload.catalogRevision,
          toolName: YIELD_TOOL.name,
          arguments: payload.arguments,
          currentRegisteredSchema: YIELD_TOOL.inputSchema,
          pluginActive: true,
        });

        if (!yieldCheck.ok) {
          return context.json({
            success: false,
            contentItems: [{ type: "inputText", text: yieldCheck.error }],
          });
        }

        return context.json(
          await proposeYield(
            deps.db,
            session.hostId,
            payload,
            context.req.raw.signal,
          ),
        );
      }

      await awaitRequestEventsThrough(deps, {
        eventsThrough: payload.eventsThrough,
        key: { hostId: session.hostId, instanceId: session.instanceId },
        request: "tool-call",
        threadId: thread.id,
      });

      if (context.req.raw.signal.aborted) {
        throw new ApiError(
          409,
          "request_cancelled",
          "The daemon cancelled the tool call while its events were pending",
        );
      }

      if (payload.tool === OMNYO_LOOKUP_TOOL_NAME) {
        return context.json(
          await handleOmnyoLookupToolCall({
            threadId: thread.id,
            catalogRevision: payload.catalogRevision,
            input: payload.arguments,
          }),
        );
      }

      if (payload.tool === PARALLEL_TASKS_TOOL.name) {
        const check = validateCompactToolCallDispatch({
          threadId: thread.id,
          catalogRevision: payload.catalogRevision,
          toolName: payload.tool,
          arguments: payload.arguments,
          currentRegisteredSchema: PARALLEL_TASKS_TOOL.inputSchema,
          pluginActive: true,
        });

        if (!check.ok)
          return context.json({
            success: false,
            contentItems: [{ type: "inputText", text: check.error }],
          });

        return context.json(
          await handleParallelTasks(
            deps,
            payload,
            thread,
            environment,
            context.req.raw.signal,
          ),
        );
      }

      if (payload.tool === UPDATE_ENVIRONMENT_DIRECTORY_TOOL_NAME) {
        const dirCheck = validateCompactToolCallDispatch({
          threadId: thread.id,
          catalogRevision: payload.catalogRevision,
          toolName: UPDATE_ENVIRONMENT_DIRECTORY_TOOL_NAME,
          arguments: payload.arguments,
          currentRegisteredSchema:
            UPDATE_ENVIRONMENT_DIRECTORY_TOOL.inputSchema,
          pluginActive: true,
        });

        if (!dirCheck.ok) {
          return context.json({
            success: false,
            contentItems: [{ type: "inputText", text: dirCheck.error }],
          });
        }

        return context.json(
          await handleUpdateEnvironmentDirectoryToolCall(deps, {
            currentEnvironment: environment,
            input: payload.arguments,
            thread,
            turnId: payload.turnId,
          }),
        );
      }

      const pluginTool = findPluginAgentTool(payload.tool);

      if (pluginTool) {
        const pluginCheck = validateCompactToolCallDispatch({
          threadId: thread.id,
          catalogRevision: payload.catalogRevision,
          toolName: payload.tool,
          arguments: payload.arguments,
          currentRegisteredSchema: pluginTool.record.inputSchema,
          pluginActive: isLoadedPluginActive(pluginTool.pluginId),
        });

        if (!pluginCheck.ok) {
          return context.json({
            success: false,
            contentItems: [{ type: "inputText", text: pluginCheck.error }],
          });
        }

        const roundTrip = new AbortController();

        const response = requirePluginToolCallRegistry().run({
          knownCredentialValues: loadThreadHistoryCredentialValues(
            deps.db,
            thread.id,
          ),
          pluginId: pluginTool.pluginId,
          threadId: thread.id,
          callId: payload.callId,
          toolName: payload.tool,
          roundTrip: AbortSignal.any([
            context.req.raw.signal,
            roundTrip.signal,
          ]),
          invoke: (signal) =>
            invokePluginAgentTool(pluginTool, {
              input: payload.arguments,
              ctx: {
                threadId: thread.id,
                projectId: thread.projectId,
                signal,
              },
            }),
          onDetachedResult: (result) =>
            deliverDetachedToolResult(deps, {
              threadId: thread.id,
              toolName: payload.tool,
              presentation: pluginTool.record.presentation,
              response: result,
            }),
        });

        return streamToolCallResponse(response, roundTrip);
      }

      return context.json({
        success: false,
        contentItems: [
          { type: "inputText", text: `Unsupported tool: ${payload.tool}` },
        ],
      });
    },
  );
}
