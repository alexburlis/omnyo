import {
  createFakePluginHost,
  signing,
  now,
  workspace,
  config,
  channel,
  dm,
  event,
  signed,
  provider,
} from "./fixture.js";
import Database from "better-sqlite3";
import type { JsonValue } from "@omnyo/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeThreadResponse } from "@omnyo/plugin-sdk/testing";
import { observation, SlackSources, type Observation } from "../sources.js";
import { receiveHttp, SlackSocket } from "../transport.js";
import plugin from "../server.js";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

function host() {
  const h = createFakePluginHost({ pluginId: "omnyo--slack-bot" });
  hosts.push(h);

  return { ...h, api: { ...h.api, experimental_connectorReady: () => true } };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(hosts.splice(0).map((h) => h.harness.dispose()));
});

function setup() {
  const { api } = host();
  const stage = vi.fn(async (_item: Observation) => "stored" as const);
  const sources = new SlackSources(api.storage, stage);
  const receive = (request: Request) => receiveHttp(request, config, signing, sources, now);
  const socket = new SlackSocket(config, sources, async () => config);
  const ack = vi.fn();

  const send = (id: string, payload: ReturnType<typeof event>) =>
    socket.receive(JSON.stringify({ type: "events_api", envelope_id: id, payload }), ack);

  const hello = () =>
    socket.receive(JSON.stringify({ type: "hello", connection_info: { app_id: "A1" } }), ack);

  return { api, stage, sources, receive, socket, ack, send, hello };
}

it("waits for activation before resolving Socket Mode setup", async () => {
  const { api, harness } = host();
  let ready = false;
  const resolve = vi.fn(() => ({ ...config, mode: "http" }));
  harness.sdk.stub("plugins.callRpc", resolve);
  plugin({ ...api, experimental_connectorReady: () => ready });
  const job = harness.runService("slack-socket");
  expect(resolve).not.toHaveBeenCalled();
  ready = true;
  await job.done;
  expect(resolve).toHaveBeenCalledOnce();
});

