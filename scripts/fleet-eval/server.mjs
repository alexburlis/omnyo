import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { cases } from "./cases.mjs";
import { simulate } from "./simulation.mjs";

const provider = createRequire(
  new URL(
    "../../packages/provider-bridge-acp-next/package.json",
    import.meta.url,
  ),
);

const { Server } = provider("@modelcontextprotocol/sdk/server/index.js");

const { StdioServerTransport } = provider(
  "@modelcontextprotocol/sdk/server/stdio.js",
);

const { CallToolRequestSchema, ListToolsRequestSchema } = provider(
  "@modelcontextprotocol/sdk/types.js",
);

const root = process.argv[2];

const { id, context, code } = JSON.parse(
  readFileSync(join(root, "trial.json"), "utf8"),
);

const item = cases.find((c) => c.id === id);

const simulation = simulate(item, context, code);

const server = new Server(
  { name: "omnyo-bridge", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, () => {
  if (context.providerId === "acp-antigravity")
    writeFileSync(
      join(root, "inventory.json"),
      JSON.stringify(context.tools.map((t) => t.name)),
      { mode: 0o600 },
    );

  return { tools: context.tools };
});

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const result = await simulation.invoke(params.name, params.arguments ?? {});
  appendFileSync(
    join(root, "trace.jsonl"),
    JSON.stringify(simulation.trace.at(-1)) + "\n",
    { mode: 0o600 },
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    isError: Boolean(result.error),
  };
});

await server.connect(new StdioServerTransport());
