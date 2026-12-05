import { createPrivateKey } from "node:crypto";
import { z } from "zod";
import {
  GitHubAppError,
  type GitHubAppIssuerConfig,
} from "@omnyo/server-contract/github-app-issuer";

export {
  GitHubAppClient,
  GitHubAppError,
  createAppJwt,
  OPERATION_PERMISSIONS,
} from "@omnyo/server-contract/github-app-issuer";

export {
  gitHubAppRepositorySchema as repositorySchema,
  gitHubAppOperationSchema as operationSchema,
} from "@omnyo/server-contract/github-app";

export interface GitHubAppConfig extends GitHubAppIssuerConfig {
  webhookSecret: string;
}

export function githubAppConfigFromEnv(
  env: NodeJS.ProcessEnv,
): GitHubAppConfig | null {
  const values = [
    env.GITHUB_APP_ID,
    env.GITHUB_APP_SLUG,
    env.GITHUB_APP_PRIVATE_KEY,
    env.GITHUB_APP_WEBHOOK_SECRET,
  ];

  if (values.every((value) => !value)) return null;

  const parsed = z
    .object({
      appId: z.string().regex(/^[1-9][0-9]*$/u),
      appSlug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
      privateKey: z.string().min(1),
      webhookSecret: z.string().min(16),
    })
    .safeParse({
      appId: values[0],
      appSlug: values[1],
      privateKey: values[2],
      webhookSecret: values[3],
    });

  if (!parsed.success)
    throw new GitHubAppError("github-app-invalid-config", 503);

  try {
    const privateKey = createPrivateKey(parsed.data.privateKey);

    if (privateKey.asymmetricKeyType !== "rsa") throw new Error("invalid-key");

    return { ...parsed.data, privateKey };
  } catch {
    throw new GitHubAppError("github-app-invalid-config", 503);
  }
}
