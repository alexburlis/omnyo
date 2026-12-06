import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import type { IndexHtmlTransformContext, Plugin } from "vite";
import { readGitHeadRevisionSync } from "../../scripts/lib/build-cache.mjs";

type OutputBundle = NonNullable<IndexHtmlTransformContext["bundle"]>;

export function webBundleRelease(bundle: OutputBundle): string {
  const hash = createHash("sha256");

  const outputs = Object.values(bundle)
    .filter(
      (output) =>
        !output.fileName.endsWith(".html") && !output.fileName.endsWith(".map"),
    )
    .sort((left, right) => left.fileName.localeCompare(right.fileName));

  for (const output of outputs) {
    hash.update(output.fileName);
    hash.update("\0");
    hash.update(output.type === "chunk" ? output.code : output.source);
    hash.update("\0");
  }

  return `web-${hash.digest("hex")}`;
}

export async function webSourceRevision(
  sourceDirectory: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const sourceRevision =
    env.OMNYO_WEB_SOURCE_REVISION ??
    readGitHeadRevisionSync(sourceDirectory) ??
    (
      await promisify(execFile)("git", ["rev-parse", "HEAD"], {
        cwd: sourceDirectory,
      })
    ).stdout;

  const trimmed = sourceRevision.trim();

  if (!/^[a-f0-9]{40,64}$/.test(trimmed))
    throw new Error("Invalid web source revision");

  return trimmed;
}

export function webReleaseIdentity(sourceDirectory: string): Plugin {
  return {
    name: "omnyo-web-release-identity",
    transformIndexHtml: {
      order: "post",
      async handler(_html, context) {
        if (context.bundle === undefined) return [];

        const sourceRevision = await webSourceRevision(sourceDirectory);

        return [
          {
            tag: "meta",
            attrs: {
              name: "omnyo-web-release",
              content: webBundleRelease(context.bundle),
            },
            injectTo: "head",
          },
          {
            tag: "meta",
            attrs: { name: "omnyo-web-source", content: sourceRevision },
            injectTo: "head",
          },
        ];
      },
    },
  };
}
