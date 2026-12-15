import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { payloadSchema, type Config, type SlackSources } from "./sources.js";

const maxBytes = 64 * 1024;

const signatureVersion = "v0";

const challenge = z.object({
  type: z.literal("url_verification"),
  challenge: z.string().min(1).max(1024),
});

const envelope = z.object({
  type: z.literal("events_api"),
  envelope_id: z.string().min(1).max(256),
  payload: payloadSchema,
});

const hello = z.object({
  type: z.literal("hello"),
  connection_info: z.object({ app_id: z.string() }),
});

const problem = (status: number) => new Response(null, { status });

async function readBounded(request: Request) {
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  const reader = request.body?.getReader();

  if (!reader) return Buffer.alloc(0);
  let size = 0;
  const chunks: Uint8Array[] = [];

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) break;
      size += value.byteLength;

      if (size > maxBytes) {
        await reader.cancel();

        return null;
      }

      chunks.push(value);
    }

    return Buffer.concat(chunks, size);
  } finally {
    reader.releaseLock();
  }
}

export async function receiveHttp(
  request: Request,
  config: Config,
  signing: string,
  sources: SlackSources,
  now = Math.floor(Date.now() / 1000),
) {
  if (!signing || config.mode === "socket") return problem(503);
  const time = request.headers.get("x-slack-request-timestamp") ?? "";
  const signature = request.headers.get("x-slack-signature") ?? "";

  if (
    !/^\d{1,12}$/u.test(time) ||
    Math.abs(Number(time) - now) > 300 ||
    !/^v0=[a-f0-9]{64}$/u.test(signature)
  )
    return problem(401);
  const raw = await readBounded(request);

  if (!raw) return problem(413);

  const expected = createHmac("sha256", signing)
    .update(signatureVersion + ":" + time + ":")
    .update(raw)
    .digest();

  if (!timingSafeEqual(expected, Buffer.from(signature.slice(3), "hex"))) return problem(401);
  let body: unknown;

  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return problem(400);
  }

  const check = challenge.safeParse(body);

  if (check.success) return Response.json({ challenge: check.data.challenge });

  if (config.httpStatus === "unavailable") return problem(503);

  try {
    const payload = payloadSchema.safeParse(body);

    if (!payload.success) return problem(403);
    const status = await sources.accept(payload.data, config);

    return status === 200 ? Response.json({ ok: true }) : problem(status);
  } catch {
    return problem(503);
  }
}

type ResolveTransport = () => Promise<Config | null>;

export class SlackSocket {
  private phase: "connecting" | "ready" | "closed" = "connecting";
  private readonly config: Config;
  private readonly sources: SlackSources;
  private readonly current: ResolveTransport;
  constructor(config: Config, sources: SlackSources, current: ResolveTransport) {
    this.current = current;
    this.config = config;
    this.sources = sources;
  }
  get ready() {
    return this.phase === "ready";
  }
  close() {
    this.phase = "closed";
  }
  async receive(raw: string, ack: (id: string) => void) {
    if (this.phase === "closed" || this.config.mode === "http" || Buffer.byteLength(raw) > maxBytes)
      return;
    const packet: unknown = JSON.parse(raw);
    const greeting = hello.safeParse(packet);

    if (greeting.success) {
      if (greeting.data.connection_info.app_id !== this.config.appId) {
        this.close();
        throw new Error("Slack app identity changed");
      }

      this.phase = "ready";

      return;
    }

    if (this.phase !== "ready") return;

    if (z.object({ type: z.literal("disconnect") }).safeParse(packet).success) {
      this.close();
      throw new Error("Slack requested reconnection");
    }

    const parsed = envelope.safeParse(packet);

    if (!parsed.success) return;
    const live = await this.current();

    if (!this.ready) return;

    if (
      !live ||
      live.mode === "http" ||
      live.appId !== this.config.appId ||
      live.credentialKey !== this.config.credentialKey
    ) {
      this.close();
      throw new Error("Slack connection changed");
    }

    const status = await this.sources.accept(parsed.data.payload, live);

    if (status === 200 && this.phase === "ready") ack(parsed.data.envelope_id);

    if (status === 503) throw new Error("Slack intake unavailable");
  }
}

// The host restarts this service with backoff and a fresh connection URL.
// Never log the URL or pass an event to a replacement socket for acknowledgement.
export async function openSocket(
  config: Config,
  token: string,
  sources: SlackSources,
  signal: AbortSignal,
  current: ResolveTransport,
) {
  const response = await fetch("https://slack.com/api/apps.connections.open", {
    method: "POST",
    headers: { authorization: "Bearer " + token },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });

  if (response.status === 429) throw new Error("Slack socket rate limited");
  const result = z.object({ ok: z.literal(true), url: z.url() }).safeParse(await response.json());

  if (!response.ok || !result.success) throw new Error("Slack socket permission unavailable");
  const url = new URL(result.data.url);

  if (
    url.protocol !== "wss:" ||
    !url.hostname.endsWith(".slack.com") ||
    url.username ||
    url.password
  )
    throw new Error("Unexpected Slack socket endpoint");
  signal.throwIfAborted();
  const session = new SlackSocket(config, sources, current);
  const socket = new WebSocket(url.toString());
  await new Promise<void>((resolve, reject) => {
    const connectTimeout = setTimeout(finish, 15000);

    function finish() {
      clearTimeout(connectTimeout);
      signal.removeEventListener("abort", finish);
      session.close();
      socket.onerror = null;
      socket.onclose = null;
      socket.onmessage = null;
      socket.close();

      if (signal.aborted) resolve();
      else reject(new Error("Slack socket disconnected"));
    }

    signal.addEventListener("abort", finish, { once: true });
    socket.onclose = finish;
    socket.onerror = finish;
    socket.onmessage = ({ data }) => {
      const frame = z.string().safeParse(data);

      if (!frame.success) return;
      void session
        .receive(frame.data, (id) => socket.send(JSON.stringify({ envelope_id: id })))
        .then(() => {
          if (session.ready) clearTimeout(connectTimeout);
        }, finish);
    };
  });
}
