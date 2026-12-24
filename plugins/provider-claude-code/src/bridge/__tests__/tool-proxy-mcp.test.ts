import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import {
  buildBridgeMcpServer,
  isClaudeToolSearchDisabled,
} from "../tool-proxy-mcp.js";

const RESULT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    value: {
      type: "object",
      required: ["verdict", "blockers"],
      properties: {
        verdict: { enum: ["merge", "do-not-merge"] },
        blockers: {
          type: "array",
          items: {
            type: "object",
            required: ["title"],
            properties: { title: { type: "string" } },
          },
        },
      },
    },
  },
  required: ["value"],
  additionalProperties: false,
};

async function connect(server: ReturnType<typeof buildBridgeMcpServer>) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  await server.instance.connect(serverTransport);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);

  return client;
}

describe("buildBridgeMcpServer", () => {
  it("serves registered JSON schemas verbatim over tools/list", async () => {
    const server = buildBridgeMcpServer(
      [
        {
          name: "omnyo_workflow_result",
          description: "Return the structured result.",
          inputSchema: RESULT_SCHEMA,
        },
        {
          name: "omnyo_odd_tool",
          description: "Tool registered with a non-object schema.",
          inputSchema: { type: "string" },
        },
      ],
      async () => ({ content: "unused" }),
    );

    const client = await connect(server);

    const listed = await client.listTools();
    expect(listed.tools).toHaveLength(2);
    expect(listed.tools[0]).toMatchObject({
      name: "omnyo_workflow_result",
      description: "Return the structured result.",
      inputSchema: RESULT_SCHEMA,
    });
    expect(listed.tools[1]?.inputSchema).toEqual({ type: "object" });
    await client.close();
  });

  it("keeps only Omnyo's question tool loaded outside tool search", async () => {
    const server = buildBridgeMcpServer(
      [
        {
          name: "AskUserQuestion",
          description: "Ask the user.",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "omnyo_other_tool",
          description: "Another tool.",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      async () => ({ content: "unused" }),
    );

    const client = await connect(server);

    const listed = await client.listTools();
    expect(listed.tools[0]?._meta).toEqual({ "anthropic/alwaysLoad": true });
    expect(listed.tools[1]?._meta).toBeUndefined();
    await client.close();
  });

  it("forwards tool calls with raw arguments and reports errors", async () => {
    const calls: Array<{ toolName: string; args: Record<string, unknown> }> =
      [];

    const server = buildBridgeMcpServer(
      [
        {
          name: "omnyo_workflow_result",
          description: "Return the structured result.",
          inputSchema: RESULT_SCHEMA,
        },
      ],
      async (toolName, args) => {
        calls.push({ toolName, args });

        return { content: '{"accepted":true}' };
      },
    );

    const client = await connect(server);

    const result = await client.callTool({
      name: "omnyo_workflow_result",
      arguments: { value: { verdict: "merge", blockers: [] } },
    });

    expect(result).toMatchObject({
      content: [{ type: "text", text: '{"accepted":true}' }],
    });
    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([
      {
        toolName: "omnyo_workflow_result",
        args: { value: { verdict: "merge", blockers: [] } },
      },
    ]);

    const unknown = await client.callTool({
      name: "omnyo_missing",
      arguments: {},
    });

    expect(unknown).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Unknown tool: omnyo_missing" }],
    });
    await client.close();
  });

  it("serves an image-only tool result as an MCP image block", async () => {
    const server = buildBridgeMcpServer(
      [
        {
          name: "browser_screenshot",
          description: "A PNG of the current page.",
          inputSchema: { type: "object" },
        },
      ],
      async () => ({
        content: "",
        contentBlocks: [
          {
            type: "image" as const,
            data: "iVBORw0KGgo=",
            mimeType: "image/png",
          },
        ],
        images: [{ data: "iVBORw0KGgo=", mimeType: "image/png" }],
      }),
    );

    const client = await connect(server);

    const result = await client.callTool({
      name: "browser_screenshot",
      arguments: {},
    });

    expect(result.content).toEqual([
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ]);
    await client.close();
  });

  it("defers AskUserQuestion schema with searchHint in compact mode and honors disabled tool search", async () => {
    expect(isClaudeToolSearchDisabled({})).toBe(false);
    expect(isClaudeToolSearchDisabled({ ENABLE_TOOL_SEARCH: "true" })).toBe(
      false,
    );
    expect(isClaudeToolSearchDisabled({ ENABLE_TOOL_SEARCH: "false" })).toBe(
      true,
    );
    expect(isClaudeToolSearchDisabled({ ENABLE_TOOL_SEARCH: "0" })).toBe(true);
    expect(isClaudeToolSearchDisabled({ ENABLE_TOOL_SEARCH: "OFF" })).toBe(
      true,
    );

    const compactTools = [
      {
        name: "omnyo_lookup",
        description: "Lookup procedures.",
        inputSchema: { type: "object", properties: {} },
        exposure: "eager" as const,
      },
      {
        name: "AskUserQuestion",
        description: "Ask the user.",
        inputSchema: { type: "object", properties: {} },
        exposure: "deferred-native" as const,
        searchHint: "ask user decision question",
      },
    ];

    const compactServer = buildBridgeMcpServer(
      compactTools,
      async () => ({ content: "unused" }),
      { toolSearchEnabled: true },
    );

    const compactClient = await connect(compactServer);
    const compactListed = await compactClient.listTools();

    expect(compactListed.tools[0]?._meta).toEqual({
      "anthropic/alwaysLoad": true,
    });
    expect(compactListed.tools[1]?._meta).toEqual({
      "anthropic/searchHint": "ask user decision question",
    });
    await compactClient.close();

    const fallbackServer = buildBridgeMcpServer(
      compactTools,
      async () => ({ content: "unused" }),
      { toolSearchEnabled: false },
    );

    const fallbackClient = await connect(fallbackServer);
    const fallbackListed = await fallbackClient.listTools();

    expect(fallbackListed.tools[0]?._meta).toBeUndefined();
    expect(fallbackListed.tools[1]?._meta).toEqual({
      "anthropic/alwaysLoad": true,
    });
    await fallbackClient.close();
  });
});
