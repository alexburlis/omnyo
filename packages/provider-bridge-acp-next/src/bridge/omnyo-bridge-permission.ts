import { ACP_BRIDGE_MCP_SERVER_NAME } from "../acp/tool-proxy-mcp.js";

function qualifiedToolIdentifiers(toolName: string): string[] {
  return [
    `mcp_${ACP_BRIDGE_MCP_SERVER_NAME}_${toolName}`,
    `mcp__${ACP_BRIDGE_MCP_SERVER_NAME}__${toolName}`,
  ];
}

export function isOmnyoBridgeToolPermission(args: {
  toolCall: { name?: unknown; kind?: string | undefined } | undefined;
  toolNames: readonly string[];
}): boolean {
  const { toolCall, toolNames } = args;

  if (
    toolCall === undefined ||
    toolNames.length === 0 ||
    typeof toolCall.name !== "string"
  ) {
    return false;
  }

  if (toolCall.kind !== undefined && toolCall.kind !== "other") {
    return false;
  }

  const identifiers = new Set(toolNames.flatMap(qualifiedToolIdentifiers));

  return identifiers.has(toolCall.name);
}
