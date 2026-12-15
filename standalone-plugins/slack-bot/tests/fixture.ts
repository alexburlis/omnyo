import { createHmac } from "node:crypto";
import type { JsonValue } from "@omnyo/plugin-sdk";
import { vi } from "vitest";

export { createFakePluginHost } from "@omnyo/plugin-sdk/testing";

export const signing = "local-fixture";

export const now = 1_800_000_000;

export const workspace = {
  installationId: "i1",
  connectionRevision: "r1",
  teamId: "T1",
  enterpriseId: null,
  botUserId: "UBOT",
  credentialKey: "test1",
  channels: [
    { id: "C1", kind: "channel", senders: ["U1", "U2"] },
    { id: "G1", kind: "channel", senders: ["U1"] },
    { id: "D1", kind: "dm", senders: ["U1"] },
  ] as const,
};

export const config = {
  appId: "A1",
  credentialKey: "app",
  mode: "overlap",
  httpStatus: "ready",
  installations: [workspace],
} as const;

export const channel = {
  type: "app_mention",
  channel: "C1",
  user: "U1",
  ts: "111.222",
  text: "<@UBOT> help",
};

export const dm = { ...channel, type: "message", channel: "D1", channel_type: "im", text: "help" };

export function event(eventId = "Ev1", message: JsonValue = channel, team = "T1") {
  return {
    type: "event_callback",
    api_app_id: "A1",
    team_id: team,
    event_id: eventId,
    authorizations: [{ team_id: team, user_id: "UBOT", is_bot: true }],
    event: message,
  };
}

export function signed<T>(body: T, timestamp = now, override?: string) {
  const raw = JSON.stringify(body);

  return new Request("https://local.invalid/events", {
    method: "POST",
    body: raw,
    headers: {
      "x-slack-request-timestamp": String(timestamp),
      "x-slack-signature":
        "v0=" +
        createHmac("sha256", signing)
          .update("v0:" + timestamp + ":" + (override ?? raw))
          .digest("hex"),
    },
  });
}

export function provider() {
  const posts: unknown[] = [];

  const data = {
    members: ["U1", "UBOT"],
    root: { ts: "100.123", user: "U2", text: "original" },
    result: () => Response.json({ ok: true, channel: "C1", ts: "199.222" }),
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string, options: RequestInit) => {
      const target = new URL(url);
      const id = target.searchParams.get("channel");
      const reply = <T>(payload: T) => Response.json({ ok: true, ...payload });

      switch (target.pathname) {
        case "/api/auth.test":
          return reply({
            team_id: "T1",
            user_id: "UBOT",
            bot_id: "B1",
            team: "Studio",
            user: "Review",
          });
        case "/api/users.info":
          return reply({
            user: { id: "U1", team_id: "T1", is_bot: false, deleted: false, name: "Mia" },
          });
        case "/api/conversations.info":
          return reply({
            channel:
              id === "D1"
                ? { id, is_im: true, user: "U1" }
                : {
                    id,
                    is_channel: true,
                    name: "releases",
                    is_member: true,
                    is_private: false,
                    is_archived: false,
                  },
          });
        case "/api/conversations.members":
          return reply({ members: data.members });
        case "/api/conversations.history":
          return reply({ messages: [id === "D1" ? dm : data.root] });
        case "/api/conversations.replies":
          return reply({ messages: [{ ...channel, thread_ts: "100.123" }] });
        case "/api/chat.postMessage":
          posts.push(JSON.parse(String(options.body)));

          return data.result();
        default:
          throw new Error("unexpected method");
      }
    }),
  );

  return { posts, data };
}