describe("Slack intake", () => {
  it("binds the signature to the original bytes and the challenge only", async () => {
    const { stage, receive } = setup();
    const challenge = { type: "url_verification", challenge: "c-123" };
    expect(await (await receive(signed(challenge))).json()).toEqual({ challenge: "c-123" });
    expect((await receive(signed(challenge, now, " " + JSON.stringify(challenge)))).status).toBe(
      401,
    );

    for (const offset of [-301, 301])
      expect((await receive(signed(event(), now + offset))).status).toBe(401);
    expect((await receive(signed({ padding: "é".repeat(34000) }))).status).toBe(413);

    for (const changed of [
      { api_app_id: "A2" },
      { team_id: "T2" },
      { authorizations: [{ team_id: "T1", user_id: "UEVIL", is_bot: true }] },
    ]) {
      expect((await receive(signed({ ...event(), ...changed }))).status).toBe(403);
    }

    expect(stage).not.toHaveBeenCalled();
  });
  it("acknowledges each verified envelope only after persistence, across reconnects and HTTP", async () => {
    const { api, stage, receive, send, hello, ack } = setup();
    await send("en0", event());
    expect(ack).not.toHaveBeenCalled();
    await hello();
    const gate = Promise.withResolvers<"stored">();
    stage.mockReturnValueOnce(gate.promise);
    const first = send("en1", event());
    const second = send("en2", event());
    expect(ack).not.toHaveBeenCalled();
    gate.resolve("stored");
    await Promise.all([first, second]);
    expect(ack.mock.calls.flat().sort()).toEqual(["en1", "en2"]);
    expect((await receive(signed(event()))).status).toBe(200);
    api.storage.database().close();
    const reopened = new SlackSources(api.storage, stage);
    expect(
      (
        await receiveHttp(
          signed(event("Ev2", { ...channel, type: "message", channel_type: "channel" })),
          config,
          signing,
          reopened,
          now,
        )
      ).status,
    ).toBe(200);
    expect(stage).toHaveBeenCalledTimes(1);
    expect(
      (await receiveHttp(signed(event("Ev1", dm)), config, signing, reopened, now)).status,
    ).toBe(409);
    expect(
      (
        await receiveHttp(
          signed(event("Ev3", { ...channel, text: "<@UBOT> different" })),
          config,
          signing,
          reopened,
          now,
        )
      ).status,
    ).toBe(409);
    expect(JSON.stringify(stage.mock.calls)).not.toContain("help");
  });
  it("never acknowledges a locked SQLite write and accepts the retried event after recovery", async () => {
    const { api, stage, receive } = setup();
    const competing = new Database(api.storage.database().name);

    try {
      competing.exec("BEGIN IMMEDIATE");
      const started = performance.now();
      expect((await receive(signed(event()))).status).toBe(503);
      expect(performance.now() - started).toBeLessThan(3000);
      expect(stage).not.toHaveBeenCalled();
    } finally {
      competing.close();
    }

    const started = performance.now();
    expect((await receive(signed(event()))).status).toBe(200);
    expect(performance.now() - started).toBeLessThan(3000);
    expect(stage).toHaveBeenCalledOnce();
  });
  it("does not accept failed storage, then resumes the same request", async () => {
    const { stage, receive, send, hello, ack } = setup();
    await hello();
    stage.mockRejectedValueOnce(new Error("storage")).mockRejectedValueOnce(new Error("storage"));
    await expect(send("en1", event())).rejects.toThrow();
    expect(ack).not.toHaveBeenCalled();
    expect((await receive(signed(event()))).status).toBe(503);
    expect((await receive(signed(event()))).status).toBe(200);
    expect(stage.mock.calls[0]).toEqual(stage.mock.calls[2]);
  });
  it("separates DMs, channel roots and workspaces, and refuses unrelated turns", async () => {
    const { stage, receive, sources } = setup();

    for (const [index, other] of [
      { ...channel, user: "UBOT" },
      { ...channel, bot_id: "BOTHER" },
      { ...channel, user: "U3" },
      { ...channel, type: "message", text: "hey" },
      { ...channel, text: "<@UOTHER> hi" },
      { ...channel, channel: "G1", channel_type: "mpim" },
      { ...dm, subtype: "bot_message" },
      { ...dm, channel: "D2" },
      { ...channel, edited: { ts: "123.000" } },
    ].entries())
      expect((await receive(signed(event("EvI" + index, other)))).status).toBe(200);
    expect(stage).not.toHaveBeenCalled();

    for (const [index, msg] of [
      channel,
      dm,
      { ...channel, channel: "G1", thread_ts: "110.001" },
    ].entries()) {
      expect((await receive(signed(event("Ev" + index, msg)))).status).toBe(200);
    }

    const other = { ...config, installations: [{ ...workspace, teamId: "T2" }] };
    expect(
      (await receiveHttp(signed(event("Ev0", channel, "T2")), other, signing, sources, now)).status,
    ).toBe(200);
    const observed = stage.mock.calls.map(([item]) => item);
    expect(new Set(observed.map((item) => item.sourceKey)).size).toBe(4);
    expect(observed[2]).toMatchObject({ kind: "request", rootTs: "110.001", senderId: "U1" });
  });
  it("withdraws an edited message and a deleted root even when the original arrives late", async () => {
    const { stage, receive, sources } = setup();
    const reply = { ...channel, thread_ts: "110.111" };
    await receive(signed(event("Ev1", reply)));
    const source = stage.mock.calls[0]![0];
    expect(sources.current(source.sourceKey)).toEqual(source);
    await receive(
      signed(
        event("Ev2", {
          type: "message",
          channel: "C1",
          subtype: "message_deleted",
          deleted_ts: "110.111",
        }),
      ),
    );
    expect(sources.current(source.sourceKey)).toBeNull();
    await receive(signed(event("Ev3", { ...reply, ts: "120.222" })));
    await receive(
      signed(
        event("Ev4", {
          type: "message",
          channel: "D1",
          subtype: "message_changed",
          message: { ...dm, edited: { ts: "111.444" } },
        }),
      ),
    );
    await receive(signed(event("Ev5", dm)));
    expect(stage.mock.calls.map(([item]) => item.kind)).toEqual(["request", "deleted", "edited"]);
  });
  it("records rate limits without starting work and reports unreachable HTTP", async () => {
    const { stage, sources, receive, socket, ack, send } = setup();
    await expect(
      socket.receive(JSON.stringify({ type: "hello", connection_info: { app_id: "A2" } }), ack),
    ).rejects.toThrow();
    await send("en1", event());
    expect(ack).not.toHaveBeenCalled();

    const limited = {
      type: "app_rate_limited",
      team_id: "T1",
      api_app_id: "A1",
      minute_rate_limited: now,
    };

    expect((await receive(signed(limited))).status).toBe(200);
    expect(sources.lastLimit("i1", "T1")).toBe(now);
    expect(
      (
        await receiveHttp(
          signed(event()),
          { ...config, httpStatus: "unavailable" },
          signing,
          sources,
          now,
        )
      ).status,
    ).toBe(503);
    expect(stage).not.toHaveBeenCalled();
  });
  it("does not revive an ignored delivery when channel grants expand", async () => {
    const { sources, stage, receive } = setup();
    const body = event("EvDenied", { ...channel, user: "U3" });
    expect((await receive(signed(body))).status).toBe(200);

    const expanded = {
      ...config,
      installations: [
        { ...workspace, channels: [{ id: "C1", kind: "channel" as const, senders: ["U3"] }] },
      ],
    };

    expect((await receiveHttp(signed(body), expanded, signing, sources, now)).status).toBe(200);
    expect(stage).not.toHaveBeenCalled();
    expect(
      (await receiveHttp(signed({ ...body, event_id: "EvNew" }), expanded, signing, sources, now))
        .status,
    ).toBe(200);
    expect(stage).toHaveBeenCalledOnce();
  });
  it("keeps the production plugin closed without Automations and ignores legacy idle mappings", async () => {
    const { api, harness } = host();
    vi.stubGlobal("fetch", vi.fn());
    await api.storage.kv.set("thread:th1", { channel: "C1", threadTs: "111.222" });
    await plugin(api);
    expect((await harness.fetchHttp("POST", "/events", { body: "{}" })).status).toBe(503);
    await harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th1" }),
      lastAssistantText: "private",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(harness.sdk.callsTo("threads.spawn")).toEqual([]);
  });
});

