import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const CONSUMER_PATH = fileURLToPath(
  new URL("./strict-consumer.virtual.ts", import.meta.url),
);

const CONSUMER_SOURCE = `
import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import * as zm from "zod/mini";

export const contract = defineRpcContract({
  classic: {
    input: z.object({ name: z.string() }),
    output: z.object({ ok: z.boolean() }),
  },
  mini: {
    input: zm.object({ name: zm.string() }),
    output: zm.object({ ok: zm.boolean() }),
  },
});

// Consumer written against Omnyo 1.0.421 (1f1b790e1). Keep its expectations
// independent of current SDK types. Extend with a new fixture for a new major.
import type { PluginApi } from "@omnyo/plugin-sdk";
import { experimental_providerUsageSourceV1 as usage } from "@omnyo/plugin-sdk/provider-usage";
import { experimental_workflowModelV1 as models } from "@omnyo/plugin-sdk/workflow-model";

declare const api: PluginApi;
api.events.on("turn.failed", (event: {
  threadId: string;
  requestId: string;
  turnId: string | null;
  attemptNumber: number;
  inputAccepted: boolean;
}) => {});
api.events.on("thread.idle", (event: {
  thread: { id: string };
  lastAssistantText: string | null;
}) => {});
api.experimental_hooks.on("message.dispatch", ({ thread, host }) => {
  const hostId: string | undefined = host?.id;
  return hostId ? { action: "proceed" } : { action: "wait", reason: thread.id };
});

const list = usage.usageSourceRpcContract["provider-usage.v1.listResources"];
const fetchResource = usage.usageSourceRpcContract["provider-usage.v1.getResource"];
const complete = models.contract.workflowModelComplete;
type Accepts<T, U extends T> = U;
type ListRequest = Accepts<z.input<typeof list.input>, {}>;
type ResourceRequest = Accepts<z.input<typeof fetchResource.input>, {
  resourceId: string;
  refresh: boolean;
}>;
type Inventory = Accepts<{ resources: Array<{
  id: string;
  label: string;
  providerId: string;
  accountKey: string | null;
  scope: { kind: "shared" } | { kind: "host"; hostId: string; hostName: string };
}> }, z.output<typeof list.output>>;
type Measurement = Accepts<{
  observedAt: number | null;
  accountKey: string | null;
  usage: { status: string };
}, z.output<typeof fetchResource.output>>;
type CompletionRequest = Accepts<z.input<typeof complete.input>, {
  hostId: string;
  attemptId: string;
  model: string;
  prompt: string;
  timeoutMs: number;
  maxOutputBytes: number;
}>;
type Completion = Accepts<
  | { ok: true; attemptId: string; text: string }
  | { ok: false; attemptId: string; message: string; code:
      "caller_not_allowed" | "subscription_transport_unverified" |
      "allowance_unavailable" | "invalid_response" | "request_failed" |
      "timeout" | "cancelled" },
  z.output<typeof complete.output>
>;
`;

function isConsumer(fileName: string): boolean {
  return resolve(fileName) === CONSUMER_PATH;
}

function consumerDiagnostics(compilerOptions: ts.CompilerOptions): string[] {
  const host = ts.createCompilerHost(compilerOptions);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (fileName) =>
    isConsumer(fileName) ? CONSUMER_SOURCE : readFile(fileName);
  host.fileExists = (fileName) => isConsumer(fileName) || fileExists(fileName);
  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    isConsumer(fileName)
      ? ts.createSourceFile(fileName, CONSUMER_SOURCE, languageVersion)
      : getSourceFile(fileName, languageVersion, ...rest);
  const program = ts.createProgram([CONSUMER_PATH], compilerOptions, host);

  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    );
}

describe("published plugin SDK declarations in strict consumers", () => {
  it("support released service calls, events, hooks and strict Zod contracts", () => {
    expect(
      consumerDiagnostics({
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        strict: true,
        exactOptionalPropertyTypes: true,
        skipLibCheck: true,
        noEmit: true,
        types: [],
      }),
    ).toEqual([]);
  }, 60_000);
});
