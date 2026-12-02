<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/app/src/assets/omnyo-logo-dark.svg">
    <img src="assets/omnyo-logo.svg" width="80" height="64" alt="Omnyo mark">
  </picture>
</p>
<h1 align="center">Omnyo</h1>
<p align="center"><strong>The free, MIT-licensed app for running Claude Code and Codex side by side on your own machines</strong></p>
<p align="center">
  <a href="https://omnyohq.com">Website</a> ·
  <a href="https://github.com/alexburlis/omnyo/releases/tag/macos">Download for macOS</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="docs/cli-guide-and-skill.md">CLI guide</a>
</p>

## What Omnyo is

Omnyo is a free, MIT-licensed app for running Claude Code and Codex side by side on your own machines, with the subscriptions you already have. It drives the real Claude Code and Codex command-line tools with the sign-in each one already has; it does not replace them and sells no AI service.

- **One inbox.** Every Claude Code and Codex chat is listed as working, waiting or done, so you can open the one that needs you.
- **Parallel work without collisions.** Each chat can run in its own Git worktree and branch.
- **Agents that check each other.** A chat can start a chat on the other agent, for example to have Codex review what Claude Code wrote, and gets the result back.
- **Away from your desk.** Follow and answer chats from any browser, including your phone's, through Omnyo connect or your own Tailscale network.
- **Scheduled agents.** Run a Claude Code or Codex prompt, or a script, on a cron schedule.

Omnyo is free. There is no Omnyo subscription, and you need no Omnyo account on your own machines; the optional Omnyo connect remote access uses a free account.

Omnyo began as a fork of [bb](https://github.com/get-bb/bb) and is developed separately, with selected bb changes brought in and credited in [upstream credits](docs/upstream-credits.md).

## Download

- **Mac (Apple silicon, macOS 13 or later):** [Download Omnyo for macOS](https://github.com/alexburlis/omnyo/releases/download/macos/Omnyo-macOS.zip). All macOS builds are on the [macOS release page](https://github.com/alexburlis/omnyo/releases/tag/macos).
- **Windows and iPhone:** apps coming soon. Until then, any browser, including your phone's, opens your Omnyo server.
- **Website:** [omnyohq.com](https://omnyohq.com)

To run Omnyo from source instead, follow the steps below.

## Start from source

Install Git, Node.js 22.23.5 or a later Node.js 22 release, and pnpm 10.34.5. Run the following commands.

```sh
git clone https://github.com/alexburlis/omnyo.git
cd omnyo
pnpm install --frozen-lockfile
pnpm start
```

Open the local URL printed by the launcher. Sign in to your coding provider in its CLI before running an agent. Use `pnpm start --dryrun` to build the required artifacts and inspect the startup configuration without starting services.

## What's included

The source includes the coordinator, browser app, CLI, host daemon, in-tree plugins, [standalone plugins](standalone-plugins), and the Omnyo website. The coordinator stores threads and settings in a local SQLite database. Built-in app diagnostic collection is disabled. See the [system overview](docs/system-overview.md).

### Website

Run `pnpm exec turbo run dev --filter=@omnyo/web` to start the website in development mode. Build it with `pnpm exec turbo run build --filter=@omnyo/web`.

Website error reporting is off by default. Set `VITE_OMNYO_WEBSITE_SENTRY_DSN` before building to use your own Sentry project. The browser bundle includes this public DSN.

## Feedback and security

Report bugs and request features in [GitHub Issues](https://github.com/alexburlis/omnyo/issues). Report security vulnerabilities through [GitHub's private reporting form](https://github.com/alexburlis/omnyo/security/advisories/new).

## License and credits

Omnyo is an MIT-licensed fork of [BB](https://github.com/get-bb/bb), created by Michael Yong and the BB contributors. The [MIT license](LICENSE) preserves the original copyright notice. See the [notices](NOTICE) and [upstream credits](docs/upstream-credits.md).