const caller = { experimental_caller: { kind: "plugin", pluginId: "automations" } } as const;

const binding = { assignmentId: "a1", generation: 1, bindingRevision: "b1", audienceId: "p1" };

const text = "Reviewed reply.\nOnly this line follows.";

async function connected() {
  const { api, harness } = host();
  const { posts, data } = provider();
  const rows: Observation[] = [];
  const claim = vi.fn<(request: JsonValue) => boolean | Promise<boolean>>(() => false);
  harness.sdk.stub(
    "plugins.callRpc",
    async ({ method, input }: { method: string; input: JsonValue }) => {
      if (method === "botConnectors.slack.transport") return config;

      if (method === "botConnectors.slack.stage") {
        rows.push(observation.parse(input));

        return "stored";
      }

      if (method === "botConnectors.slack.claim") {
        return { attemptId: "attempt1", claimed: await claim(input) };
      }

      throw new Error("Unknown request");
    },
  );
  await api.experimental_secrets.set("slack/app/signing", signing);
  await api.experimental_secrets.set("slack/test1/bot", "local-bot");
  plugin(api);

  async function enter(id: string, message: Parameters<typeof event>[1]) {
    const request = signed(event(id, message), Math.floor(Date.now() / 1000));

    const response = await harness.fetchHttp("POST", "/events", {
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    });

    expect(response.status).toBe(200);
  }

  await enter("Ev1", { ...channel, thread_ts: "100.123" });
  await enter("Ev2", dm);

  const inspect = (index: number) =>
    harness.callRpcParsed<{ result: { audienceRevision: string }; conversationKey: string }>(
      "slack.inspect",
      { ...binding, sourceKey: rows[index]!.sourceKey },
      caller,
    );

  const inspected = await inspect(0);

  const input = {
    ...binding,
    sourceKey: rows[0]!.sourceKey,
    attemptId: "attempt1",
    replyId: "reply",
    intentDigest: "a".repeat(64),
    text,
    audienceRevision: inspected.result.audienceRevision,
  };

  const deliver = () => harness.callRpc("slack.deliver", input, caller);

  return { claim, posts, data, rows, inspect, input, deliver, harness, enter, inspected };
}

