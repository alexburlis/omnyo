import { experimental_requirePluginCaller, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { LinearAdapter, inspection, syncResult } from "./adapter.js";
import { id, installation } from "./model.js";
import { LinearReader } from "./reader.js";
import { linearSource } from "./source.js";
import { LinearStore } from "./store.js";
import { receive } from "./webhook.js";

const owner = "automations";

const connection = z.object({ connectionId: id });

const contract = {
  "linear.sync": { input: connection, output: syncResult },
  "linear.inspect": {
    input: connection.extend({ reference: z.string().regex(/^[0-9a-f]{64}$/u) }),
    output: inspection,
  },
};

type Host = PluginApi & { readonly experimental_connectorReady?: () => boolean };

type Selector = { connectionId: string } | { organizationId: string; webhookId: string };

export default function plugin(api: Host) {
  if (api.pluginId !== "omnyo--linear-bot")
    throw new Error("Linear requires the official Bots adapter");
  let closed = false;
  api.onDispose(() => {
    closed = true;
  });
  const ready = () => !closed && api.experimental_connectorReady?.() === true;

  credentialSetup(api, ready);
  api.experimental_botSources?.register(linearSource(api, ready));

  const store = new LinearStore(api.storage.database(), (db, statements) =>
    api.storage.migrate(db, statements),
  );

  async function resolve(input: Selector, signal: AbortSignal) {
    if (!ready() || signal.aborted) return null;

    const config = await api.sdk.plugins.callRpc({
      pluginId: owner,
      method: "botConnectors.linear.transport",
      input,
      signal,
      outputSchema: installation.nullable(),
    });

    return ready() && !signal.aborted ? config : null;
  }

  api.http.route(
    "POST",
    "/webhook",
    async (context) => {
      if (!ready()) return new Response(null, { status: 503 });
      const timeout = AbortSignal.timeout(4500);

      const intake = receive(
        context.req.raw,
        store,
        (input) => resolve(input, timeout),
        async (key) => {
          const signing = await api.experimental_secrets.get("linear/" + key + "/signing");

          return ready() ? signing : undefined;
        },
        Date.now,
        timeout,
      );

      const status = await Promise.race([
        intake.catch(() => 503),
        new Promise<number>((done) =>
          timeout.addEventListener("abort", () => done(503), { once: true }),
        ),
      ]);

      return new Response(null, { status });
    },
    { auth: "none" },
  );

  function adapter(signal: AbortSignal) {
    return new LinearAdapter(
      store,
      (connectionId) => resolve({ connectionId }, signal),
      async (config) => {
        const token = await api.experimental_secrets.get(
          "linear/" + config.credentialKey + "/read",
        );

        if (!token || !ready() || signal.aborted) throw new Error("Linear read unavailable");

        return new LinearReader(config, token, signal);
      },
      (item) =>
        !ready() || signal.aborted
          ? Promise.resolve("unavailable")
          : api.sdk.plugins.callRpc({
              pluginId: owner,
              method: "botConnectors.linear.stage",
              input: item,
              signal,
              outputSchema: z.enum(["stored", "conflict", "unavailable"]),
            }),
      Date.now,
    );
  }

  const syncing = new Set<string>();
  api.rpc.register(contract, {
    async "linear.sync"({ connectionId }, context): Promise<z.infer<typeof syncResult>> {
      experimental_requirePluginCaller(context, [owner]);

      if (syncing.has(connectionId)) return { state: "unavailable", count: 0 };
      syncing.add(connectionId);

      try {
        return await adapter(context.experimental_signal).sync(connectionId);
      } finally {
        syncing.delete(connectionId);
      }
    },
    "linear.inspect"({ connectionId, reference }, context) {
      experimental_requirePluginCaller(context, [owner]);

      return adapter(context.experimental_signal).inspect(connectionId, reference);
    },
  });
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
    pendingRead: { type: "string", label: "Read-only Linear token", secret: true },
    pendingSigning: { type: "string", label: "Signing secret for webhooks", secret: true },
  });

  const method = {
    "botConnectors.credential.bind": {
      input: z.strictObject({
        alias: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        transport: z.enum(["poll", "webhook", "both"]),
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

          if (transport === "poll" && draft.pendingSigning)
            throw new Error("Keep only the fields for this transport.");

          const entries = [
            ["read", draft.pendingRead],
            ...(transport === "poll" ? [] : [["signing", draft.pendingSigning]]),
          ];

          const keys = await Promise.all(
            entries.map(async ([purpose, value]) => {
              const path = "linear/" + alias + "/" + purpose;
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
            current.pendingRead !== draft.pendingRead ||
            current.pendingName !== alias ||
            current.pendingSigning !== draft.pendingSigning
          )
            throw new Error("The protected fields changed. Check the current connection.");
          await fields.experimental_set({
            pendingName: null,
            pendingRead: null,
            ...(transport !== "poll" && { pendingSigning: null }),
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
