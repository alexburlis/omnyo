import {
  killPortableProcess,
  spawnPortableProcess,
} from "@omnyo/process-utils";
import type {
  ProviderUsageResult,
  ProviderUsageWindow,
} from "../provider-maintenance.js";
import { clampPercent } from "../bridge-kit/provider-maintenance-kit.js";
import { z } from "zod";

const USAGE_TIMEOUT_MS = 20_000;

const USAGE_MAX_STDOUT_BYTES = 1024 * 1024;

const antigravityBucketSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    window: z.string().optional(),
    remaining_fraction: z.number().min(0).max(1),
    reset_time: z.string().nullish(),
  })
  .passthrough();

const antigravityGroupSchema = z
  .object({
    name: z.string().min(1),
    buckets: z.array(antigravityBucketSchema),
  })
  .passthrough();

const antigravityUsageResponseSchema = z
  .object({
    status: z.string(),
    command: z
      .object({
        name: z.literal("usage"),
        data: z
          .object({
            groups: z.array(antigravityGroupSchema),
          })
          .passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

function windowLabel(bucket: z.infer<typeof antigravityBucketSchema>): string {
  switch (bucket.window?.toLowerCase()) {
    case "5h":
    case "five_hour":
    case "five-hour":
      return "5-hour";
    case "weekly":
    case "7d":
      return "Weekly";
    default: {
      const cleaned = bucket.name
        ?.replace(/\s*limit\s*remaining\s*$/iu, "")
        .trim();

      return cleaned && cleaned.length > 0
        ? cleaned
        : (bucket.window ?? "Quota");
    }
  }
}

function parseResetTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);

  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;

  return new Date(timestamp).toISOString();
}

export function normalizeAntigravityUsage(raw: unknown): ProviderUsageResult {
  const parsed = antigravityUsageResponseSchema.safeParse(raw);

  if (!parsed.success || parsed.data.status !== "SUCCESS") {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Antigravity usage response was malformed.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  const windows: ProviderUsageWindow[] = [];

  for (const group of parsed.data.command.data.groups) {
    for (const bucket of group.buckets) {
      const usedPercent = clampPercent((1 - bucket.remaining_fraction) * 100);
      const resetsAt = parseResetTime(bucket.reset_time);

      windows.push({
        label: `${group.name} · ${windowLabel(bucket)}`,
        usedPercent,
        resetsAt,
      });
    }
  }

  if (windows.length === 0) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Antigravity returned no usage windows.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  return {
    supported: true,
    usage: {
      status: "ok",
      accountEmail: null,
      planLabel: null,
      windows,
    },
  };
}

export async function readAntigravityUsage(args: {
  command: string;
  env: NodeJS.ProcessEnv;
}): Promise<ProviderUsageResult> {
  const output = await new Promise<
    { ok: true; stdout: string } | { ok: false; message: string }
  >((resolve) => {
    let settled = false;
    let stdout = "";
    let stdoutBytes = 0;

    const child = spawnPortableProcess({
      command: args.command,
      args: [
        "-p",
        "/usage",
        "--output-format",
        "json",
        "--print-timeout",
        "15s",
      ],
      stdio: ["ignore", "pipe", "ignore"],
      env: args.env,
    });

    const finish = (
      result: { ok: true; stdout: string } | { ok: false; message: string },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      killPortableProcess(child, "SIGKILL");
      finish({
        ok: false,
        message: "Antigravity usage check timed out.",
      });
    }, USAGE_TIMEOUT_MS);

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk, "utf8");

      if (stdoutBytes > USAGE_MAX_STDOUT_BYTES) {
        killPortableProcess(child, "SIGKILL");
        finish({
          ok: false,
          message: "Antigravity usage output exceeded the maximum size.",
        });

        return;
      }

      stdout += chunk;
    });

    child.once("error", () => {
      finish({
        ok: false,
        message: "Could not launch Antigravity CLI to read usage.",
      });
    });

    child.once("close", (code) => {
      if (code !== 0) {
        finish({
          ok: false,
          message: `Antigravity usage check failed (exit ${String(code ?? "unknown")}).`,
        });

        return;
      }

      finish({ ok: true, stdout });
    });
  });

  if (!output.ok) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: output.message,
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(output.stdout);
  } catch {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Antigravity returned invalid JSON for usage.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  return normalizeAntigravityUsage(parsed);
}
