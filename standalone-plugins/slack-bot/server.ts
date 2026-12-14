import { setTimeout as wait } from "node:timers/promises";
import { experimental_requirePluginCaller, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  digest,
  request,
  SlackSources,
  transportConfig,
  type Config,
  type SlackRequest,
} from "./sources.js";
import { preview, receipt, SlackApi, type Preview, type Receipt } from "./slack-api.js";
import { slackSource } from "./source.js";
import { openSocket, receiveHttp } from "./transport.js";

const owner = "automations";

const sourceKey = z.string().regex(/^[0-9a-f]{64}$/u);

const route = z.object({
  sourceKey,
  assignmentId: z.string().min(1),
  generation: z.number().int().positive(),
  bindingRevision: z.string().min(1),
  audienceId: z.string().min(1),
});

const attempt = route.extend({
  replyId: z.string().min(1),
  attemptId: z.string().min(1),
  audienceRevision: sourceKey,
  intentDigest: sourceKey,
  text: z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => value.trim().length > 0 && !value.includes("\u0000")),
});

const contract = {
  "slack.status": {
    input: z.object({ installationId: z.string(), teamId: z.string() }),
    output: z.object({
      http: z.enum(["ready", "unverified", "unavailable", "disabled"]),
      lastRateLimit: z.number().nullable(),
    }),
  },
  "slack.inspect": {
    input: route,
    output: z.object({
      conversationKey: sourceKey.nullable(),
      source: request.nullable(),
      result: preview,
    }),
  },
  "slack.reconcile": {
    input: attempt.pick({ sourceKey: true, replyId: true, intentDigest: true, attemptId: true }),
    output: z.object({ attemptId: z.string(), intentDigest: sourceKey, result: receipt }),
  },
  "slack.deliver": { input: attempt, output: z.object({ attemptId: z.string(), result: receipt }) },
};

type Route = z.infer<typeof route>;

type Attempt = z.infer<typeof attempt>;

function resolve(config: Config, source: SlackRequest) {
  const matches = config.installations.filter(
    (i) =>
      i.installationId === source.installationId &&
      i.connectionRevision === source.connectionRevision &&
      i.teamId === source.teamId &&
      i.enterpriseId === source.enterpriseId &&
      i.botUserId === source.botUserId,
  );

  if (config.appId !== source.appId || matches.length !== 1) return null;
  const installation = matches[0]!;
  const channels = installation.channels.filter((c) => c.id === source.channelId);

  if (
    channels.length !== 1 ||
    channels[0]!.kind !== source.audience ||
    !channels[0]!.senders.includes(source.senderId)
  )
    return null;

  return installation;
}

function conversationKey(source: SlackRequest, binding: Route) {
  return digest(
    source.installationId,
    source.connectionRevision,
    source.enterpriseId,
    source.teamId,
    source.appId,
    source.botUserId,
    source.channelId,
    source.audience,
    source.senderId,
    source.rootTs,
    binding.assignmentId,
    binding.generation,
    binding.audienceId,
    binding.bindingRevision,
  );
}

function credential(api: PluginApi, ref: string, purpose: "signing" | "socket" | "bot") {
  return api.experimental_secrets.get("slack/" + ref + "/" + purpose);
}

