import {
  type DynamicTool,
  experimental_buildBridgeToolCallContent,
} from "@omnyo/plugin-sdk/provider-bridge";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { CLAUDE_USER_QUESTION_TOOL_NAME } from "../interactive-contract.js";
import { OMNYO_BRIDGE_MCP_SERVER_NAME } from "../tool-classification.js";

type BridgeToolCallContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ToolCallForwarder = (
  toolName: string,
  args: Record<string, unknown>,
) => Promise<{
  content: string;
  contentBlocks?: BridgeToolCallContent[];
  isError?: boolean;
}>;

export interface BuildBridgeMcpServerOptions {
  toolSearchEnabled?: boolean;
}

export function isClaudeToolSearchDisabled(env: NodeJS.ProcessEnv): boolean {
  const raw = env.ENABLE_TOOL_SEARCH?.trim().toLowerCase();

  return raw === "0" || raw === "false" || raw === "off";
}

function buildToolMeta(
  def: DynamicTool,
  toolSearchEnabled: boolean,
): Record<string, unknown> | undefined {
  if (def.exposure === undefined || !toolSearchEnabled) {
    return def.name === CLAUDE_USER_QUESTION_TOOL_NAME
      ? { "anthropic/alwaysLoad": true }
      : undefined;
  }

  if (def.exposure === "eager") {
    return { "anthropic/alwaysLoad": true };
  }

  if (def.exposure === "deferred-native") {
    return typeof def.searchHint === "string" && def.searchHint.length > 0
      ? { "anthropic/searchHint": def.searchHint }
      : undefined;
  }

  return undefined;
}

export function buildBridgeMcpServer(
  dynamicTools: DynamicTool[],
  forwardToolCall: ToolCallForwarder,
  options?: BuildBridgeMcpServerOptions,
): McpSdkServerConfigWithInstance {
  const toolsByName = new Map(dynamicTools.map((def) => [def.name, def]));
  const toolSearchEnabled = options?.toolSearchEnabled !== false;

  const instance = new McpServer(
    { name: OMNYO_BRIDGE_MCP_SERVER_NAME, version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  instance.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: dynamicTools.map((def) => {
      const meta = buildToolMeta(def, toolSearchEnabled);

      return {
        name: def.name,
        description: def.description,
        inputSchema: normalizeInputSchema(def.inputSchema),
        ...(meta !== undefined ? { _meta: meta } : {}),
      };
    }),
  }));
  instance.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const def = toolsByName.get(request.params.name);

    if (def === undefined) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Unknown tool: ${request.params.name}`,
          },
        ],
        isError: true,
      };
    }

    const result = await forwardToolCall(
      def.name,
      request.params.arguments ?? {},
    );

    return {
      content: experimental_buildBridgeToolCallContent(result),
      ...(result.isError ? { isError: true } : {}),
    };
  });

  return { type: "sdk", name: OMNYO_BRIDGE_MCP_SERVER_NAME, instance };
}

export function getBridgeToolName(name: string): string {
  return `mcp__${OMNYO_BRIDGE_MCP_SERVER_NAME}__${name}`;
}

export function getAllowedToolNames(
  dynamicTools: readonly DynamicTool[],
): string[] {
  return dynamicTools.map((def) => getBridgeToolName(def.name));
}

function normalizeInputSchema(
  inputSchema: unknown,
): Record<string, unknown> & { type: "object" } {
  if (
    inputSchema !== null &&
    typeof inputSchema === "object" &&
    !Array.isArray(inputSchema) &&
    (inputSchema as { type?: unknown }).type === "object"
  ) {
    return inputSchema as Record<string, unknown> & { type: "object" };
  }

  return { type: "object" };
}
