import { z } from "zod";
import { digest, timestamp, type SlackRequest } from "./sources.js";

const reasons = z.enum([
  "permission",
  "membership",
  "thread",
  "message",
  "unavailable",
  "rate-limit",
]);

type Reason = z.infer<typeof reasons>;

const rejection = z.object({
  reason: reasons,
  retryAfterSeconds: z.number().int().positive().optional(),
});

const blocked = z.object({ state: z.literal("blocked"), ...rejection.shape });

export const preview = z.discriminatedUnion("state", [
  blocked,
  z.object({
    state: z.literal("verified"),
    workspace: z.string(),
    sender: z.string(),
    bot: z.string(),
    channel: z.string(),
    visibility: z.enum(["dm", "public", "private"]),
    audienceRevision: z.string(),
    text: z.string(),
  }),
]);

export const receipt = z.discriminatedUnion("state", [
  blocked,
  z.object({ state: z.literal("known-failure"), ...rejection.shape }),
  z.object({ state: z.literal("delivered"), ts: timestamp }),
  z.object({ state: z.literal("uncertain") }),
]);

export type Preview = z.infer<typeof preview>;

export type Receipt = z.infer<typeof receipt>;

const permissionErrors = new Set([
  "account_inactive",
  "invalid_auth",
  "missing_scope",
  "not_authed",
  "token_expired",
  "token_revoked",
  "no_permission",
  "access_denied",
]);

const membershipErrors = new Set([
  "channel_not_found",
  "is_archived",
  "not_in_channel",
  "user_not_found",
  "restricted_action",
]);

function knownRejection<T>(response: Response, body: T): z.infer<typeof rejection> | null {
  const parsed = z.object({ ok: z.literal(false), error: z.string() }).safeParse(body);
  const error = parsed.success ? parsed.data.error : "";

  if (response.status === 429 || error === "ratelimited" || error === "rate_limited") {
    const after = Number(response.headers.get("retry-after"));

    if (Number.isSafeInteger(after) && after > 0)
      return { reason: "rate-limit", retryAfterSeconds: after };

    return { reason: "rate-limit" };
  }

  if (response.status >= 500) return null;

  if (permissionErrors.has(error)) return { reason: "permission" };

  if (membershipErrors.has(error)) return { reason: "membership" };

  if (error === "thread_not_found" || error === "message_not_found") return { reason: "thread" };

  return null;
}

class Refusal extends Error {
  readonly details: z.infer<typeof rejection>;
  constructor(reason: Reason, details?: z.infer<typeof rejection>) {
    super(reason);
    this.details = details ?? { reason };
  }
}

const person = z.object({
  id: z.string(),
  name: z.string(),
  is_bot: z.boolean(),
  deleted: z.boolean(),
  team_id: z.string(),
  is_app_user: z.boolean().optional(),
});

const conversation = z.object({
  id: z.string(),
  name: z.string().optional(),
  user: z.string().optional(),
  is_im: z.boolean().optional(),
  is_channel: z.boolean().optional(),
  is_group: z.boolean().optional(),
  is_archived: z.boolean().optional(),
  is_mpim: z.boolean().optional(),
  is_member: z.boolean().optional(),
  is_private: z.boolean().optional(),
  is_ext_shared: z.boolean().optional(),
  is_shared: z.boolean().optional(),
  is_open: z.boolean().optional(),
  is_frozen: z.boolean().optional(),
  context_team_id: z.string().optional(),
});

const auth = z.object({
  team_id: z.string(),
  user_id: z.string(),
  bot_id: z.string().min(1),
  enterprise_id: z.string().nullish(),
  team: z.string(),
  user: z.string(),
});

const messages = z.object({
  messages: z.array(
    z.object({
      ts: timestamp,
      user: z.string().optional(),
      text: z.string().optional(),
      thread_ts: timestamp.optional(),
      subtype: z.string().optional(),
      edited: z.unknown().optional(),
      bot_id: z.string().optional(),
      hidden: z.boolean().optional(),
    }),
  ),
});

const page = z.object({
  members: z.array(z.string()),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});

export class SlackApi {
  private readonly token: string;
  private readonly signal: AbortSignal;
  constructor(token: string, signal: AbortSignal) {
    this.token = token;
    this.signal = signal;
  }
  private async read<T>(method: string, params: Record<string, string>, schema: z.ZodType<T>) {
    const url = new URL("https://slack.com/api/" + method);
    url.search = new URLSearchParams(params).toString();

    const response = await fetch(url, {
      headers: { authorization: "Bearer " + this.token },
      redirect: "error",
      signal: this.signal,
    });

    const body: unknown = response.status === 429 ? null : await response.json();
    const refusal = knownRejection(response, body);

    if (refusal) throw new Refusal(refusal.reason, refusal);

    if (!response.ok || !z.object({ ok: z.literal(true) }).safeParse(body).success)
      throw new Refusal("unavailable");

    return schema.parse(body);
  }

  private async members(channel: string) {
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let cursor = "";

    do {
      if (cursors.has(cursor)) throw new Refusal("unavailable");
      cursors.add(cursor);

      const result = await this.read(
        "conversations.members",
        { channel, limit: "200", cursor },
        page,
      );

      for (const member of result.members) ids.add(member);
      cursor = result.response_metadata?.next_cursor ?? "";
    } while (cursor);

    return [...ids].sort();
  }