export default function plugin(api: PluginApi) {
  if (api.pluginId !== "omnyo--slack-bot")
    throw new Error("Slack requires the official Bots adapter");

  const ready = () => api.experimental_connectorReady?.() === true;

  credentialSetup(api, ready);
  api.experimental_botSources?.register(slackSource(api, ready));

  const sources = new SlackSources(api.storage, (item) =>
    !ready()
      ? Promise.resolve("unavailable")
      : api.sdk.plugins.callRpc({
          pluginId: owner,
          method: "botConnectors.slack.stage",
          input: { ...item },
          outputSchema: z.enum(["stored", "conflict", "unavailable"]),
          signal: AbortSignal.timeout(2200),
        }),
  );

  const config = (signal: AbortSignal) =>
    !ready() || signal.aborted
      ? Promise.resolve(null)
      : api.sdk.plugins.callRpc({
          pluginId: owner,
          method: "botConnectors.slack.transport",
          input: null,
          outputSchema: transportConfig.nullable(),
          signal,
        });

  const confirmationKey = "events-endpoint";

  const endpoint = (c: Config) => digest(c.appId, c.credentialKey, c.mode);

  api.http.route(
    "POST",
    "/events",
    async (context) => {
      const timeout = AbortSignal.timeout(2700);
      const unavailable = () => new Response(null, { status: 503 });

      const intake = async () => {
        const active = await config(timeout);

        if (!active || active.mode === "socket") return unavailable();
        const signing = await credential(api, active.credentialKey, "signing");

        if (!signing || timeout.aborted || !ready()) return unavailable();

        const response = await receiveHttp(context.req.raw, active, signing, sources);

        if (response.ok && ready() && !timeout.aborted)
          await api.storage.kv.set(confirmationKey, endpoint(active));

        return response;
      };

      return Promise.race([
        intake().catch(unavailable),
        new Promise<Response>((resolve) => {
          timeout.addEventListener("abort", () => resolve(unavailable()), { once: true });
        }),
      ]);
    },
    { auth: "none" },
  );

  api.background.service("slack-socket", {
    async start(signal) {
      try {
        // Services start before the host marks the plugin running. A replacement
        // also stays closed during stabilization. Neither means setup was lost.
        if (!api.experimental_connectorReady) throw new Error("Update the Slack host.");
        await Promise.resolve();

        while (!ready()) await wait(1000, undefined, { signal });
        signal.throwIfAborted();
        let active: Config | null = null;

        while (!active) {
          signal.throwIfAborted();
          active = await config(AbortSignal.any([signal, AbortSignal.timeout(5000)]));

          if (!active) await wait(10000, undefined, { signal });
        }

        if (active.mode === "http") return;
        const token = await credential(api, active.credentialKey, "socket");

        if (!token) {
          api.status.needsConfiguration(
            "Connect the Slack app for Socket Mode and reload the adapter.",
          );

          return;
        }

        await openSocket(active, token, sources, signal, () =>
          config(AbortSignal.any([signal, AbortSignal.timeout(2000)])),
        );
      } catch (error) {
        if (signal.aborted) return;

        const reason =
          error instanceof Error && error.message === "Slack socket rate limited"
            ? "Slack socket rate limited"
            : "Slack socket unavailable";

        throw new Error(reason);
      }
    },
  });

  async function inspect(
    binding: Route,
    signal: AbortSignal,
  ): Promise<
    | {
        state: "ready";
        source: SlackRequest;
        client: SlackApi;
        view: Extract<Preview, { state: "verified" }>;
      }
    | Extract<Preview, { state: "blocked" }>
  > {
    const source = sources.current(binding.sourceKey);

    if (!source) return { state: "blocked", reason: "thread" };
    const active = await config(signal);
    const installation = active && resolve(active, source);

    if (!installation) return { state: "blocked", reason: "permission" };
    const token = await credential(api, installation.credentialKey, "bot");

    if (!token) return { state: "blocked", reason: "permission" };
    const client = new SlackApi(token, signal);
    const view = await client.inspect(source);

    if (view.state === "blocked") return view;

    if (!ready() || signal.aborted || !sources.current(source.sourceKey))
      return { state: "blocked", reason: "message" };

    return { state: "ready", source, client, view };
  }

  async function deliver(input: Attempt, signal: AbortSignal): Promise<Receipt> {
    const read = await inspect(input, signal);

    if (read.state === "blocked") return read;

    if (read.view.audienceRevision !== input.audienceRevision)
      return { state: "blocked", reason: "membership" };
    const { source, client } = read;

    const claim = await api.sdk.plugins.callRpc({
      pluginId: owner,
      method: "botConnectors.slack.claim",
      signal,
      input: { ...input, source: { ...source }, conversationKey: conversationKey(source, input) },
      outputSchema: z.object({ attemptId: z.literal(input.attemptId), claimed: z.boolean() }),
    });

    if (!claim.claimed) return { state: "blocked", reason: "permission" };

    if (signal.aborted || !ready() || !sources.current(input.sourceKey))
      return { state: "known-failure", reason: "thread" };

    return client.post(source, input.text);
  }

  api.rpc.register(
    contract,
    {
      async "slack.status"(
        input,
        context,
      ): Promise<z.infer<(typeof contract)["slack.status"]["output"]>> {
        experimental_requirePluginCaller(context, [owner]);
        const active = await config(context.experimental_signal);

        if (
          !active?.installations.some(
            (i) => i.installationId === input.installationId && i.teamId === input.teamId,
          )
        )
          return { http: "unavailable", lastRateLimit: null };

        const confirmedHttp =
          active.httpStatus === "unverified"
            ? await api.storage.kv.get<string>(confirmationKey)
            : undefined;

        if (active.mode === "http" && !(await credential(api, active.credentialKey, "signing")))
          return { http: "unavailable", lastRateLimit: null };

        const http =
          active.mode === "socket"
            ? "disabled"
            : active.httpStatus === "unverified" && confirmedHttp === endpoint(active)
              ? "ready"
              : active.httpStatus;

        return { http, lastRateLimit: sources.lastLimit(input.installationId, input.teamId) };
      },
      async "slack.inspect"(input, context) {
        experimental_requirePluginCaller(context, [owner]);

        const read = await inspect(
          input,
          AbortSignal.any([context.experimental_signal, AbortSignal.timeout(15000)]),
        );

        if (read.state === "blocked") return { conversationKey: null, source: null, result: read };

        return {
          conversationKey: conversationKey(read.source, input),
          source: read.source,
          result: read.view,
        };
      },
      "slack.reconcile"(input, context) {
        experimental_requirePluginCaller(context, [owner]);
        const proof = ready() && !context.experimental_signal.aborted && sources.proof(input);

        return {
          attemptId: input.attemptId,
          intentDigest: input.intentDigest,
          result: proof ? receipt.parse(JSON.parse(proof)) : { state: "uncertain" as const },
        };
      },
      async "slack.deliver"(input, context) {
        experimental_requirePluginCaller(context, [owner]);
        const signal = AbortSignal.any([context.experimental_signal, AbortSignal.timeout(20000)]);
        const result = await deliver(input, signal);

        if (result.state === "delivered" || result.state === "known-failure")
          sources.remember(input, JSON.stringify(result));

        return { attemptId: input.attemptId, result };
      },
    },
    { experimental_discoverable: false },
  );
}

