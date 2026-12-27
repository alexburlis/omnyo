import { createHash } from "node:crypto";
import type { PluginStorage } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u);

export const userId = z.string().regex(/^[UW][A-Z0-9]+$/u);

export const timestamp = z.string().regex(/^\d{1,12}\.\d{1,6}$/u);

export const channelId = z.string().regex(/^[DCG][A-Z0-9]+$/u);

export const transportConfig = z.object({
  appId: key,
  credentialKey: key,
  mode: z.enum(["socket", "http", "overlap"]),
  httpStatus: z.enum(["ready", "unavailable", "unverified"]),
  installations: z
    .array(
      z
        .object({
          installationId: z.string().min(1),
          connectionRevision: z.string().min(1),
          teamId: key,
          enterpriseId: key.nullable(),
          botUserId: userId,
          credentialKey: key,
          channels: z
            .array(
              z
                .object({
                  id: channelId,
                  kind: z.enum(["dm", "channel"]),
                  senders: z.array(userId).readonly(),
                })
                .readonly(),
            )
            .readonly(),
        })
        .readonly(),
    )
    .readonly(),
});

export type Config = z.infer<typeof transportConfig>;

export type Installation = Config["installations"][number];

const rateLimit = z.object({
  type: z.literal("app_rate_limited"),
  api_app_id: key,
  team_id: key,
  minute_rate_limited: z.number().int().positive(),
});

const callback = z.object({
  type: z.literal("event_callback"),
  api_app_id: key,
  team_id: key,
  event_id: key,
  enterprise_id: key.nullish(),
  context_enterprise_id: key.nullish(),
  context_team_id: key.nullish(),
  authorizations: z
    .array(
      z.object({
        team_id: key,
        user_id: userId,
        is_bot: z.literal(true),
        enterprise_id: key.nullish(),
      }),
    )
    .length(1),
  event: z.looseObject({ type: z.string() }),
});

export const payloadSchema = z.discriminatedUnion("type", [callback, rateLimit]);

const message = z.object({
  type: z.enum(["message", "app_mention"]),
  channel: channelId,
  channel_type: z.enum(["im", "channel", "group"]).optional(),
  user: userId,
  ts: timestamp,
  thread_ts: timestamp.optional(),
  text: z.string().min(1),
  bot_id: z.never().optional(),
  bot_profile: z.never().optional(),
  app_id: z.never().optional(),
  subtype: z.never().optional(),
  edited: z.never().optional(),
  hidden: z.literal(false).optional(),
});

const change = z.discriminatedUnion("subtype", [
  z.object({
    type: z.literal("message"),
    subtype: z.literal("message_deleted"),
    channel: channelId,
    deleted_ts: timestamp,
  }),
  z.object({
    type: z.literal("message"),
    subtype: z.literal("message_changed"),
    channel: channelId,
    message: z.object({
      ts: timestamp,
      edited: z.object({ ts: timestamp }),
      text: z.string().optional(),
    }),
  }),
]);

export function digest(...fields: (string | number | undefined | null | string[])[]) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

const origin = z.object({
  appId: key,
  installationId: z.string().min(1),
  connectionRevision: z.string().min(1),
  teamId: key,
  enterpriseId: key.nullable(),
  botUserId: userId,
  channelId,
  messageTs: timestamp,
  sourceKey: key,
  eventId: key,
  revision: key,
});

export const request = origin.extend({
  kind: z.literal("request"),
  audience: z.enum(["dm", "channel"]),
  rootTs: timestamp,
  senderId: userId,
});

export const observation = z.union([
  request,
  origin.extend({ kind: z.enum(["edited", "deleted"]) }),
]);

export type SlackRequest = z.infer<typeof request>;

export type Observation = z.infer<typeof observation>;

export type Stage = (item: Observation) => Promise<"stored" | "conflict" | "unavailable">;

export type Intake = 200 | 400 | 403 | 409 | 503;

function scope(config: Config, body: z.infer<typeof callback>) {
  const auth = body.authorizations[0]!;

  const matches = config.installations.filter(
    (i) =>
      i.teamId === body.team_id &&
      i.teamId === auth.team_id &&
      i.botUserId === auth.user_id &&
      i.enterpriseId === (auth.enterprise_id ?? null) &&
      (!body.context_team_id || body.context_team_id === i.teamId) &&
      (!body.enterprise_id || body.enterprise_id === i.enterpriseId) &&
      (!body.context_enterprise_id || body.context_enterprise_id === i.enterpriseId),
  );

  return body.api_app_id === config.appId && matches.length === 1 ? matches[0] : undefined;
}