  async verifyTarget(
    source: Pick<
      SlackRequest,
      "teamId" | "botUserId" | "enterpriseId" | "channelId" | "senderId" | "audience"
    >,
  ) {
    const identity = await this.read("auth.test", {}, auth);

    if (
      identity.team_id !== source.teamId ||
      identity.user_id !== source.botUserId ||
      (identity.enterprise_id ?? null) !== source.enterpriseId
    )
      throw new Refusal("permission");
    const channel = source.channelId;

    const [{ user }, { channel: target }] = await Promise.all([
      this.read("users.info", { user: source.senderId }, z.object({ user: person })),
      this.read("conversations.info", { channel }, z.object({ channel: conversation })),
    ]);

    if (
      user.deleted ||
      user.is_bot ||
      user.id !== source.senderId ||
      user.team_id !== source.teamId ||
      user.is_app_user ||
      user.id === identity.user_id ||
      target.id !== channel ||
      target.is_mpim ||
      target.is_archived ||
      target.is_shared ||
      target.is_ext_shared ||
      target.is_frozen ||
      (target.context_team_id && target.context_team_id !== source.teamId)
    )
      throw new Refusal("membership");
    const dm = source.audience === "dm";

    if (dm) {
      if (!target.is_im || target.user !== user.id || target.is_open === false)
        throw new Refusal("membership");
    } else if (
      target.is_im ||
      !(target.is_channel || target.is_group) ||
      !target.is_member ||
      !target.name ||
      target.is_private === undefined ||
      target.is_archived !== false
    )
      throw new Refusal("membership");
    const visibility = dm ? "dm" : target.is_private ? "private" : "public";

    return { identity, user, target, dm, channel, visibility } as const;
  }
  async inspect(source: SlackRequest): Promise<Preview> {
    try {
      const { identity, user, target, dm, channel, visibility } = await this.verifyTarget(source);

      const [members, history, replies] = await Promise.all([
        dm ? [user.id, identity.user_id] : this.members(channel),
        this.read(
          "conversations.history",
          { channel, latest: source.rootTs, limit: "1", inclusive: "true" },
          messages,
        ),
        source.rootTs === source.messageTs
          ? null
          : this.read(
              "conversations.replies",
              {
                channel,
                ts: source.rootTs,
                oldest: source.messageTs,
                latest: source.messageTs,
                limit: "2",
                inclusive: "true",
              },
              messages,
            ),
      ]);

      if (!members.includes(user.id) || !members.includes(identity.user_id))
        throw new Refusal("membership");
      const root = history.messages[0];

      if (
        !root ||
        root.ts !== source.rootTs ||
        root.hidden ||
        root.subtype === "tombstone" ||
        root.subtype === "message_deleted" ||
        (root.thread_ts && root.thread_ts !== source.rootTs)
      )
        throw new Refusal("thread");
      const message = replies ? replies.messages.find((m) => m.ts === source.messageTs) : root;

      if (
        !message ||
        message.hidden ||
        message.edited ||
        message.bot_id ||
        message.subtype ||
        message.user !== user.id ||
        !message.text ||
        (message.thread_ts ?? message.ts) !== source.rootTs ||
        digest(message.text) !== source.revision
      )
        throw new Refusal("message");

      return {
        state: "verified",
        text: message.text,
        workspace: identity.team,
        bot: identity.user,
        sender: user.name,
        channel: dm ? user.name : "#" + target.name,
        visibility,
        audienceRevision: digest(
          source.sourceKey,
          source.revision,
          source.connectionRevision,
          source.rootTs,
          source.appId,
          identity.user,
          identity.bot_id,
          identity.user_id,
          identity.team,
          user.name,
          target.name,
          visibility,
          members,
        ),
      };
    } catch (error) {
      if (error instanceof Refusal) return { state: "blocked", ...error.details };

      return { state: "blocked", reason: "unavailable" };
    }
  }

  async post(source: SlackRequest, text: string): Promise<Receipt> {
    try {
      const response = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: {
          authorization: "Bearer " + this.token,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({
          channel: source.channelId,
          thread_ts: source.rootTs,
          text,
          mrkdwn: false,
          parse: "none",
          unfurl_links: false,
          unfurl_media: false,
          reply_broadcast: false,
        }),
        redirect: "error",
        signal: this.signal,
      });

      const body: unknown = response.status === 429 ? null : await response.json();
      const rejection = knownRejection(response, body);

      if (rejection) return { state: "known-failure", ...rejection };

      const success = z
        .object({
          ok: z.literal(true),
          channel: z.literal(source.channelId),
          ts: timestamp,
          message: z
            .object({
              thread_ts: z.literal(source.rootTs).optional(),
              user: z.literal(source.botUserId).optional(),
            })
            .optional(),
        })
        .safeParse(body);

      if (response.ok && success.success) return { state: "delivered", ts: success.data.ts };

      return { state: "uncertain" };
    } catch {
      return { state: "uncertain" };
    }
  }
}
