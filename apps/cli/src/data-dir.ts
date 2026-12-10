import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  parseDataDirEnvValue,
  resolveProdDataDir,
} from "@omnyo/config/runtime";

export function resolveCliDataDir(
  env: NodeJS.ProcessEnv = process.env,
  dataDirOption?: string,
): string {
  const homeDir = homedir();

  if (dataDirOption !== undefined) {
    if (dataDirOption.trim().length === 0) {
      throw new Error("--data-dir must not be empty.");
    }

    return resolve(
      parseDataDirEnvValue({ homeDir, rawDataDir: dataDirOption }),
    );
  }

  const configured = env.OMNYO_DATA_DIR;

  return resolve(
    configured === undefined || configured.trim().length === 0
      ? resolveProdDataDir({ homeDir })
      : parseDataDirEnvValue({ homeDir, rawDataDir: configured }),
  );
}
