import { fstatSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import type { Logger } from "pino";
import { loadLoggerConfig } from "@omnyo/config/logger";

export type { Logger };

const ROTATED_LOG_FILE_COUNT = 5;

interface CreateLoggerOptions {
  component: string;
  base?: Record<string, unknown>;
  dataDir?: string;
}

function sanitizeComponentName(component: string): string {
  const trimmed = component.trim();

  if (!trimmed) {
    throw new Error("Logger component is required");
  }

  return trimmed.replace(/[^a-zA-Z0-9._-]+/gu, "-");
}

function stdoutIsPlainFile(): boolean {
  try {
    return fstatSync(1).isFile();
  } catch {
    return false;
  }
}

function isEnoentError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function pruneRotatedLogFiles(logDir: string, component: string): void {
  const prefix = `${component}.`;
  const rotatedFiles: Array<{ mtimeMs: number; path: string }> = [];

  for (const entry of readdirSync(logDir)) {
    if (
      !entry.startsWith(prefix) ||
      !/^\d+\.log$/u.test(entry.slice(prefix.length))
    ) {
      continue;
    }

    const path = join(logDir, entry);

    try {
      rotatedFiles.push({ mtimeMs: statSync(path).mtimeMs, path });
    } catch (error) {
      if (isEnoentError(error)) {
        continue;
      }

      throw error;
    }
  }

  rotatedFiles.sort((left, right) => right.mtimeMs - left.mtimeMs);

  for (const { path } of rotatedFiles.slice(ROTATED_LOG_FILE_COUNT)) {
    rmSync(path, { force: true });
  }
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const component = sanitizeComponentName(options.component);
  const loggerConfig = loadLoggerConfig({ dataDir: options.dataDir });
  const dataDir = loggerConfig.OMNYO_DATA_DIR;
  const logDir = join(dataDir, "logs");
  mkdirSync(logDir, { recursive: true });
  pruneRotatedLogFiles(logDir, component);

  const loggerOptions = {
    level: loggerConfig.OMNYO_LOG_LEVEL,
    base: {
      component,
      ...(options.base ?? {}),
    },
    serializers: {
      err: pino.stdSerializers.errWithCause,
      error: pino.stdSerializers.errWithCause,
    },
  } satisfies pino.LoggerOptions;

  const targets: pino.TransportTargetOptions[] = [
    {
      target: "pino-roll",
      options: {
        file: join(logDir, `${component}.log`),
        frequency: "daily",
        limit: { count: ROTATED_LOG_FILE_COUNT },
        size: "10m",
      },
      level: loggerConfig.OMNYO_LOG_LEVEL,
    },
  ];

  if (!process.env.VITEST && !stdoutIsPlainFile()) {
    targets.push({
      target: "pino-pretty",
      options: {
        ignore: "pid,hostname,component",
        messageFormat: "[{component}] {msg}",
        singleLine: true,
        translateTime: "SYS:HH:MM:ss",
      },
      level: loggerConfig.OMNYO_LOG_LEVEL,
    });
  }

  const transport = pino.transport({ targets });

  return pino(loggerOptions, transport);
}
