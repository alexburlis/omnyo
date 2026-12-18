import { createHash } from "node:crypto";
import { canonicalNativeId } from "./service.js";

export function sessionHash(provider: string, session: string) {
  return createHash("sha256")
    .update(JSON.stringify([provider, canonicalNativeId(session)]))
    .digest("hex");
}

export function protectedRoot(path: string) {
  return path
    .split(/[\\/]/u)
    .some((part) => part.toLowerCase() === ".omnyo-protected");
}

export function fileSessionId(provider: string, path: string) {
  const name = path.split(/[\\/]/u).at(-1) ?? "";

  return provider === "codex"
    ? /^rollout-(?:\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-)?(.+)\.jsonl$/u.exec(
        name,
      )?.[1]
    : /^(.+)\.jsonl$/u.exec(name)?.[1];
}

export function excluded(
  denied: ReadonlySet<string>,
  chat: {
    providerId: string;
    sourceProviderThreadId: string;
    sourcePath: string;
    forkedFromProviderThreadId?: string | null;
  },
) {
  return (
    protectedRoot(chat.sourcePath) ||
    fileSessionId(chat.providerId, chat.sourcePath) !==
      chat.sourceProviderThreadId ||
    [chat.sourceProviderThreadId, chat.forkedFromProviderThreadId].some(
      (id) => !!id && denied.has(sessionHash(chat.providerId, id)),
    )
  );
}
