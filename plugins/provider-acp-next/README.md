# ACP providers

This plugin runs Antigravity, Cursor, opencode, omp, Grok Build and Hermes Agent
through the Agent Client Protocol (ACP).

Select **Antigravity** in a new chat to install Google's CLI on the selected
machine. Omnyo also detects an existing `agy` on PATH or in ~/.local/bin.
Open **Account Pooler → Antigravity** to see all machines and sign in remotely.
Chats, workflows, subagents and
automations use the [official ACP interface](https://antigravity.google/docs/cli/acp/)
with the machine's current sign-in. Omnyo keeps permission prompts in place.
Unattended work can pause for approval.

Antigravity requires CLI 1.5.1 or later. Account Pooler can check
[quota windows](https://antigravity.google/docs/cli/commands/usage/) on
1.5.22 or later. Omnyo checks login status on 1.5.28 or later.
Credentials stay in the CLI. Omnyo never rotates Antigravity accounts.
See [Google's terms, section 6](https://antigravity.google/terms/).

OpenCode Go usage appears under OpenCode in the Provider usage panel for the
selected machine. It reads the official Go endpoint using the machine's OpenCode
Console account or API credentials and reports the five-hour, weekly, and monthly
windows with their reset times. Sign in to Go in OpenCode on that machine.
The same data is available through `omnyo settings usage --machine <id> --json`
and `api.sdk.system.usageLimits({ hostId, providerId: "acp-opencode" })`.
Other OpenCode providers and pay-as-you-go spending are not included.

The plugin has no bridge of its own. Every agent it registers runs on the
published ACP kit, `@omnyo/plugin-sdk/provider-bridge/acp-next`, which its
`omnyo.host` entry re-exports (`src/host.ts`). That is the whole
point of the kit: a third-party plugin adds an ACP agent exactly the way this
one does, with no Omnyo-side code. The plugin is forkable
(`docs/forkable-plugins.md`): its lint rule and the fork check prove it takes
no shortcut — no file here may import a workspace package.

What lives here:

- `server.ts` — the plugin's runtime: it reconciles one registration per
  agent, from the shipped list (`src/known-agents.ts`) plus whatever the
  `customAgents` setting declares.
- `src/agents.ts` — the agent definition and the setting's schema, built out
  of the kit's own launch-spec schema so what the setting accepts is exactly
  what the bridge parses. The setting itself is a multi-line JSON field
  (`experimental_multiline`) whose description stays at two sentences; the
  field reference — required and optional fields, the replacement rule for a
  shipped agent's id, the `acp-<id>` provider id — is the "Custom ACP Agents"
  chapter of `docs/configuration.md`.
- `src/configured-agents.ts` — resolving the setting's JSON into agent
  definitions, with a warning for each entry it cannot use.
- `src/registry.ts` and `src/registry-service.ts` — the official ACP registry:
  reading its document, turning an `npx` or `uvx` agent into a `customAgents`
  entry, and the `listRegistry` / `addRegistryAgent` / `removeAgent` RPC and
  `omnyo acp` CLI commands that the settings section (`app.tsx`) and the CLI share.
- `src/declaration.ts` — one agent definition becomes one
  `api.providers.register` declaration: ids, display names, icons,
  capabilities, and the bridge options it launches with (`acpLaunchSpec`, and
  `acpDialect` for the agents whose vendor side channels the kit reads).
- `src/host.ts` — the `omnyo.host` artifact, two surfaces in one file: the kit's
  bridge, re-exported, and a host entry whose one RPC asks an agent what it
  supports on the machine it is installed on (`src/contract.ts`,
  `src/probe-capabilities.ts`).
- `icons/` — the provider logos, declared in `package.json` under
  `omnyo.branding.experimental_icons` so the packaged build ships them.

The kit itself, including the ACP wire schema, the delta translation, the
per-agent dialects and the bridge process, is `packages/provider-bridge-acp-next`.
