import { approveBrowser } from "./browser-approval.js";
import { homedir } from "node:os";
import { Command } from "commander";
import {
  readLocalAuthTokenSync,
  readOrCreateLocalAuthToken,
  rotateLocalAuthToken,
} from "@omnyo/config/local-auth";
import {
  resolveConfiguredDataDir,
  resolveProdDataDir,
} from "@omnyo/config/runtime";
import { action, CliExitError } from "../action.js";
import { outputJson } from "./helpers.js";

function resolveDataDir(): string {
  const homeDir = homedir();

  return resolveConfiguredDataDir({
    env: process.env,
    homeDir,
    defaultDataDir: resolveProdDataDir({ homeDir }),
  });
}

function buildLocalAuthUrl(baseUrl: string, token: string): string {
  const normalized = baseUrl.replace(/\/+$/u, "");

  return `${normalized}/_omnyo/auth/local?token=${encodeURIComponent(token)}`;
}

export function registerAuthCommands(
  program: Command,
  getBaseUrl: () => string,
): void {
  const auth = program
    .command("auth")
    .description("Manage local coordinator access authentication");

  auth
    .command("approve")
    .description("Approve a waiting browser on this computer")
    .action(
      action(async () => {
        const owner = readLocalAuthTokenSync({
          dataDir: resolveDataDir(),
          env: {},
        });

        if (!owner)
          throw new CliExitError(
            "Start the local coordinator, then approve from the same user account.",
            1,
          );
        await approveBrowser(getBaseUrl(), owner);
      }),
    );

  auth
    .command("token")
    .description("Print the local coordinator access token")
    .option("--json", "Output JSON")
    .action(
      action(async (options: { json?: boolean }) => {
        const dataDir = resolveDataDir();
        const token = readLocalAuthTokenSync({ dataDir });

        if (token === null) {
          throw new CliExitError(
            `No local coordinator access token found in ${dataDir}`,
            1,
          );
        }

        if (outputJson(options, { token, dataDir })) {
          return;
        }

        console.log(token);
      }),
    );

  auth
    .command("url")
    .description("Print a browser sign-in URL for the local coordinator")
    .option("--json", "Output JSON")
    .action(
      action(async (options: { json?: boolean }) => {
        const dataDir = resolveDataDir();
        const token = readLocalAuthTokenSync({ dataDir });

        if (token === null) {
          throw new CliExitError(
            `No local coordinator access token found in ${dataDir}`,
            1,
          );
        }

        const url = buildLocalAuthUrl(getBaseUrl(), token);

        if (outputJson(options, { url, dataDir })) {
          return;
        }

        console.log(url);
      }),
    );

  auth
    .command("rotate-token")
    .description(
      "Rotate the local coordinator access token (restart the server to apply)",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (options: { json?: boolean }) => {
        const dataDir = resolveDataDir();
        const previous = readLocalAuthTokenSync({ dataDir });

        const nextToken =
          previous === null
            ? await readOrCreateLocalAuthToken({ dataDir, env: {} })
            : await rotateLocalAuthToken({ dataDir });

        const url = buildLocalAuthUrl(getBaseUrl(), nextToken);

        if (
          outputJson(options, {
            token: nextToken,
            url,
            dataDir,
            restartRequired: true,
          })
        ) {
          return;
        }

        console.log(nextToken);
        console.log(`Browser sign-in URL: ${url}`);
        console.log(
          "Restart the local Omnyo server to activate the new token.",
        );
      }),
    );
}
