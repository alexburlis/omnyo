import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const SPOTLIGHT_VOLUME_CONFIGURATION_PLIST =
  "/System/Volumes/Data/.Spotlight-V100/VolumeConfiguration.plist";

const run = promisify(execFile);

const readExclusions =
  'do shell script "/usr/bin/mdutil -P /System/Volumes/Data | /usr/bin/plutil -extract Exclusions json -o - -" with administrator privileges with prompt "Omnyo wants to read Spotlight’s Search Privacy list once to check the selected folders."';

export function parseSpotlightExclusions(json: string): string[] | null {
  const values: unknown = JSON.parse(json);

  return Array.isArray(values) &&
    values.every((x) => typeof x === "string" && x.startsWith("/"))
    ? values
    : null;
}

function dataPath(path: string) {
  const normalized = path.replace(/^\/System\/Volumes\/Data(?=\/)/u, "");
  let end = normalized.length;

  while (end > 0 && normalized[end - 1] === "/") end -= 1;

  return normalized.slice(0, end);
}

export function isPathExcludedByList(
  target: string,
  exclusions: readonly string[],
) {
  const path = dataPath(target);

  return exclusions.some((raw) => {
    const entry = dataPath(raw);

    return entry.length > 0 && (path === entry || path.startsWith(entry + "/"));
  });
}

let checking = false;

export async function verifySpotlightWithAdmin(paths: readonly string[]) {
  if (process.platform !== "darwin" || checking || !paths.length)
    return "unavailable";
  checking = true;

  try {
    const { stdout } = await run("/usr/bin/osascript", ["-e", readExclusions], {
      timeout: 90_000,
      encoding: "utf8",
    });

    const exclusions = parseSpotlightExclusions(stdout);

    if (!exclusions) return "unavailable";

    return paths.every((path) => isPathExcludedByList(path, exclusions))
      ? "verified"
      : "missing";
  } catch (error) {
    return error instanceof Error && /\(-128\)/u.test(error.message)
      ? "cancelled"
      : "unavailable";
  } finally {
    checking = false;
  }
}