function credentialSetup(api: PluginApi, ready: () => boolean) {
  const fields = api.settings.define({
    pendingName: {
      type: "string",
      label: "Credential name",
      description:
        "Use the name from Bots. Return to the access review to move these protected settings.",
      experimental_schema: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    },
    pendingBot: { type: "string", label: "Bot token", secret: true },
    pendingSocket: { type: "string", label: "App token for Socket Mode", secret: true },
    pendingSigning: { type: "string", label: "Signing secret for HTTP", secret: true },
  });

  const method = {
    "botConnectors.credential.bind": {
      input: z.strictObject({
        alias: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        transport: z.enum(["socket", "http", "overlap"]),
      }),
      output: z.literal("saved"),
    },
  };

  let moving = false;
  api.rpc.register(
    method,
    {
      async "botConnectors.credential.bind"({ alias, transport }, ctx) {
        experimental_requirePluginCaller(ctx, [owner]);
        const resolve = () => api.experimental_botSources?.inspect(owner, "0.1.0");
        const registration = resolve();

        function check() {
          const live = resolve();

          if (
            ctx.experimental_signal.aborted ||
            !ready() ||
            registration?.kind !== "active" ||
            live?.kind !== "active" ||
            live.registrationId !== registration.registrationId
          )
            throw new Error("Check the installed connector.");
        }

        if (moving) throw new Error("Credential setup is already in progress.");
        check();
        moving = true;

        try {
          const draft = await fields.get();

          if (
            (transport === "http" && draft.pendingSocket) ||
            (transport === "socket" && draft.pendingSigning)
          )
            throw new Error("Keep only the fields for this transport.");

          const entries = [
            ["bot", draft.pendingBot],
            ...(transport === "http" ? [] : [["socket", draft.pendingSocket]]),
            ...(transport === "socket" ? [] : [["signing", draft.pendingSigning]]),
          ];

          const keys = await Promise.all(
            entries.map(async ([purpose, value]) => {
              const path = "slack/" + alias + "/" + purpose;
              const prior = await api.experimental_secrets.get(path);

              if (
                draft.pendingName !== alias ||
                !value ||
                value.trim() !== value ||
                value.length > 8192 ||
                (prior !== undefined && prior !== value)
              )
                throw new Error("Check the credential name and protected fields.");

              return { path, value };
            }),
          );

          check();
          await Promise.all(
            keys.map(({ path, value }) => api.experimental_secrets.set(path, value)),
          );
          const current = await fields.get();
          check();

          if (
            current.pendingBot !== draft.pendingBot ||
            current.pendingSocket !== draft.pendingSocket ||
            current.pendingName !== alias ||
            current.pendingSigning !== draft.pendingSigning
          )
            throw new Error("The protected fields changed. Check the current connection.");
          await fields.experimental_set({
            pendingName: null,
            pendingBot: null,
            ...(transport !== "http" && { pendingSocket: null }),
            ...(transport !== "socket" && { pendingSigning: null }),
          });

          return "saved" as const;
        } finally {
          moving = false;
        }
      },
    },
    { experimental_discoverable: false },
  );
}
