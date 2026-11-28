# Standalone plugins

Each folder here is an opt-in Omnyo plugin managed inside the root pnpm
workspace (`standalone-plugins/*` in [`pnpm-workspace.yaml`](../pnpm-workspace.yaml)).
Plugins reference `@omnyo/plugin-sdk` via `"workspace:*"` so typecheck, tests,
and builds stay synchronized with the current SDK without committing vendored
tarballs or per-plugin lockfiles.

The built-in plugins live in [`plugins/`](../plugins) and ship with Omnyo.

## Shared lint policy

Standalone plugins that use `oxlint` reference the repository's single shared
`anti-slop` plugin at `../../tools/oxlint/anti-slop/index.ts` from their local
`.oxlintrc.json` instead of vendoring duplicate rule trees.

## Develop and verify a plugin

Install dependencies once at the repository root and build `@omnyo/plugin-sdk`:

```sh
pnpm install
pnpm exec turbo run build:types build --filter=@omnyo/plugin-sdk
```

Then run checks inside any plugin folder:

```sh
cd standalone-plugins/<plugin>
pnpm typecheck && pnpm test
pnpm lint
omnyo plugin build .
```

## Package and install a runtime bundle

Use the shared manifest-driven packager and installer at the root of
`standalone-plugins/`. The packager reads `package.json` (`omnyo.server`,
`omnyo.app`, `omnyo.host`, optional `omnyo.skills`, optional `PLUGIN_OVERVIEW.md`,
and optional `runtimePackage` metadata) so app, server, and host entrypoints are
all packaged consistently:

```sh
node standalone-plugins/package-runtime.mjs --plugin <plugin>
node standalone-plugins/install-runtime.mjs --plugin <plugin> --machine <host-id>
```

To emit an on-demand standalone `@omnyo/plugin-sdk` tarball in `vendor/` for
exporting outside this monorepo, pass `--standalone-sdk`:

```sh
node standalone-plugins/package-runtime.mjs --plugin <plugin> --standalone-sdk
```

After changing a plugin that is already installed from its folder, rebuild it
with `omnyo plugin build .` and run `omnyo plugin reload <id>`. The plugin's own
README describes its settings and any extra steps.
