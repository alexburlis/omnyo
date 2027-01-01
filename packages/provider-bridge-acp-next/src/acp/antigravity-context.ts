import { win32 } from "node:path";
import { ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED } from "@omnyo/domain";
import { hasInteractiveWindowsSession } from "@omnyo/process-utils";

/** Capability probes and configured agents may omit or override the dialect. */
export async function antigravityLaunchBlock(
  command: string | null,
  dialectId?: string,
  providerId?: string,
): Promise<string | null> {
  if (
    providerId !== "acp-antigravity" &&
    dialectId !== "antigravity" &&
    !/^agy(?:\.(?:exe|com|bat|cmd|ps1))?$/iu.test(win32.basename(command ?? ""))
  )
    return null;

  return (await hasInteractiveWindowsSession())
    ? null
    : ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED;
}

export async function checkAcpLaunch(
  command: string,
  dialectId?: string,
  providerId?: string,
) {
  const block = await antigravityLaunchBlock(command, dialectId, providerId);

  if (block) throw new Error(block);
}
