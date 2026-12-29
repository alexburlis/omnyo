import { appendFile, mkdir, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";

const PLUGIN_LOG_MAX_BYTES = 5 * 1024 * 1024;

const PLUGIN_LOG_QUEUE_MAX_LINES = 2_000;

const PLUGIN_LOG_FILE = "plugin.log";

const PLUGIN_LOG_ROTATED_FILE = "plugin.log.1";

type PluginLogLevel = "debug" | "info" | "warn" | "error";

interface PluginLogQueueState {
  dir: string;
  lines: string[];
  ensuredDir: boolean;
  flushing: Promise<void> | null;
}

const logQueues = new Map<string, PluginLogQueueState>();

function pluginLogsDir(dataDir: string, pluginId: string): string {
  return join(dataDir, "plugins", pluginId, "logs");
}

function logQueueKey(dataDir: string, pluginId: string): string {
  return `${dataDir}\0${pluginId}`;
}

async function flushQueue(
  key: string,
  state: PluginLogQueueState,
): Promise<void> {
  try {
    while (state.lines.length > 0) {
      const batch = state.lines.splice(0, state.lines.length);
      const file = join(state.dir, PLUGIN_LOG_FILE);

      if (!state.ensuredDir) {
        await mkdir(state.dir, { recursive: true });
        state.ensuredDir = true;
      }

      try {
        if ((await stat(file)).size > PLUGIN_LOG_MAX_BYTES) {
          await rename(file, join(state.dir, PLUGIN_LOG_ROTATED_FILE));
        }
      } catch {}

      try {
        await appendFile(file, batch.join(""), "utf8");
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          state.ensuredDir = false;
          await mkdir(state.dir, { recursive: true });
          state.ensuredDir = true;
          await appendFile(file, batch.join(""), "utf8");
        }
      }
    }
  } catch {
    state.lines.length = 0;
  } finally {
    state.flushing = null;

    if (state.lines.length === 0) {
      logQueues.delete(key);
    } else {
      scheduleFlush(key, state);
    }
  }
}

function scheduleFlush(key: string, state: PluginLogQueueState): void {
  if (state.flushing !== null) return;

  state.flushing = new Promise<void>((resolve) => {
    queueMicrotask(() => {
      void flushQueue(key, state).finally(resolve);
    });
  });
}

export function appendPluginLogLine(
  dataDir: string,
  pluginId: string,
  level: PluginLogLevel,
  message: string,
): void {
  try {
    const key = logQueueKey(dataDir, pluginId);
    let state = logQueues.get(key);

    if (state === undefined) {
      state = {
        dir: pluginLogsDir(dataDir, pluginId),
        lines: [],
        ensuredDir: false,
        flushing: null,
      };
      logQueues.set(key, state);
    }

    const line = `${JSON.stringify({ ts: Date.now(), level, message })}\n`;

    if (state.lines.length >= PLUGIN_LOG_QUEUE_MAX_LINES) {
      state.lines.splice(
        0,
        state.lines.length - PLUGIN_LOG_QUEUE_MAX_LINES + 1,
      );
    }

    state.lines.push(line);
    scheduleFlush(key, state);
  } catch {}
}

function splitLines(content: string): string[] {
  return content.split("\n").filter((line) => line.length > 0);
}

export async function readPluginLogTail(
  dataDir: string,
  pluginId: string,
  tail: number,
): Promise<string[]> {
  const key = logQueueKey(dataDir, pluginId);

  for (let state = logQueues.get(key); state; state = logQueues.get(key)) {
    if (state.flushing === null) {
      scheduleFlush(key, state);
    }

    await state.flushing;
  }

  const dir = pluginLogsDir(dataDir, pluginId);
  const lines: string[] = [];

  for (const name of [PLUGIN_LOG_ROTATED_FILE, PLUGIN_LOG_FILE]) {
    try {
      lines.push(...splitLines(await readFile(join(dir, name), "utf8")));
    } catch {}
  }

  return tail <= 0 ? [] : lines.slice(-tail);
}
