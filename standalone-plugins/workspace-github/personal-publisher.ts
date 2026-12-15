import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { GitHubPublisher } from "./github-app.js";
import { childEnvironment } from "./git-auto-solve.js";

// Instantiated only by the explicitly selected personal host path. The coding
// checkout never receives the personal credential or executes a credential helper.
export class PersonalGitHubPublisher extends GitHubPublisher {
  protected override readonly mode = "personal" as const;
  async status() {
    return { connected: true, repositories: [], appSlug: null, personalFallbackAllowed: true };
  }
  protected author(credential: { appSlug: string; appId: string }) {
    return {
      name: credential.appSlug,
      email: `${credential.appId}+${credential.appSlug}@users.noreply.github.com`,
    };
  }
  protected async issue() {
    const configPath =
      process.env.GH_CONFIG_DIR ||
      (process.env.XDG_CONFIG_HOME
        ? join(process.env.XDG_CONFIG_HOME, "gh")
        : process.platform === "win32" && process.env.APPDATA
          ? join(process.env.APPDATA, "GitHub CLI")
          : join(homedir(), ".config", "gh"));

    const env = { ...childEnvironment(), GH_CONFIG_DIR: configPath };

    const result = await this.runCommand(
      "gh",
      ["auth", "token", "--hostname", "github.com"],
      homedir(),
      15_000,
      undefined,
      env,
    );

    if (result.exitCode !== 0 || !result.output.trim())
      throw new Error("Personal GitHub authentication is unavailable");
    const token = result.output.trim();

    const identity = await this.runCommand("gh", ["api", "user"], homedir(), 15_000, undefined, {
      ...env,
      GH_TOKEN: token,
    });

    if (identity.exitCode !== 0) throw new Error("Personal GitHub identity is unavailable");

    const user = z
      .object({ login: z.string().regex(/^[A-Za-z0-9-]+$/u), id: z.number().int().positive() })
      .parse(JSON.parse(identity.output));

    return { token, appId: String(user.id), appSlug: user.login, expiresAt: "" };
  }
}
