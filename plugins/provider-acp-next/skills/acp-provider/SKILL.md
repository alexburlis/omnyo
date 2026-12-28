---
name: acp-provider
description: "Configure or troubleshoot ACP agent discovery, custom models, skills, and compaction in Omnyo."
---

# ACP providers

Select Antigravity in a new chat to install it, or use
`omnyo machine provider-cli install <machine> acp-antigravity --action install`.
Agents including opencode, omp, grok and hermes appear automatically when
installed. Inspect the target machine with `omnyo provider list --machine <machine>`.

Google Antigravity (`acp-antigravity`) runs exclusively over `agy acp` (with
`--dangerously-skip-permissions` in full mode), requires Antigravity `>= 1.5.1`,
and discovers `agy` on `PATH` or at `~/.local/bin/agy`. Sign in with
`agy acp --login`.

Antigravity supports workflows, subagents and automation over ACP.
Use Account Pooler to check native quota on the selected machine (CLI 1.5.22+).
Keep the current machine sign-in. Do not copy credentials or rotate accounts.

Listing models reads the agent's current configuration. When you select a
model whose reasoning levels are unknown, Omnyo queries that model and then
restores the agent's starting model and settings. Failed probes, including an
agent that errors or times out while switching models, trigger a 30-second
server retry cooldown; a probe the agent answers without levels is not repeated
until the catalog is refreshed.

Agents in the official ACP registry can be added without writing JSON.
`omnyo acp registry [--refresh] [--json]` lists them with a status: `available`,
`added`, `update available`, `built in` (Omnyo already ships it), or
`manual install` (the agent ships only as a downloadable binary).
`omnyo acp add <agent-id>` adds the agent as provider `acp-<agent-id>`, or moves an
added agent to the registry's current version while keeping the fields edited
by hand. `omnyo acp remove <agent-id>` removes it. The plugin's settings page shows
the same list. An added agent is an entry in the `Custom agents` setting that
runs `npx -y <package>` or `uvx <package>` on the thread's host, so the host
needs Node.js or uv. The list is cached for six hours; when the registry cannot
be reached the saved copy is shown with the reason.

To hide a detected ACP agent, use `omnyo provider disable acp-opencode`, or Disable
on Settings → Providers. Restore it with `omnyo provider enable acp-opencode`.
This leaves other ACP agents and the host CLI intact. Disabled agents skip
background capability probing. `omnyo provider list --all` includes disabled agents.

Cursor project skills come from `.cursor/skills`, which can link to
`.agents/skills`. Omnyo lists these linked skills as read-only under `cursor-project`.

ACP agents may reject unlisted model IDs. OpenCode requires models in its own
configuration; Omnyo discovers them there. OpenCode agents are session modes, not
models selectable through Omnyo's model field. Grok Build advertises models and
`thought_level` options over ACP, so the picker follows the connected agent
(including `xhigh` on grok-4.6).

Omnyo launches OpenCode sessions with `OPENCODE_CLIENT=acp` and
`OPENCODE_ENABLE_QUESTION_TOOL=false`, overriding inherited and custom launch
values. Native questions have no ACP interaction handler in Omnyo; agents use the
ask-user-question plugin’s `AskUserQuestion` tool instead. This also applies to
custom agents with `dialect: "opencode"` and does not change OpenCode config files.

Omnyo also sets `OPENCODE_PERMISSION` from the thread's permission mode, which
OpenCode merges over the `permission` keys of its own config. In `accept-edits`
OpenCode edits files without asking and asks before shell commands, web fetches
and paths outside the workspace; Omnyo shows those requests as approvals. In
`full` all four are allowed. Changing a thread's permission mode restarts the
OpenCode session with the new policy; the conversation is restored.