describe("reviewed delivery", () => {
  it("binds the actor and original destination and posts only the authorized text once", async () => {
    const { claim, posts, inspect, deliver, harness, input, inspected } = await connected();
    const other = await inspect(1);
    expect(other.conversationKey).not.toEqual(inspected.conversationKey);
    expect(other.result).toMatchObject({ visibility: "dm", sender: "Mia", text: "help" });
    expect(inspected.result).toMatchObject({
      visibility: "public",
      channel: "#releases",
      sender: "Mia",
    });
    await expect(harness.callRpc("slack.deliver", input)).rejects.toThrow();
    await expect(harness.callRpc("slack.inspect", binding, caller)).rejects.toThrow();
    await expect(deliver()).resolves.toMatchObject({ result: { state: "blocked" } });
    expect(posts).toHaveLength(0);
    claim.mockReturnValueOnce(true);
    await expect(deliver()).resolves.toEqual({
      attemptId: "attempt1",
      result: { state: "delivered", ts: "199.222" },
    });
    expect(claim).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...input, conversationKey: inspected.conversationKey }),
    );
    await deliver();
    expect(posts).toEqual([
      {
        channel: "C1",
        thread_ts: "100.123",
        text,
        mrkdwn: false,
        parse: "none",
        unfurl_links: false,
        unfurl_media: false,
        reply_broadcast: false,
      },
    ]);
  });
  it("keeps the DM bound to its own review, caller and receipt", async () => {
    const { claim, posts, harness, input, rows, data, inspect } = await connected();
    const direct = await inspect(1);
    const target = { ...input, sourceKey: rows[1]!.sourceKey, replyId: "dm" };
    await expect(harness.callRpc("slack.deliver", target, caller)).resolves.toMatchObject({
      result: { state: "blocked" },
    });
    await expect(
      harness.callRpc("slack.inspect", { ...binding, sourceKey: target.sourceKey }),
    ).rejects.toThrow();
    expect(claim).not.toHaveBeenCalled();
    claim.mockReturnValueOnce(true);
    data.result = () => Response.json({ ok: true, channel: "D1", ts: "200.999" });

    const result = await harness.callRpc(
      "slack.deliver",
      { ...target, audienceRevision: direct.result.audienceRevision },
      caller,
    );

    expect(result).toEqual({
      attemptId: "attempt1",
      result: { state: "delivered", ts: "200.999" },
    });
    expect(posts).toEqual([expect.objectContaining({ channel: "D1", thread_ts: dm.ts, text })]);
  });
  it("holds membership changes, revoked access, and a root deleted during handoff", async () => {
    const { claim, posts, data, deliver, enter } = await connected();
    data.members.push("U2");
    await expect(deliver()).resolves.toMatchObject({
      result: { state: "blocked", reason: "membership" },
    });
    data.members = ["UBOT"];
    await expect(deliver()).resolves.toMatchObject({
      result: { state: "blocked", reason: "membership" },
    });
    data.members = ["U1", "UBOT"];
    data.root.ts = "99.888";
    await expect(deliver()).resolves.toMatchObject({
      result: { state: "blocked", reason: "thread" },
    });
    expect(claim).not.toHaveBeenCalled();
    data.root.ts = "100.123";
    const entered = Promise.withResolvers<void>();
    const allowed = Promise.withResolvers<boolean>();
    claim.mockImplementationOnce(() => {
      entered.resolve();

      return allowed.promise;
    });
    const sending = deliver();
    await entered.promise;
    await enter("Ev3", {
      type: "message",
      channel: "C1",
      subtype: "message_deleted",
      deleted_ts: "100.123",
    });
    allowed.resolve(true);
    await expect(sending).resolves.toMatchObject({
      result: { state: "known-failure", reason: "thread" },
    });
    await expect(deliver()).resolves.toMatchObject({
      result: { state: "blocked", reason: "thread" },
    });
    expect(posts).toHaveLength(0);
  });
  it.each([
    [
      () => new Response(null, { status: 429, headers: { "retry-after": "37" } }),
      { state: "known-failure", reason: "rate-limit", retryAfterSeconds: 37 },
    ],
    [
      () => Response.json({ ok: false, error: "missing_scope" }),
      { state: "known-failure", reason: "permission" },
    ],
    [() => Response.json({ ok: true, channel: "D1", ts: "191.777" }), { state: "uncertain" }],
    [
      () =>
        Response.json({ ok: false, error: "internal_error" }, { headers: { "retry-after": "2" } }),
      { state: "uncertain" },
    ],
    [
      () => {
        throw new Error("connection lost");
      },
      { state: "uncertain" },
    ],
  ])("returns correlated evidence without retrying the post", async (result, expected) => {
    const { claim, posts, data, deliver } = await connected();
    claim.mockReturnValueOnce(true);
    data.result = result;
    expect(await deliver()).toEqual({ attemptId: "attempt1", result: expected });
    expect(posts).toHaveLength(1);
  });
});

