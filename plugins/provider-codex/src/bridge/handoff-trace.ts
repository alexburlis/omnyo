import { createHash } from "node:crypto";

function tag(id: string) {
  return createHash("sha256").update(id).digest("hex").slice(0, 24);
}

export function traceCodexOutput(
  stage: "command" | "dynamic" | "output",
  threadId: string,
  callId: string,
) {
  if (!threadId || !callId || threadId.length > 512 || callId.length > 512)
    return;

  process.stderr.write(
    `omnyo-handoff ${stage} ${Date.now()} ${tag(threadId)} ${tag(callId)}\n`,
  );
}

export function traceCodexNotification(
  method: "item/completed" | "rawResponseItem/completed",
  params: unknown,
) {
  if (
    !params ||
    typeof params !== "object" ||
    !("threadId" in params) ||
    typeof params.threadId !== "string" ||
    !("item" in params)
  )
    return;

  const item = params.item;

  if (!item || typeof item !== "object" || !("type" in item)) return;

  if (
    method === "item/completed" &&
    item.type === "commandExecution" &&
    "id" in item &&
    typeof item.id === "string"
  ) {
    traceCodexOutput("command", params.threadId, item.id);
  }

  if (
    method === "rawResponseItem/completed" &&
    (item.type === "function_call_output" ||
      item.type === "custom_tool_call_output") &&
    "call_id" in item &&
    typeof item.call_id === "string"
  ) {
    traceCodexOutput("output", params.threadId, item.call_id);
  }
}
