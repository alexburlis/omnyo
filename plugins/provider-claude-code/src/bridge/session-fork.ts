import { open, readdir, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

const forkBoundaryEntrySchema = z.looseObject({ timestamp: z.iso.datetime() });

const TRANSCRIPT_READ_CHUNK_BYTES = 1024 * 1024;

export function claudeConfigDirectory(
  env: NodeJS.ProcessEnv,
  cwd: string,
): string {
  return resolve(cwd, env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
}

export async function readClaudeForkBoundary(
  configDirectory: string,
  sessionId: string,
): Promise<string | null> {
  const projectDirectories = await listProjectDirectories(
    join(configDirectory, "projects"),
  );

  for (const projectDirectory of projectDirectories) {
    let transcript: FileHandle;

    try {
      transcript = await open(join(projectDirectory, `${sessionId}.jsonl`));
    } catch {
      continue;
    }

    try {
      return await readForkBoundary(
        transcript.readLines({ highWaterMark: TRANSCRIPT_READ_CHUNK_BYTES }),
      );
    } finally {
      await transcript.close();
    }
  }

  return null;
}

async function readForkBoundary(
  lines: AsyncIterable<string>,
): Promise<string | null> {
  let lastForkedLine: string | null = null;

  for await (const line of lines) {
    if (line.includes('"forkedFrom":')) {
      lastForkedLine = line;
    } else if (line.includes('"uuid":')) {
      break;
    }
  }

  const lastForkedEntry = forkBoundaryEntrySchema.safeParse(
    lastForkedLine === null ? undefined : parseTranscriptLine(lastForkedLine),
  );

  return lastForkedEntry.success ? lastForkedEntry.data.timestamp : null;
}

async function listProjectDirectories(
  projectsDirectory: string,
): Promise<string[]> {
  try {
    return (await readdir(projectsDirectory, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(projectsDirectory, entry.name));
  } catch {
    return [];
  }
}

function parseTranscriptLine(line: string): unknown {
  if (line.trim().length === 0) {
    return undefined;
  }

  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
