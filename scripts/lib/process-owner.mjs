import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function processListing(args) {
  try {
    const { stdout } = await execFileAsync("/bin/ps", args, {
      env: { ...process.env, LC_ALL: "C" },
      encoding: "utf8",
      timeout: 5000,
    });

    return stdout.trim();
  } catch {
    return "";
  }
}

export async function readProcessStart(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;

  return (await processListing(["-p", String(pid), "-o", "lstart="])) || null;
}

export function isPidRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export async function isRecordAlive(record, starts) {
  if (
    record === null ||
    typeof record !== "object" ||
    !Number.isInteger(record.pid) ||
    record.pid <= 0
  ) {
    return false;
  }

  if (!isPidRunning(record.pid)) {
    return false;
  }

  if (
    typeof record.processStart === "string" &&
    record.processStart.length > 0
  ) {
    if (starts?.get(record.pid) === record.processStart) return true;
    const observedStart = await readProcessStart(record.pid);

    if (observedStart === null) {
      return isPidRunning(record.pid);
    }

    if (observedStart !== record.processStart) {
      return false;
    }
  }

  return true;
}
