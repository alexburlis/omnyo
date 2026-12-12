import { extractAcpCommand } from "../acp/tool-call-operation.js";
import { isJsonObject } from "../session/decode.js";
import { isTerminalToolCallStatus } from "../session/session-model.js";
import type { AcpToolCallEntity } from "../session/session-types.js";

export function isPersistentServer(
  call: AcpToolCallEntity,
  laterExecutionCompleted = false,
): boolean {
  if (call.kind !== "execute") return false;

  if (
    call.status !== "in_progress" &&
    !(call.status === "pending" && laterExecutionCompleted)
  )
    return false;

  const command = extractAcpCommand(call);

  if (!command) return false;

  const launch = command
    .trim()
    .replace(/^cd\s+[\w./~-]+\s*&&\s*/u, "")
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

  while (/^[A-Za-z_]\w*=/u.test(words[index] ?? "")) index++;

  const executable = words[index];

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

export function consumeServerUpdate(
  detached: Set<string>,
  update: unknown,
): "foreground" | "background" | "failed" {
  if (detached.size === 0 || !isJsonObject(update)) return "foreground";
  const id = update["toolCallId"];

  if (typeof id !== "string" || !detached.has(id)) return "foreground";

  switch (update["sessionUpdate"]) {
    case "tool_call":
      detached.delete(id);

      return "foreground";
    case "tool_call_content_chunk":
      return "background";
    case "tool_call_update": {
      const status = update["status"];

      if (typeof status === "string" && isTerminalToolCallStatus(status)) {
        detached.delete(id);
      }

      return status === "failed" ? "failed" : "background";
    }

    default:
      return "foreground";
  }
}
