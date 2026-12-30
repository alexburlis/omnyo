import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  ProviderUsage,
  ProviderUsageResult,
  ProviderUsageWindow,
} from "@omnyo/provider-bridge-protocol";
import {
  compareVersions,
  readCliVersion,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import { z } from "zod";

const exec = promisify(execFile);

export async function antigravityLoginStatus(
  command: string,
  env: NodeJS.ProcessEnv,
  version: string | null,
) {
  if (version === null || compareVersions(version, "1.5.28") < 0) return null;

  try {
    await exec(command, ["login", "--status"], {
      env,
      timeout: 5000,
      maxBuffer: 256 * 1024,
    });

    return "ready";
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === 1
      ? "unauthenticated"
      : "unknown";
  }
}

function failure(message: string): ProviderUsage {
  return { status: "error", message, accountEmail: null, planLabel: null };
}

const envelope = z.object({
  status: z.literal("SUCCESS"),
  response: z.string(),
});

export function parseAntigravityUsage(stdout: string): ProviderUsage {
  const invalid = failure(
    "Antigravity did not return recognizable percentage limits.",
  );

  let data: unknown;

  try {
    data = JSON.parse(stdout);
  } catch {
    return invalid;
  }

  const parsed = envelope.safeParse(data);

  if (!parsed.success) return invalid;
  const windows: ProviderUsageWindow[] = [];

  for (const row of parsed.data.response.split(/\r?\n/u)) {
    if (!row.trim()) continue;
    const [group, period, remaining, reset, ...extra] = row.split("\t");

    if (
      !group?.trim() ||
      !period?.endsWith(" Limit Remaining") ||
      !remaining ||
      extra.length ||
      !/^\d+(?:\.\d+)?%$/u.test(remaining)
    )
      return invalid;
    const percent = Number(remaining.slice(0, -1));

    if (
      percent > 100 ||
      (reset && !z.iso.datetime({ offset: true }).safeParse(reset).success)
    )
      return invalid;
    const name = period.slice(0, -" Limit Remaining".length);

    if (!name.trim()) return invalid;
    windows.push({
      label: group + " · " + name,
      usedPercent: 100 - percent,
      resetsAt: reset || null,
    });
  }

  return windows.length
    ? { status: "ok", accountEmail: null, planLabel: null, windows }
    : invalid;
}

export async function readAntigravityUsage(
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<ProviderUsageResult> {
  const version = await readCliVersion(command);

  if (version === null || compareVersions(version, "1.5.22") < 0)
    return { supported: false };

  let usage: ProviderUsage;

  try {
    const { stdout } = await exec(command, ["usage", "--json"], {
      env,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    });

    usage = parseAntigravityUsage(stdout);
  } catch {
    usage = failure("Antigravity could not read quota for this sign-in.");
  }

  if (usage.status === "error") {
    const status = await antigravityLoginStatus(command, env, version);

    if (status === "unauthenticated")
      return { supported: true, usage: { status } };

    if (status === "ready") usage = { ...usage, signedIn: true };
  }

  return { supported: true, usage };
}