On Antigravity, provider health checks the current machine’s CLI settings
without writing. When an Auto chat starts or resumes, including after a
machine switch, Omnyo adds missing [MCP permissions](https://antigravity.google/docs/permissions/)
in `~/.gemini/antigravity-cli/settings.json` for the exposed subset of
`omnyo_lookup`, `glance_show`, `glance_set` and `report_chat_outcome`.
Each entry names one tool, for example `mcp(omnyo-bridge/glance_set)`.
These rules persist for that OS user across CLI sessions. Reserve the
`omnyo-bridge` server name for Omnyo. To require approval for one of these
tools, put its rule in `permissions.ask`. Explicit Ask, Deny and Strict
settings take precedence. If Omnyo cannot verify settings, it warns in
the chat and leaves approval to Antigravity.

For other ACP agents, Omnyo's own tools (the `omnyo-bridge` MCP server, for example `check_ui`) run
without asking in every permission mode when the agent's permission request
names one of them in its tool `name` field (`mcp_omnyo-bridge_<tool>` or
`mcp__omnyo-bridge__<tool>`) with no tool kind or kind `other`. A request that
names the tool only in its title still asks, because titles can carry text
the model chose.

Every ACP thread also gets the MCP servers in the workspace's `.mcp.json`, the
file Claude Code reads. Omnyo reads it from the thread's directory when the
session starts, resumes, or forks and passes its servers to the agent in
`session/new`, `session/load`, `session/resume`, or `session/fork` next to
`omnyo-bridge`. `${VAR}` and `${VAR:-default}` in a server's command, args,
env, URL, and headers expand from the agent's environment; a server that
references an unset variable without a default is skipped. A relative command
is resolved against the workspace and `PATH`. Stdio servers are always passed;
`http` and `sse` servers only when the agent advertises that MCP transport. A
server named `omnyo-bridge` is skipped. Each skipped server, and a file Omnyo
cannot read or parse, shows as a provider warning in the thread. Edits apply
when the next ACP session starts.

OpenCode and Grok ACP support the core `omnyo thread compact` command; Cursor ACP
does not expose compatible compaction. Check the actual agent's capabilities
before attempting provider-specific recovery.

Some agents report compaction through a vendor extension instead: a
`<namespace>/compaction` key in session update `_meta` (OpenCode 2.x's
`opencode/compaction`) or a top-level `_<namespace>/compaction` notification
(Devin's `_cognition.ai/compaction`). Omnyo shows any such extension with a
`status` of `started`, `in_progress`, `completed`, `failed`, or `cancelled` as
the same compaction row. When the extension carries no compaction ID, Omnyo
treats each run from start to a final status as one compaction. A report that
arrives after Omnyo's own `/compact` has finished counts as part of that
compaction, not as a second one.

OpenCode Go subscription usage is available in Provider usage when the selected
machine has OpenCode installed and a Go subscription. Sign in to Go in OpenCode
on that machine, then refresh its OpenCode tab. Verify with
`omnyo settings usage --machine <id-or-name> --json`; the SDK equivalent is
`api.sdk.system.usageLimits({ hostId, providerId: "acp-opencode" })`.
Omnyo reports Go's five-hour, weekly, and monthly usage and reset times, not local
session token totals or other OpenCode providers' subscriptions.

The collector checks `OPENCODE_API_KEY`, then the active official Console account
and organization in `$XDG_DATA_HOME/opencode/opencode.db`, then active v2
`credential` table API keys or official Console OAuth credentials
(`opencode-go` before `opencode`), then
`OPENCODE_AUTH_CONTENT` or `$XDG_DATA_HOME/opencode/auth.json`.
The default data directory is `~/.local/share/opencode`. Database storage is read
only; expired Console sessions must be refreshed by OpenCode. V2 OAuth requires
the device login method and account/organization metadata for the official
Console server. API-key login
prefers the `opencode-go` credential and accepts the shared `opencode` credential
when Go is subscribed. Custom launch `env` values take precedence over the host
environment. A custom OpenCode wrapper must declare
`dialect: "opencode"` and `providerUsage: true` to expose its usage.
Missing credentials, rejected keys, and collection errors remain unavailable
states rather than zero usage. Never print API keys when diagnosing setup.