function normalize(body: z.infer<typeof callback>, installation: Installation): Observation | null {
  const { installationId, teamId, enterpriseId, botUserId, connectionRevision } = installation;

  const origin = (channel: string, ts: string) => ({
    installationId,
    teamId,
    enterpriseId,
    botUserId,
    connectionRevision,
    appId: body.api_app_id,
    channelId: channel,
    messageTs: ts,
    eventId: body.event_id,
    sourceKey: digest(installationId, teamId, channel, ts),
  });

  const channels = installation.channels.filter((c) => c.id === body.event.channel);

  if (channels.length !== 1) return null;
  const channel = channels[0]!;
  const mutation = change.safeParse(body.event);

  if (mutation.success) {
    const event = mutation.data;

    return event.subtype === "message_deleted"
      ? { ...origin(event.channel, event.deleted_ts), kind: "deleted", revision: digest("deleted") }
      : {
          ...origin(event.channel, event.message.ts),
          kind: "edited",
          revision: digest("edited", event.message.edited.ts, event.message.text),
        };
  }

  const parsed = message.safeParse(body.event);

  if (!parsed.success) return null;
  const event = parsed.data;

  if (event.user === botUserId || !channel.senders.includes(event.user)) return null;

  if (channel.kind === "dm") {
    if (event.type !== "message" || !event.channel.startsWith("D") || event.channel_type !== "im")
      return null;
  } else if (
    event.channel.startsWith("D") ||
    event.channel_type === "im" ||
    !event.text.includes("<@" + botUserId + ">")
  )
    return null;

  return {
    ...origin(event.channel, event.ts),
    kind: "request",
    rootTs: event.thread_ts ?? event.ts,
    senderId: event.user,
    audience: channel.kind,
    revision: digest(event.text),
  };
}

const schema = [
  "CREATE TABLE slack_limits (installation_id TEXT NOT NULL, team_id TEXT NOT NULL, minute INTEGER NOT NULL, PRIMARY KEY (installation_id,team_id))",
  "CREATE TABLE slack_alias (event_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, ignored INTEGER NOT NULL)",
  "CREATE TABLE slack_source (observation_key TEXT PRIMARY KEY, source_key TEXT NOT NULL, kind TEXT NOT NULL, reference TEXT NOT NULL, staged INTEGER NOT NULL DEFAULT 0)",
  "CREATE INDEX slack_mutation ON slack_source(source_key, kind)",
  "CREATE TABLE slack_proof (attempt TEXT PRIMARY KEY, reply TEXT NOT NULL, intent TEXT NOT NULL, source TEXT NOT NULL, receipt TEXT NOT NULL)",
];

interface ProofKey {
  attemptId: string;
  replyId: string;
  intentDigest: string;
  sourceKey: string;
}

type Entry = { reference: string; staged: number };

