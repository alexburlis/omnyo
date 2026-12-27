import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
} from "@omnyo/plugin-sdk/host";
import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  hostContract,
  runshelfCliEnvelopeSchema,
  runshelfPayloadSchema,
  type RunShelfExecResult,
} from "./contracts.ts";

const execErrorSchema = z.looseObject({
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  code: z.union([z.number(), z.string()]).optional(),
  message: z.string().optional(),
});

const execFileAsync = promisify(execFile);

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

export function resolveRunShelfBinary(
  env: NodeJS.ProcessEnv = process.env,
  exists: (filePath: string) => boolean = isExecutable,
): string | null {
  const candidates = [
    env.RUNSHELF_BIN,
    "/Applications/RunShelf.app/Contents/Helpers/runshelf",
    path.join(homedir(), ".local", "bin", "runshelf"),
  ];

  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate;
  }

  const pathDirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);

  for (const dir of pathDirs) {
    const full = path.join(dir, "runshelf");

    if (exists(full)) return full;
  }

  return null;
}

export function parseRunShelfEnvelope(
  stdout: string,
  stderr: string,
  exitCode: number,
): RunShelfExecResult {
  const trimmed = stdout.trim();

  if (trimmed.length > 0) {
    try {
      const parsed = runshelfCliEnvelopeSchema.safeParse(JSON.parse(trimmed));

      if (parsed.success) {
        return {
          exitCode,
          ok: parsed.data.ok === true,
          data: parsed.data.data ?? null,
          errorCode: parsed.data.error?.code ?? null,
          errorMessage: parsed.data.error?.message ?? null,
        };
      }
    } catch {
      // Fall through to structured parse failure.
    }
  }

  return {
    exitCode,
    ok: false,
    data: null,
    errorCode: exitCode === 0 ? "invalid-output" : "command-failed",
    errorMessage: stderr.trim() || trimmed || `runshelf exited with code ${exitCode}`,
  };
}

function assertSafeArgs(args: readonly string[]): void {
  for (const arg of args) {
    if (arg.includes("\0")) {
      throw new Error("RunShelf argument must not contain NUL bytes");
    }
  }
}

export function createHostEntry(
  options: {
    resolveBinary?: () => string | null;
    runBinary?: (
      binary: string,
      args: string[],
      opts: { timeout: number; signal: AbortSignal },
    ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  } = {},
) {
  const resolveBinary = options.resolveBinary ?? (() => resolveRunShelfBinary());

  const runBinary =
    options.runBinary ??
    (async (binary, args, opts) => {
      try {
        const result = await execFileAsync(binary, args, {
          timeout: opts.timeout,
          signal: opts.signal,
          maxBuffer: 8 * 1024 * 1024,
        });

        return { stdout: result.stdout, stderr: result.stderr, exitCode: 0 };
      } catch (error) {
        const parsedErr = execErrorSchema.safeParse(error);
        const err = parsedErr.success ? parsedErr.data : {};

        const exitCode =
          err.code !== undefined && Number.isInteger(err.code) ? Number(err.code) : 1;

        return {
          stdout: err.stdout ?? "",
          stderr: err.stderr ?? err.message ?? "runshelf execution failed",
          exitCode,
        };
      }
    });

  return experimental_defineHostEntry({
    contract: hostContract,
    handlers: {
      async probe(_input, context: ExperimentalHostRpcContext) {
        const binary = resolveBinary();

        if (!binary) {
          return { available: false, binaryPath: null, version: null };
        }

        const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);

        const result = await runBinary(binary, ["version", "--json"], {
          timeout: 10_000,
          signal,
        });

        const parsed = parseRunShelfEnvelope(result.stdout, result.stderr, result.exitCode);

        const payload = runshelfPayloadSchema.safeParse(parsed.data);
        const version = payload.success ? (payload.data.version ?? null) : null;

        return {
          available: parsed.ok,
          binaryPath: binary,
          version,
        };
      },
      async exec(input, context: ExperimentalHostRpcContext) {
        assertSafeArgs(input.args);
        const binary = resolveBinary();

        if (!binary) {
          return {
            exitCode: 9,
            ok: false,
            data: null,
            errorCode: "dependency-failure",
            errorMessage: "runshelf binary was not found on this machine",
          };
        }

        const args = input.args.includes("--json") ? [...input.args] : [...input.args, "--json"];

        const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);

        const result = await runBinary(binary, args, {
          timeout: input.timeoutMs ?? 120_000,
          signal,
        });

        return parseRunShelfEnvelope(result.stdout, result.stderr, result.exitCode);
      },
    },
  });
}

export default createHostEntry();
