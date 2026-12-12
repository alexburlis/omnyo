import { extractAcpCommand } from "../acp/tool-call-operation.js";
import { isJsonObject } from "../session/decode.js";
import { isTerminalToolCallStatus } from "../session/session-model.js";
import type { AcpToolCallEntity } from "../session/session-types.js";

export function shouldDetachExecution(
  call: AcpToolCallEntity,
  { hasReply, laterExecutionCompleted } = {
    hasReply: true,
    laterExecutionCompleted: false,
  },
): boolean {
  if (call.kind !== "execute") return false;

  if (call.status !== "in_progress" && call.status !== "pending") return false;

  if (
    isJsonObject(call.rawInput) &&
    (call.rawInput["background"] === true ||
      call.rawInput["run_in_background"] === true)
  ) {
    return true;
  }

  const command = extractAcpCommand(call);

  if (!command) return false;

  const launch = command
    .trim()
    .replace(/^cd\s+[\w./~-]+\s*&&\s*/u, "")
    .replace(
      /(^|\s)OMNYO_KEEP_RUNNING=(?:"1"|'1')(?=\s|;|$)/gu,
      "$1OMNYO_KEEP_RUNNING=1",
    )
    .replace(
      /^export\s+OMNYO_KEEP_RUNNING=1\s*(?:;|&&)\s*/u,
      "OMNYO_KEEP_RUNNING=1 ",
    )
    .replace(/\s+2>&1$/u, "")
    .replace(/\s+>>?\s*[\w./~-]+$/u, "");

  if (/[;&|()<>$'"\x60\\\r\n]/u.test(launch)) return false;

  const words = launch.split(/\s+/u);

  if (words.some((word) => ["--help", "--version", "-h", "-v"].includes(word)))
    return false;
  let index = 0;

  if (words[index] === "env") {
    index++;

    while (words[index] === "-u" && /^\w+$/u.test(words[index + 1] ?? ""))
      index += 2;
  }

  let keepRunning: boolean | undefined;

  while (/^[A-Za-z_]\w*=/u.test(words[index] ?? "")) {
    const assignment = words[index]!;

    if (assignment.startsWith("OMNYO_KEEP_RUNNING="))
      keepRunning = assignment === "OMNYO_KEEP_RUNNING=1";
    index++;
  }

  const executable = words[index];

  if (!executable) return false;

  if (keepRunning !== undefined) return keepRunning;

  if (!hasReply) return false;

  if (call.status === "pending" && !laterExecutionCompleted) return false;

  if (executable === "python" || executable === "python3") {
    return words[index + 1] === "-m" && words[index + 2] === "http.server";
  }

  if (executable === "npx") index++;
  else if (executable === "pnpm" && words[index + 1] === "exec") index += 2;

  const subcommand = words[index + 1];

  switch (words[index]) {
    case "expo":
      return subcommand === "start";
    case "next":
      return subcommand === "dev";
    case "vite":
      return (
        !words.includes("build") &&
        (!subcommand || subcommand.startsWith("-") || subcommand === "preview")
      );
    default:
      return false;
  }
}

export type DetachedExecutions = Map<string, "running" | "settled">;

export function consumeDetachedUpdate(
  detached: DetachedExecutions,
  update: unknown,
): "foreground" | "background" | "failed" {
  if (detached.size === 0 || !isJsonObject(update)) return "foreground";
  const id = update["toolCallId"];

  if (typeof id !== "string") return "foreground";
  const state = detached.get(id);

  if (!state) return "foreground";

  switch (update["sessionUpdate"]) {
    case "tool_call":
      detached.delete(id);

      return "foreground";
    case "tool_call_content_chunk":
      return "background";
    case "tool_call_update": {
      if (state === "settled") return "background";
      const status = update["status"];

      if (typeof status === "string" && isTerminalToolCallStatus(status)) {
        detached.set(id, "settled");
      }

      return status === "failed" ? "failed" : "background";
    }

    default:
      return "foreground";
  }
}