// Only provider references survive here. Automations owns admission, grants and
// the outbox. A crash between its receipt and our staged flag reuses eventId.
export class SlackSources {
  private readonly db;
  private readonly stage: Stage;
  private readonly inflight = new Map<string, Promise<Intake>>();
  constructor(storage: PluginStorage, stage: Stage) {
    this.stage = stage;
    this.db = storage.database();
    storage.migrate(this.db, schema);
    // A synchronous writer wait must fit inside Slack's three-second deadline.
    this.db.pragma("busy_timeout = 150");
  }
  // Only definitive provider results survive an RPC timeout. Automations owns
  // the attempt lock and retry decision; an absent record proves nothing.
  remember(input: ProofKey, receipt: string) {
    this.db
      .prepare("INSERT INTO slack_proof VALUES (?,?,?,?,?)")
      .run(input.attemptId, input.replyId, input.intentDigest, input.sourceKey, receipt);
  }
  proof(input: ProofKey) {
    return this.db
      .prepare<[string, string, string, string], { receipt: string }>(
        "SELECT receipt FROM slack_proof WHERE attempt=? AND reply=? AND intent=? AND source=?",
      )
      .get(input.attemptId, input.replyId, input.intentDigest, input.sourceKey)?.receipt;
  }
  private withdrawn(key: string) {
    return !!this.db
      .prepare("SELECT 1 FROM slack_source WHERE source_key=? AND kind!='request'")
      .get(key);
  }
  private stale(item: SlackRequest) {
    return (
      this.withdrawn(item.sourceKey) ||
      this.withdrawn(digest(item.installationId, item.teamId, item.channelId, item.rootTs))
    );
  }
  current(key: string): SlackRequest | null {
    const row = this.db
      .prepare<[string], Entry>(
        "SELECT reference FROM slack_source WHERE observation_key=? AND kind='request' AND staged=1",
      )
      .get(key);

    if (!row) return null;
    const source = request.parse(JSON.parse(row.reference));

    return this.stale(source) ? null : source;
  }
  lastLimit(installationId: string, teamId: string) {
    const row = this.db
      .prepare<[string, string], { minute: number }>(
        "SELECT minute FROM slack_limits WHERE installation_id=? AND team_id=?",
      )
      .get(installationId, teamId);

    return row?.minute ?? null;
  }
  async accept(payload: z.infer<typeof payloadSchema>, config: Config): Promise<Intake> {
    if (payload.type === "app_rate_limited") {
      const { api_app_id, team_id, minute_rate_limited } = payload;
      const targets = config.installations.filter((i) => i.teamId === team_id);

      if (config.appId !== api_app_id || targets.length !== 1) return 403;
      this.db
        .prepare(
          "INSERT INTO slack_limits VALUES (?,?,?) ON CONFLICT(installation_id,team_id) DO UPDATE SET minute=max(minute,excluded.minute)",
        )
        .run(targets[0]!.installationId, team_id, minute_rate_limited);

      return 200;
    }

    const body = payload;
    const installation = scope(config, body);

    if (!installation) return 403;
    const item = normalize(body, installation);

    const eventKey = digest(installation.installationId, installation.teamId, body.event_id);
    const event = body.event;

    const fingerprint = digest(
      JSON.stringify([
        event.type,
        event.subtype,
        event.channel,
        event.user,
        event.ts,
        event.thread_ts,
        event.text,
        event.bot_id,
        event.deleted_ts,
        event.message,
      ]),
    );

    const key = !item
      ? eventKey
      : item.kind === "request"
        ? item.sourceKey
        : digest(item.sourceKey, item.kind, item.revision);

    const identity = (value: Observation) =>
      digest(
        value.sourceKey,
        value.revision,
        value.kind,
        value.kind === "request" ? [value.senderId, value.rootTs, value.audience] : null,
      );

    const record = this.db
      .transaction((): Observation | 200 | 409 => {
        const prior = this.db
          .prepare<[string], { fingerprint: string; ignored: number }>(
            "SELECT fingerprint,ignored FROM slack_alias WHERE event_key=?",
          )
          .get(eventKey);

        if (prior && prior.fingerprint !== fingerprint) return 409;

        if (prior?.ignored) return 200;
        this.db
          .prepare("INSERT OR IGNORE INTO slack_alias VALUES (?,?,?)")
          .run(eventKey, fingerprint, item ? 0 : 1);

        if (!item) return 200;

        const row = this.db
          .prepare<[string], Entry>(
            "SELECT reference, staged FROM slack_source WHERE observation_key=?",
          )
          .get(key);

        if (row) {
          const original = observation.parse(JSON.parse(row.reference));

          if (identity(original) !== identity(item)) return 409;

          if (row.staged) return 200;

          if (original.kind === "request" && this.stale(original)) return 200;

          return original;
        }

        if (item.kind === "request" && this.stale(item)) return 200;
        this.db
          .prepare(
            "INSERT INTO slack_source(observation_key,source_key,kind,reference) VALUES (?,?,?,?)",
          )
          .run(key, item.sourceKey, item.kind, JSON.stringify(item));

        return item;
      })
      .immediate();

    if (record === 200 || record === 409) return record;
    const active = this.inflight.get(key);

    if (active) return active;
    const promise = this.forward(key, record).finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);

    return promise;
  }
  private async forward(key: string, item: Observation): Promise<Intake> {
    const result = await this.stage(item);

    if (result === "conflict") return 409;

    if (result !== "stored") return 503;
    this.db.prepare("UPDATE slack_source SET staged=1 WHERE observation_key=?").run(key);

    return 200;
  }
}
