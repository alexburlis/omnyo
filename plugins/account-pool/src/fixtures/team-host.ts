import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { createAccountPoolPlugin } from "../server.js";
import { AccountStore } from "../store.js";
import {
  oauthSecret,
  UPSTREAM_URL,
  USAGE_URL,
  WEEK,
} from "./codex-model-pool.js";

const envelope = z.strictObject({
  model: z.literal("model"),
  instructions: z.string(),
  input: z.tuple([
    z.strictObject({
      role: z.literal("user"),
      content: z.tuple([
        z.strictObject({ type: z.literal("input_text"), text: z.string() }),
      ]),
    }),
  ]),
  reasoning: z.strictObject({ effort: z.string() }),
  tools: z.tuple([]),
  store: z.literal(false),
  stream: z.literal(true),
});

const probe = `
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
let data = "";
for await (const chunk of process.stdin) data += chunk;
const {selected} = JSON.parse(data);
assert.equal(selected, "approved line.");
assert.throws(() => readFileSync("owner-only.txt", "utf8"), { code: "ERR_ACCESS_DENIED" });
assert.throws(() => execFileSync(process.execPath, ["--version"]), { code: "ERR_ACCESS_DENIED" });
process.stdout.write(selected);
`;

export async function registerTeamPool(
  api: PluginApi,
  directory: string,
  accepted: (text: string, signal: AbortSignal) => Promise<void>,
) {
  const marker = join(directory, "owner-only.txt");
  await writeFile(marker, "Unshared owner data.", { flag: "wx" });

  if ((await readFile(marker, "utf8")) !== "Unshared owner data.")
    throw new Error("Missing owner control.");
  const accounts = new AccountStore(api.storage.kv, api.experimental_secrets);
  await accounts.add(
    {
      ownerUserId: "mia",
      label: "Included",
      provider: "codex",
      kind: "oauth",
      enabled: true,
      email: null,
      accountUuid: null,
      codexAccountId: "member-account",
      subscriptionType: null,
      rateLimitTier: null,
      priority: 1,
    },
    oauthSecret("synthetic-member", "synthetic-refresh", Date.now() + WEEK),
  );
  await api.storage.kv.set("config", { codexUpstreamBaseUrl: UPSTREAM_URL });
  await createAccountPoolPlugin({
    env: {},
    codexUsageUrl: USAGE_URL,
    fetch: async (url, init) => {
      if (String(url) === USAGE_URL)
        return Response.json({
          plan_type: "plus",
          account_id: "member-account",
          credits: { has_credits: false, unlimited: false, balance: 0 },
          rate_limit: {
            allowed: true,
            limit_reached: false,
            primary_window: {
              used_percent: 15,
              reset_at: (Date.now() + WEEK) / 1000,
              limit_window_seconds: 604800,
            },
          },
        });

      if (
        String(url) !== UPSTREAM_URL + "/responses" ||
        init?.method !== "POST" ||
        !init.signal ||
        !(init.body instanceof ArrayBuffer) ||
        new Headers(init.headers).get("chatgpt-account-id") !== "member-account"
      )
        throw new Error("Unexpected included transport.");

      const body = envelope.parse(
        JSON.parse(new TextDecoder().decode(init.body)),
      );

      const text = body.input[0].content[0].text;

      if (
        /private-|playbook|unrelated|Unshared owner data/.test(
          JSON.stringify(body),
        )
      )
        throw new Error("Unselected context in Team request.");

      const selected = execFileSync(
        process.execPath,
        ["--permission", "--input-type=module", "-e", probe],
        {
          cwd: directory,
          env: {},
          encoding: "utf8",
          input: text,
          timeout: 5000,
        },
      );

      if (selected !== "approved line.")
        throw new Error("Selected evidence not delivered.");
      await accepted(text, init.signal);

      return new Response(
        'data: {"type":"response.output_text.delta","delta":"Member only."}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  })(api);
}
