import { randomUUID } from "node:crypto";

import { PLATFORMS } from "../landing/platforms";
import { PUBLIC_MAC_VERSION_PATTERN } from "../landing/site";

function platformFor(file: string) {
  for (const platform of PLATFORMS) {
    if (platform.external) continue;

    if (platform.href.endsWith("/" + file))
      return platform.name + " · " + platform.action;

    if (platform.secondary?.href.endsWith("/" + file))
      return platform.name + " · " + platform.secondary.label;
  }

  const version = /^omnyo-([\d.]+)-arm64\.zip$/u.exec(file)?.[1];

  return version && PUBLIC_MAC_VERSION_PATTERN.test(version)
    ? "macOS · Apple Silicon"
    : undefined;
}

export function createDownloadAlert(
  key: string | undefined,
  send: typeof fetch,
) {
  let resetAt = 0;
  let attempts = 0;

  return async (body: unknown): Promise<number> => {
    if (
      !body ||
      typeof body !== "object" ||
      Object.keys(body).length !== 1 ||
      !("fileName" in body) ||
      typeof body.fileName !== "string"
    )
      return 400;
    const { fileName } = body;

    if (!/^[\w.-]{1,96}$/u.test(fileName)) return 400;
    const platform = platformFor(fileName);

    if (!platform) return 400;

    if (!key) return 503;

    const now = Date.now();

    if (now >= resetAt) {
      resetAt = now + 60_000;
      attempts = 0;
    }

    if (attempts >= 20) return 429;
    attempts += 1;

    try {
      const response = await send("https://api.mailwerk.io/v1/leads", {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({
          requestId: randomUUID(),
          template: "homepage_download",
          replyTo: "hello@omnyohq.com",
          variables: {
            fileName,
            platform,
            requestedAt: new Date(now).toISOString(),
          },
        }),
      });

      if (response.ok && (await response.json())?.status === "sent") return 204;

      if (!response.ok) await response.body?.cancel();
    } catch {}

    console.error("Homepage download alert delivery unconfirmed");

    return 502;
  };
}