it("reconnects through a fresh Socket Mode handshake and rejects a replaced app", async () => {
  const { api, harness } = host();
  const frames: string[] = [];

  class FixtureSocket {
    onmessage: ((message: { data: string }) => void) | null = null;
    close = vi.fn();
    send(data: string) {
      frames.push(data);
    }
    receive(data: JsonValue) {
      this.onmessage?.({ data: JSON.stringify(data) });
    }
    constructor(readonly url: string) {
      sockets.push(this);
    }
  }

  const sockets: FixtureSocket[] = [];
  vi.stubGlobal("WebSocket", FixtureSocket);
  const open = vi.fn(async () => Response.json({ ok: true, url: "wss://wss-test.slack.com/link" }));
  vi.stubGlobal("fetch", open);
  const active: import("../sources.js").Config = { ...config };
  const staged: Observation[] = [];
  harness.sdk.stub(
    "plugins.callRpc",
    async ({ method, input }: { method: string; input: JsonValue }) => {
      if (method === "botConnectors.slack.transport") return structuredClone(active);

      if (method === "botConnectors.slack.stage") {
        staged.push(observation.parse(input));

        return "stored";
      }

      throw new Error("Unknown request");
    },
  );
  await api.experimental_secrets.set("slack/app/socket", "local-socket");
  plugin(api);

  async function connect(index: number) {
    const service = harness.runService("slack-socket");
    await vi.waitFor(() => expect(sockets).toHaveLength(index + 1));
    const socket = sockets[index]!;
    socket.receive({ type: "hello", connection_info: { app_id: "A1" } });
    socket.receive({ type: "events_api", envelope_id: "e" + index, payload: event() });
    await vi.waitFor(() =>
      expect(frames[index]).toEqual(JSON.stringify({ envelope_id: "e" + index })),
    );

    return { service, socket };
  }

  const first = await connect(0);
  first.service.controller.abort();
  await first.service.done;
  expect(first.socket.close).toHaveBeenCalledOnce();
  const second = await connect(1);
  expect(staged).toHaveLength(1);
  expect(open).toHaveBeenCalledTimes(2);
  const stopped = expect(second.service.done).rejects.toThrow("unavailable");
  active.credentialKey = "replacement";
  second.socket.receive({ type: "events_api", envelope_id: "bad", payload: event("Ev3", dm) });
  await stopped;
  expect(frames).toHaveLength(2);
  expect(staged).toHaveLength(1);
});
