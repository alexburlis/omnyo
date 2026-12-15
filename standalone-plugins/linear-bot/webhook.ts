import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { active, digest, id, time, type Installation } from "./model.js";
import type { LinearStore } from "./store.js";

const header = z.object({
  organizationId: id,
  webhookId: id,
  webhookTimestamp: z.int().positive(),
});

const mentionKind = z.enum(["issueMention", "issueCommentMention"]);

const payload = z.discriminatedUnion("type", [
  header.extend({
    type: z.literal("Issue"),
    action: z.enum(["create", "update", "remove"]),
    actor: z.object({ id, type: z.literal("user") }).nullish(),
    data: z.object({ id, updatedAt: time, teamId: id }),
  }),
  header.extend({
    type: z.literal("AppUserNotification"),
    action: mentionKind,
    appUserId: id,
    oauthClientId: id,
    notification: z.object({
      id,
      issueId: id,
      actorId: id,
      userId: id,
      type: mentionKind,
      updatedAt: time,
    }),
  }),
]);

const limit = 64 * 1024;

async function body(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body.getReader();
  const bytes: Uint8Array[] = [];
  let size = 0;

  for (;;) {
    const chunk = await reader.read();

    if (chunk.done) return Buffer.concat(bytes);
    size += chunk.value.byteLength;

    if (size > limit) {
      await reader.cancel();

      return null;
    }

    bytes.push(chunk.value);
  }
}

export type ResolveHook = (query: {
  organizationId: string;
  webhookId: string;
}) => Promise<Installation | null>;

export async function receive(
  request: Request,
  store: LinearStore,
  resolve: ResolveHook,
  secret: (key: string) => Promise<string | undefined>,
  now: () => number,
  signal?: AbortSignal,
) {
  const delivery = id.safeParse(request.headers.get("Linear-Delivery"));
  const signature = request.headers.get("Linear-Signature");

  if (
    request.method !== "POST" ||
    !delivery.success ||
    !signature ||
    !/^[a-f0-9]{64}$/iu.test(signature)
  )
    return 403;
  const raw = await body(request);

  if (!raw) return 413;
  let event: z.infer<typeof payload>;
  let semantic: string;

  try {
    const parsed = z
      .looseObject({ webhookTimestamp: z.number() })
      .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)));

    event = payload.parse(parsed);
    const { webhookTimestamp, ...rest } = parsed;

    if (Math.abs(now() - webhookTimestamp) > 60000) return 403;
    const keys = new Set<string>();
    JSON.stringify(rest, (key, value) => {
      keys.add(key);

      return value;
    });
    semantic = digest(JSON.stringify(rest, [...keys].sort()));
  } catch {
    return 400;
  }

  const { webhookId, organizationId } = event;
  const config = await resolve({ webhookId, organizationId });

  if (
    !active(config, now()) ||
    config.organizationId !== organizationId ||
    config.webhookId !== webhookId
  )
    return 403;
  const reviewed = digest(config);
  const signing = await secret(config.credentialKey);

  if (!signing || signal?.aborted) return 503;
  const mac = createHmac("sha256", signing).update(raw).digest();

  if (!timingSafeEqual(mac, Buffer.from(signature, "hex"))) return 403;

  const current = await resolve({ webhookId, organizationId });
  const at = now();

  if (
    signal?.aborted ||
    !active(current, at) ||
    digest(current) !== reviewed ||
    digest(config) !== reviewed
  )
    return 503;

  if (Math.abs(at - event.webhookTimestamp) > 60000) return 403;

  if (event.type === "AppUserNotification") {
    const note = event.notification;

    if (
      !config.triggers.mentioned ||
      event.appUserId !== config.appUserId ||
      event.oauthClientId !== config.oauthClientId ||
      note.userId !== config.appUserId ||
      note.type !== event.action ||
      !config.actorIds.includes(note.actorId)
    )
      return 403;

    return store.receive(config, delivery.data, semantic, {
      ref: { type: "mention", id: note.id, issueId: note.issueId, updatedAt: note.updatedAt },
      actorId: note.actorId,
      removed: false,
    })
      ? 200
      : 409;
  }

  const { data, actor } = event;

  if (
    !config.teamIds.includes(data.teamId) ||
    (event.action !== "remove" && (!actor || !config.actorIds.includes(actor.id)))
  )
    return 403;

  return store.receive(config, delivery.data, semantic, {
    ref: { type: "issue", id: data.id, issueId: data.id, updatedAt: data.updatedAt },
    actorId: actor?.id ?? null,
    removed: event.action === "remove",
  })
    ? 200
    : 409;
}
