import { createHmac, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isLoopbackHostname } from "./loopback.js";
import { resolveConfiguredDataDir, resolveProdDataDir } from "./runtime.js";
import { replaceWindowsStateFile } from "./windows-state-file.js";

export {
  browserApprovalPath,
  browserNonce,
  browserDigest,
  equalBrowserProof,
  signBrowserOperation,
  type BrowserOwnerAction,
  type BrowserChallenge,
} from "./browser-approval.js";

export const LOCAL_AUTH_TOKEN_HEADER = "x-omnyo-local-token";

export const LOCAL_AUTH_COOKIE_NAME = "omnyo_local_session";

export const LOCAL_AUTH_TOKEN_FILE_NAME = "local-auth-token";

export const LOCAL_AUTH_TOKEN_ENV_NAME = "OMNYO_LOCAL_AUTH_TOKEN";

export const LOCAL_AUTH_TOKEN_PREFIX = "omnyolt_";

const LOCAL_SESSION_DERIVATION_CONTEXT = "omnyo-local-session-v1";

const LOCAL_CLI_DERIVATION_CONTEXT = "omnyo-local-cli-v1";

export const LOCAL_CLI_AUTH_TOKEN_PREFIX = "omnyoclt_";

const MAX_LOCAL_AUTH_TOKEN_BYTES = 256;

const LOCAL_AUTH_DIR_MODE = 0o700;

const LOCAL_AUTH_FILE_MODE = 0o600;

export function generateLocalAuthToken(): string {
  return `${LOCAL_AUTH_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
}

export function deriveLocalSessionCookieValue(token: string): string {
  return `v1.${createHmac("sha256", token).update(LOCAL_SESSION_DERIVATION_CONTEXT).digest("hex")}`;
}

export function deriveLocalCliAuthToken(token: string): string {
  return `${LOCAL_CLI_AUTH_TOKEN_PREFIX}${createHmac("sha256", token).update(LOCAL_CLI_DERIVATION_CONTEXT).digest("hex")}`;
}

export function isLoopbackServerUrl(serverUrl: string): boolean {
  try {
    const parsed = new URL(serverUrl);

    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function localAuthTokenPath(dataDir: string): string {
  return join(dataDir, LOCAL_AUTH_TOKEN_FILE_NAME);
}

function validateTokenValue(value: string): string | null {
  const trimmed = value.trim();

  if (trimmed.length === 0 || /[\r\n\0]/u.test(trimmed)) {
    return null;
  }

  return trimmed;
}

function readPrivateTokenFileSync(filePath: string): string | null {
  const flags =
    constants.O_RDONLY |
    (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);

  let fd: number | null = null;

  try {
    const preStat = lstatSync(filePath);

    if (preStat.isSymbolicLink() || !preStat.isFile()) {
      return null;
    }

    fd = openSync(filePath, flags);
    const stat = fstatSync(fd);

    if (!stat.isFile() || stat.size > MAX_LOCAL_AUTH_TOKEN_BYTES) {
      return null;
    }

    if (process.platform !== "win32") {
      if ((stat.mode & 0o077) !== 0) {
        return null;
      }

      if (
        typeof process.getuid === "function" &&
        stat.uid !== process.getuid()
      ) {
        return null;
      }
    }

    return validateTokenValue(readFileSync(fd, "utf8"));
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

async function writePrivateTokenFile(
  filePath: string,
  token: string,
  exclusive: boolean,
): Promise<boolean> {
  const tempPath = `${filePath}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;

  await writeFile(tempPath, `${token}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: LOCAL_AUTH_FILE_MODE,
  });

  try {
    if (process.platform === "win32") {
      await replaceWindowsStateFile(tempPath, filePath, exclusive);

      return true;
    }

    if (exclusive) {
      try {
        lstatSync(filePath);
        await unlink(tempPath);

        return false;
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
        ) {
          throw error;
        }
      }
    }

    renameSync(tempPath, filePath);

    return true;
  } catch (error) {
    try {
      await unlink(tempPath);
    } catch {}

    if (exclusive) {
      return false;
    }

    throw error;
  }
}

export async function readOrCreateLocalAuthToken(args: {
  dataDir: string;
  env?: NodeJS.ProcessEnv;
}): Promise<string> {
  const envToken = validateTokenValue(
    args.env?.[LOCAL_AUTH_TOKEN_ENV_NAME] ?? "",
  );

  if (envToken !== null) {
    return envToken;
  }

  await mkdir(args.dataDir, { recursive: true, mode: LOCAL_AUTH_DIR_MODE });
  const filePath = localAuthTokenPath(args.dataDir);
  const existing = readPrivateTokenFileSync(filePath);

  if (existing !== null) {
    return existing;
  }

  const fresh = generateLocalAuthToken();
  const created = await writePrivateTokenFile(filePath, fresh, true);

  if (created) {
    return fresh;
  }

  const raced = readPrivateTokenFileSync(filePath);

  if (raced !== null) {
    return raced;
  }

  await writePrivateTokenFile(filePath, fresh, false);

  return fresh;
}

export async function rotateLocalAuthToken(args: {
  dataDir: string;
}): Promise<string> {
  await mkdir(args.dataDir, { recursive: true, mode: LOCAL_AUTH_DIR_MODE });
  const filePath = localAuthTokenPath(args.dataDir);
  const nextToken = generateLocalAuthToken();
  await writePrivateTokenFile(filePath, nextToken, false);

  return nextToken;
}

export function readLocalAuthTokenSync(
  args: {
    dataDir?: string;
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    serverUrl?: string;
  } = {},
): string | null {
  if (args.serverUrl !== undefined && !isLoopbackServerUrl(args.serverUrl)) {
    return null;
  }

  const env = args.env ?? process.env;
  const envToken = validateTokenValue(env[LOCAL_AUTH_TOKEN_ENV_NAME] ?? "");

  if (envToken !== null) {
    return envToken;
  }

  const resolvedHomeDir = args.homeDir ?? homedir();

  const resolvedDataDir =
    args.dataDir ??
    resolveConfiguredDataDir({
      env,
      homeDir: resolvedHomeDir,
      defaultDataDir: resolveProdDataDir({ homeDir: resolvedHomeDir }),
    });

  return readPrivateTokenFileSync(localAuthTokenPath(resolvedDataDir));
}

export function readLocalAuthHeadersSync(args: {
  cli?: boolean;
  dataDir?: string | null;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  serverUrl: string;
}): Record<string, string> {
  if (!isLoopbackServerUrl(args.serverUrl)) {
    return {};
  }

  const token = readLocalAuthTokenSync({
    ...(args.dataDir === undefined || args.dataDir === null
      ? {}
      : { dataDir: args.dataDir }),
    ...(args.env === undefined ? {} : { env: args.env }),
    ...(args.homeDir === undefined ? {} : { homeDir: args.homeDir }),
    serverUrl: args.serverUrl,
  });

  if (token === null) {
    return {};
  }

  return {
    [LOCAL_AUTH_TOKEN_HEADER]: args.cli
      ? deriveLocalCliAuthToken(token)
      : token,
  };
}
