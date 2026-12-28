import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import type { AcpSessionParams } from "../session-params.js";
import {
  acquireApprovalLock,
  errorCode,
  writeApprovalJson,
} from "./approval-file.js";
import { ACP_BRIDGE_MCP_SERVER_NAME } from "./tool-proxy-mcp.js";

const tools = [
  "omnyo_lookup",
  "glance_show",
  "glance_set",
  "report_chat_outcome",
];

const server = ACP_BRIDGE_MCP_SERVER_NAME;

const unavailable =
  "Omnyo could not verify Antigravity’s MCP rules on this machine. Internal tools may prompt for approval.";

const restricted =
  "Antigravity’s permission settings on this machine restrict some Omnyo tools.";

const ruleList = z.array(z.string()).optional();

const schema = z.looseObject({
  toolPermission: z.string().optional(),
  permissions: z
    .looseObject({ allow: ruleList, ask: ruleList, deny: ruleList })
    .optional(),
});

export function nativeAntigravity(args: {
  dialectId?: string | undefined;
  command: string | null;
}) {
  return (
    args.dialectId === "antigravity" &&
    args.command !== null &&
    /^agy(?:\.exe)?$/iu.test(path.basename(args.command))
  );
}

export function antigravityAutoTools(
  params: Pick<
    AcpSessionParams,
    "agent" | "permissionMode" | "promptMode" | "dynamicTools" | "dialectId"
  >,
) {
  if (
    !nativeAntigravity({
      dialectId: params.dialectId,
      command: params.agent.command,
    }) ||
    params.agent.args.length !== 1 ||
    params.agent.args[0] !== "acp" ||
    params.permissionMode !== "auto" ||
    params.promptMode === "plan"
  )
    return [];

  return tools.filter((name) =>
    params.dynamicTools?.some((tool) => tool.name === name),
  );
}

async function readProfile(home: string) {
  const root = path.join(home, ".gemini");
  const dir = path.join(root, "antigravity-cli");
  const file = path.join(dir, "settings.json");
  let text: string | undefined;

  try {
    for (const folder of [root, dir]) {
      if (!(await lstat(folder)).isDirectory())
        throw new Error("Indirect profile directory");
    }

    const info = await lstat(file);

    if (!info.isFile() || info.nlink !== 1)
      throw new Error("Indirect settings file");
    text = await readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }

  const settings = schema.parse(text === undefined ? {} : JSON.parse(text));

  return { file, text, settings };
}

function evaluate(settings: z.infer<typeof schema>, names: readonly string[]) {
  const { allow = [], ask = [], deny = [] } = settings.permissions ?? {};

  const matches = (list: string[], rule: string) =>
    list.includes(rule) ||
    list.includes(`mcp(${server}/*)`) ||
    list.includes("mcp(*)");

  const missing: string[] = [];
  let warning: string | null = null;

  for (const name of tools) {
    if (!names.includes(name)) continue;
    const rule = `mcp(${server}/${name})`;

    if (
      settings.toolPermission === "strict" ||
      matches(deny, rule) ||
      matches(ask, rule)
    ) {
      warning = restricted;
    } else if (
      settings.toolPermission !== "always-proceed" &&
      !matches(allow, rule)
    ) {
      missing.push(rule);
    }
  }

  return { missing, warning };
}

export async function inspectAntigravityApprovals(home = homedir()) {
  try {
    const { settings } = await readProfile(home);
    const { missing, warning } = evaluate(settings, tools);

    return (
      warning ??
      (missing.length
        ? "Omnyo will add missing internal tool rules when an Antigravity Auto chat uses this machine."
        : null)
    );
  } catch {
    return unavailable;
  }
}

export async function ensureAntigravityApprovals(
  names: readonly string[],
  home = homedir(),
) {
  if (!names.length) return null;

  try {
    const initial = await readProfile(home);
    const first = evaluate(initial.settings, names);

    if (!first.missing.length) return first.warning;

    const release = await acquireApprovalLock(initial.file);

    try {
      const { file, settings, text } = await readProfile(home);
      const { missing, warning } = evaluate(settings, names);

      if (!missing.length) return warning;
      const permissions = settings.permissions ?? {};
      permissions.allow = [...(permissions.allow ?? []), ...missing];
      settings.permissions = permissions;
      await writeApprovalJson(file, settings, async () => {
        if ((await readProfile(home)).text !== text)
          throw new Error("Settings changed during update");
      });
      const verified = evaluate((await readProfile(home)).settings, names);

      return verified.missing.length ? unavailable : verified.warning;
    } finally {
      await release();
    }
  } catch {
    return unavailable;
  }
}
