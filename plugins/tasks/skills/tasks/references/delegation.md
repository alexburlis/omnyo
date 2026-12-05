Only the workspace owner can delegate from Work or manage delegation presets.
Agents in members' chats use `work_link_chat` from inside their own chat.

Dispatch requires a user-defined preset. As the owner, run `omnyo tasks preset
list` on the Omnyo server machine and create a preset if you need one.

Create or update the same execution selection exposed in the Tasks UI with
`--provider`, `--model`, `--reasoning`, and optional
`--service-tier <tier>`. A tier is an id the provider lists for the model
(`default`, `fast`, or another such as Codex `ultrafast`; see
`omnyo provider models <provider> --json`):

```sh
omnyo tasks preset create --name "Codex high" --provider codex \
  --model gpt-5.6-sol --reasoning high --service-tier fast \
  --permission auto
```

`preset update` accepts the same flags; `--clear-service-tier` clears a tier.
Do not combine it with `--service-tier`; `none` is a literal tier id.
