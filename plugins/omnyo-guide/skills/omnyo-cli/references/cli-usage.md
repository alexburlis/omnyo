# CLI syntax and troubleshooting

Run `omnyo --version` for the CLI version. Use `omnyo --help` or `omnyo help [command]`
for help. Use `omnyo guide` for the system overview or `omnyo guide <chapter>` for one
area. Use `omnyo <group> --help` for current flags and defaults, or
`omnyo guide commands <group>` for every command in a group with its options on
one page.

## Errors and JSON

- Read the whole error before you run `--help`. A failed invocation prints the
  nearest command or option, the usage line, the valid options, and, for a
  missing project, thread, machine, or environment, the exact flag to add with
  the current ID filled in.
- With `--json`, a failure prints
  `{"ok": false, "error": {"code": "...", "message": "...", "hint": "..."}}` on stdout and the
  readable message on stderr, and exits non-zero. Parse stdout only. Redirecting with `2>&1`
  mixes the message into the JSON.
- Output shapes vary. `omnyo thread list --json` is a bare array,
  `omnyo thread show --json` nests under `.thread`, `omnyo terminal list --json`
  wraps in `.sessions`. `omnyo guide json` lists each shape, and the help of the
  most-parsed commands ends with its JSON shape.
- Pass long or multiline text with `omnyo thread tell <id> --message-file <path>`
  or `omnyo thread spawn --prompt-file <path>`. Use `-` for stdin. Inside double quotes the shell runs `backticks` and `$(...)` before
  Omnyo sees the text, which silently corrupts Markdown and can execute commands.
- Timeouts take seconds or a duration with a unit (`90s`, `20m`, `4h`).
- Examples here use POSIX shell syntax. On a Windows machine the agent shell
  is usually PowerShell. Read an environment variable as `$env:NAME`
  (`"$env:OMNYO_THREAD_ID"`), separate commands with `;` instead of `&&`, and
  continue a line with a backtick instead of a backslash.

A standalone CLI uses the saved `serverUrl` in `OMNYO_DATA_DIR/config.json` or
`~/.omnyo/config.json`. Without a saved selection it targets http://127.0.0.1:38886.
`OMNYO_SERVER_URL` overrides that selection. Explicit repository development defaults
also take precedence over saved config. Invalid overrides or saved config fail
visibly. `OMNYO_HOST_DAEMON_PORT` retains its separate override and defaults.

## Launcher diagnostics

For launcher startup errors and console output, read `logs/server-stdio.log`
or `logs/host-daemon-stdio.log` under the selected Omnyo data directory. These
append across restarts. `omnyo-app`, `omnyo-server`, and `omnyo-host-daemon` capture
service output there instead of forwarding it to their terminal.

## Common checks

```sh
omnyo project list --json
omnyo machine list --json
omnyo environment providers --json
omnyo provider list --environment "$OMNYO_ENVIRONMENT_ID" --json
omnyo thread show "$OMNYO_THREAD_ID" --json
omnyo thread context --self --json
omnyo environment status "$OMNYO_ENVIRONMENT_ID" --json
omnyo plugin list --json
omnyo skill list --environment "$OMNYO_ENVIRONMENT_ID" --json
```

## Public catalog

`omnyo explore` reads public prompts, workflows, plugins and guides from
omnyohq.com. It needs no running server and sends no Omnyo thread or
automation headers. Browsing does not install or execute anything.

- Read a prompt with `omnyo explore prompt/<slug> --text`.
- Find source skills with `omnyo explore skills [--query <text>] [--json]`.
  Results include publisher, license, reviewed revision and source links.
- Use `omnyo explore marketplace` to browse skills, workflows and connectors.
  Filter with `--type skill|workflow|connector`, `--query <text>`,
  `--category <category>` or `--publisher <publisher>`. Category and publisher
  match exactly. Use `--json` for links to source or setup details.
